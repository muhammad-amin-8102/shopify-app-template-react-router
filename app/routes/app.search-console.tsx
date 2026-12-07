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
import { normalizeKeywordText } from "../keyword-manager";
import {
  getGoogleOAuthConfig,
  listSearchConsoleSites,
  querySearchConsoleAnalytics,
  SearchConsoleApiError,
} from "../search-console.server";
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

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function dateRange(startDate: string, endDate: string) {
  if (!validDate(startDate) || !validDate(endDate)) {
    return { ok: false as const, error: "Choose valid start and end dates." };
  }
  const start = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T00:00:00.000Z`);
  const days = (end.getTime() - start.getTime()) / 86_400_000;
  if (days < 0 || days >= 90 || end.getTime() > Date.now()) {
    return {
      ok: false as const,
      error: "Choose a past date range of 1–90 calendar days.",
    };
  }
  return { ok: true as const, start, end };
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const [connection, credential] = await Promise.all([
    db.searchConsoleConnection.findUnique({
      where: { shopId: shop.id },
    }),
    db.shopCredential.findUnique({
      where: { shopId_provider: { shopId: shop.id, provider: "search-console" } },
      select: { id: true },
    }),
  ]);
  let googleConfigured = true;
  try {
    getGoogleOAuthConfig();
  } catch (error) {
    if (error instanceof SearchConsoleApiError && error.code === "configuration") {
      googleConfigured = false;
    } else {
      throw error;
    }
  }

  let sites: Awaited<ReturnType<typeof listSearchConsoleSites>> = [];
  let sitesError: string | null = null;
  if (credential) {
    try {
      sites = await listSearchConsoleSites(shop.id);
    } catch (error) {
      if (error instanceof SearchConsoleApiError) {
        sitesError = error.message;
      } else {
        throw error;
      }
    }
  }

  const latestRows = connection
    ? await db.searchConsolePerformance.findMany({
        where: { shopId: shop.id, propertyUrl: connection.propertyUrl },
        select: {
          query: true,
          pageUrl: true,
          date: true,
          clicks: true,
          impressions: true,
          clickThroughRate: true,
          averagePosition: true,
        },
        orderBy: [{ date: "desc" }, { impressions: "desc" }],
        take: 50,
      })
    : [];
  const totals = connection
    ? await db.searchConsolePerformance.aggregate({
        where: { shopId: shop.id, propertyUrl: connection.propertyUrl },
        _sum: { clicks: true, impressions: true },
      })
    : null;
  const url = new URL(request.url);
  const notice = url.searchParams.get("notice");
  const requestedHost = url.searchParams.get("host") || "";
  const host = /^[A-Za-z0-9+/_=-]{1,512}$/.test(requestedHost)
    ? requestedHost
    : "";
  const today = new Date();
  const defaultStartDate = new Date(today.getTime() - 28 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const defaultEndDate = new Date(today.getTime() - 3 * 86_400_000)
    .toISOString()
    .slice(0, 10);

  return {
    connection,
    hasCredential: Boolean(credential),
    googleConfigured,
    hasAppHost: Boolean(host),
    sites,
    sitesError,
    latestRows,
    totals: totals?._sum ?? null,
    defaultStartDate,
    defaultEndDate,
    host,
    notice:
      notice === "connected" || notice === "access-denied" || notice === "oauth-failed"
        ? notice
        : null,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const formData = await request.formData();
  const intent = formString(formData, "intent");

  if (intent === "select-property") {
    const propertyUrl = formString(formData, "propertyUrl");
    if (!propertyUrl || propertyUrl.length > 2048) {
      return data<ActionData>({ ok: false, error: "Choose a valid Search Console property." }, { status: 400 });
    }
    try {
      const sites = await listSearchConsoleSites(shop.id);
      if (!sites.some((site) => site.siteUrl === propertyUrl)) {
        return data<ActionData>(
          { ok: false, error: "That property is not available to the connected Google account." },
          { status: 403 },
        );
      }
    } catch (error) {
      if (error instanceof SearchConsoleApiError) {
        return data<ActionData>({ ok: false, error: error.message }, { status: 502 });
      }
      throw error;
    }
    await db.$transaction([
      db.searchConsoleConnection.upsert({
        where: { shopId: shop.id },
        create: { shopId: shop.id, propertyUrl },
        update: { propertyUrl },
      }),
      db.activityLog.create({
        data: {
          shopId: shop.id,
          action: "search_console.property_selected",
          details: { propertyUrl },
        },
      }),
    ]);
    return data<ActionData>({
      ok: true,
      message: "Search Console property connected.",
    });
  }

  if (intent === "sync") {
    const connection = await db.searchConsoleConnection.findUnique({
      where: { shopId: shop.id },
    });
    if (!connection) {
      return data<ActionData>(
        { ok: false, error: "Connect a Search Console property before syncing." },
        { status: 400 },
      );
    }
    const startDate = formString(formData, "startDate");
    const endDate = formString(formData, "endDate");
    const range = dateRange(startDate, endDate);
    if (!range.ok) {
      return data<ActionData>({ ok: false, error: range.error }, { status: 400 });
    }

    try {
      const rows = await querySearchConsoleAnalytics(
        shop.id,
        connection.propertyUrl,
        startDate,
        endDate,
      );
      const keywords = await db.keyword.findMany({
        where: { shopId: shop.id },
        select: { id: true, normalized: true },
      });
      const keywordByNormalized = new Map(
        keywords.map((keyword) => [keyword.normalized, keyword.id]),
      );
      const aggregates = new Map<
        string,
        { clicks: number; impressions: number; weightedPosition: number }
      >();
      const now = new Date();
      const dataRows = rows.map((row) => ({
        shopId: shop.id,
        propertyUrl: connection.propertyUrl,
        query: row.query,
        pageUrl: row.page,
        date: new Date(`${row.date}T00:00:00.000Z`),
        clicks: row.clicks,
        impressions: row.impressions,
        clickThroughRate: row.clickThroughRate,
        averagePosition: row.averagePosition,
        syncedAt: now,
      }));
      for (const row of rows) {
        const keywordId = keywordByNormalized.get(normalizeKeywordText(row.query));
        if (!keywordId) continue;
        const previous = aggregates.get(keywordId) ?? {
          clicks: 0,
          impressions: 0,
          weightedPosition: 0,
        };
        previous.clicks += row.clicks;
        previous.impressions += row.impressions;
        previous.weightedPosition += row.averagePosition * row.impressions;
        aggregates.set(keywordId, previous);
      }
      await db.$transaction(async (transaction) => {
        await transaction.searchConsolePerformance.deleteMany({
          where: {
            shopId: shop.id,
            propertyUrl: connection.propertyUrl,
            date: { gte: range.start, lte: range.end },
          },
        });
        for (let index = 0; index < dataRows.length; index += 1000) {
          await transaction.searchConsolePerformance.createMany({
            data: dataRows.slice(index, index + 1000),
          });
        }
        await transaction.keywordRanking.createMany({
          data: [...aggregates].map(([keywordId, metrics]) => ({
            shopId: shop.id,
            keywordId,
            provider: "search-console",
            clicks: metrics.clicks,
            impressions: metrics.impressions,
            clickThroughRate:
              metrics.impressions > 0 ? metrics.clicks / metrics.impressions : 0,
            averagePosition:
              metrics.impressions > 0
                ? metrics.weightedPosition / metrics.impressions
                : null,
            checkedAt: now,
          })),
          skipDuplicates: true,
        });
        await transaction.searchConsoleConnection.update({
          where: { shopId: shop.id },
          data: { lastSyncedAt: now },
        });
        await transaction.activityLog.create({
          data: {
            shopId: shop.id,
            action: "search_console.data_synced",
            details: {
              startDate,
              endDate,
              rowCount: rows.length,
            },
          },
        });
      });
      return data<ActionData>({
        ok: true,
        message: `Synced ${rows.length} Search Console rows for ${startDate} through ${endDate}.`,
      });
    } catch (error) {
      if (error instanceof SearchConsoleApiError) {
        return data<ActionData>({ ok: false, error: error.message }, { status: 502 });
      }
      throw error;
    }
  }

  if (intent === "disconnect") {
    await db.$transaction(async (transaction) => {
      await transaction.shopCredential.deleteMany({
        where: { shopId: shop.id, provider: "search-console" },
      });
      await transaction.searchConsoleConnection.deleteMany({
        where: { shopId: shop.id },
      });
      await transaction.searchConsoleOAuthState.deleteMany({
        where: { shopId: shop.id },
      });
      await transaction.activityLog.create({
        data: {
          shopId: shop.id,
          action: "search_console.disconnected",
        },
      });
    });
    return data<ActionData>({
      ok: true,
      message: "Search Console disconnected. Previously synced analytics are retained.",
    });
  }

  return data<ActionData>(
    { ok: false, error: "Unsupported Search Console action." },
    { status: 400 },
  );
};

export default function SearchConsolePage() {
  const {
    connection,
    hasCredential,
    googleConfigured,
    hasAppHost,
    sites,
    sitesError,
    latestRows,
    totals,
    defaultStartDate,
    defaultEndDate,
    host,
    notice,
  } = useLoaderData<typeof loader>();
  const actionData = useActionData<ActionData>();

  return (
    <s-page heading="Google Search Console">
      {actionData?.ok ? <s-banner tone="success">{actionData.message}</s-banner> : null}
      {actionData && !actionData.ok ? <s-banner tone="critical">{actionData.error}</s-banner> : null}
      {notice === "connected" ? <s-banner tone="success">Google account connected. Select a verified Search Console property below.</s-banner> : null}
      {notice === "access-denied" ? <s-banner tone="warning">Google authorization was declined.</s-banner> : null}
      {notice === "oauth-failed" ? <s-banner tone="critical">Google authorization could not be completed. Verify the OAuth client configuration and try again.</s-banner> : null}

      <s-section heading="Read-only connection">
        <s-paragraph>
          Search Console uses the read-only Google scope. OAuth tokens are encrypted on the server and never returned to the browser.
          Synced clicks, impressions, click-through rate, and average position come directly from the selected verified property.
        </s-paragraph>
        {!googleConfigured ? (
          <s-banner tone="warning">
            Configure the Google OAuth client ID, client secret, and exact callback URL in the server environment before connecting.
          </s-banner>
        ) : null}
        {googleConfigured && !hasAppHost ? (
          <s-banner tone="critical">
            Shopify app host information is missing. Reopen this page from the Shopify Admin before connecting Google.
          </s-banner>
        ) : null}
        {!hasCredential ? (
          googleConfigured && hasAppHost ? (
            <a
              href={`/app/search-console/connect?host=${encodeURIComponent(host)}`}
              target="_top"
              rel="noreferrer"
            >
              Connect Google account
            </a>
          ) : null
        ) : (
          <>
            <s-banner tone="success">Google account connected.</s-banner>
            {sitesError ? <s-banner tone="critical">{sitesError}</s-banner> : null}
            {sites.length ? (
              <Form method="post">
                <input type="hidden" name="intent" value="select-property" />
                <s-select label="Search Console property" name="propertyUrl" value={connection?.propertyUrl ?? ""}>
                  {sites.map((site) => (
                    <s-option key={site.siteUrl} value={site.siteUrl}>
                      {site.siteUrl} ({site.permissionLevel})
                    </s-option>
                  ))}
                </s-select>
                <s-button type="submit" variant="primary">Select property</s-button>
              </Form>
            ) : !sitesError ? (
              <s-paragraph>No Search Console properties are available to this Google account.</s-paragraph>
            ) : null}
            <Form method="post">
              <input type="hidden" name="intent" value="disconnect" />
              <s-button type="submit" variant="tertiary">Disconnect Google account</s-button>
            </Form>
          </>
        )}
      </s-section>

      {connection ? (
        <s-section heading={`Performance: ${connection.propertyUrl}`}>
          <s-paragraph>
            Last synced: {connection.lastSyncedAt ? new Date(connection.lastSyncedAt).toLocaleString() : "Never"}.
            Totals below cover all synced dates for this property.
          </s-paragraph>
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <s-box padding="base" background="subdued" borderRadius="base">
              <s-heading>Clicks</s-heading>
              <s-text>{totals?.clicks ?? "No data synced"}</s-text>
            </s-box>
            <s-box padding="base" background="subdued" borderRadius="base">
              <s-heading>Impressions</s-heading>
              <s-text>{totals?.impressions ?? "No data synced"}</s-text>
            </s-box>
          </s-grid>
          <Form method="post">
            <input type="hidden" name="intent" value="sync" />
            <s-grid gridTemplateColumns="1fr 1fr" gap="base">
              <s-date-field label="Start date" name="startDate" value={defaultStartDate} required></s-date-field>
              <s-date-field label="End date" name="endDate" value={defaultEndDate} required></s-date-field>
            </s-grid>
            <s-paragraph>Sync a past date range of up to 90 days. The source API may omit anonymized or low-volume queries.</s-paragraph>
            <s-button type="submit" variant="primary">Sync Search Console data</s-button>
          </Form>
          {latestRows.length ? (
            <s-table variant="auto">
              <s-table-header-row>
                <s-table-header listSlot="primary">Query</s-table-header>
                <s-table-header listSlot="labeled">Page</s-table-header>
                <s-table-header listSlot="labeled">Date</s-table-header>
                <s-table-header listSlot="labeled">Clicks</s-table-header>
                <s-table-header listSlot="labeled">Impressions</s-table-header>
                <s-table-header listSlot="labeled">CTR</s-table-header>
                <s-table-header listSlot="labeled">Avg. position</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {latestRows.map((row, index) => (
                  <s-table-row key={`${row.date.toISOString()}-${row.query}-${index}`}>
                    <s-table-cell>{row.query}</s-table-cell>
                    <s-table-cell>{row.pageUrl}</s-table-cell>
                    <s-table-cell>{row.date.toISOString().slice(0, 10)}</s-table-cell>
                    <s-table-cell>{row.clicks}</s-table-cell>
                    <s-table-cell>{row.impressions}</s-table-cell>
                    <s-table-cell>{(row.clickThroughRate * 100).toFixed(1)}%</s-table-cell>
                    <s-table-cell>{row.averagePosition.toFixed(1)}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          ) : (
            <s-paragraph>No Search Console rows are available yet. Sync a date range to retrieve real performance data.</s-paragraph>
          )}
        </s-section>
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
