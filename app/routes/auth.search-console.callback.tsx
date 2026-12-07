import { redirect, type LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import {
  exchangeGoogleAuthorizationCode,
  getGoogleOAuthConfig,
  hashOAuthState,
  SearchConsoleApiError,
  storeSearchConsoleTokens,
} from "../search-console.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  const config = getGoogleOAuthConfig();
  const configuredCallback = new URL(config.redirectUri);
  if (
    url.origin !== configuredCallback.origin ||
    url.pathname !== configuredCallback.pathname
  ) {
    return new Response("Search Console callback URL does not match server configuration.", {
      status: 400,
    });
  }
  const state = url.searchParams.get("state");
  if (!state || state.length > 256) {
    return new Response("Invalid or expired Search Console authorization state.", {
      status: 400,
    });
  }
  const storedState = await db.searchConsoleOAuthState.findUnique({
    where: { stateHash: hashOAuthState(state) },
    include: { shop: { select: { domain: true } } },
  });
  if (!storedState || storedState.expiresAt <= new Date()) {
    return new Response("Invalid or expired Search Console authorization state.", {
      status: 400,
    });
  }
  await db.searchConsoleOAuthState.delete({ where: { id: storedState.id } });

  const destination = new URL("/app/search-console", configuredCallback.origin);
  destination.searchParams.set("shop", storedState.shop.domain);
  destination.searchParams.set("host", storedState.host);
  const providerError = url.searchParams.get("error");
  if (providerError) {
    destination.searchParams.set("notice", "access-denied");
    return redirect(destination.toString());
  }
  const code = url.searchParams.get("code");
  if (!code || code.length > 4096) {
    destination.searchParams.set("notice", "oauth-failed");
    return redirect(destination.toString());
  }

  try {
    const tokens = await exchangeGoogleAuthorizationCode(code);
    await storeSearchConsoleTokens(storedState.shopId, tokens);
    await db.activityLog.create({
      data: {
        shopId: storedState.shopId,
        action: "search_console.account_connected",
      },
    });
    destination.searchParams.set("notice", "connected");
  } catch (error) {
    if (!(error instanceof SearchConsoleApiError)) throw error;
    destination.searchParams.set("notice", "oauth-failed");
  }
  return redirect(destination.toString());
};
