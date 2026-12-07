-- CreateTable
CREATE TABLE "Keyword" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "keyword" VARCHAR(255) NOT NULL,
    "normalized" VARCHAR(255) NOT NULL,
    "targetUrl" VARCHAR(2048),
    "countryCode" VARCHAR(2) NOT NULL DEFAULT 'US',
    "searchEngine" VARCHAR(32) NOT NULL DEFAULT 'google',
    "searchLanguage" VARCHAR(16) NOT NULL DEFAULT 'en',
    "intent" VARCHAR(32),
    "campaign" VARCHAR(120),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Keyword_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KeywordRanking" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "keywordId" TEXT NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "position" INTEGER,
    "searchVolume" INTEGER,
    "keywordDifficulty" DOUBLE PRECISION,
    "costPerClick" DOUBLE PRECISION,
    "clicks" INTEGER,
    "impressions" INTEGER,
    "clickThroughRate" DOUBLE PRECISION,
    "averagePosition" DOUBLE PRECISION,
    "resultUrl" VARCHAR(2048),
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KeywordRanking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Competitor" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "domain" VARCHAR(255) NOT NULL,
    "name" VARCHAR(120),
    "countryCode" VARCHAR(2) NOT NULL DEFAULT 'US',
    "category" VARCHAR(120),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Competitor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchConsoleConnection" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "propertyUrl" VARCHAR(2048) NOT NULL,
    "lastSyncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SearchConsoleConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchConsolePerformance" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "propertyUrl" VARCHAR(2048) NOT NULL,
    "query" VARCHAR(1000) NOT NULL,
    "pageUrl" VARCHAR(2048) NOT NULL,
    "date" DATE NOT NULL,
    "clicks" INTEGER NOT NULL,
    "impressions" INTEGER NOT NULL,
    "clickThroughRate" DOUBLE PRECISION NOT NULL,
    "averagePosition" DOUBLE PRECISION NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SearchConsolePerformance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchConsoleOAuthState" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "stateHash" VARCHAR(64) NOT NULL,
    "host" VARCHAR(512) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SearchConsoleOAuthState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Keyword_shopId_createdAt_idx" ON "Keyword"("shopId", "createdAt");

-- CreateIndex
CREATE INDEX "Keyword_shopId_campaign_idx" ON "Keyword"("shopId", "campaign");

-- CreateIndex
CREATE UNIQUE INDEX "Keyword_shopId_normalized_countryCode_searchEngine_key" ON "Keyword"("shopId", "normalized", "countryCode", "searchEngine");

-- CreateIndex
CREATE INDEX "KeywordRanking_shopId_keywordId_checkedAt_idx" ON "KeywordRanking"("shopId", "keywordId", "checkedAt");

-- CreateIndex
CREATE UNIQUE INDEX "KeywordRanking_keywordId_provider_checkedAt_key" ON "KeywordRanking"("keywordId", "provider", "checkedAt");

-- CreateIndex
CREATE INDEX "Competitor_shopId_createdAt_idx" ON "Competitor"("shopId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Competitor_shopId_domain_key" ON "Competitor"("shopId", "domain");

-- CreateIndex
CREATE UNIQUE INDEX "SearchConsoleConnection_shopId_key" ON "SearchConsoleConnection"("shopId");

-- CreateIndex
CREATE INDEX "SearchConsolePerformance_shopId_date_idx" ON "SearchConsolePerformance"("shopId", "date");

-- CreateIndex
CREATE INDEX "SearchConsolePerformance_shopId_query_idx" ON "SearchConsolePerformance"("shopId", "query");

-- CreateIndex
CREATE UNIQUE INDEX "SearchConsolePerformance_shopId_propertyUrl_query_pageUrl_d_key" ON "SearchConsolePerformance"("shopId", "propertyUrl", "query", "pageUrl", "date");

-- CreateIndex
CREATE UNIQUE INDEX "SearchConsoleOAuthState_stateHash_key" ON "SearchConsoleOAuthState"("stateHash");

-- CreateIndex
CREATE INDEX "SearchConsoleOAuthState_expiresAt_idx" ON "SearchConsoleOAuthState"("expiresAt");

-- AddForeignKey
ALTER TABLE "Keyword" ADD CONSTRAINT "Keyword_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KeywordRanking" ADD CONSTRAINT "KeywordRanking_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KeywordRanking" ADD CONSTRAINT "KeywordRanking_keywordId_fkey" FOREIGN KEY ("keywordId") REFERENCES "Keyword"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Competitor" ADD CONSTRAINT "Competitor_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SearchConsoleConnection" ADD CONSTRAINT "SearchConsoleConnection_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SearchConsolePerformance" ADD CONSTRAINT "SearchConsolePerformance_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SearchConsoleOAuthState" ADD CONSTRAINT "SearchConsoleOAuthState_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
