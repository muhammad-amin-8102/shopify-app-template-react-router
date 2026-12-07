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
import { decryptCredential } from "../credentials-encryption.server";
import { normalizeCompetitorDomain, matchesCompetitorDomain } from "../competitor-manager";
import {
  fetchDataForSeoOrganicResults,
  parseDataForSeoCredentials,
  SerpProviderError,
} from "../serp.server";
import db from "../db.server";
import { authenticate } from "../shopify.server";
import { registerShop } from "../shop-management.server";

type ActionData =
  | { ok: true; message: string }
  | { ok: false; error: string };

function formString(formData: FormData, name: string) {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const url = new URL(request.url);
  const selectedKeywordId = url.searchParams.get("keywordId");
  if (selectedKeywordId && selectedKeywordId.length > 64) {
    return new Response("Invalid tracked keyword.", { status: 400 });
  }
  const [competitors, totalKeywords, keywords, credential, selectedKeyword] =
    await Promise.all([
      db.competitor.findMany({
        where: { shopId: shop.id },
        orderBy: { domain: "asc" },
        take: 500,
      }),
      db.keyword.count({ where: { shopId: shop.id } }),
      db.keyword.findMany({
        where: { shopId: shop.id },
        select: {
          id: true,
          keyword: true,
          countryCode: true,
          searchLanguage: true,
        },
        orderBy: { keyword: "asc" },
        take: 200,
      }),
      db.shopCredential.findUnique({
        where: { shopId_provider: { shopId: shop.id, provider: "serp" } },
        select: { id: true },
      }),
      selectedKeywordId
        ? db.keyword.findFirst({
            where: { id: selectedKeywordId, shopId: shop.id },
            select: {
              id: true,
              keyword: true,
              targetUrl: true,
              countryCode: true,
              searchLanguage: true,
            },
          })
        : Promise.resolve(null),
    ]);
  if (selectedKeywordId && !selectedKeyword) {
    return new Response("Tracked keyword not found.", { status: 404 });
  }

  const latestCheck = selectedKeyword
    ? await db.competitorRanking.findFirst({
        where: { shopId: shop.id, keywordId: selectedKeyword.id },
        orderBy: { checkedAt: "desc" },
        select: { checkedAt: true },
      })
    : null;
  const [latestResults, latestRanks] = selectedKeyword && latestCheck
    ? await Promise.all([
        db.serpResult.findMany({
          where: {
            shopId: shop.id,
            keywordId: selectedKeyword.id,
            checkedAt: latestCheck.checkedAt,
          },
          orderBy: { position: "asc" },
          take: 10,
        }),
        db.competitorRanking.findMany({
          where: {
            shopId: shop.id,
            keywordId: selectedKeyword.id,
            checkedAt: latestCheck.checkedAt,
          },
          select: {
            competitorId: true,
            position: true,
            resultUrl: true,
            checkedAt: true,
          },
        }),
      ])
    : [[], []];
  const latestRankByCompetitor = new Map(
    latestRanks.map((ranking) => [ranking.competitorId, ranking]),
  );
  const hasSerpCredential = Boolean(credential);
  const listedKeywordIds = new Set(keywords.map((keyword) => keyword.id));
  if (selectedKeyword && !listedKeywordIds.has(selectedKeyword.id)) {
    keywords.push(selectedKeyword);
  }

  return {
    competitors,
    keywords,
    selectedKeyword,
    latestResults: latestResults.map((result) => {
      const competitor = competitors.find((candidate) =>
        matchesCompetitorDomain(result.domain, candidate.domain),
      );
      return {
        ...result,
        trackedCompetitor: competitor
          ? competitor.name ?? competitor.domain
          : null,
      };
    }),
    latestRankByCompetitor: Object.fromEntries(latestRankByCompetitor),
    latestCheckAt: latestCheck?.checkedAt.toISOString() ?? null,
    hasSerpCredential,
    keywordLimitReached: totalKeywords > 200,
    competitorLimitReached: await db.competitor.count({
      where: { shopId: shop.id },
    }).then((count) => count > 500),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const formData = await request.formData();
  const intent = formString(formData, "intent");

  if (intent === "add-competitor") {
    const domain = normalizeCompetitorDomain(formString(formData, "domain"));
    const name = formString(formData, "name");
    const countryCode = (
      formString(formData, "countryCode") ||
      shop.settings?.defaultCountry ||
      "US"
    ).toUpperCase();
    const category = formString(formData, "category");
    const notes = formString(formData, "notes");
    if (!domain) {
      return data<ActionData>(
        { ok: false, error: "Enter a domain only, such as example.com." },
        { status: 400 },
      );
    }
    if (
      name.length > 120 ||
      !/^[A-Z]{2}$/.test(countryCode) ||
      category.length > 120 ||
      notes.length > 2000
    ) {
      return data<ActionData>(
        { ok: false, error: "One or more competitor fields are invalid or too long." },
        { status: 400 },
      );
    }
    const creation = await db.$transaction(async (transaction) => {
      const existing = await transaction.competitor.findUnique({
        where: { shopId_domain: { shopId: shop.id, domain } },
        select: { id: true },
      });
      if (existing) return { inserted: false, limitReached: false };
      const count = await transaction.competitor.count({
        where: { shopId: shop.id },
      });
      if (count >= 500) return { inserted: false, limitReached: true };
      const created = await transaction.competitor.createMany({
        data: [
          {
            shopId: shop.id,
            domain,
            name: name || null,
            countryCode,
            category: category || null,
            notes: notes || null,
          },
        ],
        skipDuplicates: true,
      });
      if (created.count > 0) {
        await transaction.activityLog.create({
          data: {
            shopId: shop.id,
            action: "competitor.created",
            details: { domain },
          },
        });
      }
      return { inserted: created.count > 0, limitReached: false };
    });
    return data<ActionData>({
      ok: true,
      message: creation.limitReached
        ? "The limit of 500 tracked competitors has been reached."
        : creation.inserted
          ? "Competitor added."
          : "That domain is already tracked.",
    });
  }

  if (intent === "remove-competitor") {
    const competitorId = formString(formData, "competitorId");
    if (!competitorId || competitorId.length > 64) {
      return data<ActionData>(
        { ok: false, error: "Choose a valid competitor." },
        { status: 400 },
      );
    }
    const deleted = await db.$transaction(async (transaction) => {
      const result = await transaction.competitor.deleteMany({
        where: { id: competitorId, shopId: shop.id },
      });
      if (result.count > 0) {
        await transaction.activityLog.create({
          data: {
            shopId: shop.id,
            action: "competitor.deleted",
            details: { count: result.count },
          },
        });
      }
      return result.count;
    });
    return data<ActionData>({
      ok: true,
      message: deleted ? "Competitor removed." : "That competitor is no longer available.",
    });
  }

  if (intent === "check-serp") {
    const keywordId = formString(formData, "keywordId");
    const [keyword, credential] = await Promise.all([
      db.keyword.findFirst({
        where: { id: keywordId, shopId: shop.id },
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
      return data<ActionData>(
        { ok: false, error: "Choose a tracked keyword for the SERP check." },
        { status: 404 },
      );
    }
    if (!credential) {
      return data<ActionData>(
        { ok: false, error: "Configure the encrypted DataForSEO credential in Store settings first." },
        { status: 400 },
      );
    }
    const competitors = await db.competitor.findMany({
      where: { shopId: shop.id, countryCode: keyword.countryCode },
      select: { id: true, domain: true },
      take: 500,
    });
    if (!competitors.length) {
      return data<ActionData>(
        { ok: false, error: "Add at least one competitor in the keyword's country before checking this SERP." },
        { status: 400 },
      );
    }
    try {
      const providerCredentials = parseDataForSeoCredentials(
        decryptCredential(credential),
      );
      const results = await fetchDataForSeoOrganicResults(
        providerCredentials,
        keyword,
      );
      const checkedAt = new Date();
      const competitorRankings = competitors.map((competitor) => {
        const result = results.find((item) =>
          matchesCompetitorDomain(item.domain, competitor.domain),
        );
        return {
          shopId: shop.id,
          keywordId: keyword.id,
          competitorId: competitor.id,
          position: result?.position ?? null,
          resultUrl: result?.url ?? null,
          title: result?.title ?? null,
          checkedAt,
        };
      });
      await db.$transaction(async (transaction) => {
        if (results.length) {
          await transaction.serpResult.createMany({
            data: results.map((result) => ({
              shopId: shop.id,
              keywordId: keyword.id,
              position: result.position,
              domain: result.domain,
              url: result.url,
              title: result.title,
              checkedAt,
            })),
          });
        }
        await transaction.competitorRanking.createMany({
          data: competitorRankings,
        });
        await transaction.activityLog.create({
          data: {
            shopId: shop.id,
            action: "competitor.serp_checked",
            details: {
              keywordId: keyword.id,
              provider: "dataforseo",
              resultCount: results.length,
            },
          },
        });
      });
      return data<ActionData>({
        ok: true,
        message: `Stored the first ${results.length} organic SERP result${results.length === 1 ? "" : "s"} for this keyword.`,
      });
    } catch (error) {
      if (error instanceof SerpProviderError) {
        return data<ActionData>({ ok: false, error: error.message }, { status: 502 });
      }
      throw error;
    }
  }

  return data<ActionData>(
    { ok: false, error: "Unsupported competitor action." },
    { status: 400 },
  );
};

export default function CompetitorsPage() {
  const {
    competitors,
    keywords,
    selectedKeyword,
    latestResults,
    latestRankByCompetitor,
    latestCheckAt,
    hasSerpCredential,
    keywordLimitReached,
    competitorLimitReached,
  } = useLoaderData<typeof loader>();
  const actionData = useActionData<ActionData>();

  return (
    <s-page heading="Competitor intelligence">
      {actionData?.ok ? <s-banner tone="success">{actionData.message}</s-banner> : null}
      {actionData && !actionData.ok ? <s-banner tone="critical">{actionData.error}</s-banner> : null}

      <s-section heading="Track competitors">
        <s-paragraph>
          Competitor domains and SERP history are private to this Shopify store.
          Domains are matched exactly, including their subdomains, and keyword
          markets must match the competitor country.
        </s-paragraph>
        <Form method="post">
          <input type="hidden" name="intent" value="add-competitor" />
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <s-text-field label="Competitor domain" name="domain" placeholder="example.com" maxLength={255} required></s-text-field>
            <s-text-field label="Display name" name="name" maxLength={120}></s-text-field>
            <s-text-field label="Country code" name="countryCode" maxLength={2} placeholder="US"></s-text-field>
            <s-text-field label="Category" name="category" maxLength={120}></s-text-field>
            <s-text-area label="Notes" name="notes" rows={2} maxLength={2000}></s-text-area>
          </s-grid>
          <s-button type="submit" variant="primary">Add competitor</s-button>
        </Form>
        {competitorLimitReached ? (
          <s-banner tone="warning">Only the first 500 tracked competitors are shown.</s-banner>
        ) : null}
        {competitors.length ? (
          <s-table variant="auto">
            <s-table-header-row>
              <s-table-header listSlot="primary">Domain</s-table-header>
              <s-table-header listSlot="labeled">Name</s-table-header>
              <s-table-header listSlot="labeled">Market</s-table-header>
              <s-table-header listSlot="labeled">Category</s-table-header>
              <s-table-header listSlot="labeled">Selected keyword rank</s-table-header>
              <s-table-header listSlot="labeled">Actions</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {competitors.map((competitor) => {
                const ranking = latestRankByCompetitor[competitor.id];
                const sameMarket = selectedKeyword?.countryCode === competitor.countryCode;
                return (
                  <s-table-row key={competitor.id}>
                    <s-table-cell>{competitor.domain}</s-table-cell>
                    <s-table-cell>{competitor.name ?? "—"}</s-table-cell>
                    <s-table-cell>{competitor.countryCode}</s-table-cell>
                    <s-table-cell>{competitor.category ?? "—"}</s-table-cell>
                    <s-table-cell>
                      {!selectedKeyword || !sameMarket
                        ? "Choose a keyword in this market"
                        : ranking
                          ? ranking.position === null
                            ? "Not in first 10"
                            : ranking.position
                          : "Not checked"}
                    </s-table-cell>
                    <s-table-cell>
                      <Form method="post">
                        <input type="hidden" name="intent" value="remove-competitor" />
                        <input type="hidden" name="competitorId" value={competitor.id} />
                        <s-button type="submit" variant="tertiary">Remove</s-button>
                      </Form>
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        ) : (
          <s-paragraph>No competitor domains are tracked yet.</s-paragraph>
        )}
      </s-section>

      <s-section heading="Search engine results">
        {keywordLimitReached ? (
          <s-banner tone="warning">
            This selector shows the first 200 tracked keywords. Manage the complete list in Keyword intelligence.
          </s-banner>
        ) : null}
        <Form method="get">
          <s-select
            label="Tracked keyword"
            name="keywordId"
            value={selectedKeyword?.id ?? ""}
          >
            <s-option value="">Choose a keyword</s-option>
            {keywords.map((keyword) => (
              <s-option key={keyword.id} value={keyword.id}>
                {keyword.keyword} ({keyword.countryCode})
              </s-option>
            ))}
          </s-select>
          <s-button type="submit" variant="secondary">Load SERP report</s-button>
        </Form>
        {selectedKeyword ? (
          <>
            <s-paragraph>
              Latest snapshot for “{selectedKeyword.keyword}” ({selectedKeyword.countryCode}):
              {latestCheckAt ? ` ${new Date(latestCheckAt).toLocaleString()}` : " not checked"}.
            </s-paragraph>
            {!hasSerpCredential ? (
              <s-banner tone="warning">Configure DataForSEO in Store settings to run a SERP check.</s-banner>
            ) : null}
            <Form method="post">
              <input type="hidden" name="intent" value="check-serp" />
              <input type="hidden" name="keywordId" value={selectedKeyword.id} />
              <s-button
                type="submit"
                variant="primary"
                disabled={!hasSerpCredential || !competitors.some((item) => item.countryCode === selectedKeyword.countryCode)}
              >
                Check competitor SERP
              </s-button>
            </Form>
            <s-banner tone="info">
              Each check sends one paid DataForSEO request for this keyword and records up to 10 organic results.
              Checks are never run automatically.
            </s-banner>
            {latestResults.length ? (
              <s-table variant="auto">
                <s-table-header-row>
                  <s-table-header listSlot="labeled">Position</s-table-header>
                  <s-table-header listSlot="primary">Domain</s-table-header>
                  <s-table-header listSlot="labeled">Result</s-table-header>
                  <s-table-header listSlot="labeled">Tracked competitor</s-table-header>
                </s-table-header-row>
                <s-table-body>
                  {latestResults.map((result) => (
                    <s-table-row key={`${result.position}-${result.url}`}>
                      <s-table-cell>{result.position}</s-table-cell>
                      <s-table-cell>{result.domain}</s-table-cell>
                      <s-table-cell>
                        <a href={result.url} target="_blank" rel="noopener noreferrer">
                          {result.title ?? result.url}
                        </a>
                      </s-table-cell>
                      <s-table-cell>{result.trackedCompetitor ?? "—"}</s-table-cell>
                    </s-table-row>
                  ))}
                </s-table-body>
              </s-table>
            ) : (
              <s-paragraph>
                No organic results are stored for this keyword yet. Run a SERP check to collect a real snapshot.
              </s-paragraph>
            )}
          </>
        ) : (
          <s-paragraph>Add tracked keywords before running competitor SERP checks.</s-paragraph>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
