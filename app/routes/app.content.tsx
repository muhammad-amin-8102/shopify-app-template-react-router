import {
  data,
  Form,
  redirect,
  useFetcher,
  useActionData,
  useLoaderData,
  type ActionFunctionArgs,
  type HeadersFunction,
  type LoaderFunctionArgs,
} from "react-router";
import { useState } from "react";
import type { Prisma } from "@prisma/client";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { authenticate } from "../shopify.server";
import {
  buildArticlesCsv,
  CONTENT_MANAGER_MAX_EXPORT_COUNT,
  CONTENT_MANAGER_PAGE_SIZE,
  parseContentManagerFilters,
} from "../content-manager";
import { registerShop } from "../shop-management.server";
import {
  hasExplicitConfirmation,
  publishShopifyArticle,
  ShopifyContentApiError,
} from "../shopify-content.server";

type ActionData = { ok: false; error: string };
const MAX_SELECTED_EXPORT_COUNT = 25;
const MAX_BULK_PUBLISH_COUNT = 10;

function articleStatusLabel(status: string) {
  switch (status) {
    case "draft":
      return "Draft";
    case "edited":
      return "Edited";
    default:
      return status;
  }
}

function shopifyStatusLabel(status: string) {
  switch (status) {
    case "not_created":
      return "Not in Shopify";
    case "creating":
      return "Creating draft";
    case "draft":
      return "Shopify draft";
    case "publishing":
      return "Publishing";
    case "published":
      return "Published";
    default:
      return status;
  }
}

