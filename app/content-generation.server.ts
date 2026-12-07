export type ContentGenerationInput = {
  focusKeyword: string;
  secondaryKeywords: string[];
  targetCountry: string;
  targetLocation: string;
  searchIntent: string;
  targetAudience: string;
  contentCategory: string;
  targetWordCount: number;
  writingLanguage: string;
  writingTone: string;
  competitorUrls: string[];
  referenceUrls: string[];
  internalLinkPreferences: string;
  customInstructions: string;
};

export type GeneratedArticleContent = {
  title: string;
  h1: string;
  excerpt: string;
  metaTitle: string;
  metaDescription: string;
  bodyMarkdown: string;
  tags: string[];
  secondaryKeywords: string[];
  faqs: { question: string; answer: string }[];
  suggestedInternalLinks: string[];
  suggestedExternalReferences: string[];
  imagePlacementRecommendations: string[];
};

export class GeneratedArticleParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeneratedArticleParseError";
  }
}

const ARTICLE_SYSTEM_PROMPT =
  "You are a careful SEO content editor. Create useful, original content that satisfies the stated search intent. Never fabricate search-volume, ranking, CPC, or competitor metrics, citations, URLs, product facts, or quotations. If a fact is not supported by the supplied context, qualify it or omit it. Return only valid JSON with the requested keys.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function stringArray(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .slice(0, 30);
}

function faqArray(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const question = stringValue(entry.question);
    const answer = stringValue(entry.answer);
    return question && answer ? [{ question, answer }] : [];
  }).slice(0, 20);
}

export function buildArticlePrompts(
  input: ContentGenerationInput,
  prompts: { systemPrompt: string | null; blogGenerationPrompt: string | null },
) {
  const systemPrompt = [
    prompts.systemPrompt?.trim(),
    ARTICLE_SYSTEM_PROMPT,
  ].filter(Boolean).join("\n\n");
  const userPrompt = [
    prompts.blogGenerationPrompt?.trim(),
    "Create an article for the following brief. Use the supplied keyword information without stuffing. Metrics and rankings were not supplied, so do not claim any.",
    `Primary keyphrase: ${input.focusKeyword}`,
    `Secondary keywords: ${input.secondaryKeywords.join(", ") || "none supplied"}`,
    `Target country: ${input.targetCountry || "not specified"}`,
    `Target location: ${input.targetLocation || "not specified"}`,
    `Search intent: ${input.searchIntent}`,
    `Target audience: ${input.targetAudience || "not specified"}`,
    `Content category: ${input.contentCategory || "not specified"}`,
    `Target length: approximately ${input.targetWordCount} words`,
    `Language: ${input.writingLanguage}`,
    `Tone: ${input.writingTone}`,
    `Competitor URLs to consider (not verified by this app): ${input.competitorUrls.join(", ") || "none supplied"}`,
    `Reference URLs supplied by the merchant: ${input.referenceUrls.join(", ") || "none supplied"}`,
    `Internal linking preferences: ${input.internalLinkPreferences || "none supplied"}`,
    `Custom instructions: ${input.customInstructions || "none"}`,
    "Return a JSON object with: title, h1, excerpt, metaTitle, metaDescription, bodyMarkdown, tags, secondaryKeywords, faqs (question and answer objects), suggestedInternalLinks, suggestedExternalReferences, imagePlacementRecommendations.",
    "Use Markdown for bodyMarkdown with an introduction, H2/H3 headings, useful lists or tables when appropriate, FAQs, conclusion, and a relevant call to action. Do not invent references; suggested URLs must come only from the supplied reference URLs. Mark link and image ideas as suggestions, not verified facts.",
  ].filter(Boolean).join("\n");

  return { systemPrompt, userPrompt };
}

export function parseGeneratedArticle(content: string): GeneratedArticleContent {
  const normalized = content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(normalized);
  } catch {
    throw new GeneratedArticleParseError("Generated article was not valid JSON.");
  }

  if (!isRecord(parsed)) {
    throw new GeneratedArticleParseError(
      "Generated article response must be a JSON object.",
    );
  }

  const required = {
    title: stringValue(parsed.title),
    h1: stringValue(parsed.h1),
    excerpt: stringValue(parsed.excerpt),
    metaTitle: stringValue(parsed.metaTitle),
    metaDescription: stringValue(parsed.metaDescription),
    bodyMarkdown: stringValue(parsed.bodyMarkdown),
  };
  if (Object.values(required).some((value) => !value)) {
    throw new GeneratedArticleParseError(
      "Generated article is missing required content fields.",
    );
  }

  return {
    ...required,
    tags: stringArray(parsed.tags),
    secondaryKeywords: stringArray(parsed.secondaryKeywords),
    faqs: faqArray(parsed.faqs),
    suggestedInternalLinks: stringArray(parsed.suggestedInternalLinks),
    suggestedExternalReferences: stringArray(parsed.suggestedExternalReferences),
    imagePlacementRecommendations: stringArray(
      parsed.imagePlacementRecommendations,
    ),
  };
}
