ALTER TABLE "GeneratedArticle"
ADD COLUMN "featuredImageUrl" TEXT,
ADD COLUMN "featuredImageAlt" TEXT,
ADD COLUMN "shopifyArticleGid" TEXT,
ADD COLUMN "shopifyBlogGid" TEXT,
ADD COLUMN "shopifyStatus" TEXT NOT NULL DEFAULT 'not_created',
ADD COLUMN "shopifyPublishedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "GeneratedArticle_shopifyArticleGid_key"
ON "GeneratedArticle"("shopifyArticleGid");