function shopifyStatusTone(status: string) {
  switch (status) {
    case "published":
      return "success";
    case "draft":
      return "warning";
    case "creating":
    case "publishing":
      return "info";
    default:
      return "auto";
  }
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const searchParams = new URL(request.url).searchParams;
  const filters = parseContentManagerFilters(searchParams);
  const where: Prisma.GeneratedArticleWhereInput = {
    shopId: shop.id,
    ...(filters.articleStatus !== "all"
      ? { status: filters.articleStatus }
      : {}),
    ...(filters.shopifyStatus !== "all"
      ? { shopifyStatus: filters.shopifyStatus }
      : {}),
    ...(filters.search
      ? {
          OR: [
            { title: { contains: filters.search, mode: "insensitive" } },
            {
              focusKeyphrase: {
                contains: filters.search,
                mode: "insensitive",
              },
            },
          ],
        }
      : {}),
  };

  const exportMode = searchParams.get("export");
  if (exportMode) {
    if (exportMode !== "filtered" && exportMode !== "selected") {
      return new Response("Unsupported export mode.", { status: 400 });
    }
    if (filters.errors.length > 0) {
      return new Response("Correct the filters before exporting articles.", {
        status: 400,
      });
    }

    const selectedIds = searchParams.getAll("articleId");
    if (exportMode === "selected") {
      if (
        selectedIds.length === 0 ||
        selectedIds.length > MAX_SELECTED_EXPORT_COUNT ||
        new Set(selectedIds).size !== selectedIds.length
      ) {
        return new Response("Select between 1 and 25 unique articles to export.", {
          status: 400,
        });
      }
    }

    const exportWhere: Prisma.GeneratedArticleWhereInput =
      exportMode === "selected"
        ? { shopId: shop.id, id: { in: selectedIds } }
        : where;
    const exportCount = await db.generatedArticle.count({ where: exportWhere });
    if (exportMode === "selected" && exportCount !== selectedIds.length) {
      return new Response("One or more selected articles are unavailable.", {
        status: 404,
      });
    }
    if (
      exportMode === "filtered" &&
      exportCount > CONTENT_MANAGER_MAX_EXPORT_COUNT
    ) {
      return new Response(
        `Narrow the filters to ${CONTENT_MANAGER_MAX_EXPORT_COUNT} articles or fewer before exporting.`,
        { status: 413 },
      );
    }

    const exportArticles = await db.generatedArticle.findMany({
      where: exportWhere,
      select: {
        title: true,
        focusKeyphrase: true,
        status: true,
        shopifyStatus: true,
        excerpt: true,
        metaTitle: true,
        metaDescription: true,
        bodyMarkdown: true,
        tags: true,
        wordCount: true,
        createdAt: true,
        shopifyPublishedAt: true,
      },
      orderBy: { updatedAt: "desc" },
      take:
        exportMode === "filtered"
          ? CONTENT_MANAGER_MAX_EXPORT_COUNT
          : MAX_SELECTED_EXPORT_COUNT,
    });

    return new Response(buildArticlesCsv(exportArticles), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="shopify-seo-articles.csv"',
        "Cache-Control": "no-store",
      },
    });
  }

  const totalCount = await db.generatedArticle.count({ where });
  const pageCount = Math.max(
    1,
    Math.ceil(totalCount / CONTENT_MANAGER_PAGE_SIZE),
  );
  const page = Math.min(filters.page, pageCount);
  const errors = [...filters.errors];
  if (page !== filters.page) {
    errors.push("That page is no longer available; showing the last page.");
  }
  const articles = await db.generatedArticle.findMany({
    where,
    select: {
      id: true,
      title: true,
      focusKeyphrase: true,
      status: true,
      shopifyStatus: true,
      wordCount: true,
      updatedAt: true,
      shopifyPublishedAt: true,
    },
    orderBy: { updatedAt: "desc" },
    skip: (page - 1) * CONTENT_MANAGER_PAGE_SIZE,
    take: CONTENT_MANAGER_PAGE_SIZE,
  });

  return {
    filters,
    errors,
    page,
    pageCount,
    totalCount,
    notice: searchParams.get("notice"),
    articles: articles.map((article) => ({
      ...article,
      updatedAt: article.updatedAt.toISOString(),
      shopifyPublishedAt: article.shopifyPublishedAt?.toISOString() ?? null,
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const formData = await request.formData();
  if (formData.get("intent") !== "bulk-publish") {
    return data<ActionData>(
      { ok: false, error: "Unsupported content manager action." },
      { status: 400 },
    );
  }

  const submittedIds = formData.getAll("articleIds");
  const articleIds = submittedIds.filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  if (
    articleIds.length === 0 ||
    articleIds.length > MAX_BULK_PUBLISH_COUNT ||
    articleIds.length !== submittedIds.length ||
    new Set(articleIds).size !== articleIds.length
  ) {
    return data<ActionData>(
      { ok: false, error: "Select between 1 and 10 unique articles to publish." },
      { status: 400 },
    );
  }
  if (!hasExplicitConfirmation(String(formData.get("confirmBulkPublish") ?? ""))) {
    return data<ActionData>(
      { ok: false, error: "Confirm publication before sending the selected articles live." },
      { status: 400 },
    );
  }

  const articles = await db.generatedArticle.findMany({
    where: { shopId: shop.id, id: { in: articleIds } },
    select: {
      id: true,
      shopifyArticleGid: true,
      shopifyStatus: true,
    },
  });
  if (articles.length !== articleIds.length) {
    return data<ActionData>(
      { ok: false, error: "One or more selected articles are unavailable for this store." },
      { status: 404 },
    );
  }
  if (
    articles.some(
      (article) =>
        !article.shopifyArticleGid || article.shopifyStatus !== "draft",
    )
  ) {
    return data<ActionData>(
      { ok: false, error: "Only linked Shopify drafts can be published in bulk." },
      { status: 409 },
    );
  }

  let publishedCount = 0;
  const failures: string[] = [];
  for (const article of articles) {
    const articleGid = article.shopifyArticleGid;
    if (!articleGid) {
      return data<ActionData>(
        { ok: false, error: "A selected article is no longer linked to Shopify." },
        { status: 409 },
      );
    }

    const claim = await db.generatedArticle.updateMany({
      where: {
        id: article.id,
        shopId: shop.id,
        shopifyArticleGid: articleGid,
        shopifyStatus: "draft",
      },
      data: { shopifyStatus: "publishing" },
    });
    if (claim.count === 0) {
      failures.push("An article changed before it could be published.");
      continue;
    }

    let result: Awaited<ReturnType<typeof publishShopifyArticle>>;
    try {
      result = await publishShopifyArticle(admin, articleGid);
    } catch (error) {
      if (error instanceof ShopifyContentApiError) {
        if (error.code === "permission" || error.code === "user") {
          await db.generatedArticle.updateMany({
            where: {
              id: article.id,
              shopId: shop.id,
              shopifyArticleGid: articleGid,
              shopifyStatus: "publishing",
            },
            data: { shopifyStatus: "draft" },
          });
        }
        failures.push(
          error.code === "request" || error.code === "protocol"
            ? "Shopify did not confirm an article update; check Shopify Admin before retrying."
            : error.message,
        );
        continue;
      }
      if (error instanceof TypeError) {
        failures.push(
          "Shopify did not confirm an article update; check Shopify Admin before retrying.",
        );
        continue;
      }
      throw error;
    }

    if (result.id !== articleGid) {
      failures.push(
        "Shopify returned an unexpected article during publication; check Shopify Admin.",
      );
      continue;
    }

    const publishedAt =
      result.publishedAt && Number.isFinite(Date.parse(result.publishedAt))
        ? new Date(result.publishedAt)
        : null;
    const saved = await db.$transaction(async (transaction) => {
      const updated = await transaction.generatedArticle.updateMany({
        where: {
          id: article.id,
          shopId: shop.id,
          shopifyArticleGid: result.id,
          shopifyStatus: "publishing",
        },
        data: {
          shopifyStatus: "published",
          shopifyPublishedAt: publishedAt,
        },
      });
      if (updated.count === 0) return false;
      await transaction.activityLog.create({
        data: {
          shopId: shop.id,
          action: "article.shopify.published",
          details: { articleId: article.id, shopifyArticleGid: result.id },
        },
      });
      return true;
    });
    if (saved) {
      publishedCount += 1;
    } else {
      failures.push(
        "Shopify may have published an article, but its local status could not be updated. Check Shopify Admin.",
      );
    }
  }

  if (failures.length > 0) {
    return data<ActionData>({
      ok: false,
      error: `Published ${publishedCount} of ${articleIds.length} selected articles. ${failures.join(" ")}`,
    });
  }

  return redirect("/app/content?notice=bulk-published");
};

export default function ContentManagerPage() {
  const initialData = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof loader>();
  const actionData = useActionData<typeof action>();
  const { filters, errors, page, pageCount, totalCount, articles, notice } =
    fetcher.data ?? initialData;
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  function pageHref(nextPage: number) {
    const params = new URLSearchParams();
    if (filters.search) params.set("q", filters.search);
    if (filters.articleStatus !== "all") {
      params.set("status", filters.articleStatus);
    }
    if (filters.shopifyStatus !== "all") {
      params.set("shopifyStatus", filters.shopifyStatus);
    }
    params.set("page", String(nextPage));
    return `/app/content?${params.toString()}`;
  }

  function exportHref(mode: "filtered" | "selected") {
    const params = new URLSearchParams();
    if (filters.search) params.set("q", filters.search);
    if (filters.articleStatus !== "all") {
      params.set("status", filters.articleStatus);
    }
    if (filters.shopifyStatus !== "all") {
      params.set("shopifyStatus", filters.shopifyStatus);
    }
    params.set("export", mode);
    if (mode === "selected") {
      for (const id of selectedIds) params.append("articleId", id);
    }
    return `/app/content?${params.toString()}`;
  }

  const allCurrentPageSelected =
    articles.length > 0 &&
    articles.every((article) => selectedIds.includes(article.id));
  const canBulkPublish =
    selectedIds.length > 0 &&
    selectedIds.length <= MAX_BULK_PUBLISH_COUNT &&
    selectedIds.every((id) =>
      articles.some(
        (article) =>
          article.id === id && article.shopifyStatus === "draft",
      ),
    );

  return (
    <s-page heading="Content manager">
      {errors.map((error) => (
        <s-banner key={error} tone="warning">
          {error}
        </s-banner>
      ))}

      <s-section heading="Article library">
        <s-paragraph>
          Search and filter this store&apos;s generated articles. Edit articles,
          create Shopify drafts, and publish confirmed drafts from the content
          studio.
        </s-paragraph>
        <fetcher.Form
          method="get"
          action="/app/content"
          onSubmit={() => setSelectedIds([])}
        >
          <s-grid
            gridTemplateColumns="2fr 1fr 1fr auto"
            gap="base"
            alignItems="end"
          >
            <s-search-field
              label="Search articles"
              name="q"
              value={filters.search}
              placeholder="Title or focus keyphrase"
              maxLength={200}
            ></s-search-field>
            <s-select
              label="Article status"
              name="status"
              value={filters.articleStatus}
            >
              <s-option value="all">All statuses</s-option>
              <s-option value="draft">Draft</s-option>
              <s-option value="edited">Edited</s-option>
            </s-select>
            <s-select
              label="Shopify status"
              name="shopifyStatus"
              value={filters.shopifyStatus}
            >
              <s-option value="all">All Shopify statuses</s-option>
              <s-option value="not_created">Not in Shopify</s-option>
              <s-option value="creating">Creating draft</s-option>
              <s-option value="draft">Shopify draft</s-option>
              <s-option value="publishing">Publishing</s-option>
              <s-option value="published">Published</s-option>
            </s-select>
            <s-button variant="primary" type="submit">
              Apply filters
            </s-button>
          </s-grid>
        </fetcher.Form>

        <s-paragraph>
          {totalCount} {totalCount === 1 ? "article" : "articles"} found.
        </s-paragraph>
        {notice === "bulk-published" ? (
          <s-banner tone="success">Selected Shopify drafts were published.</s-banner>
        ) : null}
        {actionData ? (
          <s-banner tone="critical">{actionData.error}</s-banner>
        ) : null}
        <s-paragraph>
          Filtered CSV exports are limited to {CONTENT_MANAGER_MAX_EXPORT_COUNT} articles. Selected exports support up to {MAX_SELECTED_EXPORT_COUNT}.
        </s-paragraph>
        <s-stack direction="inline" gap="base" alignItems="center">
          <s-link href={exportHref("filtered")}>Export filtered CSV</s-link>
          {selectedIds.length > 0 ? (
            <s-link href={exportHref("selected")}>
              Export {selectedIds.length} selected as CSV
            </s-link>
          ) : null}
          <s-text>
            {selectedIds.length} selected
            {selectedIds.length > MAX_BULK_PUBLISH_COUNT
              ? `; select no more than ${MAX_BULK_PUBLISH_COUNT} to bulk publish`
              : ""}
          </s-text>
        </s-stack>

        {articles.length ? (
          <>
            <s-table variant="auto">
              <s-table-header-row>
                <s-table-header listSlot="primary">
                  <input
                    aria-label="Select all articles on this page"
                    type="checkbox"
                    checked={allCurrentPageSelected}
                    onChange={(event) => {
                      const pageIds = articles.map((article) => article.id);
                      setSelectedIds(
                        event.currentTarget.checked ? pageIds : [],
                      );
                    }}
                  />
                </s-table-header>
                <s-table-header listSlot="primary">Article</s-table-header>
                <s-table-header listSlot="labeled">Article status</s-table-header>
                <s-table-header listSlot="labeled">Shopify status</s-table-header>
                <s-table-header listSlot="labeled">Words</s-table-header>
                <s-table-header listSlot="labeled">Updated</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {articles.map((article) => (
                  <s-table-row key={article.id}>
                    <s-table-cell>
                      <input
                        aria-label={`Select ${article.title}`}
                        type="checkbox"
                        checked={selectedIds.includes(article.id)}
                        onChange={(event) => {
                          const checked = event.currentTarget.checked;
                          setSelectedIds((current) =>
                            checked
                              ? [...current, article.id]
                              : current.filter((id) => id !== article.id),
                          );
                        }}
                      />
                    </s-table-cell>
                    <s-table-cell>
                      <s-link
                        href={`/app/content-studio?article=${encodeURIComponent(article.id)}`}
                      >
                        {article.title}
                      </s-link>
                      <s-text>{article.focusKeyphrase}</s-text>
                    </s-table-cell>
                    <s-table-cell>
                      <s-badge>{articleStatusLabel(article.status)}</s-badge>
                    </s-table-cell>
                    <s-table-cell>
                      <s-badge tone={shopifyStatusTone(article.shopifyStatus)}>
                        {shopifyStatusLabel(article.shopifyStatus)}
                      </s-badge>
                      {article.shopifyPublishedAt ? (
                        <s-text>
                          {new Date(article.shopifyPublishedAt).toLocaleDateString()}
                        </s-text>
                      ) : null}
                    </s-table-cell>
                    <s-table-cell>{article.wordCount}</s-table-cell>
                    <s-table-cell>
                      {new Date(article.updatedAt).toLocaleDateString()}
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
            <Form method="post">
              <input type="hidden" name="intent" value="bulk-publish" />
              {selectedIds.map((id) => (
                <input key={id} type="hidden" name="articleIds" value={id} />
              ))}
              <s-stack direction="inline" gap="base" alignItems="center">
                <s-checkbox
                  label="I confirm that selected Shopify drafts should be published."
                  name="confirmBulkPublish"
                  value="yes"
                ></s-checkbox>
                <s-button
                  variant="primary"
                  type="submit"
                  disabled={!canBulkPublish}
                >
                  Publish selected drafts
                </s-button>
              </s-stack>
            </Form>
          </>
        ) : (
          <s-paragraph>
            No articles match these filters. Create an article in the{" "}
            <s-link href="/app/content-studio">AI content studio</s-link>.
          </s-paragraph>
        )}

        {totalCount > CONTENT_MANAGER_PAGE_SIZE ? (
          <s-stack direction="inline" gap="base" alignItems="center">
            {page > 1 ? (
              <s-button
                type="button"
                onClick={() => {
                  setSelectedIds([]);
                  fetcher.load(pageHref(page - 1));
                }}
              >
                Previous
              </s-button>
            ) : null}
            <s-text>
              Page {page} of {pageCount}
            </s-text>
            {page < pageCount ? (
              <s-button
                type="button"
                onClick={() => {
                  setSelectedIds([]);
                  fetcher.load(pageHref(page + 1));
                }}
              >
                Next
              </s-button>
            ) : null}
          </s-stack>
        ) : null}
        {fetcher.state !== "idle" ? (
          <s-paragraph>Loading articles…</s-paragraph>
        ) : null}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
