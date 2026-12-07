import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildArticlesCsv,
  parseContentManagerFilters,
} from "./content-manager.ts";

test("parses supported article filters and pagination", () => {
  assert.deepEqual(
    parseContentManagerFilters(
      new URLSearchParams(
        "q=summer+sale&status=edited&shopifyStatus=published&page=3",
      ),
    ),
    {
      search: "summer sale",
      articleStatus: "edited",
      shopifyStatus: "published",
      page: 3,
      errors: [],
    },
  );
});

test("rejects unsupported filters and invalid page values explicitly", () => {
  const filters = parseContentManagerFilters(
    new URLSearchParams("status=removed&shopifyStatus=failed&page=-2"),
  );

  assert.equal(filters.articleStatus, "all");
  assert.equal(filters.shopifyStatus, "all");
  assert.equal(filters.page, 1);
  assert.equal(filters.errors.length, 3);
});

test("does not silently truncate oversized search input", () => {
  const filters = parseContentManagerFilters(
    new URLSearchParams(`q=${"a".repeat(201)}`),
  );

  assert.equal(filters.search, "");
  assert.deepEqual(filters.errors, ["Search must be 200 characters or fewer."]);
});

test("exports correctly escaped CSV and neutralizes spreadsheet formulas", () => {
  const csv = buildArticlesCsv([
    {
      title: '=IMPORTXML("https://example.com","//secret")',
      focusKeyphrase: "guide, tips",
      status: "edited",
      shopifyStatus: "draft",
      excerpt: 'A "quoted" excerpt',
      metaTitle: "Meta title",
      metaDescription: "Meta description",
      bodyMarkdown: "# Guide\n\nText",
      tags: ["seo", "shopify"],
      wordCount: 2,
      createdAt: new Date("2026-01-02T03:04:05.000Z"),
      shopifyPublishedAt: null,
    },
  ]);

  assert.match(csv, /"'=IMPORTXML/);
  assert.match(csv, /"guide, tips"/);
  assert.match(csv, /"A ""quoted"" excerpt"/);
  assert.match(csv, /2026-01-02T03:04:05\.000Z/);
});
