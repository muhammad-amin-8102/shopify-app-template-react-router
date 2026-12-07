import { useLoaderData, type HeadersFunction, type LoaderFunctionArgs } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { authenticate } from "../shopify.server";
import { registerShop } from "../shop-management.server";

const PERIODS = {
  "7": 7,
  "30": 30,
  "90": 90,
} as const;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const url = new URL(request.url);
  const requestedPeriod = url.searchParams.get("days") || "30";
  const days =
    requestedPeriod === "7"
      ? PERIODS["7"]
      : requestedPeriod === "30"
        ? PERIODS["30"]
        : requestedPeriod === "90"
          ? PERIODS["90"]
          : null;
  if (days === null) {
    return new Response("Choose a supported reporting period.", { status: 400 });
  }
  const startDate = new Date(Date.now() - days * 86_400_000);
  const where = { shopId: shop.id, createdAt: { gte: startDate } };
  const [
    usageCount,
    usageTotals,
    usageByModel,
    articleCount,
    jobsByStatus,
    rankingsByProvider,
    searchConsoleTotals,
  ] = await Promise.all([
    db.aIUsage.count({ where }),
    db.aIUsage.aggregate({
      where,
      _sum: {
        promptTokens: true,
        completionTokens: true,
        totalTokens: true,
      },
    }),
    db.aIUsage.groupBy({
      by: ["model"],
      where,
      _count: { _all: true },
      _sum: { totalTokens: true },
      orderBy: { model: "asc" },
    }),
    db.generatedArticle.count({
      where: { shopId: shop.id, createdAt: { gte: startDate } },
    }),
    db.articleGenerationJob.groupBy({
      by: ["status"],
      where,
      _count: { _all: true },
      orderBy: { status: "asc" },
    }),
    db.keywordRanking.groupBy({
      by: ["provider"],
      where,
      _count: { _all: true },
      orderBy: { provider: "asc" },
    }),
    db.searchConsolePerformance.aggregate({
      where: { shopId: shop.id, date: { gte: startDate } },
      _sum: { clicks: true, impressions: true },
    }),
  ]);
  return {
    days,
    startDate: startDate.toISOString(),
    usageCount,
    usageTotals: usageTotals._sum,
    usageByModel: usageByModel.map((item) => ({
      model: item.model,
      requests: item._count._all,
      tokens: item._sum.totalTokens,
    })),
    articleCount,
    jobsByStatus: jobsByStatus.map((item) => ({
      status: item.status,
      count: item._count._all,
    })),
    rankingsByProvider: rankingsByProvider.map((item) => ({
      provider: item.provider,
      checks: item._count._all,
    })),
    searchConsoleTotals: searchConsoleTotals._sum,
  };
};

function displayCount(value: number | null | undefined) {
  return value === null || value === undefined ? "0" : value.toLocaleString();
}

export default function UsagePage() {
  const {
    days,
    startDate,
    usageCount,
    usageTotals,
    usageByModel,
    articleCount,
    jobsByStatus,
    rankingsByProvider,
    searchConsoleTotals,
  } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Usage report">
      <s-section heading="Reporting period">
        <s-paragraph>
          Store-local activity since {new Date(startDate).toLocaleDateString()}.
          Counts are derived from records in this app and are not invoices or
          provider cost estimates.
        </s-paragraph>
        <s-stack direction="inline" gap="base">
          {[7, 30, 90].map((period) => (
            <s-button
              key={period}
              href={`/app/usage?days=${period}`}
              variant={period === days ? "primary" : "secondary"}
            >
              Last {period} days
            </s-button>
          ))}
        </s-stack>
      </s-section>

      <s-section heading="AI usage">
        <s-grid gridTemplateColumns="1fr 1fr 1fr 1fr" gap="base">
          <s-box padding="base" background="subdued" borderRadius="base">
            <s-heading>Recorded requests</s-heading>
            <s-text>{displayCount(usageCount)}</s-text>
          </s-box>
          <s-box padding="base" background="subdued" borderRadius="base">
            <s-heading>Prompt tokens</s-heading>
            <s-text>{displayCount(usageTotals.promptTokens)}</s-text>
          </s-box>
          <s-box padding="base" background="subdued" borderRadius="base">
            <s-heading>Completion tokens</s-heading>
            <s-text>{displayCount(usageTotals.completionTokens)}</s-text>
          </s-box>
          <s-box padding="base" background="subdued" borderRadius="base">
            <s-heading>Total tokens</s-heading>
            <s-text>{displayCount(usageTotals.totalTokens)}</s-text>
          </s-box>
        </s-grid>
        {usageByModel.length ? (
          <s-table variant="auto">
            <s-table-header-row>
              <s-table-header listSlot="primary">Model</s-table-header>
              <s-table-header listSlot="labeled">Requests</s-table-header>
              <s-table-header listSlot="labeled">Tokens recorded</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {usageByModel.map((usage) => (
                <s-table-row key={usage.model}>
                  <s-table-cell>{usage.model}</s-table-cell>
                  <s-table-cell>{displayCount(usage.requests)}</s-table-cell>
                  <s-table-cell>{displayCount(usage.tokens)}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        ) : (
          <s-paragraph>No AI usage has been recorded during this period.</s-paragraph>
        )}
      </s-section>

      <s-section heading="App activity">
        <s-grid gridTemplateColumns="1fr 1fr" gap="base">
          <s-box padding="base" background="subdued" borderRadius="base">
            <s-heading>Articles created</s-heading>
            <s-text>{displayCount(articleCount)}</s-text>
          </s-box>
          <s-box padding="base" background="subdued" borderRadius="base">
            <s-heading>Search Console clicks</s-heading>
            <s-text>{displayCount(searchConsoleTotals.clicks)}</s-text>
          </s-box>
          <s-box padding="base" background="subdued" borderRadius="base">
            <s-heading>Search Console impressions</s-heading>
            <s-text>{displayCount(searchConsoleTotals.impressions)}</s-text>
          </s-box>
        </s-grid>
        <s-heading>Generation jobs</s-heading>
        {jobsByStatus.length ? (
          <s-unordered-list>
            {jobsByStatus.map((job) => (
              <s-list-item key={job.status}>
                {job.status}: {job.count.toLocaleString()}
              </s-list-item>
            ))}
          </s-unordered-list>
        ) : (
          <s-paragraph>No generation jobs were created during this period.</s-paragraph>
        )}
        <s-heading>Ranking snapshots recorded</s-heading>
        {rankingsByProvider.length ? (
          <s-unordered-list>
            {rankingsByProvider.map((provider) => (
              <s-list-item key={provider.provider}>
                {provider.provider}: {provider.checks.toLocaleString()}
              </s-list-item>
            ))}
          </s-unordered-list>
        ) : (
          <s-paragraph>No ranking snapshots were recorded during this period.</s-paragraph>
        )}
        <s-banner tone="info">
          Provider charges, invoices, and unreported API costs are not available
          here. DataForSEO check counts do not represent dollar amounts.
        </s-banner>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
