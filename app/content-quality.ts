export type ArticleQualityInput = {
  title: string;
  metaTitle: string;
  metaDescription: string;
  focusKeyphrase: string;
  bodyMarkdown: string;
  targetWordCount: number;
};

export type ArticleQualityCheck = {
  label: string;
  passed: boolean;
  detail: string;
};

export function countArticleWords(bodyMarkdown: string) {
  return bodyMarkdown.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}

export function analyzeArticleQuality(
  article: ArticleQualityInput,
): ArticleQualityCheck[] {
  const wordCount = countArticleWords(article.bodyMarkdown);
  const phrase = article.focusKeyphrase.trim().toLocaleLowerCase();
  const titleHasPhrase = Boolean(
    phrase && article.title.toLocaleLowerCase().includes(phrase),
  );
  const bodyHasPhrase = Boolean(
    phrase && article.bodyMarkdown.toLocaleLowerCase().includes(phrase),
  );
  const hasSubheadings = /^#{2,3}\s+\S+/m.test(article.bodyMarkdown);

  return [
    {
      label: "Focus keyphrase",
      passed: titleHasPhrase && bodyHasPhrase,
      detail: titleHasPhrase && bodyHasPhrase
        ? "Found in the title and article body."
        : titleHasPhrase
          ? "Found in the title, but not the article body."
          : bodyHasPhrase
            ? "Found in the body, but not the title."
            : "Not found in the title or article body.",
    },
    {
      label: "Content length",
      passed: wordCount >= article.targetWordCount,
      detail: `${wordCount} words; target is ${article.targetWordCount}.`,
    },
    {
      label: "Meta title",
      passed: article.metaTitle.trim().length > 0,
      detail: `${article.metaTitle.trim().length} characters.`,
    },
    {
      label: "Meta description",
      passed: article.metaDescription.trim().length > 0,
      detail: `${article.metaDescription.trim().length} characters.`,
    },
    {
      label: "Structured subheadings",
      passed: hasSubheadings,
      detail: hasSubheadings
        ? "Markdown H2 or H3 headings are present."
        : "Add Markdown H2 or H3 headings to organize the article.",
    },
  ];
}
