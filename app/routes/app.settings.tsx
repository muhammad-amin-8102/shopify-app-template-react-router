import {
  data,
  Form,
  useActionData,
  useLoaderData,
  type ActionFunctionArgs,
  type HeadersFunction,
  type LoaderFunctionArgs,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { CredentialEncryptionConfigError, encryptCredential } from "../credentials-encryption.server";
import db from "../db.server";
import { authenticate } from "../shopify.server";
import { registerShop } from "../shop-management.server";

const CREDENTIAL_PROVIDERS = {
  gemini: "Legacy Gemini provider credential",
  image: "Image provider",
  serp: "DataForSEO rank provider",
  other: "Other service",
} as const;

const CREDENTIAL_INPUT_PROVIDERS = {
  image: CREDENTIAL_PROVIDERS.image,
  serp: CREDENTIAL_PROVIDERS.serp,
  other: CREDENTIAL_PROVIDERS.other,
} as const;

type SettingsActionData =
  | { ok: true; message: string }
  | { ok: false; error: string };

type SettingsValidationResult =
  | { ok: false; error: string }
  | {
      ok: true;
      settings: {
        appName: string;
        timeZone: string;
        defaultCountry: string | null;
        defaultLanguage: string;
        currency: string | null;
        dateFormat: string;
        brandName: string | null;
        brandVoice: string | null;
        defaultAuthor: string | null;
        defaultBlogGid: string | null;
        brandPrimaryColor: string | null;
      };
    };

function formString(formData: FormData, name: string) {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function formRawString(formData: FormData, name: string) {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

function isCredentialProvider(
  provider: string,
): provider is keyof typeof CREDENTIAL_PROVIDERS {
  return Object.prototype.hasOwnProperty.call(CREDENTIAL_PROVIDERS, provider);
}

function isCredentialInputProvider(
  provider: string,
): provider is keyof typeof CREDENTIAL_INPUT_PROVIDERS {
  return Object.prototype.hasOwnProperty.call(
    CREDENTIAL_INPUT_PROVIDERS,
    provider,
  );
}

function optionalValue(value: string) {
  return value || null;
}

function validateSettings(formData: FormData): SettingsValidationResult {
  const invalid = (error: string): SettingsValidationResult => ({
    ok: false,
    error,
  });
  const settings = {
    appName: formString(formData, "appName"),
    timeZone: formString(formData, "timeZone"),
    defaultCountry: formString(formData, "defaultCountry").toUpperCase(),
    defaultLanguage: formString(formData, "defaultLanguage"),
    currency: formString(formData, "currency").toUpperCase(),
    dateFormat: formString(formData, "dateFormat"),
    brandName: formString(formData, "brandName"),
    brandVoice: formString(formData, "brandVoice"),
    defaultAuthor: formString(formData, "defaultAuthor"),
    defaultBlogGid: formString(formData, "defaultBlogGid"),
    brandPrimaryColor: formString(formData, "brandPrimaryColor"),
  };

  if (!settings.appName || settings.appName.length > 80) {
    return invalid("Application name is required and must be 80 characters or fewer.");
  }

  try {
    new Intl.DateTimeFormat("en", { timeZone: settings.timeZone });
  } catch {
    return invalid("Enter a valid IANA time zone, such as America/New_York.");
  }

  if (settings.defaultCountry && !/^[A-Z]{2}$/.test(settings.defaultCountry)) {
    return invalid("Default country must be a two-letter country code.");
  }
  if (!/^[a-z]{2}(?:-[A-Z]{2})?$/.test(settings.defaultLanguage)) {
    return invalid("Default language must use a locale such as en or en-US.");
  }
  if (settings.currency && !/^[A-Z]{3}$/.test(settings.currency)) {
    return invalid("Currency must be a three-letter ISO code.");
  }
  if (!["yyyy-MM-dd", "MM/dd/yyyy", "dd/MM/yyyy"].includes(settings.dateFormat)) {
    return invalid("Choose a supported date format.");
  }
  if (settings.brandName.length > 120 || settings.defaultAuthor.length > 120) {
    return invalid("Brand name and default author must be 120 characters or fewer.");
  }
  if (settings.brandVoice.length > 2000) {
    return invalid("Brand voice must be 2,000 characters or fewer.");
  }
  if (settings.defaultBlogGid.length > 255) {
    return invalid("Default blog reference must be 255 characters or fewer.");
  }
  if (
    settings.brandPrimaryColor &&
    !/^#[\da-f]{6}$/i.test(settings.brandPrimaryColor)
  ) {
    return invalid("Brand color must be a six-digit hex color, such as #0F6E56.");
  }

  return {
    ok: true,
    settings: {
      ...settings,
      defaultCountry: optionalValue(settings.defaultCountry),
      currency: optionalValue(settings.currency),
      brandName: optionalValue(settings.brandName),
      brandVoice: optionalValue(settings.brandVoice),
      defaultAuthor: optionalValue(settings.defaultAuthor),
      defaultBlogGid: optionalValue(settings.defaultBlogGid),
      brandPrimaryColor: optionalValue(settings.brandPrimaryColor),
    },
  };
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  if (!shop.settings) {
    throw new Error("Store settings are missing for the authenticated shop.");
  }
  const credentials = await db.shopCredential.findMany({
    where: { shopId: shop.id },
    select: { provider: true, createdAt: true },
    orderBy: { provider: "asc" },
  });

  return {
    shop: { domain: shop.domain },
    settings: shop.settings,
    credentials: credentials.map(({ provider, createdAt }) => ({
      provider,
      createdAt: createdAt.toISOString(),
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await registerShop(session.shop);
  const formData = await request.formData();
  const intent = formString(formData, "intent");

  if (intent === "save-settings") {
    const result = validateSettings(formData);
    if (result.ok === false) {
      return data<SettingsActionData>(
        { ok: false, error: result.error },
        { status: 400 },
      );
    }

    await db.$transaction([
      db.shopSettings.update({
        where: { shopId: shop.id },
        data: result.settings,
      }),
      db.activityLog.create({
        data: {
          shopId: shop.id,
          action: "settings.updated",
          details: { sections: ["general", "brand"] },
        },
      }),
    ]);

    return data<SettingsActionData>({
      ok: true,
      message: "Store settings saved.",
    });
  }

  if (intent === "save-credential") {
    const provider = formString(formData, "provider");
    const secret = formRawString(formData, "secret");

    if (!isCredentialInputProvider(provider)) {
      return data<SettingsActionData>(
        { ok: false, error: "Choose a supported credential provider." },
        { status: 400 },
      );
    }
    if (!secret || secret.length > 4096) {
      return data<SettingsActionData>(
        { ok: false, error: "Credential is required and must be 4,096 characters or fewer." },
        { status: 400 },
      );
    }

    let encrypted;
    try {
      encrypted = encryptCredential(secret);
    } catch (error) {
      if (error instanceof CredentialEncryptionConfigError) {
        return data<SettingsActionData>(
          {
            ok: false,
            error: "Credential encryption is not configured on the server. Set CREDENTIAL_ENCRYPTION_KEY before saving credentials.",
          },
          { status: 503 },
        );
      }
      throw error;
    }

    await db.$transaction([
      db.shopCredential.upsert({
        where: { shopId_provider: { shopId: shop.id, provider } },
        create: { shopId: shop.id, provider, ...encrypted },
        update: encrypted,
      }),
      db.activityLog.create({
        data: {
          shopId: shop.id,
          action: "credential.saved",
          details: { provider },
        },
      }),
    ]);

    return data<SettingsActionData>({
      ok: true,
      message: `${CREDENTIAL_PROVIDERS[provider]} credential saved securely.`,
    });
  }

  if (intent === "remove-credential") {
    const provider = formString(formData, "provider");
    if (!isCredentialProvider(provider)) {
      return data<SettingsActionData>(
        { ok: false, error: "Choose a supported credential provider." },
        { status: 400 },
      );
    }

    await db.$transaction(async (transaction) => {
      const deleted = await transaction.shopCredential.deleteMany({
        where: { shopId: shop.id, provider },
      });

      if (deleted.count > 0) {
        await transaction.activityLog.create({
          data: {
            shopId: shop.id,
            action: "credential.removed",
            details: { provider },
          },
        });
      }
    });

    return data<SettingsActionData>({
      ok: true,
      message: "Credential removed.",
    });
  }

  return data<SettingsActionData>(
    { ok: false, error: "Unsupported settings action." },
    { status: 400 },
  );
};

export default function SettingsPage() {
  const { shop, settings, credentials } = useLoaderData<typeof loader>();
  const actionData = useActionData<SettingsActionData>();
  const credentialByProvider = new Map(
    credentials.map((credential) => [
      credential.provider,
      credential.createdAt,
    ] as const),
  );

  return (
    <s-page heading="Store settings">
      {actionData?.ok ? (
        <s-banner tone="success">{actionData.message}</s-banner>
      ) : null}
      {actionData && !actionData.ok ? (
        <s-banner tone="critical">{actionData.error}</s-banner>
      ) : null}

      <s-section heading="Store">
        <s-paragraph>
          Settings and credentials are scoped to <s-text>{shop.domain}</s-text>.
          Other Shopify stores cannot access them.
        </s-paragraph>
      </s-section>

      <s-section heading="General and brand settings">
        <Form method="post">
          <input type="hidden" name="intent" value="save-settings" />
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <s-text-field
              label="Application name"
              name="appName"
              value={settings.appName}
              maxLength={80}
              required
            ></s-text-field>
            <s-text-field
              label="Time zone"
              name="timeZone"
              value={settings.timeZone}
              placeholder="America/New_York"
              required
            ></s-text-field>
            <s-text-field
              label="Default country code"
              name="defaultCountry"
              value={settings.defaultCountry ?? ""}
              maxLength={2}
              placeholder="US"
            ></s-text-field>
            <s-text-field
              label="Default language"
              name="defaultLanguage"
              value={settings.defaultLanguage}
              placeholder="en"
              required
            ></s-text-field>
            <s-text-field
              label="Currency code"
              name="currency"
              value={settings.currency ?? ""}
              maxLength={3}
              placeholder="USD"
            ></s-text-field>
            <s-select
              label="Date format"
              name="dateFormat"
              value={settings.dateFormat}
            >
              <s-option value="yyyy-MM-dd">YYYY-MM-DD</s-option>
              <s-option value="MM/dd/yyyy">MM/DD/YYYY</s-option>
              <s-option value="dd/MM/yyyy">DD/MM/YYYY</s-option>
            </s-select>
            <s-text-field
              label="Brand name"
              name="brandName"
              value={settings.brandName ?? ""}
              maxLength={120}
            ></s-text-field>
            <s-text-field
              label="Default article author"
              name="defaultAuthor"
              value={settings.defaultAuthor ?? ""}
              maxLength={120}
            ></s-text-field>
            <s-text-field
              label="Default Shopify blog GID"
              name="defaultBlogGid"
              value={settings.defaultBlogGid ?? ""}
              placeholder="gid://shopify/Blog/..."
              maxLength={255}
            ></s-text-field>
            <s-color-field
              label="Brand primary color"
              name="brandPrimaryColor"
              value={settings.brandPrimaryColor ?? "#008060"}
            ></s-color-field>
          </s-grid>
          <s-text-area
            label="Brand voice"
            name="brandVoice"
            value={settings.brandVoice ?? ""}
            rows={4}
            maxLength={2000}
          ></s-text-area>
          <s-button variant="primary" type="submit">
            Save settings
          </s-button>
        </Form>
      </s-section>

      <s-section heading="Third-party API credentials">
        <s-paragraph>
          Credentials are encrypted on the server before they are stored. Their
          values are never sent back to this page or written to activity logs.
          Gemini model access uses the server-side Neon AI Gateway
          configuration. Existing Gemini provider credentials are retained
          for compatibility but are not used by the content studio.
        </s-paragraph>
        <s-paragraph>
          For DataForSEO ranking checks, save a JSON object with the API login
          and password. Each manual check submits one paid request; checks are
          never scheduled automatically.
        </s-paragraph>
        <Form method="post">
          <input type="hidden" name="intent" value="save-credential" />
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <s-select label="Provider" name="provider" value="image">
              <s-option value="image">Image provider</s-option>
              <s-option value="serp">DataForSEO rank provider</s-option>
              <s-option value="other">Other service</s-option>
            </s-select>
            <s-password-field
              label="API credential"
              name="secret"
              placeholder='{"login":"...","password":"..."}'
              autocomplete="new-password"
              minLength={1}
              maxLength={4096}
              required
            ></s-password-field>
          </s-grid>
          <s-button variant="primary" type="submit">
            Save credential
          </s-button>
        </Form>

        <s-heading>Configured credentials</s-heading>
        {Object.entries(CREDENTIAL_PROVIDERS).map(([provider, label]) => {
          const createdAt = credentialByProvider.get(provider);

          return (
            <s-box
              key={provider}
              padding="base"
              background="subdued"
              borderRadius="base"
            >
              <s-stack direction="inline" gap="base" alignItems="center">
                <s-text>
                  {label}: {createdAt ? "Configured" : "Not configured"}
                </s-text>
                {createdAt ? (
                  <>
                    <s-text color="subdued">
                      Saved {new Date(createdAt).toLocaleDateString()}
                    </s-text>
                    <Form method="post">
                      <input
                        type="hidden"
                        name="intent"
                        value="remove-credential"
                      />
                      <input type="hidden" name="provider" value={provider} />
                      <s-button type="submit" variant="tertiary">
                        Remove
                      </s-button>
                    </Form>
                  </>
                ) : null}
              </s-stack>
            </s-box>
          );
        })}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
