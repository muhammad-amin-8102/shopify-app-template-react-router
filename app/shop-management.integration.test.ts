import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { PrismaClient } from "@prisma/client";
import { encryptCredential } from "./credentials-encryption.server.ts";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error(
    "Set TEST_DATABASE_URL to a disposable, non-production database before running integration tests.",
  );
}

process.env.DATABASE_URL = testDatabaseUrl;

const prisma = new PrismaClient();

after(async () => {
  await prisma.$disconnect();
});

test("shop settings, credentials, and activity remain isolated by shop", async () => {
  const shopIds: string[] = [];

  try {
    const suffix = randomUUID();
    const shopA = await prisma.shop.create({
      data: {
        domain: `m2-a-${suffix}.myshopify.com`,
        settings: { create: { brandName: "Store A" } },
        activityLogs: { create: { action: "test.created" } },
      },
    });
    shopIds.push(shopA.id);

    const shopB = await prisma.shop.create({
      data: {
        domain: `m2-b-${suffix}.myshopify.com`,
        settings: { create: { brandName: "Store B" } },
        activityLogs: { create: { action: "test.created" } },
      },
    });
    shopIds.push(shopB.id);

    const secret = `test-credential-${suffix}`;
    const encrypted = encryptCredential(secret);
    await prisma.shopCredential.create({
      data: { shopId: shopA.id, provider: "serp", ...encrypted },
    });
    await prisma.shopCredential.create({
      data: {
        shopId: shopB.id,
        provider: "serp",
        ...encryptCredential(`other-${suffix}`),
      },
    });

    const [settingsA, settingsB, credentialsA, credentialsB, activityA, activityB] =
      await Promise.all([
        prisma.shopSettings.findUnique({ where: { shopId: shopA.id } }),
        prisma.shopSettings.findUnique({ where: { shopId: shopB.id } }),
        prisma.shopCredential.findMany({ where: { shopId: shopA.id } }),
        prisma.shopCredential.findMany({ where: { shopId: shopB.id } }),
        prisma.activityLog.findMany({ where: { shopId: shopA.id } }),
        prisma.activityLog.findMany({ where: { shopId: shopB.id } }),
      ]);

    assert.equal(settingsA?.brandName, "Store A");
    assert.equal(settingsB?.brandName, "Store B");
    assert.equal(credentialsA.length, 1);
    assert.equal(credentialsB.length, 1);
    assert.equal(credentialsA[0].encryptedSecret, encrypted.encryptedSecret);
    assert.notEqual(credentialsA[0].encryptedSecret, secret);
    assert.equal(activityA.length, 1);
    assert.equal(activityB.length, 1);

    await prisma.shop.delete({ where: { id: shopA.id } });
    shopIds.splice(shopIds.indexOf(shopA.id), 1);

    assert.equal(
      await prisma.shopCredential.count({ where: { shopId: shopA.id } }),
      0,
    );
    assert.equal(
      await prisma.shopCredential.count({ where: { shopId: shopB.id } }),
      1,
    );
  } finally {
    if (shopIds.length > 0) {
      await prisma.shop.deleteMany({ where: { id: { in: shopIds } } });
    }
  }
});

test("content-manager article filters remain scoped to the authenticated shop", async () => {
  const shopIds: string[] = [];

  try {
    const suffix = randomUUID();
    const shopA = await prisma.shop.create({
      data: { domain: `content-a-${suffix}.myshopify.com` },
    });
    shopIds.push(shopA.id);
    const shopB = await prisma.shop.create({
      data: { domain: `content-b-${suffix}.myshopify.com` },
    });
    shopIds.push(shopB.id);

    const articleData = {
      title: "Spring planning guide",
      h1: "A spring planning guide",
      excerpt: "",
      metaTitle: "Spring planning guide",
      metaDescription: "",
      focusKeyphrase: "spring planning",
      bodyMarkdown: "Useful planning advice.",
      model: "test",
    };
    const articleA = await prisma.generatedArticle.create({
      data: {
        ...articleData,
        shopId: shopA.id,
        status: "edited",
        shopifyStatus: "published",
      },
    });
    await prisma.generatedArticle.create({
      data: {
        ...articleData,
        shopId: shopB.id,
        status: "edited",
        shopifyStatus: "published",
      },
    });

    const articles = await prisma.generatedArticle.findMany({
      where: {
        shopId: shopA.id,
        status: "edited",
        shopifyStatus: "published",
        OR: [
          { title: { contains: "spring", mode: "insensitive" } },
          {
            focusKeyphrase: {
              contains: "spring",
              mode: "insensitive",
            },
          },
        ],
      },
    });

    assert.deepEqual(
      articles.map((article) => article.id),
      [articleA.id],
    );
  } finally {
    if (shopIds.length > 0) {
      await prisma.shop.deleteMany({ where: { id: { in: shopIds } } });
    }
  }
});
