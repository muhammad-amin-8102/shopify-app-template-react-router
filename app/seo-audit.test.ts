import assert from "node:assert/strict";
import { test } from "node:test";
import {
  auditGeneratedArticle,
  suggestInternalLinks,
  type AuditArticle,
} from "./seo-audit.ts";

const article: AuditArticle = {
  id: "article-1",
  title: "Guide to blue shoes",
  h1: "Guide to blue shoes",
  metaTitle: "Blue shoes: a practical guide for everyday style",
  metaDescription:
    "Learn how to choose, style, and care for blue shoes with practical advice for everyday outfits and long-lasting comfort.",
  focusKeyphrase: "blue shoes",
  bodyMarkdown:
    "Blue shoes are versatile. " +
    `${"Comfort and fit matter for daily wear. ".repeat(30)}\n\n` +
    "## Choose a style\n\n## Find the right fit\n\n## Care for your shoes\n\n" +
    "[Browse all shoes](/collections/shoes)",
  targetWordCount: 100,
  featuredImageUrl: "https://cdn.example/shoes.jpg",
  featuredImageAlt: "Blue walking shoes on a white background",
  tags: ["Footwear"],
};

test("audits saved article facts without claiming search performance or ranking", () => {
  const result = auditGeneratedArticle(article);
  assert.equal(result.applicable, 9);
  assert.equal(result.passed, 9);
  assert.equal(result.recommendations.length, 0);

  const incomplete = auditGeneratedArticle({
    ...article,
    metaTitle: "Shoes",
    metaDescription: "Short",
    featuredImageAlt: null,
    bodyMarkdown: "Short content without headings or links.",
  });
  assert.ok(incomplete.recommendations.length > 0);
  assert.equal(
    incomplete.findings.find((finding) => finding.key === "meta-title-length")?.passed,
    false,
  );
});

test("suggests internal link candidates only from shared phrases or tags", () => {
  const suggestions = suggestInternalLinks(article, [
    { id: "article-1", title: "Self", focusKeyphrase: "blue shoes", tags: ["Footwear"] },
    { id: "article-2", title: "Shoe care", focusKeyphrase: "shoe care", tags: ["Footwear"] },
    { id: "article-3", title: "Other", focusKeyphrase: "hats", tags: ["Hats"] },
  ]);
  assert.deepEqual(suggestions, [
    {
      id: "article-2",
      title: "Shoe care",
      reason: "Shares a content tag",
    },
  ]);
});
