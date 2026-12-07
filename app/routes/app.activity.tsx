import {
  useLoaderData,
  type HeadersFunction,
  type LoaderFunctionArgs,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { authenticate } from "../shopify.server";
import { registerShop } from "../shop-management.server";

function getAuditSummary(details: unknown) {
  if (
    typeof details !== "object" ||
    details === null ||
    Array.isArray(details) ||
    !("completed" in details) ||
    !("failed" in details)
  ) {
    return null;
  }

  const { completed, failed } = details;
  if (
    typeof completed !== "number" ||
    !Number.isSafeInteger(completed) ||
    completed < 0 ||
    typeof failed !== "number" ||
    !Number.isSafeInteger(failed) ||
    failed < 0
  ) {
    return null;
  }

  return { completed, failed };
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const activity = await db.activityLog.findMany({
    where: { shopId: shop.id },
    select: { action: true, actorRole: true, createdAt: true, details: true },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return {
    activity: activity.map((entry) => {
      const auditSummary =
        entry.action === "scheduled.article_audit.run"
          ? getAuditSummary(entry.details)
          : null;
      return {
        action: entry.action,
        actorRole: entry.actorRole,
        createdAt: entry.createdAt.toISOString(),
        auditSummary,
      };
    }),
  };
};

export default function ActivityPage() {
  const { activity } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Activity log">
      <s-section heading="Recent store activity">
        <s-paragraph>
          Showing the latest {activity.length} events for this store. Credential
          values and other secrets are never included.
        </s-paragraph>
        {activity.length ? (
          <s-unordered-list>
            {activity.map((entry, index) => (
              <s-list-item key={`${entry.createdAt}-${entry.action}-${index}`}>
                <s-text>{entry.action}</s-text>
                {" by "}
                <s-text>{entry.actorRole}</s-text>
                {" on "}
                <s-text>{new Date(entry.createdAt).toLocaleString()}</s-text>
                {entry.auditSummary ? (
                  <>
                    {". "}
                    <s-text
                      tone={entry.auditSummary.failed > 0 ? "warning" : "success"}
                    >
                      {entry.auditSummary.completed} completed,{" "}
                      {entry.auditSummary.failed} failed
                    </s-text>
                  </>
                ) : null}
              </s-list-item>
            ))}
          </s-unordered-list>
        ) : (
          <s-paragraph>No activity has been recorded yet.</s-paragraph>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
