CREATE TABLE "ArticleAuditJob" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "articleId" TEXT NOT NULL,
    "articleUpdatedAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "error" TEXT,
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ArticleAuditJob_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ArticleAuditJob_articleId_articleUpdatedAt_key"
    ON "ArticleAuditJob"("articleId", "articleUpdatedAt");
CREATE INDEX "ArticleAuditJob_status_runAt_idx"
    ON "ArticleAuditJob"("status", "runAt");
CREATE INDEX "ArticleAuditJob_shopId_createdAt_idx"
    ON "ArticleAuditJob"("shopId", "createdAt");

ALTER TABLE "ArticleAuditJob"
    ADD CONSTRAINT "ArticleAuditJob_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ArticleAuditJob"
    ADD CONSTRAINT "ArticleAuditJob_articleId_fkey"
    FOREIGN KEY ("articleId") REFERENCES "GeneratedArticle"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
