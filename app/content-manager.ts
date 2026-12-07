const ARTICLE_STATUSES = ["all", "draft", "edited"] as const;
const SHOPIFY_STATUSES = [
  "all",
  "not_created",
  "creating",
  "draft",
  "publishing",
  "published",
] as const;

export const CONTENT_MANAGER_PAGE_SIZE = 25 as const;
export const CONTENT_MANAGER_MAX_EXPORT_COUNT = 1000 as const;

function isOption<const Values extends readonly string[]>(
  value: string,
  values: Values,
): value is Values[number] {
  return values.some((option) => option === value);
}

export type ContentManagerFilters = {
  search: string;
  articleStatus: (typeof ARTICLE_STATUSES)[number];
  shopifyStatus: (typeof SHOPIFY_STATUSES)[number];
  page: number;
  errors: string[];
};

export function parseContentManagerFilters(
  searchParams: URLSearchParams,
): ContentManagerFilters {
  const errors: string[] = [];
  const rawSearch = searchParams.get("q")?.trim() ?? "";
  let search = rawSearch;
  if (rawSearch.length > 200) {
    search = "";
    errors.push("Search must be 200 characters or fewer.");
  }

  const rawArticleStatus = searchParams.get("status") ?? "all";
  const articleStatus = isOption(rawArticleStatus, ARTICLE_STATUSES)
    ? rawArticleStatus
    : "all";
  if (articleStatus === "all" && rawArticleStatus !== "all") {
    errors.push("Choose a supported article status.");
  }

  const rawShopifyStatus = searchParams.get("shopifyStatus") ?? "all";
  const shopifyStatus = isOption(rawShopifyStatus, SHOPIFY_STATUSES)
    ? rawShopifyStatus
    : "all";
  if (shopifyStatus === "all" && rawShopifyStatus !== "all") {
    errors.push("Choose a supported Shopify status.");
  }

  const rawPage = searchParams.get("page");
  const parsedPage = rawPage === null ? 1 : Number(rawPage);
  const page =
    Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  if (rawPage !== null && page === 1 && rawPage !== "1") {
    errors.push("Page number was invalid; showing the first page.");
  }

  return { search, articleStatus, shopifyStatus, page, errors };
}

export type ContentExportRow = {
  title: string;
  focusKeyphrase: string;
  status: string;
  shopifyStatus: string;
  excerpt: string;
  metaTitle: string;
  metaDescription: string;
  bodyMarkdown: string;
  tags: string[];
  wordCount: number;
  createdAt: Date | string;
  shopifyPublishedAt: Date | string | null;
};

function csvCell(value: string | number | null) {
  const text = value === null ? "" : String(value);
  const safeText = /^[\s]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}

export function buildArticlesCsv(articles: ContentExportRow[]) {
  const headers = [
    "Title",
    "Focus keyphrase",
    "Article status",
    "Shopify status",
    "Excerpt",
    "Meta title",
    "Meta description",
    "Body Markdown",
    "Tags",
    "Word count",
    "Created at",
    "Published at",
  ];
  const rows = articles.map((article) =>
    [
      article.title,
      article.focusKeyphrase,
      article.status,
      article.shopifyStatus,
      article.excerpt,
      article.metaTitle,
      article.metaDescription,
      article.bodyMarkdown,
      article.tags.join(", "),
      article.wordCount,
      article.createdAt instanceof Date
        ? article.createdAt.toISOString()
        : article.createdAt,
      article.shopifyPublishedAt instanceof Date
        ? article.shopifyPublishedAt.toISOString()
        : article.shopifyPublishedAt,
    ]
      .map(csvCell)
      .join(","),
  );
  return `\uFEFF${[headers.map(csvCell).join(","), ...rows].join("\r\n")}\r\n`;
}
