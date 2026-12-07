import {
  data,
  Form,
  redirect,
  useActionData,
  useLoaderData,
  type ActionFunctionArgs,
  type HeadersFunction,
  type LoaderFunctionArgs,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import {
  AIGatewayConfigError,
  AIGatewayProtocolError,
  AIGatewayRequestError,
  generateChatCompletion,
  listGatewayModels,
} from "../ai-gateway.server";
import { IMAGE_GENERATION_TEXT_MODEL } from "../ai-models";
import {
  buildArticlePrompts,
  GeneratedArticleParseError,
  parseGeneratedArticle,
  type ContentGenerationInput,
} from "../content-generation.server";
import {
  analyzeArticleQuality,
  countArticleWords,
} from "../content-quality";
import {
  generateFeaturedImage,
  ImageGenerationError,
} from "../image-generation.server";
import db from "../db.server";
import { authenticate } from "../shopify.server";
import {
  canCreateShopifyArticleDraft,
  canPublishShopifyArticle,
  createShopifyArticleDraft,
  hasExplicitConfirmation,
  listShopifyBlogs,
  publishShopifyArticle,
  ShopifyContentApiError,
  updateShopifyArticle,
  uploadFeaturedImage,
  validateFeaturedImageInput,
} from "../shopify-content.server";
import { registerShop } from "../shop-management.server";

type ActionData =
  | { ok: true; message: string }
  | { ok: false; error: string };

type InputResult =
  | { ok: false; error: string }
  | { ok: true; input: ContentGenerationInput };

const DEFAULT_SYSTEM_PROMPT =
  "You are a careful SEO content editor. Create useful, original content and never fabricate metrics, citations, URLs, product facts, or quotations.";
const DEFAULT_BLOG_PROMPT =
  "Write a helpful article that satisfies the stated search intent and follows the merchant's brief.";
const MAX_PROMPT_LENGTH = 8000;

function formString(formData: FormData, name: string) {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function optionalText(value: string, maxLength: number, label: string) {
  if (value.length > maxLength) {
    return `${label} must be ${maxLength} characters or fewer.`;
  }
  return null;
}

function listValue(value: string, maxItems: number, maxLength: number) {
  const items = value
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);

  if (items.length > maxItems || items.some((item) => item.length > maxLength)) {
    return null;
  }

  return [...new Set(items)];
}

function safeHttpsUrls(value: string, maxItems: number) {
  const items = listValue(value, maxItems, 2048);
  if (!items) return null;

  const urls: string[] = [];
  for (const item of items) {
    try {
      const url = new URL(item);
      if (url.protocol !== "https:" || !url.hostname) return null;
      urls.push(url.toString());
    } catch {
      return null;
    }
  }

  return urls;
}

function parseGenerationInput(formData: FormData): InputResult {
  const focusKeyword = formString(formData, "focusKeyword");
  const secondaryKeywords = listValue(
    formString(formData, "secondaryKeywords"),
    10,
    100,
  );
  const competitorUrls = safeHttpsUrls(
    formString(formData, "competitorUrls"),
    5,
  );
  const referenceUrls = safeHttpsUrls(
    formString(formData, "referenceUrls"),
    5,
  );
  const targetWordCount = Number(formString(formData, "targetWordCount"));
  const searchIntent = formString(formData, "searchIntent");
  const writingLanguage = formString(formData, "writingLanguage");
  const writingTone = formString(formData, "writingTone");

  if (!focusKeyword || focusKeyword.length > 150) {
    return { ok: false, error: "Enter a focus keyphrase of 150 characters or fewer." };
  }
  if (!secondaryKeywords) {
    return { ok: false, error: "Use up to 10 secondary keywords, each no longer than 100 characters." };
  }
  if (!competitorUrls || !referenceUrls) {
    return { ok: false, error: "Enter up to five valid HTTPS URLs in each URL field." };
  }
  if (
    !Number.isInteger(targetWordCount) ||
    targetWordCount < 500 ||
    targetWordCount > 4000
  ) {
    return { ok: false, error: "Target word count must be between 500 and 4,000." };
  }
  if (
    !["informational", "commercial", "transactional", "navigational", "unspecified"].includes(searchIntent)
  ) {
    return { ok: false, error: "Choose a supported search intent." };
  }
  if (!writingLanguage || writingLanguage.length > 60) {
    return { ok: false, error: "Enter a writing language of 60 characters or fewer." };
  }
  if (!writingTone || writingTone.length > 60) {
    return { ok: false, error: "Enter a writing tone of 60 characters or fewer." };
  }

  const textFields = [
    ["targetCountry", 80, "Target country"],
    ["targetLocation", 120, "Target location"],
    ["targetAudience", 200, "Target audience"],
    ["contentCategory", 120, "Content category"],
    ["internalLinkPreferences", 1000, "Internal-link preferences"],
    ["customInstructions", 2000, "Custom instructions"],
  ] as const;
  const optional: Record<string, string> = {};
  for (const [field, maxLength, label] of textFields) {
    const value = formString(formData, field);
    const error = optionalText(value, maxLength, label);
    if (error) return { ok: false, error };
    optional[field] = value;
  }

  return {
    ok: true,
    input: {
      focusKeyword,
      secondaryKeywords,
      targetCountry: optional.targetCountry,
      targetLocation: optional.targetLocation,
      searchIntent,
      targetAudience: optional.targetAudience,
      contentCategory: optional.contentCategory,
      targetWordCount,
      writingLanguage,
      writingTone,
      competitorUrls,
      referenceUrls,
      internalLinkPreferences: optional.internalLinkPreferences,
      customInstructions: optional.customInstructions,
    },
  };
}

function gatewayErrorMessage(error: unknown) {
  if (error instanceof AIGatewayConfigError) {
    return "Neon AI Gateway is not configured for this server.";
  }
  if (error instanceof AIGatewayRequestError) {
    if (error.status === 403) {
      return "Neon AI Gateway has no enabled Gemini model. Add prepaid AI Gateway credits in the Neon Console, then retry.";
    }
    if (error.status === 429) {
      return "Neon AI Gateway rate limit reached. Wait briefly and try again.";
    }
    return `Neon AI Gateway returned HTTP ${error.status}.`;
  }
  if (error instanceof AIGatewayProtocolError) {
    return "Neon AI Gateway returned an unexpected response. Try again later.";
  }
  if (
    error instanceof TypeError ||
    (error instanceof DOMException && error.name === "TimeoutError")
  ) {
    return "Could not reach Neon AI Gateway before the request timed out.";
  }
  return null;
}

async function loadModelCatalog() {
  try {
    const allModels = await listGatewayModels();
    const imageModel = allModels.find(
      (model) => model.id === IMAGE_GENERATION_TEXT_MODEL,
    );
    return {
      models: allModels
        .filter((model) => model.id.startsWith("gemini-") || model.ownedBy === "google")
        .map(({ id, enabled, unavailableReason }) => ({
          id,
          enabled,
          ...(unavailableReason ? { unavailableReason } : {}),
        })),
      imageModelEnabled: imageModel?.enabled === true,
      imageModelUnavailableReason: imageModel?.unavailableReason ?? null,
      error: null,
    };
  } catch (error) {
    const message = gatewayErrorMessage(error);
    if (!message) throw error;
    return {
      models: [],
      imageModelEnabled: false,
      imageModelUnavailableReason: null,
      error: message,
    };
  }
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const [aiProvider, articles, modelCatalog, blogCatalog, shopSettings] =
    await Promise.all([
    db.aIProvider.findUnique({ where: { shopId: shop.id } }),
    db.generatedArticle.findMany({
      where: { shopId: shop.id },
      select: { id: true, title: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 20,
    }),
    loadModelCatalog(),
    listShopifyBlogs(admin)
      .then((blogs) => ({ blogs, error: null }))
      .catch((error: unknown) => {
        if (error instanceof ShopifyContentApiError) {
          return { blogs: [], error: error.message };
        }
        if (
          error instanceof TypeError ||
          (error instanceof DOMException && error.name === "TimeoutError")
        ) {
          return {
            blogs: [],
            error: "Could not reach Shopify to load the store's blogs.",
          };
        }
        throw error;
      }),
    db.shopSettings.findUnique({
      where: { shopId: shop.id },
      select: {
        defaultBlogGid: true,
        defaultAuthor: true,
        brandName: true,
        brandVoice: true,
      },
    }),
  ]);
  const requestedArticleId = new URL(request.url).searchParams.get("article");
  const selectedArticle = requestedArticleId
    ? await db.generatedArticle.findFirst({
        where: { id: requestedArticleId, shopId: shop.id },
      })
    : articles.length
      ? await db.generatedArticle.findFirst({
          where: { id: articles[0].id, shopId: shop.id },
        })
      : null;

  return {
    modelCatalog,
    blogs: blogCatalog.blogs,
    blogError: blogCatalog.error,
    defaultBlogGid: shopSettings?.defaultBlogGid ?? "",
    defaultAuthor:
      shopSettings?.defaultAuthor || shopSettings?.brandName || "Store Team",
    brandName: shopSettings?.brandName ?? "",
    brandVoice: shopSettings?.brandVoice ?? "",
    aiProvider: {
      model: aiProvider?.model ?? "",
      temperature: aiProvider?.temperature ?? 0.7,
      maxOutputTokens: aiProvider?.maxOutputTokens ?? 4096,
      retryCount: aiProvider?.retryCount ?? 1,
      systemPrompt: aiProvider?.systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
      blogGenerationPrompt:
        aiProvider?.blogGenerationPrompt ?? DEFAULT_BLOG_PROMPT,
    },
    articles: articles.map((article) => ({
      ...article,
      createdAt: article.createdAt.toISOString(),
    })),
    selectedArticle,
    noEnabledModels:
      !modelCatalog.error &&
      !modelCatalog.models.some((model) => model.enabled),
    imageModelEnabled:
      !modelCatalog.error && modelCatalog.imageModelEnabled,
    notice: new URL(request.url).searchParams.get("notice"),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const formData = await request.formData();
  const intent = formString(formData, "intent");

  if (intent === "save-ai-settings") {
    const model = formString(formData, "model");
    const temperature = Number(formString(formData, "temperature"));
    const maxOutputTokens = Number(formString(formData, "maxOutputTokens"));
    const retryCount = Number(formString(formData, "retryCount"));
    const systemPrompt = formString(formData, "systemPrompt");
    const blogGenerationPrompt = formString(formData, "blogGenerationPrompt");
    const catalog = await loadModelCatalog();

    if (catalog.error) {
      return data<ActionData>({ ok: false, error: catalog.error }, { status: 503 });
    }
    if (model && !catalog.models.some((entry) => entry.id === model)) {
      return data<ActionData>(
        { ok: false, error: "Choose a Gemini model from the live catalog." },
        { status: 400 },
      );
    }
    if (
      !Number.isFinite(temperature) ||
      temperature < 0 ||
      temperature > 2
    ) {
      return data<ActionData>(
        { ok: false, error: "Temperature must be between 0 and 2." },
        { status: 400 },
      );
    }
    if (
      !Number.isInteger(maxOutputTokens) ||
      maxOutputTokens < 256 ||
      maxOutputTokens > 8192
    ) {
      return data<ActionData>(
        { ok: false, error: "Maximum output must be between 256 and 8,192 tokens." },
        { status: 400 },
      );
    }
    if (!Number.isInteger(retryCount) || retryCount < 0 || retryCount > 3) {
      return data<ActionData>(
        { ok: false, error: "Retry count must be between 0 and 3." },
        { status: 400 },
      );
    }
    if (
      systemPrompt.length > MAX_PROMPT_LENGTH ||
      blogGenerationPrompt.length > MAX_PROMPT_LENGTH
    ) {
      return data<ActionData>(
        { ok: false, error: "Each prompt must be 8,000 characters or fewer." },
        { status: 400 },
      );
    }

    await db.$transaction([
      db.aIProvider.upsert({
        where: { shopId: shop.id },
        create: {
          shopId: shop.id,
          model: model || null,
          temperature,
          maxOutputTokens,
          retryCount,
          systemPrompt,
          blogGenerationPrompt,
        },
        update: {
          model: model || null,
          temperature,
          maxOutputTokens,
          retryCount,
          systemPrompt,
          blogGenerationPrompt,
        },
      }),
      db.activityLog.create({
        data: {
          shopId: shop.id,
          action: "ai.settings.updated",
          details: { model: model || null },
        },
      }),
    ]);

    return data<ActionData>({
      ok: true,
      message: "AI content settings saved.",
    });
  }

  if (intent === "generate-featured-image") {
    const articleId = formString(formData, "articleId");
    const promptDirection = formString(formData, "promptDirection");
    const imageAltText = formString(formData, "imageAltText");
    const confirmReplace = hasExplicitConfirmation(
      formString(formData, "confirmReplace"),
    );

    if (!articleId) {
      return data<ActionData>(
        { ok: false, error: "Select an article before generating an image." },
        { status: 400 },
      );
    }
    const imageInputError = validateFeaturedImageInput(
      promptDirection,
      imageAltText,
    );
    if (imageInputError) {
      return data<ActionData>(
        { ok: false, error: imageInputError },
        { status: 400 },
      );
    }

    const article = await db.generatedArticle.findFirst({
      where: { id: articleId, shopId: shop.id },
    });
    if (!article) {
      return data<ActionData>(
        { ok: false, error: "Article not found for this store." },
        { status: 404 },
      );
    }
    if (!canCreateShopifyArticleDraft(article)) {
      return data<ActionData>(
        {
          ok: false,
          error: "Generate or replace the featured image before creating its Shopify draft.",
        },
        { status: 409 },
      );
    }
    if (article.featuredImageUrl && !confirmReplace) {
      return data<ActionData>(
        { ok: false, error: "Confirm image replacement before generating another image." },
        { status: 400 },
      );
    }

    const modelCatalog = await loadModelCatalog();
    if (modelCatalog.error) {
      return data<ActionData>(
        { ok: false, error: modelCatalog.error },
        { status: 503 },
      );
    }
    if (!modelCatalog.imageModelEnabled) {
      return data<ActionData>(
        {
          ok: false,
          error:
            modelCatalog.imageModelUnavailableReason === "paid_plan_required"
              ? "The image model is not enabled. Add prepaid AI Gateway credits in the Neon Console, then retry."
              : "The configured Neon AI Gateway image model is unavailable for this branch.",
        },
        { status: 503 },
      );
    }

    const prompt = [
      "Create a distinctive landscape 3:2 editorial cover image for a Shopify blog article.",
      `Article subject: ${article.title}`,
      `Focus keyphrase: ${article.focusKeyphrase}`,
      promptDirection ? `Visual direction: ${promptDirection}` : "",
      "Use a clean professional composition. Do not include text, logos, watermarks, or unsupported factual details.",
    ]
      .filter(Boolean)
      .join("\n");

    let imageBytes: Uint8Array;
    try {
      imageBytes = await generateFeaturedImage(prompt);
    } catch (error) {
      if (!(error instanceof ImageGenerationError)) throw error;
      const errorMessage =
        error.status === 403
          ? "Neon AI Gateway did not enable the image model. Add prepaid credits and verify model access before retrying."
          : error.status === 429
            ? "Neon AI Gateway rate limit reached. Wait briefly before retrying."
            : error.message;
      return data<ActionData>(
        { ok: false, error: errorMessage },
        { status: 503 },
      );
    }

    let uploadedImage: Awaited<ReturnType<typeof uploadFeaturedImage>>;
    try {
      uploadedImage = await uploadFeaturedImage(
        admin,
        imageBytes,
        imageAltText || article.title,
      );
    } catch (error) {
      if (error instanceof ShopifyContentApiError) {
        return data<ActionData>(
          { ok: false, error: error.message },
          { status: error.code === "permission" ? 403 : 502 },
        );
      }
      if (
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === "TimeoutError")
      ) {
        return data<ActionData>(
          {
            ok: false,
            error: "Shopify did not confirm the image upload. Check Shopify Admin Files before retrying.",
          },
          { status: 502 },
        );
      }
      throw error;
    }

    const savedImage = await db.$transaction(async (transaction) => {
      const updated = await transaction.generatedArticle.updateMany({
        where: {
          id: article.id,
          shopId: shop.id,
          shopifyArticleGid: null,
          shopifyStatus: "not_created",
        },
        data: {
          featuredImageUrl: uploadedImage.url,
          featuredImageAlt: imageAltText || article.title,
        },
      });
      if (updated.count === 0) return false;
      await transaction.activityLog.create({
        data: {
          shopId: shop.id,
          action: "article.featured_image.generated",
          details: { articleId: article.id, fileId: uploadedImage.fileId },
        },
      });
      return true;
    });
    if (!savedImage) {
      return data<ActionData>(
        {
          ok: false,
          error: "The image was uploaded, but the article changed before it could be linked. Check Shopify Admin Files.",
        },
        { status: 409 },
      );
    }

    return redirect(
      `/app/content-studio?article=${encodeURIComponent(article.id)}&notice=image`,
    );
  }

  if (intent === "create-shopify-draft") {
    const articleId = formString(formData, "articleId");
    const blogId = formString(formData, "blogId");
    if (!articleId || !blogId) {
      return data<ActionData>(
        { ok: false, error: "Choose an article and a Shopify blog." },
        { status: 400 },
      );
    }

    const article = await db.generatedArticle.findFirst({
      where: { id: articleId, shopId: shop.id },
    });
    if (!article) {
      return data<ActionData>(
        { ok: false, error: "Article not found for this store." },
        { status: 404 },
      );
    }
    if (!canCreateShopifyArticleDraft(article)) {
      return data<ActionData>(
        { ok: false, error: "A Shopify article is already linked or being created." },
        { status: 409 },
      );
    }

    let blogs;
    try {
      blogs = await listShopifyBlogs(admin);
    } catch (error) {
      if (error instanceof ShopifyContentApiError) {
        return data<ActionData>(
          { ok: false, error: error.message },
          { status: error.code === "permission" ? 403 : 502 },
        );
      }
      if (error instanceof TypeError) {
        return data<ActionData>(
          { ok: false, error: "Could not reach Shopify to verify the selected blog." },
          { status: 502 },
        );
      }
      throw error;
    }
    const selectedBlog = blogs.find((blog) => blog.id === blogId);
    if (!selectedBlog) {
      return data<ActionData>(
        { ok: false, error: "The selected blog is not available in this store." },
        { status: 400 },
      );
    }

    const shopSettings = await db.shopSettings.findUnique({
      where: { shopId: shop.id },
      select: { defaultAuthor: true, brandName: true },
    });
    const claim = await db.generatedArticle.updateMany({
      where: {
        id: article.id,
        shopId: shop.id,
        shopifyArticleGid: null,
        shopifyStatus: "not_created",
      },
      data: { shopifyStatus: "creating" },
    });
    if (claim.count === 0) {
      return data<ActionData>(
        { ok: false, error: "Shopify draft creation is already in progress." },
        { status: 409 },
      );
    }

    let createdDraft: Awaited<ReturnType<typeof createShopifyArticleDraft>>;
    try {
      createdDraft = await createShopifyArticleDraft(admin, {
        blogId: selectedBlog.id,
        title: article.title,
        bodyMarkdown: article.bodyMarkdown,
        summary: article.excerpt,
        authorName:
          shopSettings?.defaultAuthor ||
          shopSettings?.brandName ||
          "Store Team",
        tags: article.tags,
        image: article.featuredImageUrl
          ? {
              url: article.featuredImageUrl,
              altText: article.featuredImageAlt || article.title,
            }
          : null,
        seoTitle: article.metaTitle,
        seoDescription: article.metaDescription,
      });
    } catch (error) {
      if (error instanceof ShopifyContentApiError) {
        if (error.code === "permission" || error.code === "user") {
          await db.generatedArticle.updateMany({
            where: {
              id: article.id,
              shopId: shop.id,
              shopifyStatus: "creating",
            },
            data: { shopifyStatus: "not_created" },
          });
        }
        return data<ActionData>(
          {
            ok: false,
            error:
              error.code === "request" || error.code === "protocol"
                ? `${error.message} Check Shopify Admin before retrying; Shopify may have created the draft.`
                : error.message,
          },
          { status: error.code === "permission" ? 403 : 502 },
        );
      }
      if (error instanceof TypeError) {
        return data<ActionData>(
          {
            ok: false,
            error: "Shopify did not confirm draft creation. Check Shopify Admin before retrying.",
          },
          { status: 502 },
        );
      }
      throw error;
    }

    const linked = await db.$transaction(async (transaction) => {
      const updated = await transaction.generatedArticle.updateMany({
        where: {
          id: article.id,
          shopId: shop.id,
          shopifyStatus: "creating",
          shopifyArticleGid: null,
        },
        data: {
          shopifyArticleGid: createdDraft.id,
          shopifyBlogGid: selectedBlog.id,
          shopifyStatus: "draft",
        },
      });
      if (updated.count === 0) return false;
      await transaction.activityLog.create({
        data: {
          shopId: shop.id,
          action: "article.shopify.draft_created",
          details: {
            articleId: article.id,
            shopifyArticleGid: createdDraft.id,
            shopifyBlogGid: selectedBlog.id,
          },
        },
      });
      return true;
    });
    if (!linked) {
      return data<ActionData>(
        {
          ok: false,
          error: "Shopify created a draft but the app could not link it. Do not retry; check Shopify Admin and contact support.",
        },
        { status: 500 },
      );
    }

    return redirect(
      `/app/content-studio?article=${encodeURIComponent(article.id)}&notice=shopify-draft`,
    );
  }

  if (intent === "publish-shopify-article") {
    const articleId = formString(formData, "articleId");
    if (!hasExplicitConfirmation(formString(formData, "confirmPublish"))) {
      return data<ActionData>(
        { ok: false, error: "Confirm publication before sending the article live." },
        { status: 400 },
      );
    }
    const article = await db.generatedArticle.findFirst({
      where: { id: articleId, shopId: shop.id },
    });
    if (
      !article?.shopifyArticleGid ||
      !canPublishShopifyArticle(article)
    ) {
      return data<ActionData>(
        { ok: false, error: "Only a linked Shopify draft can be published." },
        { status: 409 },
      );
    }

    const claim = await db.generatedArticle.updateMany({
      where: {
        id: article.id,
        shopId: shop.id,
        shopifyArticleGid: article.shopifyArticleGid,
        shopifyStatus: "draft",
      },
      data: { shopifyStatus: "publishing" },
    });
    if (claim.count === 0) {
      return data<ActionData>(
        { ok: false, error: "Shopify article publication is already in progress." },
        { status: 409 },
      );
    }

    let publishedArticle: Awaited<ReturnType<typeof publishShopifyArticle>>;
    try {
      publishedArticle = await publishShopifyArticle(
        admin,
        article.shopifyArticleGid,
      );
    } catch (error) {
      if (error instanceof ShopifyContentApiError) {
        if (error.code === "permission" || error.code === "user") {
          await db.generatedArticle.updateMany({
            where: {
              id: article.id,
              shopId: shop.id,
              shopifyStatus: "publishing",
            },
            data: { shopifyStatus: "draft" },
          });
        }
        return data<ActionData>(
          {
            ok: false,
            error:
              error.code === "request" || error.code === "protocol"
                ? `${error.message} Check Shopify Admin before retrying; publication may have succeeded.`
                : error.message,
          },
          { status: error.code === "permission" ? 403 : 502 },
        );
      }
      if (error instanceof TypeError) {
        return data<ActionData>(
          {
            ok: false,
            error: "Shopify did not confirm publication. Check Shopify Admin before retrying.",
          },
          { status: 502 },
        );
      }
      throw error;
    }

    const publishedAt =
      publishedArticle.publishedAt &&
      Number.isFinite(Date.parse(publishedArticle.publishedAt))
        ? new Date(publishedArticle.publishedAt)
        : null;
    const savedPublication = await db.$transaction(async (transaction) => {
      const updated = await transaction.generatedArticle.updateMany({
        where: {
          id: article.id,
          shopId: shop.id,
          shopifyArticleGid: publishedArticle.id,
          shopifyStatus: "publishing",
        },
        data: {
          shopifyStatus: "published",
          shopifyPublishedAt: publishedAt,
        },
      });
      if (updated.count === 0) return false;
      await transaction.activityLog.create({
        data: {
          shopId: shop.id,
          action: "article.shopify.published",
          details: { articleId: article.id, shopifyArticleGid: publishedArticle.id },
        },
      });
      return true;
    });
    if (!savedPublication) {
      return data<ActionData>(
        {
          ok: false,
          error: "Shopify may have published the article, but the app could not update its status. Check Shopify Admin before retrying.",
        },
        { status: 500 },
      );
    }

    return redirect(
      `/app/content-studio?article=${encodeURIComponent(article.id)}&notice=published`,
    );
  }

  if (intent === "republish-shopify-article") {
    const articleId = formString(formData, "articleId");
    if (!hasExplicitConfirmation(formString(formData, "confirmRepublish"))) {
      return data<ActionData>(
        { ok: false, error: "Confirm the Shopify article update before continuing." },
        { status: 400 },
      );
    }

    const article = await db.generatedArticle.findFirst({
      where: { id: articleId, shopId: shop.id },
    });
    if (
      !article?.shopifyArticleGid ||
      article.shopifyStatus !== "published"
    ) {
      return data<ActionData>(
        { ok: false, error: "Only a linked published Shopify article can be republished." },
        { status: 409 },
      );
    }

    const claim = await db.generatedArticle.updateMany({
      where: {
        id: article.id,
        shopId: shop.id,
        shopifyArticleGid: article.shopifyArticleGid,
        shopifyStatus: "published",
      },
      data: { shopifyStatus: "publishing" },
    });
    if (claim.count === 0) {
      return data<ActionData>(
        { ok: false, error: "The Shopify article changed before it could be republished." },
        { status: 409 },
      );
    }

    let updatedArticle: Awaited<ReturnType<typeof publishShopifyArticle>>;
    try {
      updatedArticle = await publishShopifyArticle(
        admin,
        article.shopifyArticleGid,
      );
    } catch (error) {
      if (error instanceof ShopifyContentApiError) {
        if (error.code === "permission" || error.code === "user") {
          await db.generatedArticle.updateMany({
            where: {
              id: article.id,
              shopId: shop.id,
              shopifyArticleGid: article.shopifyArticleGid,
              shopifyStatus: "publishing",
            },
            data: { shopifyStatus: "published" },
          });
        }
        return data<ActionData>(
          {
            ok: false,
            error:
              error.code === "request" || error.code === "protocol"
                ? `${error.message} Check Shopify Admin before retrying; the update may have succeeded.`
                : error.message,
          },
          { status: error.code === "permission" ? 403 : 502 },
        );
      }
      if (
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === "TimeoutError")
      ) {
        return data<ActionData>(
          {
            ok: false,
            error: "Shopify did not confirm the update. Check Shopify Admin before retrying.",
          },
          { status: 502 },
        );
      }
      throw error;
    }

    if (updatedArticle.id !== article.shopifyArticleGid) {
      return data<ActionData>(
        {
          ok: false,
          error: "Shopify returned an unexpected article. Check Shopify Admin before retrying.",
        },
        { status: 502 },
      );
    }
    const publishedAt =
      updatedArticle.publishedAt &&
      Number.isFinite(Date.parse(updatedArticle.publishedAt))
        ? new Date(updatedArticle.publishedAt)
        : article.shopifyPublishedAt;
    const saved = await db.$transaction(async (transaction) => {
      const updated = await transaction.generatedArticle.updateMany({
        where: {
          id: article.id,
          shopId: shop.id,
          shopifyArticleGid: article.shopifyArticleGid,
          shopifyStatus: "publishing",
        },
        data: {
          shopifyStatus: "published",
          shopifyPublishedAt: publishedAt,
        },
      });
      if (updated.count === 0) return false;
      await transaction.activityLog.create({
        data: {
          shopId: shop.id,
          action: "article.shopify.republished",
          details: {
            articleId: article.id,
            shopifyArticleGid: article.shopifyArticleGid,
          },
        },
      });
      return true;
    });
    if (!saved) {
      return data<ActionData>(
        {
          ok: false,
          error: "Shopify may have updated the article, but the app could not update its status. Check Shopify Admin.",
        },
        { status: 500 },
      );
    }

    return redirect(
      `/app/content-studio?article=${encodeURIComponent(article.id)}&notice=republished`,
    );
  }

  if (intent === "generate-article") {
    const result = parseGenerationInput(formData);
    if (!result.ok) {
      return data<ActionData>(
        { ok: false, error: result.error },
        { status: 400 },
      );
    }
    const provider = await db.aIProvider.findUnique({
      where: { shopId: shop.id },
    });
    if (!provider?.model) {
      return data<ActionData>(
        { ok: false, error: "Save an enabled Gemini model in AI settings before generating content." },
        { status: 400 },
      );
    }
    const modelId = provider.model;
    const catalog = await loadModelCatalog();
    if (catalog.error) {
      return data<ActionData>({ ok: false, error: catalog.error }, { status: 503 });
    }
    const selectedModel = catalog.models.find(
      (model) => model.id === modelId,
    );
    if (!selectedModel) {
      return data<ActionData>(
        { ok: false, error: "The configured model is no longer in the live Gemini catalog. Select another model." },
        { status: 400 },
      );
    }
    if (!selectedModel.enabled) {
      return data<ActionData>(
        {
          ok: false,
          error:
            selectedModel.unavailableReason === "paid_plan_required"
              ? "This Gemini model is not enabled. Add prepaid AI Gateway credits in the Neon Console, then try again."
              : "This Gemini model is not enabled for the Neon AI Gateway branch. Check its availability in Neon Console.",
        },
        { status: 503 },
      );
    }

    const job = await db.articleGenerationJob.create({
      data: {
        shopId: shop.id,
        focusKeyword: result.input.focusKeyword,
        status: "running",
        input: result.input,
      },
    });
    const prompts = buildArticlePrompts(result.input, provider);

    let completion;
    try {
      completion = await generateChatCompletion({
        model: modelId,
        systemPrompt: prompts.systemPrompt,
        userPrompt: prompts.userPrompt,
        temperature: provider.temperature,
        maxOutputTokens: provider.maxOutputTokens,
        retryCount: provider.retryCount,
      });
    } catch (error) {
      const message = gatewayErrorMessage(error);
      if (!message) throw error;
      await db.$transaction([
        db.articleGenerationJob.update({
          where: { id: job.id },
          data: { status: "failed", error: message, completedAt: new Date() },
        }),
        db.activityLog.create({
          data: {
            shopId: shop.id,
            action: "article.generation.failed",
            details: { jobId: job.id, model: modelId },
          },
        }),
      ]);
      return data<ActionData>({ ok: false, error: message }, { status: 503 });
    }

    let articleContent;
    try {
      articleContent = parseGeneratedArticle(completion.content);
    } catch (error) {
      if (!(error instanceof GeneratedArticleParseError)) throw error;
      const message = "The selected model returned incomplete or invalid article JSON. Adjust the prompt and try again.";
      await db.$transaction(async (transaction) => {
        await transaction.articleGenerationJob.update({
          where: { id: job.id },
          data: { status: "failed", error: message, completedAt: new Date() },
        });
        if (completion.usage.totalTokens !== null) {
          await transaction.aIUsage.create({
            data: {
              shopId: shop.id,
              generationJobId: job.id,
              model: modelId,
              promptTokens: completion.usage.promptTokens,
              completionTokens: completion.usage.completionTokens,
              totalTokens: completion.usage.totalTokens,
            },
          });
        }
        await transaction.activityLog.create({
          data: {
            shopId: shop.id,
            action: "article.generation.failed",
            details: { jobId: job.id, model: modelId },
          },
        });
      });
      return data<ActionData>({ ok: false, error: message }, { status: 502 });
    }

    const article = await db.$transaction(async (transaction) => {
      const created = await transaction.generatedArticle.create({
        data: {
          shopId: shop.id,
          generationJobId: job.id,
          title: articleContent.title,
          h1: articleContent.h1,
          excerpt: articleContent.excerpt,
          metaTitle: articleContent.metaTitle,
          metaDescription: articleContent.metaDescription,
          focusKeyphrase: result.input.focusKeyword,
          secondaryKeywords: articleContent.secondaryKeywords,
          bodyMarkdown: articleContent.bodyMarkdown,
          tags: articleContent.tags,
          faqs: articleContent.faqs,
          suggestedInternalLinks: articleContent.suggestedInternalLinks,
          suggestedExternalReferences: articleContent.suggestedExternalReferences,
          imagePlacementRecommendations:
            articleContent.imagePlacementRecommendations,
          model: modelId,
          targetWordCount: result.input.targetWordCount,
          wordCount: countArticleWords(articleContent.bodyMarkdown),
        },
      });

      await transaction.articleGenerationJob.update({
        where: { id: job.id },
        data: { status: "completed", completedAt: new Date() },
      });
      if (completion.usage.totalTokens !== null) {
        await transaction.aIUsage.create({
          data: {
            shopId: shop.id,
            generationJobId: job.id,
            model: modelId,
            promptTokens: completion.usage.promptTokens,
            completionTokens: completion.usage.completionTokens,
            totalTokens: completion.usage.totalTokens,
          },
        });
      }
      await transaction.activityLog.create({
        data: {
          shopId: shop.id,
          action: "article.generated",
          details: { articleId: created.id, model: modelId },
        },
      });

      return created;
    });

    return redirect(
      `/app/content-studio?article=${encodeURIComponent(article.id)}&notice=generated`,
    );
  }

  if (intent === "save-article") {
    const id = formString(formData, "articleId");
    const title = formString(formData, "title");
    const h1 = formString(formData, "h1");
    const excerpt = formString(formData, "excerpt");
    const metaTitle = formString(formData, "metaTitle");
    const metaDescription = formString(formData, "metaDescription");
    const focusKeyphrase = formString(formData, "focusKeyphrase");
    const bodyMarkdown = formString(formData, "bodyMarkdown");
    const tags = listValue(formString(formData, "tags"), 30, 50);

    if (!id || !title || !h1 || !metaTitle || !focusKeyphrase || !bodyMarkdown) {
      return data<ActionData>(
        { ok: false, error: "Title, H1, meta title, focus keyphrase, and article body are required." },
        { status: 400 },
      );
    }
    if (
      title.length > 255 ||
      h1.length > 255 ||
      metaTitle.length > 255 ||
      metaDescription.length > 500 ||
      excerpt.length > 2000 ||
      focusKeyphrase.length > 150 ||
      bodyMarkdown.length > 100000 ||
      !tags
    ) {
      return data<ActionData>(
        { ok: false, error: "One or more article fields exceed their allowed length." },
        { status: 400 },
      );
    }

    const existingArticle = await db.generatedArticle.findFirst({
      where: { id, shopId: shop.id },
      select: {
        shopifyArticleGid: true,
        shopifyStatus: true,
        shopifyPublishedAt: true,
      },
    });
    if (!existingArticle) {
      return data<ActionData>(
        { ok: false, error: "Article not found for this store." },
        { status: 404 },
      );
    }
    const isShopifyLinked = existingArticle.shopifyArticleGid !== null;
    if (
      (isShopifyLinked &&
        !["draft", "published"].includes(existingArticle.shopifyStatus)) ||
      (!isShopifyLinked && existingArticle.shopifyStatus !== "not_created")
    ) {
      return data<ActionData>(
        { ok: false, error: "This article is being created or updated in Shopify. Try again after that operation is resolved." },
        { status: 409 },
      );
    }
    if (
      isShopifyLinked &&
      existingArticle.shopifyStatus === "published" &&
      !hasExplicitConfirmation(formString(formData, "confirmLiveUpdate"))
    ) {
      return data<ActionData>(
        { ok: false, error: "Confirm the live Shopify update before saving this published article." },
        { status: 400 },
      );
    }

    if (existingArticle.shopifyArticleGid) {
      try {
        const updatedArticle = await updateShopifyArticle(admin, {
          articleId: existingArticle.shopifyArticleGid,
          title,
          bodyMarkdown,
          summary: excerpt,
          tags,
          seoTitle: metaTitle,
          seoDescription: metaDescription,
          isPublished: existingArticle.shopifyStatus === "published",
        });
        if (updatedArticle.id !== existingArticle.shopifyArticleGid) {
          return data<ActionData>(
            { ok: false, error: "Shopify returned an unexpected article update." },
            { status: 502 },
          );
        }
      } catch (error) {
        if (error instanceof ShopifyContentApiError) {
          return data<ActionData>(
            {
              ok: false,
              error:
                error.code === "request" || error.code === "protocol"
                  ? `${error.message} Check Shopify Admin before retrying; the update may have succeeded.`
                  : error.message,
            },
            { status: error.code === "permission" ? 403 : 502 },
          );
        }
        if (
          error instanceof TypeError ||
          (error instanceof DOMException && error.name === "TimeoutError")
        ) {
          return data<ActionData>(
            {
              ok: false,
              error: "Shopify did not confirm the article update. Check Shopify Admin before retrying.",
            },
            { status: 502 },
          );
        }
        throw error;
      }
    }

    const result = await db.$transaction(async (transaction) => {
      const updated = await transaction.generatedArticle.updateMany({
        where: {
          id,
          shopId: shop.id,
          shopifyArticleGid: existingArticle.shopifyArticleGid,
          shopifyStatus: existingArticle.shopifyStatus,
        },
        data: {
          title,
          h1,
          excerpt,
          metaTitle,
          metaDescription,
          focusKeyphrase,
          bodyMarkdown,
          tags,
          wordCount: countArticleWords(bodyMarkdown),
          status: "edited",
          ...(existingArticle.shopifyStatus === "published"
            ? {}
            : { shopifyPublishedAt: null }),
        },
      });
      if (updated.count === 0) return false;

      await transaction.activityLog.create({
        data: {
          shopId: shop.id,
          action: isShopifyLinked ? "article.shopify.updated" : "article.edited",
          details: {
            articleId: id,
            ...(existingArticle.shopifyArticleGid
              ? { shopifyArticleGid: existingArticle.shopifyArticleGid }
              : {}),
            isPublished: existingArticle.shopifyStatus === "published",
          },
        },
      });
      return true;
    });

    if (!result) {
      return data<ActionData>(
        {
          ok: false,
          error: isShopifyLinked
            ? "Shopify was updated, but the article changed before the app could save its copy. Refresh and verify both versions."
            : "The article changed before it could be saved. Refresh and try again.",
        },
        { status: isShopifyLinked ? 409 : 404 },
      );
    }

    return redirect(
      `/app/content-studio?article=${encodeURIComponent(id)}&notice=${isShopifyLinked ? "shopify-updated" : "saved"}`,
    );
  }

  return data<ActionData>(
    { ok: false, error: "Unsupported content studio action." },
    { status: 400 },
  );
};

export default function ContentStudioPage() {
  const {
    modelCatalog,
    aiProvider,
    articles,
    selectedArticle,
    noEnabledModels,
    imageModelEnabled,
    blogs,
    blogError,
    defaultBlogGid,
    defaultAuthor,
    notice,
  } = useLoaderData<typeof loader>();
  const actionData = useActionData<ActionData>();
  const generated = notice === "generated";
  const saved = notice === "saved";
  const imageGenerated = notice === "image";
  const shopifyDraftCreated = notice === "shopify-draft";
  const shopifyArticlePublished = notice === "published";
  const shopifyArticleUpdated = notice === "shopify-updated";
  const shopifyArticleRepublished = notice === "republished";
  const selectedBlogId = blogs.some((blog) => blog.id === defaultBlogGid)
    ? defaultBlogGid
    : (blogs[0]?.id ?? "");
  const qualityChecks = selectedArticle
    ? analyzeArticleQuality({
        title: selectedArticle.title,
        metaTitle: selectedArticle.metaTitle,
        metaDescription: selectedArticle.metaDescription,
        focusKeyphrase: selectedArticle.focusKeyphrase,
        bodyMarkdown: selectedArticle.bodyMarkdown,
        targetWordCount: selectedArticle.targetWordCount,
      })
    : [];

  return (
    <s-page heading="AI content studio">
      {actionData?.ok ? (
        <s-banner tone="success">{actionData.message}</s-banner>
      ) : null}
      {actionData && !actionData.ok ? (
        <s-banner tone="critical">{actionData.error}</s-banner>
      ) : null}
      {generated ? <s-banner tone="success">Draft article generated.</s-banner> : null}
      {saved ? <s-banner tone="success">Article changes saved.</s-banner> : null}
      {imageGenerated ? (
        <s-banner tone="success">Featured image generated and uploaded to Shopify Files.</s-banner>
      ) : null}
      {shopifyDraftCreated ? (
        <s-banner tone="success">
          Shopify draft created. It is not published; review it in Shopify Admin before publishing.
        </s-banner>
      ) : null}
      {shopifyArticlePublished ? (
        <s-banner tone="success">Shopify article published.</s-banner>
      ) : null}
      {shopifyArticleUpdated ? (
        <s-banner tone="success">Shopify article updated.</s-banner>
      ) : null}
      {shopifyArticleRepublished ? (
        <s-banner tone="success">Shopify article update confirmed.</s-banner>
      ) : null}

      {modelCatalog.error ? (
        <s-banner tone="critical">
          Could not load the live Gemini model catalog: {modelCatalog.error}
        </s-banner>
      ) : null}
      {noEnabledModels ? (
        <s-banner tone="warning">
          No Gemini model is currently enabled for this Neon AI Gateway branch.
          {modelCatalog.models.some(
            (model) => model.unavailableReason === "paid_plan_required",
          )
            ? " Add prepaid AI Gateway credits in the Neon Console to enable generation."
            : " Check model availability and access in the Neon Console."}{" "}
          This page will not submit a paid model request until a model is enabled.
        </s-banner>
      ) : null}
      {!modelCatalog.error && !imageModelEnabled ? (
        <s-banner tone="warning">
          Featured image generation is unavailable because Neon AI Gateway model{" "}
          {IMAGE_GENERATION_TEXT_MODEL} is not enabled.
          {modelCatalog.imageModelUnavailableReason === "paid_plan_required"
            ? " Add prepaid AI Gateway credits in the Neon Console to enable it."
            : " Check model access in the Neon Console."}
        </s-banner>
      ) : null}

      <s-section heading="AI model and prompt settings">
        <Form method="post">
          <input type="hidden" name="intent" value="save-ai-settings" />
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <s-select
              label="Gemini model"
              name="model"
              value={aiProvider.model}
            >
              <s-option value="">Choose a live Gemini model</s-option>
              {modelCatalog.models.map((model) => (
                <s-option key={model.id} value={model.id}>
                  {model.id}
                  {model.enabled
                    ? ""
                    : model.unavailableReason === "paid_plan_required"
                      ? " (prepaid credits required)"
                      : " (not enabled)"}
                </s-option>
              ))}
            </s-select>
            <s-number-field
              label="Temperature"
              name="temperature"
              defaultValue={String(aiProvider.temperature)}
              min={0}
              max={2}
              step={0.1}
            ></s-number-field>
            <s-number-field
              label="Maximum output tokens"
              name="maxOutputTokens"
              defaultValue={String(aiProvider.maxOutputTokens)}
              min={256}
              max={8192}
              step={256}
            ></s-number-field>
            <s-number-field
              label="Retry count"
              name="retryCount"
              defaultValue={String(aiProvider.retryCount)}
              min={0}
              max={3}
              step={1}
            ></s-number-field>
          </s-grid>
          <s-text-area
            label="Custom system prompt"
            name="systemPrompt"
            defaultValue={aiProvider.systemPrompt}
            rows={4}
            maxLength={MAX_PROMPT_LENGTH}
          ></s-text-area>
          <s-text-area
            label="Blog generation prompt"
            name="blogGenerationPrompt"
            defaultValue={aiProvider.blogGenerationPrompt}
            rows={4}
            maxLength={MAX_PROMPT_LENGTH}
          ></s-text-area>
          <s-button variant="primary" type="submit">
            Save AI settings
          </s-button>
        </Form>
      </s-section>

      <s-section heading="Generate an article draft">
        <s-paragraph>
          Generation uses only the supplied brief and available model knowledge.
          No live keyword volumes, rankings, or competitor metrics are connected.
        </s-paragraph>
        <Form method="post">
          <input type="hidden" name="intent" value="generate-article" />
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <s-text-field
              label="Primary focus keyphrase"
              name="focusKeyword"
              maxLength={150}
              required
            ></s-text-field>
            <s-text-field
              label="Secondary keywords (comma or newline separated)"
              name="secondaryKeywords"
              maxLength={1000}
            ></s-text-field>
            <s-select
              label="Search intent"
              name="searchIntent"
              value="informational"
            >
              <s-option value="informational">Informational</s-option>
              <s-option value="commercial">Commercial</s-option>
              <s-option value="transactional">Transactional</s-option>
              <s-option value="navigational">Navigational</s-option>
              <s-option value="unspecified">Unspecified</s-option>
            </s-select>
            <s-number-field
              label="Target word count"
              name="targetWordCount"
              defaultValue="1500"
              min={500}
              max={4000}
              step={100}
              required
            ></s-number-field>
            <s-text-field
              label="Target country"
              name="targetCountry"
              maxLength={80}
            ></s-text-field>
            <s-text-field
              label="Target location"
              name="targetLocation"
              maxLength={120}
            ></s-text-field>
            <s-text-field
              label="Target audience"
              name="targetAudience"
              maxLength={200}
            ></s-text-field>
            <s-text-field
              label="Content category"
              name="contentCategory"
              maxLength={120}
            ></s-text-field>
            <s-text-field
              label="Writing language"
              name="writingLanguage"
              defaultValue="English"
              maxLength={60}
              required
            ></s-text-field>
            <s-text-field
              label="Writing tone"
              name="writingTone"
              defaultValue="Helpful and professional"
              maxLength={60}
              required
            ></s-text-field>
            <s-text-area
              label="Competitor HTTPS URLs (up to five)"
              name="competitorUrls"
              rows={3}
            ></s-text-area>
            <s-text-area
              label="Reference HTTPS URLs (up to five)"
              name="referenceUrls"
              rows={3}
            ></s-text-area>
            <s-text-area
              label="Internal linking preferences"
              name="internalLinkPreferences"
              rows={3}
              maxLength={1000}
            ></s-text-area>
            <s-text-area
              label="Custom instructions"
              name="customInstructions"
              rows={3}
              maxLength={2000}
            ></s-text-area>
          </s-grid>
          <s-button
            variant="primary"
            type="submit"
            disabled={
              noEnabledModels || Boolean(modelCatalog.error) || !aiProvider.model
            }
          >
            Generate draft
          </s-button>
        </Form>
      </s-section>

      <s-section heading="Generated drafts">
        {articles.length ? (
          <s-unordered-list>
            {articles.map((article) => (
              <s-list-item key={article.id}>
                <s-link href={`/app/content-studio?article=${encodeURIComponent(article.id)}`}>
                  {article.title}
                </s-link>
                {" — "}
                <s-text>{new Date(article.createdAt).toLocaleDateString()}</s-text>
              </s-list-item>
            ))}
          </s-unordered-list>
        ) : (
          <s-paragraph>No articles have been generated for this store yet.</s-paragraph>
        )}
      </s-section>

      {selectedArticle ? (
        <s-section heading="Shopify publishing">
          {blogError ? (
            <s-banner tone="critical">
              Could not load this store&apos;s Shopify blogs: {blogError} If this is a permission error, update and reinstall the app to grant read_content, write_content, read_files, and write_files.
            </s-banner>
          ) : null}
          {selectedArticle.shopifyArticleGid ? (
            <>
              <s-paragraph>
                Shopify article status: {selectedArticle.shopifyStatus}. Changes saved in the article editor are sent to the linked Shopify article; published changes require confirmation.
              </s-paragraph>
              {selectedArticle.shopifyStatus === "draft" ? (
                <Form method="post">
                  <input
                    type="hidden"
                    name="intent"
                    value="publish-shopify-article"
                  />
                  <input
                    type="hidden"
                    name="articleId"
                    value={selectedArticle.id}
                  />
                  <s-checkbox
                    label="I reviewed this draft and confirm publishing it live."
                    name="confirmPublish"
                    value="yes"
                  ></s-checkbox>
                  <s-button variant="primary" type="submit">
                    Publish article now
                  </s-button>
                </Form>
              ) : null}
              {selectedArticle.shopifyStatus === "published" ? (
                <>
                  <s-paragraph>
                    This article is marked published. Changes made directly in Shopify Admin are not synchronized back to this app.
                  </s-paragraph>
                  <Form method="post">
                    <input
                      type="hidden"
                      name="intent"
                      value="republish-shopify-article"
                    />
                    <input
                      type="hidden"
                      name="articleId"
                      value={selectedArticle.id}
                    />
                    <s-checkbox
                      label="I confirm the linked article should remain published."
                      name="confirmRepublish"
                      value="yes"
                    ></s-checkbox>
                    <s-button variant="secondary" type="submit">
                      Confirm published status
                    </s-button>
                  </Form>
                </>
              ) : null}
              {selectedArticle.shopifyStatus === "publishing" ? (
                <s-banner tone="warning">
                  A publication request has not been confirmed. Check Shopify Admin before retrying to avoid duplicate or unintended changes.
                </s-banner>
              ) : null}
            </>
          ) : (
            <>
              {selectedArticle.shopifyStatus === "creating" ? (
                <s-banner tone="warning">
                  A draft creation request has not been confirmed. Check Shopify Admin before retrying; the app keeps this action locked to prevent duplicates.
                </s-banner>
              ) : null}
              {selectedArticle.featuredImageUrl ? (
                <s-image
                  src={selectedArticle.featuredImageUrl}
                  alt={selectedArticle.featuredImageAlt || selectedArticle.title}
                  aspectRatio="3/2"
                  objectFit="cover"
                  loading="lazy"
                ></s-image>
              ) : null}
              <Form method="post">
                <input
                  type="hidden"
                  name="intent"
                  value="generate-featured-image"
                />
                <input
                  type="hidden"
                  name="articleId"
                  value={selectedArticle.id}
                />
                <s-text-area
                  label="Visual direction (optional)"
                  name="promptDirection"
                  rows={3}
                  maxLength={1200}
                ></s-text-area>
                <s-text-field
                  label="Image alt text"
                  name="imageAltText"
                  defaultValue={
                    selectedArticle.featuredImageAlt || selectedArticle.title
                  }
                  maxLength={255}
                ></s-text-field>
                {selectedArticle.featuredImageUrl ? (
                  <s-checkbox
                    label="Replace the current featured image."
                    name="confirmReplace"
                    value="yes"
                  ></s-checkbox>
                ) : null}
                <s-button
                  variant="primary"
                  type="submit"
                  disabled={
                    !imageModelEnabled ||
                    Boolean(modelCatalog.error) ||
                    selectedArticle.shopifyStatus !== "not_created"
                  }
                >
                  {selectedArticle.featuredImageUrl
                    ? "Generate replacement image"
                    : "Generate featured image"}
                </s-button>
              </Form>
              {blogs.length ? (
                <Form method="post">
                  <input
                    type="hidden"
                    name="intent"
                    value="create-shopify-draft"
                  />
                  <input
                    type="hidden"
                    name="articleId"
                    value={selectedArticle.id}
                  />
                  <s-select
                    label="Shopify blog"
                    name="blogId"
                    value={selectedBlogId}
                  >
                    {blogs.map((blog) => (
                      <s-option key={blog.id} value={blog.id}>
                        {blog.title}
                      </s-option>
                    ))}
                  </s-select>
                  <s-paragraph>Draft author: {defaultAuthor}</s-paragraph>
                  <s-button
                    variant="primary"
                    type="submit"
                    disabled={
                      Boolean(blogError) ||
                      selectedArticle.shopifyStatus !== "not_created"
                    }
                  >
                    Create Shopify draft
                  </s-button>
                </Form>
              ) : !blogError ? (
                <s-paragraph>
                  Create a blog in Shopify Admin before creating a draft here.
                </s-paragraph>
              ) : null}
              <s-paragraph>
                Creating a Shopify draft does not publish it. Publication is a separate action that requires explicit confirmation.
              </s-paragraph>
            </>
          )}
        </s-section>
      ) : null}

      {selectedArticle ? (
        <s-section heading="Article editor">
          {selectedArticle.shopifyStatus !== "not_created" &&
          !["draft", "published"].includes(selectedArticle.shopifyStatus) ? (
            <s-banner tone="info">
              Editing is unavailable while this article has a Shopify operation in progress. Resolve the Shopify status before editing.
            </s-banner>
          ) : (
          <Form method="post">
            <input type="hidden" name="intent" value="save-article" />
            <input type="hidden" name="articleId" value={selectedArticle.id} />
            <s-grid gridTemplateColumns="1fr 1fr" gap="base">
              <s-text-field
                label="SEO title"
                name="title"
                defaultValue={selectedArticle.title}
                maxLength={255}
                required
              ></s-text-field>
              <s-text-field
                label="H1"
                name="h1"
                defaultValue={selectedArticle.h1}
                maxLength={255}
                required
              ></s-text-field>
              <s-text-field
                label="Meta title"
                name="metaTitle"
                defaultValue={selectedArticle.metaTitle}
                maxLength={255}
                required
              ></s-text-field>
              <s-text-field
                label="Focus keyphrase"
                name="focusKeyphrase"
                defaultValue={selectedArticle.focusKeyphrase}
                maxLength={150}
                required
              ></s-text-field>
              <s-text-area
                label="Excerpt"
                name="excerpt"
                defaultValue={selectedArticle.excerpt}
                rows={3}
                maxLength={2000}
              ></s-text-area>
              <s-text-area
                label="Meta description"
                name="metaDescription"
                defaultValue={selectedArticle.metaDescription}
                rows={3}
                maxLength={500}
              ></s-text-area>
              <s-text-field
                label="Tags (comma separated)"
                name="tags"
                defaultValue={selectedArticle.tags.join(", ")}
                maxLength={2000}
              ></s-text-field>
            </s-grid>
            <s-text-area
              label="Article content (Markdown)"
              name="bodyMarkdown"
              defaultValue={selectedArticle.bodyMarkdown}
              rows={24}
              maxLength={100000}
              required
            ></s-text-area>
            {selectedArticle.shopifyStatus === "published" ? (
              <s-checkbox
                label="I reviewed these changes and confirm updating the live Shopify article."
                name="confirmLiveUpdate"
                value="yes"
              ></s-checkbox>
            ) : null}
            <s-button variant="primary" type="submit">
              {selectedArticle.shopifyStatus === "published"
                ? "Update live article"
                : selectedArticle.shopifyStatus === "draft"
                  ? "Save Shopify draft edits"
                  : "Save article edits"}
            </s-button>
          </Form>
          )}

          <s-section heading="Content checks">
            <s-unordered-list>
              {qualityChecks.map((check) => (
                <s-list-item key={check.label}>
                  <s-text>{check.passed ? "Pass" : "Review"} — {check.label}:</s-text>
                  {" "}
                  <s-text>{check.detail}</s-text>
                </s-list-item>
              ))}
            </s-unordered-list>
            <s-paragraph>
              These are editorial checks only; they do not represent measured
              rankings or search performance.
            </s-paragraph>
          </s-section>
        </s-section>
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
