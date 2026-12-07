import db from "./db.server";

const SHOP_DOMAIN_PATTERN =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export async function registerShop(domain: string) {
  if (domain.length > 255 || !SHOP_DOMAIN_PATTERN.test(domain)) {
    throw new Error("Shopify returned an invalid shop domain.");
  }

  return db.shop.upsert({
    where: { domain: domain.toLowerCase() },
    create: {
      domain: domain.toLowerCase(),
      settings: { create: {} },
      activityLogs: {
        create: {
          action: "store.registered",
          details: { source: "shopify_admin" },
        },
      },
    },
    update: { uninstalledAt: null },
    include: { settings: true },
  });
}
