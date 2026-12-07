import assert from "node:assert/strict";
import { test } from "node:test";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import {
  articleMarkdownToHtml,
  canCreateShopifyArticleDraft,
  canPublishShopifyArticle,
  createShopifyArticleDraft,
  hasExplicitConfirmation,
  listShopifyBlogs,
  ShopifyContentApiError,
  updateShopifyArticle,
  validateFeaturedImageInput,
} from "./shopify-content.server.ts";

function mockAdmin(payload: unknown): AdminApiContext {
  return {
    graphql: async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  } as unknown as AdminApiContext;
}

test("renders Markdown without enabling raw HTML or unsafe links", () => {
  const html = articleMarkdownToHtml(
    "# Article\n\n<script>alert(1)</script>\n\n[Reference](https://example.com)\n\n[Unsafe](javascript:alert(1))",
  );

  assert.match(html, /<h1>Article<\/h1>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /href="https:\/\/example\.com"/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /href="javascript:/i);
});

test("loads Shopify blogs and validates the response shape", async () => {
  const blogs = await listShopifyBlogs(
    mockAdmin({
      data: {
        blogs: {
          edges: [
            {
              node: {
                id: "gid://shopify/Blog/1",
                title: "News",
                handle: "news",
              },
            },
          ],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    }),
  );

  assert.deepEqual(blogs, [
    { id: "gid://shopify/Blog/1", title: "News", handle: "news" },
  ]);
  await assert.rejects(
    listShopifyBlogs(
      mockAdmin({
        errors: [
          { extensions: { code: "ACCESS_SCOPE_REQUIRED" }, message: "Denied" },
        ],
      }),
    ),
    (error: unknown) =>
      error instanceof ShopifyContentApiError &&
      error.code === "permission",
  );
});

test("surfaces Shopify mutation user errors", async () => {
  await assert.rejects(
    createShopifyArticleDraft(
      mockAdmin({
        data: {
          articleCreate: {
            userErrors: [{ message: "Invalid article input" }],
          },
        },
      }),
      {
        blogId: "gid://shopify/Blog/1",
        title: "Title",
        bodyMarkdown: "Body",
        summary: "",
        authorName: "Store Team",
        tags: [],
        image: null,
        seoTitle: "Title",
        seoDescription: "",
      },
    ),
    (error: unknown) =>
      error instanceof ShopifyContentApiError &&
      error.code === "user" &&
      error.message === "Invalid article input",
  );
});

test("updates a linked Shopify article without changing its publication state", async () => {
  let submittedVariables: unknown;
  const admin = {
    graphql: async (_query: string, options: { variables: unknown }) => {
      submittedVariables = options.variables;
      return new Response(
        JSON.stringify({
          data: {
            articleUpdate: {
              article: {
                id: "gid://shopify/Article/1",
                isPublished: true,
                publishedAt: "2026-01-02T03:04:05Z",
              },
              userErrors: [],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  } as unknown as AdminApiContext;

  const result = await updateShopifyArticle(admin, {
    articleId: "gid://shopify/Article/1",
    title: "Updated title",
    bodyMarkdown: "# Updated\n\nContent",
    summary: "Updated summary",
    tags: ["seo"],
    seoTitle: "Updated SEO title",
    seoDescription: "Updated SEO description",
    isPublished: true,
  });

  assert.deepEqual(result, {
    id: "gid://shopify/Article/1",
    isPublished: true,
    publishedAt: "2026-01-02T03:04:05Z",
  });
  assert.deepEqual(submittedVariables, {
    id: "gid://shopify/Article/1",
    article: {
      title: "Updated title",
      body: "<h1>Updated</h1>\n<p>Content</p>\n",
      summary: "<p>Updated summary</p>\n",
      tags: ["seo"],
      isPublished: true,
      metafields: [
        {
          namespace: "global",
          key: "title_tag",
          type: "single_line_text_field",
          value: "Updated SEO title",
        },
        {
          namespace: "global",
          key: "description_tag",
          type: "single_line_text_field",
          value: "Updated SEO description",
        },
      ],
    },
  });
});

test("validates draft and publication state transitions", () => {
  assert.equal(
    canCreateShopifyArticleDraft({
      shopifyArticleGid: null,
      shopifyStatus: "not_created",
    }),
    true,
  );
  assert.equal(
    canCreateShopifyArticleDraft({
      shopifyArticleGid: null,
      shopifyStatus: "creating",
    }),
    false,
  );
  assert.equal(
    canPublishShopifyArticle({
      shopifyArticleGid: "gid://shopify/Article/1",
      shopifyStatus: "draft",
    }),
    true,
  );
  assert.equal(
    canPublishShopifyArticle({
      shopifyArticleGid: null,
      shopifyStatus: "draft",
    }),
    false,
  );
  assert.equal(hasExplicitConfirmation("yes"), true);
  assert.equal(hasExplicitConfirmation("true"), false);
  assert.equal(validateFeaturedImageInput("wide landscape", "alt text"), null);
  assert.notEqual(validateFeaturedImageInput("x".repeat(1201), ""), null);
  assert.notEqual(validateFeaturedImageInput("", "x".repeat(256)), null);
});
