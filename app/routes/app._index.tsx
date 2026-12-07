import {
  useLoaderData,
  type HeadersFunction,
  type LoaderFunctionArgs,
} from "react-router";
import db from "../db.server";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { registerShop } from "../shop-management.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const [credentialCount, recentActivity] = await Promise.all([
    db.shopCredential.count({ where: { shopId: shop.id } }),
    db.activityLog.findMany({
      where: { shopId: shop.id },
      select: { action: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
  ]);

  return {
    shop: shop.domain,
    settingsUpdatedAt: shop.settings?.updatedAt.toISOString() ?? null,
    credentialCount,
    recentActivity: recentActivity.map((entry) => ({
      ...entry,
      createdAt: entry.createdAt.toISOString(),
    })),
  };
};

export default function Index() {
  const { shop, settingsUpdatedAt, credentialCount, recentActivity } =
    useLoaderData<typeof loader>();

  return (
    <s-page heading="SEO overview">
      <s-section heading="Store connected">
        <s-paragraph>
          Shopify authentication is active for <s-text>{shop}</s-text>. Store
          settings and credentials are isolated to this shop.
        </s-paragraph>
        <s-paragraph>
          SEO metrics will appear when real data sources are connected. No
          sample or estimated metrics are shown.
        </s-paragraph>
      </s-section>

      <s-section heading="Store management">
        <s-paragraph>
          Settings last saved:{" "}
          <s-text>
            {settingsUpdatedAt
              ? new Date(settingsUpdatedAt).toLocaleString()
              : "Not saved yet"}
          </s-text>
          . Configured third-party credentials:{" "}
          <s-text>{credentialCount}</s-text>.
        </s-paragraph>
        <s-link href="/app/settings">Manage store settings</s-link>
      </s-section>

      <s-section heading="Recent activity">
        {recentActivity.length ? (
          <s-unordered-list>
            {recentActivity.map((entry, index) => (
              <s-list-item key={`${entry.createdAt}-${entry.action}-${index}`}>
                <s-text>{entry.action}</s-text>
                {" on "}
                <s-text>{new Date(entry.createdAt).toLocaleString()}</s-text>
              </s-list-item>
            ))}
          </s-unordered-list>
        ) : (
          <s-paragraph>No activity has been recorded.</s-paragraph>
        )}
        <s-link href="/app/activity">View all activity</s-link>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
