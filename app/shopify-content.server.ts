import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import MarkdownIt from "markdown-it";

const markdown = new MarkdownIt({
  html: false,
  linkify: false,
  typographer: false,
});

const BLOGS_QUERY = `#graphql
  query SeoContentBlogs($after: String) {
    blogs(first: 100, after: $after) {
      edges {
        cursor
        node {
          id
          title
          handle
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

const STAGED_UPLOAD_QUERY = `#graphql
  mutation SeoContentStagedUpload($input: [StagedUploadInput!]!) {
    stagedUploadsCreate(input: $input) {
      stagedTargets {
        url
        resourceUrl
        parameters {
          name
          value
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const FILE_CREATE_QUERY = `#graphql
  mutation SeoContentFileCreate($files: [FileCreateInput!]!) {
    fileCreate(files: $files) {
      files {
        id
        fileStatus
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const FILE_STATUS_QUERY = `#graphql
  query SeoContentFileStatus($id: ID!) {
    node(id: $id) {
      ... on File {
        fileStatus
        preview {
          image {
            url
          }
        }
      }
    }
  }
`;

const CREATE_ARTICLE_QUERY = `#graphql
  mutation SeoContentArticleCreate($article: ArticleCreateInput!) {
    articleCreate(article: $article) {
      article {
        id
        title
        isPublished
        publishedAt
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const PUBLISH_ARTICLE_QUERY = `#graphql
  mutation SeoContentArticlePublish($id: ID!, $article: ArticleUpdateInput!) {
    articleUpdate(id: $id, article: $article) {
      article {
        id
        isPublished
        publishedAt
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const UPDATE_ARTICLE_QUERY = `#graphql
  mutation SeoContentArticleUpdate($id: ID!, $article: ArticleUpdateInput!) {
    articleUpdate(id: $id, article: $article) {
      article {
        id
        isPublished
        publishedAt
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

export type ShopifyBlog = {
  id: string;
  title: string;
  handle: string;
};

export function canCreateShopifyArticleDraft(article: {
  shopifyArticleGid: string | null;
  shopifyStatus: string;
}) {
  return article.shopifyArticleGid === null && article.shopifyStatus === "not_created";
}

export function canPublishShopifyArticle(article: {
  shopifyArticleGid: string | null;
  shopifyStatus: string;
}) {
  return article.shopifyArticleGid !== null && article.shopifyStatus === "draft";
}

export function hasExplicitConfirmation(value: string) {
  return value === "yes";
}

export function validateFeaturedImageInput(
  promptDirection: string,
  altText: string,
) {
  if (promptDirection.length > 1200 || altText.length > 255) {
    return "Image direction or alt text exceeds the allowed length.";
  }
  return null;
}

export class ShopifyContentApiError extends Error {
  public readonly code:
    | "permission"
    | "request"
    | "protocol"
    | "user"
    | "upload"
    | "processing";

  constructor(
    code: ShopifyContentApiError["code"],
    message: string,
  ) {
    super(message);
    this.name = "ShopifyContentApiError";
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHttpsUrl(value: string) {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function recordField(value: unknown, key: string): Record<string, unknown> {
  if (!isRecord(value) || !isRecord(value[key])) {
    throw new ShopifyContentApiError(
      "protocol",
      "Shopify returned an unexpected content response.",
    );
  }
  return value[key];
}

async function graphqlData(response: Response) {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ShopifyContentApiError(
      "protocol",
      "Shopify returned an unreadable content response.",
    );
  }

  if (!response.ok) {
    throw new ShopifyContentApiError(
      response.status === 401 || response.status === 403
        ? "permission"
        : "request",
      response.status === 401 || response.status === 403
        ? "Shopify denied access. Reinstall the app and grant its content permissions."
        : `Shopify content request failed with HTTP ${response.status}.`,
    );
  }
  if (!isRecord(payload)) {
    throw new ShopifyContentApiError(
      "protocol",
      "Shopify returned an unexpected content response.",
    );
  }

  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    const permissionDenied = payload.errors.some(
      (error) =>
        isRecord(error) &&
        isRecord(error.extensions) &&
        ["ACCESS_DENIED", "ACCESS_SCOPE_REQUIRED"].includes(
          String(error.extensions.code),
        ),
    );
    throw new ShopifyContentApiError(
      permissionDenied ? "permission" : "request",
      permissionDenied
        ? "Shopify denied access. Reinstall the app and grant its content permissions."
        : "Shopify could not complete the content request.",
    );
  }

  if (!isRecord(payload.data)) {
    throw new ShopifyContentApiError(
      "protocol",
      "Shopify returned an unexpected content response.",
    );
  }
  return payload.data;
}

function checkUserErrors(value: unknown) {
  if (!Array.isArray(value)) {
    throw new ShopifyContentApiError(
      "protocol",
      "Shopify returned an unexpected mutation response.",
    );
  }

  const messages = value.flatMap((error) =>
    isRecord(error) && typeof error.message === "string"
      ? [error.message]
      : [],
  );
  if (messages.length > 0) {
    throw new ShopifyContentApiError("user", messages.join(" "));
  }
}

export function articleMarkdownToHtml(bodyMarkdown: string) {
  return markdown.render(bodyMarkdown);
}

export async function listShopifyBlogs(
  admin: AdminApiContext,
): Promise<ShopifyBlog[]> {
  const blogs: ShopifyBlog[] = [];
  let after: string | null = null;
  let hasNextPage = true;
  let pageCount = 0;

  while (hasNextPage) {
    if (pageCount >= 20) {
      throw new ShopifyContentApiError(
        "request",
        "The store has more than 2,000 blogs. Narrow the blog list before continuing.",
      );
    }

    const response = await admin.graphql(BLOGS_QUERY, {
      variables: { after },
    });
    const data = await graphqlData(response);
    const connection = recordField(data, "blogs");
    const edges = connection.edges;
    const pageInfo = recordField(connection, "pageInfo");

    if (!Array.isArray(edges)) {
      throw new ShopifyContentApiError(
        "protocol",
        "Shopify returned an unexpected blog list.",
      );
    }
    if (typeof pageInfo.hasNextPage !== "boolean") {
      throw new ShopifyContentApiError(
        "protocol",
        "Shopify returned an incomplete blog page.",
      );
    }
    for (const edge of edges) {
      if (!isRecord(edge) || !isRecord(edge.node)) {
        throw new ShopifyContentApiError(
          "protocol",
          "Shopify returned an unexpected blog list.",
        );
      }
      const { id, title, handle } = edge.node;
      if (
        typeof id !== "string" ||
        typeof title !== "string" ||
        typeof handle !== "string"
      ) {
        throw new ShopifyContentApiError(
          "protocol",
          "Shopify returned an unexpected blog list.",
        );
      }
      blogs.push({ id, title, handle });
    }

    hasNextPage = pageInfo.hasNextPage === true;
    after =
      typeof pageInfo.endCursor === "string" ? pageInfo.endCursor : null;
    if (hasNextPage && !after) {
      throw new ShopifyContentApiError(
        "protocol",
        "Shopify returned an incomplete blog page.",
      );
    }
    pageCount += 1;
  }

  return blogs;
}

export async function uploadFeaturedImage(
  admin: AdminApiContext,
  imageBytes: Uint8Array,
  altText: string,
) {
  const filename = `seo-featured-${Date.now()}.jpg`;
  const stagedResponse = await admin.graphql(STAGED_UPLOAD_QUERY, {
    variables: {
      input: [
        {
          filename,
          fileSize: String(imageBytes.byteLength),
          mimeType: "image/jpeg",
          httpMethod: "POST",
          resource: "IMAGE",
        },
      ],
    },
  });
  const stagedData = await graphqlData(stagedResponse);
  const stagedPayload = recordField(stagedData, "stagedUploadsCreate");
  checkUserErrors(stagedPayload.userErrors);
  if (!Array.isArray(stagedPayload.stagedTargets)) {
    throw new ShopifyContentApiError(
      "protocol",
      "Shopify did not return an image upload target.",
    );
  }
  const target = stagedPayload.stagedTargets[0];
  if (!isRecord(target) || !Array.isArray(target.parameters)) {
    throw new ShopifyContentApiError(
      "protocol",
      "Shopify did not return an image upload target.",
    );
  }
  if (
    typeof target.url !== "string" ||
    typeof target.resourceUrl !== "string" ||
    !isHttpsUrl(target.url) ||
    !isHttpsUrl(target.resourceUrl) ||
    target.parameters.length === 0
  ) {
    throw new ShopifyContentApiError(
      "protocol",
      "Shopify returned an invalid image upload target.",
    );
  }

  const uploadForm = new FormData();
  for (const parameter of target.parameters) {
    if (
      !isRecord(parameter) ||
      typeof parameter.name !== "string" ||
      typeof parameter.value !== "string"
    ) {
      throw new ShopifyContentApiError(
        "protocol",
        "Shopify returned invalid image upload parameters.",
      );
    }
    uploadForm.append(parameter.name, parameter.value);
  }
  const fileBuffer = new Uint8Array(imageBytes.byteLength);
  fileBuffer.set(imageBytes);
  uploadForm.append(
    "file",
    new Blob([fileBuffer.buffer], { type: "image/jpeg" }),
    filename,
  );

  const uploadResponse = await fetch(target.url, {
    method: "POST",
    body: uploadForm,
    signal: AbortSignal.timeout(60_000),
  });
  if (!uploadResponse.ok) {
    throw new ShopifyContentApiError(
      "upload",
      `Shopify image upload failed with HTTP ${uploadResponse.status}.`,
    );
  }

  const fileCreateResponse = await admin.graphql(FILE_CREATE_QUERY, {
    variables: {
      files: [
        {
          originalSource: target.resourceUrl,
          contentType: "IMAGE",
          alt: altText,
        },
      ],
    },
  });
  const fileCreateData = await graphqlData(fileCreateResponse);
  const fileCreatePayload = recordField(fileCreateData, "fileCreate");
  checkUserErrors(fileCreatePayload.userErrors);
  if (
    !Array.isArray(fileCreatePayload.files) ||
    !isRecord(fileCreatePayload.files[0]) ||
    typeof fileCreatePayload.files[0].id !== "string"
  ) {
    throw new ShopifyContentApiError(
      "protocol",
      "Shopify did not create an image file.",
    );
  }
  const fileId = fileCreatePayload.files[0].id;

  for (let attempt = 0; attempt < 20; attempt += 1) {
    const statusResponse = await admin.graphql(FILE_STATUS_QUERY, {
      variables: { id: fileId },
    });
    const statusData = await graphqlData(statusResponse);
    const node = statusData.node;
    if (!isRecord(node) || typeof node.fileStatus !== "string") {
      throw new ShopifyContentApiError(
        "protocol",
        "Shopify returned an invalid image processing status.",
      );
    }
    if (node.fileStatus === "FAILED") {
      throw new ShopifyContentApiError(
        "processing",
        "Shopify could not process the uploaded image.",
      );
    }
    if (
      node.fileStatus === "READY" &&
      isRecord(node.preview) &&
      isRecord(node.preview.image) &&
      typeof node.preview.image.url === "string"
    ) {
      return { fileId, url: node.preview.image.url };
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  throw new ShopifyContentApiError(
    "processing",
    "Shopify is still processing the uploaded image. Try again shortly.",
  );
}

export async function createShopifyArticleDraft(
  admin: AdminApiContext,
  {
    blogId,
    title,
    bodyMarkdown,
    summary,
    authorName,
    tags,
    image,
    seoTitle,
    seoDescription,
  }: {
    blogId: string;
    title: string;
    bodyMarkdown: string;
    summary: string;
    authorName: string;
    tags: string[];
    image: { url: string; altText: string } | null;
    seoTitle: string;
    seoDescription: string;
  },
) {
  const response = await admin.graphql(CREATE_ARTICLE_QUERY, {
    variables: {
      article: {
        blogId,
        title,
        author: { name: authorName },
        body: articleMarkdownToHtml(bodyMarkdown),
        summary: articleMarkdownToHtml(summary),
        tags,
        isPublished: false,
        ...(image ? { image } : {}),
        metafields: [
          {
            namespace: "global",
            key: "title_tag",
            type: "single_line_text_field",
            value: seoTitle,
          },
          {
            namespace: "global",
            key: "description_tag",
            type: "single_line_text_field",
            value: seoDescription,
          },
        ],
      },
    },
  });
  const data = await graphqlData(response);
  const payload = recordField(data, "articleCreate");
  checkUserErrors(payload.userErrors);
  const article = recordField(payload, "article");
  if (
    typeof article.id !== "string" ||
    typeof article.title !== "string" ||
    article.isPublished !== false
  ) {
    throw new ShopifyContentApiError(
      "protocol",
      "Shopify did not return the expected draft article.",
    );
  }
  return { id: article.id, title: article.title };
}

export async function publishShopifyArticle(
  admin: AdminApiContext,
  articleId: string,
) {
  const response = await admin.graphql(PUBLISH_ARTICLE_QUERY, {
    variables: {
      id: articleId,
      article: { isPublished: true },
    },
  });
  const data = await graphqlData(response);
  const payload = recordField(data, "articleUpdate");
  checkUserErrors(payload.userErrors);
  const article = recordField(payload, "article");
  if (typeof article.id !== "string" || article.isPublished !== true) {
    throw new ShopifyContentApiError(
      "protocol",
      "Shopify did not confirm article publication.",
    );
  }
  return {
    id: article.id,
    publishedAt:
      typeof article.publishedAt === "string" ? article.publishedAt : null,
  };
}

export async function updateShopifyArticle(
  admin: AdminApiContext,
  {
    articleId,
    title,
    bodyMarkdown,
    summary,
    tags,
    seoTitle,
    seoDescription,
    isPublished,
  }: {
    articleId: string;
    title: string;
    bodyMarkdown: string;
    summary: string;
    tags: string[];
    seoTitle: string;
    seoDescription: string;
    isPublished: boolean;
  },
) {
  const response = await admin.graphql(UPDATE_ARTICLE_QUERY, {
    variables: {
      id: articleId,
      article: {
        title,
        body: articleMarkdownToHtml(bodyMarkdown),
        summary: articleMarkdownToHtml(summary),
        tags,
        isPublished,
        metafields: [
          {
            namespace: "global",
            key: "title_tag",
            type: "single_line_text_field",
            value: seoTitle,
          },
          {
            namespace: "global",
            key: "description_tag",
            type: "single_line_text_field",
            value: seoDescription,
          },
        ],
      },
    },
  });
  const data = await graphqlData(response);
  const payload = recordField(data, "articleUpdate");
  checkUserErrors(payload.userErrors);
  const article = recordField(payload, "article");
  if (
    article.id !== articleId ||
    article.isPublished !== isPublished
  ) {
    throw new ShopifyContentApiError(
      "protocol",
      "Shopify did not confirm the expected article update.",
    );
  }
  return {
    id: article.id,
    isPublished: article.isPublished,
    publishedAt:
      typeof article.publishedAt === "string" ? article.publishedAt : null,
  };
}
