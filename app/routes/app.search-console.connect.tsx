import { redirect, type LoaderFunctionArgs } from "react-router";
import {
  createGoogleAuthorizationUrl,
  createOAuthState,
  getGoogleOAuthConfig,
  hashOAuthState,
  SearchConsoleApiError,
} from "../search-console.server";
import db from "../db.server";
import { authenticate } from "../shopify.server";
import { registerShop } from "../shop-management.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  let config;
  try {
    config = getGoogleOAuthConfig();
  } catch (error) {
    if (error instanceof SearchConsoleApiError) {
      return new Response(error.message, { status: 503 });
    }
    throw error;
  }
  const host = new URL(request.url).searchParams.get("host") || "";
  if (!/^[A-Za-z0-9+/_=-]{1,512}$/.test(host)) {
    return new Response("Missing or invalid Shopify app host information.", {
      status: 400,
    });
  }
  const state = createOAuthState();
  await db.$transaction([
    db.searchConsoleOAuthState.deleteMany({
      where: { shopId: shop.id, expiresAt: { lte: new Date() } },
    }),
    db.searchConsoleOAuthState.create({
      data: {
        shopId: shop.id,
        stateHash: hashOAuthState(state),
        host,
        expiresAt: new Date(Date.now() + 10 * 60_000),
      },
    }),
  ]);
  return redirect(createGoogleAuthorizationUrl(config, state));
};
