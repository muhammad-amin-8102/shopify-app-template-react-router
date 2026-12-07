import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);

  // eslint-disable-next-line no-undef
  return { apiKey: process.env.SHOPIFY_API_KEY || "" };
};

export default function App() {
  const { apiKey } = useLoaderData<typeof loader>();

  return (
    <AppProvider apiKey={apiKey}>
      <s-app-nav>
        <s-link href="/app">Overview</s-link>
        <s-link href="/app/content">Content manager</s-link>
        <s-link href="/app/content-studio">AI content studio</s-link>
        <s-link href="/app/keywords">Keyword intelligence</s-link>
        <s-link href="/app/competitors">Competitors</s-link>
        <s-link href="/app/audit">Content audits</s-link>
        <s-link href="/app/search-console">Search Console</s-link>
        <s-link href="/app/usage">Usage report</s-link>
        <s-link href="/app/settings">Settings</s-link>
        <s-link href="/app/activity">Activity log</s-link>
      </s-app-nav>
      <Outlet />
    </AppProvider>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
