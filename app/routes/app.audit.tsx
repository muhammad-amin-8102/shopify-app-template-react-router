import { Form, useLoaderData, type HeadersFunction, type LoaderFunctionArgs } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { auditGeneratedArticle, suggestInternalLinks } from "../seo-audit";
import { authenticate } from "../shopify.server";
import { registerShop } from "../shop-management.server";

const AUDIT_LIMIT = 100;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const url = new URL(request.url);
  const search = (url.searchParams.get("q") || "").trim();
  if (search.length > 255) {
    return new Response("Search text must be 255 characters or fewer.", {
      status: 400,
    });
  }
  const where = {
    shopId: shop.id,
    ...(search
      ? {
          OR: [
            { title: { contains: search, mode: "insensitive" as const } },
            { focusKeyphrase: { contains: search, mode: "insensitive" as const } },
          ],
        }
      : {}),
  };
  const [totalCount, articles] = await Promise.all([
    db.generatedArticle.count({ where }),
    db.generatedArticle.findMany({
      where,
      select: {
        id: true,
        title: true,
        h1: true,
        metaTitle: true,
        metaDescription: true,
        focusKeyphrase: true,
        bodyMarkdown: true,
        targetWordCount: true,
        featuredImageUrl: true,
        featuredImageAlt: true,
        tags: true,
      },
      orderBy: { updatedAt: "desc" },
      take: AUDIT_LIMIT,
    }),
  ]);
  const articleCandidates = articles.map((article) => ({
    id: article.id,
    title: article.title,
    focusKeyphrase: article.focusKeyphrase,
    tags: article.tags,
  }));
  return {
    search,
    totalCount,
    articles: articles.map((article) => ({
      id: article.id,
      title: article.title,
      audit: auditGeneratedArticle(article),
      internalLinks: suggestInternalLinks(article, articleCandidates),
    })),
  };
};

export default function ContentAuditPage() {
  const { search, totalCount, articles } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Content audits">
      <s-section heading="On-page checks">
        <s-paragraph>
          These deterministic checks inspect saved article content only. The
          pass count is a checklist result, not a search ranking or traffic
          prediction. Internal-link ideas are candidates for review and are not
          inserted automatically.
        </s-paragraph>
        <Form method="get">
          <s-text-field label="Search articles" name="q" value={search} maxLength={255}></s-text-field>
          <s-button type="submit" variant="secondary">Search</s-button>
        </Form>
        <s-paragraph>
          Showing {articles.length} of {totalCount} matching saved article{totalCount === 1 ? "" : "s"}.
        </s-paragraph>
        {totalCount > AUDIT_LIMIT ? (
          <s-banner tone="warning">
            Narrow the search to review all matching articles; each result list is limited to {AUDIT_LIMIT}.
          </s-banner>
        ) : null}
      </s-section>
      {articles.length ? (
        articles.map((article) => (
          <s-section key={article.id} heading={article.title}>
            <s-badge tone={article.audit.recommendations.length ? "warning" : "success"}>
              {article.audit.passed}/{article.audit.applicable} checks passed
            </s-badge>
            <s-paragraph>
              {article.audit.wordCount.toLocaleString()} words from saved Markdown.
            </s-paragraph>
            {article.audit.recommendations.length ? (
              <>
                <s-heading>Recommended improvements</s-heading>
                <s-unordered-list>
                  {article.audit.recommendations.map((finding) => (
                    <s-list-item key={finding.key}>
                      {finding.recommendation}
                    </s-list-item>
                  ))}
                </s-unordered-list>
              </>
            ) : (
              <s-paragraph>All applicable on-page checks passed.</s-paragraph>
            )}
            {article.internalLinks.length ? (
              <>
                <s-heading>Possible internal links</s-heading>
                <s-unordered-list>
                  {article.internalLinks.map((candidate) => (
                    <s-list-item key={candidate.id}>
                      <s-link
                        href={`/app/content-studio?article=${encodeURIComponent(candidate.id)}`}
                      >
                        {candidate.title}
                      </s-link>{" "}
                      — {candidate.reason}
                    </s-list-item>
                  ))}
                </s-unordered-list>
              </>
            ) : null}
          </s-section>
        ))
      ) : (
        <s-section>
          <s-paragraph>
            No saved articles match this search. Create or import content before auditing it.
          </s-paragraph>
        </s-section>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
