CREATE TABLE "SerpResult" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "keywordId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "domain" VARCHAR(255) NOT NULL,
    "url" VARCHAR(2048) NOT NULL,
    "title" TEXT,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SerpResult_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CompetitorRanking" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "keywordId" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "position" INTEGER,
    "resultUrl" VARCHAR(2048),
    "title" TEXT,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompetitorRanking_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SerpResult_shopId_keywordId_checkedAt_idx"
    ON "SerpResult"("shopId", "keywordId", "checkedAt");
CREATE INDEX "SerpResult_shopId_domain_checkedAt_idx"
    ON "SerpResult"("shopId", "domain", "checkedAt");
CREATE INDEX "CompetitorRanking_shopId_keywordId_competitorId_checkedAt_idx"
    ON "CompetitorRanking"("shopId", "keywordId", "competitorId", "checkedAt");
CREATE INDEX "CompetitorRanking_shopId_competitorId_checkedAt_idx"
    ON "CompetitorRanking"("shopId", "competitorId", "checkedAt");

ALTER TABLE "SerpResult"
    ADD CONSTRAINT "SerpResult_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SerpResult"
    ADD CONSTRAINT "SerpResult_keywordId_fkey"
    FOREIGN KEY ("keywordId") REFERENCES "Keyword"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompetitorRanking"
    ADD CONSTRAINT "CompetitorRanking_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompetitorRanking"
    ADD CONSTRAINT "CompetitorRanking_keywordId_fkey"
    FOREIGN KEY ("keywordId") REFERENCES "Keyword"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompetitorRanking"
    ADD CONSTRAINT "CompetitorRanking_competitorId_fkey"
    FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
