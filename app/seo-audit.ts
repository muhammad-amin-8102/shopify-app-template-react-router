export type AuditArticle = {
  id: string;
  title: string;
  h1: string;
  metaTitle: string;
  metaDescription: string;
  focusKeyphrase: string;
  bodyMarkdown: string;
  targetWordCount: number;
  featuredImageUrl: string | null;
  featuredImageAlt: string | null;
  tags: string[];
};

export type AuditFinding = {
  key: string;
  label: string;
  passed: boolean | null;
  recommendation: string;
};

function plainText(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_>#~-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasKeyphrase(text: string, keyphrase: string) {
  return Boolean(
    keyphrase &&
      text.toLocaleLowerCase("en-US").includes(keyphrase.toLocaleLowerCase("en-US")),
  );
}

function wordCount(text: string) {
  return text.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}

export function auditGeneratedArticle(article: AuditArticle) {
  const bodyText = plainText(article.bodyMarkdown);
  const intro = bodyText.slice(0, 500);
  const headings =
    article.bodyMarkdown.match(/^#{2,6}\s+\S.+$/gm)?.length ?? 0;
  const internalLink = [...article.bodyMarkdown.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)]
    .some(([, url]) => Boolean(url && (url.startsWith("/") && !url.startsWith("//"))));
  const length = wordCount(bodyText);
  const minimumWords = Math.ceil(article.targetWordCount * 0.8);
  const findings: AuditFinding[] = [
    {
      key: "title-keyphrase",
      label: "Focus keyphrase appears in the title",
      passed: hasKeyphrase(article.title, article.focusKeyphrase),
      recommendation: "Use the focus keyphrase naturally in the article title.",
    },
    {
      key: "h1-keyphrase",
      label: "Focus keyphrase appears in the H1",
      passed: hasKeyphrase(article.h1, article.focusKeyphrase),
      recommendation: "Include the focus keyphrase in the main heading.",
    },
    {
      key: "meta-title-length",
      label: "Meta title is 30–60 characters",
      passed: article.metaTitle.trim().length >= 30 && article.metaTitle.trim().length <= 60,
      recommendation: "Write a concise meta title between 30 and 60 characters.",
    },
    {
      key: "meta-description-length",
      label: "Meta description is 120–160 characters",
      passed:
        article.metaDescription.trim().length >= 120 &&
        article.metaDescription.trim().length <= 160,
      recommendation: "Write a specific meta description between 120 and 160 characters.",
    },
    {
      key: "intro-keyphrase",
      label: "Focus keyphrase appears near the start",
      passed: hasKeyphrase(intro, article.focusKeyphrase),
      recommendation: "Mention the focus keyphrase naturally in the opening paragraph.",
    },
    {
      key: "content-length",
      label: `Content has at least ${minimumWords} words`,
      passed: length >= minimumWords,
      recommendation: `Review the article against its ${article.targetWordCount}-word target.`,
    },
    {
      key: "heading-structure",
      label: "Content has at least three subheadings",
      passed: headings >= 3,
      recommendation: "Organize the article with at least three descriptive subheadings.",
    },
    {
      key: "internal-link",
      label: "Content includes an internal link",
      passed: internalLink,
      recommendation: "Add a relevant internal link using a relative store path.",
    },
    {
      key: "image-alt",
      label: "Featured image has descriptive alt text",
      passed: article.featuredImageUrl
        ? Boolean(article.featuredImageAlt?.trim())
        : null,
      recommendation: "Add concise alt text describing the featured image.",
    },
  ];
  const applicable = findings.filter((finding) => finding.passed !== null);
  const passed = applicable.filter((finding) => finding.passed).length;
  const recommendations = findings.filter((finding) => finding.passed === false);
  return {
    findings,
    passed,
    applicable: applicable.length,
    wordCount: length,
    recommendations,
  };
}

export function suggestInternalLinks(
  article: Pick<AuditArticle, "id" | "focusKeyphrase" | "tags">,
  candidates: Array<Pick<AuditArticle, "id" | "title" | "focusKeyphrase" | "tags">>,
) {
  const tags = new Set(
    article.tags
      .map((tag) => tag.trim().toLocaleLowerCase("en-US"))
      .filter(Boolean),
  );
  const keyphrase = article.focusKeyphrase.trim().toLocaleLowerCase("en-US");
  const suggestions: Array<{ id: string; title: string; reason: string }> = [];
  for (const candidate of candidates) {
    if (candidate.id === article.id) continue;
    const sharedTag = candidate.tags.some((tag) =>
      tags.has(tag.trim().toLocaleLowerCase("en-US")),
    );
    const sharedPhrase =
      keyphrase.length > 0 &&
      candidate.focusKeyphrase.trim().toLocaleLowerCase("en-US") === keyphrase;
    if (sharedPhrase || sharedTag) {
      suggestions.push({
        id: candidate.id,
        title: candidate.title,
        reason: sharedPhrase
          ? "Shares the same focus keyphrase"
          : "Shares a content tag",
      });
    }
    if (suggestions.length === 3) break;
  }
  return suggestions;
}
