import { randomUUID } from "node:crypto";
import { parseTriggerDelivery } from "@neon/functions/triggers";
import type { Pool } from "pg";
import { auditGeneratedArticle, type AuditArticle } from "./seo-audit.ts";

const ENQUEUE_LIMIT = 250;
const PROCESS_LIMIT = 250;
const MAX_ATTEMPTS = 3;
const LEASE_MINUTES = 15;

type ArticleVersion = {
  id: string;
  shopId: string;
  updatedAt: Date;
};

type ClaimedJob = {
  id: string;
  shopId: string;
  articleId: string;
  attempts: number;
};

type AuditWorkItem = AuditArticle & {
  jobId: string;
  shopId: string;
  attempts: number;
};

export type AuditBatchSummary = {
  enqueued: number;
  completed: number;
  failed: number;
  superseded: number;
  queued: number;
};

export async function processScheduledAuditBatch(
  pool: Pool,
): Promise<AuditBatchSummary> {
  await pool.query(
    `UPDATE "ArticleAuditJob"
     SET "status" = CASE
           WHEN "attempts" >= $1 THEN 'failed'
           ELSE 'queued'
         END,
         "runAt" = NOW(),
         "lockedAt" = NULL,
         "error" = 'Previous worker lease expired',
         "updatedAt" = NOW()
     WHERE "status" = 'running'
       AND "lockedAt" < NOW() - ($2 * INTERVAL '1 minute')`,
    [MAX_ATTEMPTS, LEASE_MINUTES],
  );

  const articleVersions = await pool.query<ArticleVersion>(
    `SELECT article."id", article."shopId", article."updatedAt"
     FROM "GeneratedArticle" AS article
     WHERE NOT EXISTS (
       SELECT 1
       FROM "ArticleAuditJob" AS job
       WHERE job."articleId" = article."id"
         AND job."articleUpdatedAt" = article."updatedAt"
     )
     ORDER BY article."updatedAt", article."id"
     LIMIT $1`,
    [ENQUEUE_LIMIT],
  );

  let enqueued = 0;
  if (articleVersions.rows.length) {
    const insertResult = await pool.query(
      `INSERT INTO "ArticleAuditJob" (
         "id", "shopId", "articleId", "articleUpdatedAt", "status",
         "attempts", "runAt", "createdAt", "updatedAt"
       )
       SELECT supplied."id", supplied."shopId", supplied."articleId",
              supplied."articleUpdatedAt", 'queued', 0, NOW(), NOW(), NOW()
       FROM UNNEST(
         $1::text[], $2::text[], $3::text[], $4::timestamp[]
       ) AS supplied("id", "shopId", "articleId", "articleUpdatedAt")
       ON CONFLICT ("articleId", "articleUpdatedAt") DO NOTHING`,
      [
        articleVersions.rows.map(() => randomUUID()),
        articleVersions.rows.map((article) => article.shopId),
        articleVersions.rows.map((article) => article.id),
        articleVersions.rows.map((article) => article.updatedAt),
      ],
    );
    enqueued = insertResult.rowCount ?? 0;
  }

  const claimResult = await pool.query<ClaimedJob>(
    `WITH next_jobs AS (
       SELECT "id"
       FROM "ArticleAuditJob"
       WHERE "status" = 'queued'
         AND "runAt" <= NOW()
       ORDER BY "runAt", "createdAt"
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE "ArticleAuditJob" AS job
     SET "status" = 'running',
         "attempts" = job."attempts" + 1,
         "lockedAt" = NOW(),
         "error" = NULL,
         "updatedAt" = NOW()
     FROM next_jobs
     WHERE job."id" = next_jobs."id"
     RETURNING job."id", job."shopId", job."articleId", job."attempts"`,
    [PROCESS_LIMIT],
  );
  const claimedJobs = claimResult.rows;
  let completed = 0;
  let failed = 0;
  let superseded = 0;
  const activityByShop = new Map<
    string,
    { completed: number; failed: number }
  >();

  const addActivity = (
    shopId: string,
    outcome: "completed" | "failed",
  ) => {
    const counts = activityByShop.get(shopId) ?? { completed: 0, failed: 0 };
    counts[outcome] += 1;
    activityByShop.set(shopId, counts);
  };

  if (claimedJobs.length) {
    const workResult = await pool.query<AuditWorkItem>(
      `SELECT job."id" AS "jobId",
              job."shopId",
              job."attempts",
              article."id",
              article."title",
              article."h1",
              article."metaTitle",
              article."metaDescription",
              article."focusKeyphrase",
              article."bodyMarkdown",
              article."targetWordCount",
              article."featuredImageUrl",
              article."featuredImageAlt",
              article."tags"
       FROM "ArticleAuditJob" AS job
       JOIN "GeneratedArticle" AS article
         ON article."id" = job."articleId"
        AND article."shopId" = job."shopId"
        AND article."updatedAt" = job."articleUpdatedAt"
       WHERE job."id" = ANY($1::text[])
         AND job."status" = 'running'`,
      [claimedJobs.map((job) => job.id)],
    );
    const workByJobId = new Map(
      workResult.rows.map((work) => [work.jobId, work]),
    );

    for (const job of claimedJobs) {
      const work = workByJobId.get(job.id);
      if (!work) {
        await pool.query(
          `UPDATE "ArticleAuditJob"
           SET "status" = 'superseded',
               "completedAt" = NOW(),
               "lockedAt" = NULL,
               "updatedAt" = NOW()
           WHERE "id" = $1 AND "status" = 'running'`,
          [job.id],
        );
        superseded += 1;
        continue;
      }

      try {
        const result = auditGeneratedArticle({
          id: work.id,
          title: work.title,
          h1: work.h1,
          metaTitle: work.metaTitle,
          metaDescription: work.metaDescription,
          focusKeyphrase: work.focusKeyphrase,
          bodyMarkdown: work.bodyMarkdown,
          targetWordCount: work.targetWordCount,
          featuredImageUrl: work.featuredImageUrl,
          featuredImageAlt: work.featuredImageAlt,
          tags: work.tags,
        });
        const updateResult = await pool.query(
          `UPDATE "ArticleAuditJob"
           SET "status" = 'completed',
               "result" = $2::jsonb,
               "completedAt" = NOW(),
               "lockedAt" = NULL,
               "error" = NULL,
               "updatedAt" = NOW()
           WHERE "id" = $1 AND "status" = 'running'`,
          [job.id, JSON.stringify(result)],
        );
        if (updateResult.rowCount !== 1) {
          throw new Error("The claimed audit job is no longer running.");
        }
        completed += 1;
        addActivity(job.shopId, "completed");
      } catch (error) {
        const retry = job.attempts < MAX_ATTEMPTS;
        const retryDelayMinutes = Math.min(60, 2 ** (job.attempts - 1));
        const message =
          error instanceof Error
            ? error.message.slice(0, 300)
            : "Unknown article audit error";
        const updateResult = await pool.query(
          `UPDATE "ArticleAuditJob"
           SET "status" = $2,
               "runAt" = NOW() + ($3 * INTERVAL '1 minute'),
               "lockedAt" = NULL,
               "error" = $4,
               "updatedAt" = NOW()
           WHERE "id" = $1 AND "status" = 'running'`,
          [
            job.id,
            retry ? "queued" : "failed",
            retryDelayMinutes,
            message,
          ],
        );
        if (updateResult.rowCount !== 1) {
          throw new Error("The claimed audit job could not be released.");
        }
        if (!retry) {
          failed += 1;
          addActivity(job.shopId, "failed");
        }
        console.error("Article audit job failed.", {
          jobId: job.id,
          attempt: job.attempts,
          retry,
          error: message,
        });
      }
    }
  }

  for (const [shopId, counts] of activityByShop) {
    await pool.query(
      `INSERT INTO "ActivityLog" (
         "id", "shopId", "actorRole", "action", "details", "createdAt"
       )
       VALUES ($1, $2, 'system', 'scheduled.article_audit.run', $3::jsonb, NOW())`,
      [randomUUID(), shopId, JSON.stringify(counts)],
    );
  }

  const queuedResult = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS "count"
     FROM "ArticleAuditJob"
     WHERE "status" = 'queued'`,
  );

  return {
    enqueued,
    completed,
    failed,
    superseded,
    queued: Number(queuedResult.rows[0]?.count ?? 0),
  };
}

export async function handleAuditTrigger(
  request: Request,
  processBatch: () => Promise<AuditBatchSummary>,
): Promise<Response> {
  const parsed = await parseTriggerDelivery(request);
  if (!parsed.ok) {
    return new Response(parsed.error, {
      status: parsed.error === "invalid_body" ? 400 : 401,
    });
  }
  if (parsed.invocation.type !== "schedule") {
    return new Response("Unsupported trigger type.", { status: 400 });
  }

  try {
    return Response.json(await processBatch());
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Scheduled article audit run failed.", message);
    return Response.json(
      { error: "Scheduled article audit run failed." },
      { status: 500 },
    );
  }
}
