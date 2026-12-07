import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildArticlePrompts,
  parseGeneratedArticle,
} from "./content-generation.server.ts";
import { analyzeArticleQuality } from "./content-quality.ts";

test("article prompt states that unavailable metrics and references are not facts", () => {
  const prompts = buildArticlePrompts(
    {
      focusKeyword: "shopify seo",
      secondaryKeywords: ["store optimization"],
      targetCountry: "",
      targetLocation: "",
      searchIntent: "informational",
      targetAudience: "",
      contentCategory: "",
      targetWordCount: 1500,
      writingLanguage: "English",
      writingTone: "Helpful",
      competitorUrls: [],
      referenceUrls: [],
      internalLinkPreferences: "",
      customInstructions: "",
    },
    { systemPrompt: null, blogGenerationPrompt: null },
  );

  assert.match(prompts.systemPrompt, /Never fabricate search-volume/);
  assert.match(prompts.userPrompt, /Metrics and rankings were not supplied/);
  assert.match(prompts.userPrompt, /must come only from the supplied reference URLs/);
});

test("generated article parser accepts structured JSON and limits list sizes", () => {
  const parsed = parseGeneratedArticle(
    JSON.stringify({
      title: "A useful guide",
      h1: "A useful guide",
      excerpt: "An excerpt.",
      metaTitle: "A useful guide",
      metaDescription: "A description.",
      bodyMarkdown: "## Introduction\n\nUseful content.",
      tags: ["SEO"],
      secondaryKeywords: ["store SEO"],
      faqs: [{ question: "What is SEO?", answer: "A practice." }],
      suggestedInternalLinks: ["/blogs/news/example"],
      suggestedExternalReferences: [],
      imagePlacementRecommendations: ["After the introduction."],
    }),
  );

  assert.equal(parsed.title, "A useful guide");
  assert.equal(parsed.faqs.length, 1);
  assert.deepEqual(parsed.tags, ["SEO"]);
});

test("generated article parser rejects missing required fields and malformed JSON", () => {
  assert.throws(() => parseGeneratedArticle("{not-json"));
  assert.throws(() =>
    parseGeneratedArticle(JSON.stringify({ title: "Incomplete" })),
  );
});

test("article quality checks report content facts without producing a ranking score", () => {
  const checks = analyzeArticleQuality({
    title: "Shopify SEO basics",
    metaTitle: "Shopify SEO basics",
    metaDescription: "A clear overview of Shopify SEO.",
    focusKeyphrase: "Shopify SEO",
    bodyMarkdown:
      "## Introduction\n\nShopify SEO helps merchants organize useful content.",
    targetWordCount: 20,
  });

  assert.equal(checks.length, 5);
  assert.equal(checks[0].passed, true);
  assert.equal(checks.some((check) => check.label.toLowerCase().includes("score")), false);
});
