import {
  data,
  Form,
  useActionData,
  useLoaderData,
  type ActionFunctionArgs,
  type HeadersFunction,
  type LoaderFunctionArgs,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import type { Prisma } from "@prisma/client";
import { decryptCredential } from "../credentials-encryption.server";
import { normalizeKeywordText, parseKeywordCsv, buildKeywordCsv } from "../keyword-manager";
import { fetchDataForSeoRanking, parseDataForSeoCredentials, SerpProviderError } from "../serp.server";
import db from "../db.server";
import { authenticate } from "../shopify.server";
import { registerShop } from "../shop-management.server";

const PAGE_SIZE = 25;
const MAX_EXPORT_COUNT = 5000;

type ActionData =
  | { ok: true; message: string }
  | { ok: false; error: string };

function formString(formData: FormData, name: string) {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function parsePage(value: string | null) {
  if (value === null) return 1;
  if (!/^[1-9]\d{0,5}$/.test(value)) return null;
  return Number(value);
}

function validHttpsUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function validateKeywordForm(formData: FormData, defaultCountry: string | null) {
  const keyword = formString(formData, "keyword");
  const targetUrl = formString(formData, "targetUrl");
  const countryCode = (formString(formData, "countryCode") || defaultCountry || "US").toUpperCase();
  const searchLanguage = (formString(formData, "searchLanguage") || "en").toLowerCase();
  const intent = formString(formData, "intent").toLowerCase();
  const campaign = formString(formData, "campaign");
  const notes = formString(formData, "notes");
  const normalized = normalizeKeywordText(keyword);
  if (!keyword || keyword.length > 255 || normalized.length > 255) {
    return { ok: false as const, error: "Keyword must be 1–255 characters." };
  }
  if (
    (targetUrl && (targetUrl.length > 2048 || !validHttpsUrl(targetUrl))) ||
    !/^[A-Z]{2}$/.test(countryCode) ||
    !/^[a-z]{2}(?:-[a-z]{2})?$/.test(searchLanguage) ||
    (intent && !["informational", "commercial", "transactional", "navigational"].includes(intent)) ||
    campaign.length > 120 ||
    notes.length > 2000
  ) {
    return { ok: false as const, error: "One or more keyword fields are invalid or too long." };
  }
  return {
    ok: true as const,
    keyword: {
      keyword,
      normalized,
      targetUrl: targetUrl || null,
      countryCode,
      searchEngine: "google",
      searchLanguage,
      intent: intent || null,
      campaign: campaign || null,
      notes: notes || null,
    },
  };
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const url = new URL(request.url);
  const page = parsePage(url.searchParams.get("page"));
  const search = (url.searchParams.get("q") || "").trim();
  if (page === null || search.length > 255) {
    return new Response("Invalid keyword page or search query.", { status: 400 });
  }

  const where: Prisma.KeywordWhereInput = {
    shopId: shop.id,
    ...(search
      ? { keyword: { contains: search, mode: "insensitive" } }
      : {}),
  };
  const exportMode = url.searchParams.get("export");
  if (exportMode !== null) {
    if (exportMode !== "csv") {
      return new Response("Unsupported keyword export mode.", { status: 400 });
    }
    const count = await db.keyword.count({ where });
    if (count > MAX_EXPORT_COUNT) {
      return new Response(
        `Narrow the search to ${MAX_EXPORT_COUNT} keywords or fewer before exporting.`,
        { status: 413 },
      );
    }
    const keywords = await db.keyword.findMany({
      where,
      select: {
        keyword: true,
        normalized: true,
        targetUrl: true,
        countryCode: true,
        searchEngine: true,
        searchLanguage: true,
        intent: true,
        campaign: true,
        notes: true,
        rankings: {
          where: { provider: "dataforseo" },
          orderBy: { checkedAt: "desc" },
          take: 1,
          select: { position: true },
        },
      },
      orderBy: { keyword: "asc" },
      take: MAX_EXPORT_COUNT,
    });
    const csv = buildKeywordCsv(
      keywords.map(({ rankings, ...keyword }) => ({
        ...keyword,
        latestPosition: rankings[0]?.position ?? null,
      })),
    );
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="keyword-intelligence.csv"',
        "Cache-Control": "no-store",
      },
    });
  }

  const totalCount = await db.keyword.count({ where });
  const pageCount = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const keywords = await db.keyword.findMany({
    where,
    select: {
      id: true,
      keyword: true,
      targetUrl: true,
      countryCode: true,
      searchLanguage: true,
      intent: true,
      campaign: true,
      createdAt: true,
      rankings: {
        where: { provider: "dataforseo" },
        orderBy: { checkedAt: "desc" },
        take: 1,
        select: { position: true, checkedAt: true, resultUrl: true },
      },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    skip: (currentPage - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });
  const serpCredential = await db.shopCredential.findUnique({
    where: { shopId_provider: { shopId: shop.id, provider: "serp" } },
    select: { id: true },
  });

  return {
    keywords,
    page: currentPage,
    pageCount,
    totalCount,
    search,
    hasSerpCredential: Boolean(serpCredential),
    pageChanged: currentPage !== page,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const formData = await request.formData();
  const intent = formString(formData, "intent");

  if (intent === "add-keyword") {
    const result = validateKeywordForm(formData, shop.settings?.defaultCountry ?? null);
    if (!result.ok) {
      return data<ActionData>({ ok: false, error: result.error }, { status: 400 });
    }
    const inserted = await db.$transaction(async (transaction) => {
      const created = await transaction.keyword.createMany({
        data: { ...result.keyword, shopId: shop.id },
        skipDuplicates: true,
      });
      if (created.count > 0) {
        await transaction.activityLog.create({
          data: {
            shopId: shop.id,
            action: "keyword.created",
            details: { count: created.count },
          },
        });
      }
      return created.count;
    });
    return data<ActionData>({
      ok: true,
      message: inserted ? "Keyword added." : "That keyword already exists for this country.",
    });
  }

  if (intent === "import-csv") {
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0 || file.size > 1_000_000) {
      return data<ActionData>(
        { ok: false, error: "Choose a non-empty CSV file no larger than 1 MB." },
        { status: 400 },
      );
    }
    const parsed = parseKeywordCsv(await file.text(), shop.settings?.defaultCountry ?? null);
    if (!parsed.ok) {
      return data<ActionData>({ ok: false, error: parsed.error }, { status: 400 });
    }
    const inserted = await db.$transaction(async (transaction) => {
      const created = await transaction.keyword.createMany({
        data: parsed.keywords.map((keyword) => ({ ...keyword, shopId: shop.id })),
        skipDuplicates: true,
      });
      if (created.count > 0) {
        await transaction.activityLog.create({
          data: {
            shopId: shop.id,
            action: "keyword.csv_imported",
            details: { count: created.count },
          },
        });
      }
      return created.count;
    });
    return data<ActionData>({
      ok: true,
      message: `Imported ${inserted} new keyword${inserted === 1 ? "" : "s"}; skipped ${parsed.keywords.length - inserted + parsed.duplicates} duplicate row${parsed.keywords.length - inserted + parsed.duplicates === 1 ? "" : "s"}.`,
    });
  }

  if (intent === "delete-keyword") {
    const id = formString(formData, "keywordId");
    if (!id || id.length > 64) {
      return data<ActionData>({ ok: false, error: "Choose a valid keyword." }, { status: 400 });
    }
    const deleted = await db.$transaction(async (transaction) => {
      const result = await transaction.keyword.deleteMany({
        where: { id, shopId: shop.id },
      });
      if (result.count > 0) {
        await transaction.activityLog.create({
          data: {
            shopId: shop.id,
            action: "keyword.deleted",
            details: { count: result.count },
          },
        });
      }
      return result.count;
    });
    return data<ActionData>({
      ok: true,
      message: deleted ? "Keyword removed." : "That keyword is no longer available.",
    });
  }

  if (intent === "check-ranking") {
    const id = formString(formData, "keywordId");
    const [keyword, credential] = await Promise.all([
      db.keyword.findFirst({
        where: { id, shopId: shop.id },
        select: {
          id: true,
          keyword: true,
          targetUrl: true,
          countryCode: true,
          searchLanguage: true,
        },
      }),
      db.shopCredential.findUnique({
        where: { shopId_provider: { shopId: shop.id, provider: "serp" } },
        select: { encryptedSecret: true, iv: true, authTag: true },
      }),
    ]);
    if (!keyword) {
      return data<ActionData>({ ok: false, error: "That keyword is unavailable." }, { status: 404 });
    }
    if (!credential) {
      return data<ActionData>(
        { ok: false, error: "Configure the encrypted DataForSEO credential in Store settings first." },
        { status: 400 },
      );
    }
    try {
      const credentials = parseDataForSeoCredentials(decryptCredential(credential));
      const result = await fetchDataForSeoRanking(credentials, keyword);
      const checkedAt = new Date();
      await db.$transaction([
        db.keywordRanking.create({
          data: {
            shopId: shop.id,
            keywordId: keyword.id,
            provider: "dataforseo",
            position: result.position,
            resultUrl: result.resultUrl,
            checkedAt,
          },
        }),
        db.activityLog.create({
          data: {
            shopId: shop.id,
            action: "keyword.ranking_checked",
            details: { keywordId: keyword.id, provider: "dataforseo" },
          },
        }),
      ]);
      return data<ActionData>({
        ok: true,
        message: result.position
          ? `DataForSEO found the target domain at position ${result.position}.`
          : "The target domain was not found in the first 10 organic results.",
      });
    } catch (error) {
      if (error instanceof SerpProviderError) {
        return data<ActionData>({ ok: false, error: error.message }, { status: 502 });
      }
      throw error;
    }
  }

  return data<ActionData>(
    { ok: false, error: "Unsupported keyword action." },
    { status: 400 },
  );
};

export default function KeywordManagerPage() {
  const { keywords, page, pageCount, totalCount, search, hasSerpCredential, pageChanged } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<ActionData>();

  return (
    <s-page heading="Keyword intelligence">
      {actionData?.ok ? <s-banner tone="success">{actionData.message}</s-banner> : null}
      {actionData && !actionData.ok ? <s-banner tone="critical">{actionData.error}</s-banner> : null}
      {pageChanged ? <s-banner tone="warning">The requested page was unavailable; showing the last page.</s-banner> : null}

      <s-section heading="Add a keyword">
        <s-paragraph>
          Keyword lists, target URLs, and ranking history are private to the authenticated Shopify store.
        </s-paragraph>
        <Form method="post">
          <input type="hidden" name="intent" value="add-keyword" />
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <s-text-field label="Keyword" name="keyword" maxLength={255} required></s-text-field>
            <s-text-field label="Target URL" name="targetUrl" placeholder="https://example.com/product" maxLength={2048}></s-text-field>
            <s-text-field label="Country code" name="countryCode" maxLength={2} placeholder="US"></s-text-field>
            <s-text-field label="Search language" name="searchLanguage" maxLength={5} value="en"></s-text-field>
            <s-select label="Search intent" name="intent" value="">
              <s-option value="">Unspecified</s-option>
              <s-option value="informational">Informational</s-option>
              <s-option value="commercial">Commercial</s-option>
              <s-option value="transactional">Transactional</s-option>
              <s-option value="navigational">Navigational</s-option>
            </s-select>
            <s-text-field label="Campaign" name="campaign" maxLength={120}></s-text-field>
            <s-text-area label="Notes" name="notes" rows={2} maxLength={2000}></s-text-area>
          </s-grid>
          <s-button variant="primary" type="submit">Add keyword</s-button>
        </Form>
      </s-section>

      <s-section heading="Import keywords">
        <s-paragraph>
          CSV headers: keyword, targetUrl, countryCode, searchEngine, searchLanguage, intent, campaign, notes.
          Leave targetUrl blank to track a keyword without a target-domain ranking check.
        </s-paragraph>
        <Form method="post" encType="multipart/form-data">
          <input type="hidden" name="intent" value="import-csv" />
          <label>
            CSV file{" "}
            <input type="file" name="file" accept=".csv,text/csv" required />
          </label>
          <s-button type="submit" variant="secondary">Import CSV</s-button>
        </Form>
      </s-section>

      <s-section heading={`Tracked keywords (${totalCount})`}>
        <s-stack direction="inline" gap="base" alignItems="center">
          <Form method="get">
            <s-text-field label="Search keywords" name="q" value={search} maxLength={255}></s-text-field>
            <s-button type="submit" variant="secondary">Search</s-button>
          </Form>
          <s-button href={`/app/keywords?${new URLSearchParams({ ...(search ? { q: search } : {}), export: "csv" })}`} variant="secondary">
            Export CSV
          </s-button>
        </s-stack>
        {hasSerpCredential ? (
          <s-banner tone="info">
            Each manual ranking check sends one paid request to DataForSEO and checks the first 10 organic results only.
            No ranking requests run automatically.
          </s-banner>
        ) : (
          <s-banner tone="warning">
            Add DataForSEO credentials in Store settings to enable manual ranking checks.
          </s-banner>
        )}
        {keywords.length ? (
          <s-table variant="auto">
            <s-table-header-row>
              <s-table-header listSlot="primary">Keyword</s-table-header>
              <s-table-header listSlot="labeled">Target</s-table-header>
              <s-table-header listSlot="labeled">Market</s-table-header>
              <s-table-header listSlot="labeled">Latest position</s-table-header>
              <s-table-header listSlot="labeled">Checked</s-table-header>
              <s-table-header listSlot="labeled">Actions</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {keywords.map((keyword) => {
                const latest = keyword.rankings[0];
                return (
                  <s-table-row key={keyword.id}>
                    <s-table-cell>
                      <s-text>{keyword.keyword}</s-text>
                      {keyword.campaign ? <s-paragraph>{keyword.campaign}</s-paragraph> : null}
                    </s-table-cell>
                    <s-table-cell>
                      {latest?.resultUrl ? (
                        <a href={latest.resultUrl} target="_blank" rel="noopener noreferrer">View result</a>
                      ) : keyword.targetUrl ? keyword.targetUrl : "Not set"}
                    </s-table-cell>
                    <s-table-cell>{keyword.countryCode} / {keyword.searchLanguage}</s-table-cell>
                    <s-table-cell>
                      {latest ? latest.position === null ? "Not in first 10" : latest.position : "Not checked"}
                    </s-table-cell>
                    <s-table-cell>
                      {latest ? new Date(latest.checkedAt).toLocaleString() : "—"}
                    </s-table-cell>
                    <s-table-cell>
                      <s-stack direction="inline" gap="small">
                        <Form method="post">
                          <input type="hidden" name="intent" value="check-ranking" />
                          <input type="hidden" name="keywordId" value={keyword.id} />
                          <s-button type="submit" variant="secondary" disabled={!hasSerpCredential || !keyword.targetUrl}>
                            Check ranking
                          </s-button>
                        </Form>
                        <Form method="post">
                          <input type="hidden" name="intent" value="delete-keyword" />
                          <input type="hidden" name="keywordId" value={keyword.id} />
                          <s-button type="submit" variant="tertiary">Remove</s-button>
                        </Form>
                      </s-stack>
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        ) : (
          <s-paragraph>No tracked keywords match this search.</s-paragraph>
        )}
        <s-stack direction="inline" gap="base" alignItems="center">
          <s-text>Page {page} of {pageCount}</s-text>
          {page > 1 ? (
            <s-button href={`/app/keywords?${new URLSearchParams({ ...(search ? { q: search } : {}), page: String(page - 1) })}`} variant="secondary">Previous</s-button>
          ) : null}
          {page < pageCount ? (
            <s-button href={`/app/keywords?${new URLSearchParams({ ...(search ? { q: search } : {}), page: String(page + 1) })}`} variant="secondary">Next</s-button>
          ) : null}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
