import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";
import { processScheduledAuditBatch } from "./audit-worker.ts";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error(
    "Set TEST_DATABASE_URL to a disposable, non-production database before running integration tests.",
  );
}

process.env.DATABASE_URL = testDatabaseUrl;

const prisma = new PrismaClient();
const pool = new Pool({ connectionString: testDatabaseUrl, max: 2 });

after(async () => {
  await Promise.all([prisma.$disconnect(), pool.end()]);
});

test("scheduled audits persist per-shop results and activity", async () => {
  const shopIds: string[] = [];

  try {
    const suffix = randomUUID();
    const shopA = await prisma.shop.create({
      data: { domain: `audit-a-${suffix}.myshopify.com` },
    });
    shopIds.push(shopA.id);
    const shopB = await prisma.shop.create({
      data: { domain: `audit-b-${suffix}.myshopify.com` },
    });
    shopIds.push(shopB.id);

    const articleData = {
      title: "Search planning guide",
      h1: "Search planning guide",
      excerpt: "",
      metaTitle: "Search planning guide for small teams",
      metaDescription:
        "A practical search planning guide for small teams preparing useful content and improving their internal linking.",
      focusKeyphrase: "search planning",
      bodyMarkdown:
        "Search planning helps teams.\n\n## Research\n\nUseful steps.\n\n## Draft\n\nClear ideas.\n\n## Review\n\n[Related guide](/pages/guide)",
      model: "test",
      targetWordCount: 20,
    };
    const [articleA, articleB] = await Promise.all([
      prisma.generatedArticle.create({
        data: { ...articleData, shopId: shopA.id },
      }),
      prisma.generatedArticle.create({
        data: { ...articleData, shopId: shopB.id },
      }),
    ]);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await processScheduledAuditBatch(pool);
      const completed = await prisma.articleAuditJob.count({
        where: {
          articleId: { in: [articleA.id, articleB.id] },
          status: "completed",
        },
      });
      if (completed === 2) break;
    }

    const [jobsA, jobsB, activityA, activityB] = await Promise.all([
      prisma.articleAuditJob.findMany({ where: { shopId: shopA.id } }),
      prisma.articleAuditJob.findMany({ where: { shopId: shopB.id } }),
      prisma.activityLog.findMany({
        where: { shopId: shopA.id, action: "scheduled.article_audit.run" },
      }),
      prisma.activityLog.findMany({
        where: { shopId: shopB.id, action: "scheduled.article_audit.run" },
      }),
    ]);

    assert.equal(jobsA.length, 1);
    assert.equal(jobsA[0].articleId, articleA.id);
    assert.equal(jobsA[0].status, "completed");
    assert.ok(jobsA[0].result);
    assert.equal(jobsB.length, 1);
    assert.equal(jobsB[0].articleId, articleB.id);
    assert.equal(jobsB[0].status, "completed");
    assert.ok(jobsB[0].result);
    assert.equal(activityA.length, 1);
    assert.deepEqual(activityA[0].details, { completed: 1, failed: 0 });
    assert.equal(activityB.length, 1);
    assert.deepEqual(activityB[0].details, { completed: 1, failed: 0 });

    await prisma.shop.delete({ where: { id: shopA.id } });
    shopIds.splice(shopIds.indexOf(shopA.id), 1);
    assert.equal(
      await prisma.articleAuditJob.count({ where: { shopId: shopA.id } }),
      0,
    );
    assert.equal(
      await prisma.articleAuditJob.count({ where: { shopId: shopB.id } }),
      1,
    );
  } finally {
    if (shopIds.length) {
      await prisma.shop.deleteMany({ where: { id: { in: shopIds } } });
    }
  }
});
