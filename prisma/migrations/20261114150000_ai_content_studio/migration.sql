CREATE TABLE "AIProvider" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'neon-ai-gateway',
    "model" TEXT,
    "temperature" DOUBLE PRECISION NOT NULL DEFAULT 0.7,
    "maxOutputTokens" INTEGER NOT NULL DEFAULT 4096,
    "retryCount" INTEGER NOT NULL DEFAULT 1,
    "systemPrompt" TEXT,
    "blogGenerationPrompt" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AIProvider_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ArticleGenerationJob" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "focusKeyword" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "input" JSONB NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "ArticleGenerationJob_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "GeneratedArticle" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "generationJobId" TEXT,
    "title" TEXT NOT NULL,
    "h1" TEXT NOT NULL,
    "excerpt" TEXT NOT NULL,
    "metaTitle" TEXT NOT NULL,
    "metaDescription" TEXT NOT NULL,
    "focusKeyphrase" TEXT NOT NULL,
    "secondaryKeywords" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "bodyMarkdown" TEXT NOT NULL,
    "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "faqs" JSONB,
    "suggestedInternalLinks" JSONB,
    "suggestedExternalReferences" JSONB,
    "imagePlacementRecommendations" JSONB,
    "model" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "targetWordCount" INTEGER NOT NULL DEFAULT 1500,
    "wordCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GeneratedArticle_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AIUsage" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "generationJobId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptTokens" INTEGER,
    "completionTokens" INTEGER,
    "totalTokens" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AIUsage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AIProvider_shopId_key" ON "AIProvider"("shopId");
CREATE INDEX "ArticleGenerationJob_shopId_createdAt_idx" ON "ArticleGenerationJob"("shopId", "createdAt");
CREATE INDEX "ArticleGenerationJob_shopId_status_idx" ON "ArticleGenerationJob"("shopId", "status");
CREATE UNIQUE INDEX "GeneratedArticle_generationJobId_key" ON "GeneratedArticle"("generationJobId");
CREATE INDEX "GeneratedArticle_shopId_createdAt_idx" ON "GeneratedArticle"("shopId", "createdAt");
CREATE INDEX "GeneratedArticle_shopId_status_idx" ON "GeneratedArticle"("shopId", "status");
CREATE INDEX "AIUsage_shopId_createdAt_idx" ON "AIUsage"("shopId", "createdAt");
CREATE INDEX "AIUsage_generationJobId_idx" ON "AIUsage"("generationJobId");

ALTER TABLE "AIProvider"
    ADD CONSTRAINT "AIProvider_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ArticleGenerationJob"
    ADD CONSTRAINT "ArticleGenerationJob_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GeneratedArticle"
    ADD CONSTRAINT "GeneratedArticle_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GeneratedArticle"
    ADD CONSTRAINT "GeneratedArticle_generationJobId_fkey"
    FOREIGN KEY ("generationJobId") REFERENCES "ArticleGenerationJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AIUsage"
    ADD CONSTRAINT "AIUsage_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AIUsage"
    ADD CONSTRAINT "AIUsage_generationJobId_fkey"
    FOREIGN KEY ("generationJobId") REFERENCES "ArticleGenerationJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
