import { createHash, randomBytes } from "node:crypto";
import { decryptCredential, encryptCredential } from "./credentials-encryption.server.ts";
import db from "./db.server.ts";

const GOOGLE_READONLY_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_API_ROOT = "https://www.googleapis.com/webmasters/v3";
const ANALYTICS_ROW_LIMIT = 25_000;

export class SearchConsoleApiError extends Error {
  readonly code: "configuration" | "authorization" | "request" | "protocol";

  constructor(
    code: SearchConsoleApiError["code"],
    message: string,
  ) {
    super(message);
    this.name = "SearchConsoleApiError";
    this.code = code;
  }
}

type GoogleOAuthConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

type StoredTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

export type SearchConsoleSite = {
  siteUrl: string;
  permissionLevel: string;
};

export type SearchConsoleRow = {
  date: string;
  query: string;
  page: string;
  clicks: number;
  impressions: number;
  clickThroughRate: number;
  averagePosition: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getGoogleOAuthConfig(): GoogleOAuthConfig {
  const clientId = process.env.GOOGLE_SEARCH_CONSOLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_SEARCH_CONSOLE_REDIRECT_URI?.trim();
  if (!clientId || !clientSecret || !redirectUri) {
    throw new SearchConsoleApiError(
      "configuration",
      "Configure GOOGLE_SEARCH_CONSOLE_CLIENT_ID, GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET, and GOOGLE_SEARCH_CONSOLE_REDIRECT_URI on the app server.",
    );
  }
  let parsedRedirectUri: URL;
  try {
    parsedRedirectUri = new URL(redirectUri);
  } catch {
    throw new SearchConsoleApiError(
      "configuration",
      "GOOGLE_SEARCH_CONSOLE_REDIRECT_URI must be a valid absolute URL.",
    );
  }
  const localHttp =
    parsedRedirectUri.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(parsedRedirectUri.hostname);
  if (parsedRedirectUri.protocol !== "https:" && !localHttp) {
    throw new SearchConsoleApiError(
      "configuration",
      "The Google Search Console redirect URI must use HTTPS except on localhost.",
    );
  }
  return { clientId, clientSecret, redirectUri: parsedRedirectUri.toString() };
}

export function createOAuthState() {
  return randomBytes(32).toString("base64url");
}

export function hashOAuthState(state: string) {
  return createHash("sha256").update(state).digest("hex");
}

export function createGoogleAuthorizationUrl(
  config: GoogleOAuthConfig,
  state: string,
) {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_READONLY_SCOPE);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", state);
  return url.toString();
}

async function postForm(
  url: string,
  values: Record<string, string>,
  fetcher: typeof fetch,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(values),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    if (
      error instanceof TypeError ||
      (error instanceof DOMException && error.name === "TimeoutError")
    ) {
      throw new SearchConsoleApiError(
        "request",
        "Could not reach Google. Check the provider status and try again.",
      );
    }
    throw error;
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new SearchConsoleApiError(
      "protocol",
      "Google returned an unreadable response.",
    );
  }
  if (!response.ok) {
    throw new SearchConsoleApiError(
      response.status === 401 || response.status === 403
        ? "authorization"
        : "request",
      "Google rejected the Search Console request. Reconnect the Google account and verify property access.",
    );
  }
  return body;
}

function tokensFromResponse(value: unknown, existingRefreshToken?: string): StoredTokens {
  if (
    !isRecord(value) ||
    typeof value.access_token !== "string" ||
    typeof value.expires_in !== "number" ||
    !Number.isFinite(value.expires_in) ||
    value.expires_in <= 0
  ) {
    throw new SearchConsoleApiError(
      "protocol",
      "Google returned an incomplete OAuth token response.",
    );
  }
  const refreshToken =
    typeof value.refresh_token === "string" && value.refresh_token
      ? value.refresh_token
      : existingRefreshToken;
  if (!refreshToken) {
    throw new SearchConsoleApiError(
      "authorization",
      "Google did not issue a refresh token. Reconnect and approve offline access.",
    );
  }
  return {
    accessToken: value.access_token,
    refreshToken,
    expiresAt: Date.now() + value.expires_in * 1000,
  };
}

export async function exchangeGoogleAuthorizationCode(
  code: string,
  fetcher: typeof fetch = fetch,
) {
  const config = getGoogleOAuthConfig();
  const body = await postForm(
    GOOGLE_TOKEN_ENDPOINT,
    {
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: config.redirectUri,
    },
    fetcher,
  );
  return tokensFromResponse(body);
}

function readStoredTokens(secret: string): StoredTokens {
  let value: unknown;
  try {
    value = JSON.parse(secret);
  } catch {
    throw new SearchConsoleApiError(
      "protocol",
      "The encrypted Search Console token record is invalid. Disconnect and reconnect the account.",
    );
  }
  if (
    !isRecord(value) ||
    typeof value.accessToken !== "string" ||
    typeof value.refreshToken !== "string" ||
    typeof value.expiresAt !== "number"
  ) {
    throw new SearchConsoleApiError(
      "protocol",
      "The encrypted Search Console token record is incomplete. Disconnect and reconnect the account.",
    );
  }
  return {
    accessToken: value.accessToken,
    refreshToken: value.refreshToken,
    expiresAt: value.expiresAt,
  };
}

export async function storeSearchConsoleTokens(shopId: string, tokens: StoredTokens) {
  const encrypted = encryptCredential(JSON.stringify(tokens));
  await db.shopCredential.upsert({
    where: { shopId_provider: { shopId, provider: "search-console" } },
    create: { shopId, provider: "search-console", ...encrypted },
    update: encrypted,
  });
}

export async function getSearchConsoleAccessToken(
  shopId: string,
  fetcher: typeof fetch = fetch,
) {
  const stored = await db.shopCredential.findUnique({
    where: { shopId_provider: { shopId, provider: "search-console" } },
    select: { encryptedSecret: true, iv: true, authTag: true },
  });
  if (!stored) {
    throw new SearchConsoleApiError(
      "authorization",
      "Connect a Google account with Search Console access first.",
    );
  }
  const tokens = readStoredTokens(decryptCredential(stored));
  if (tokens.expiresAt > Date.now() + 60_000) return tokens.accessToken;

  const config = getGoogleOAuthConfig();
  const refreshed = tokensFromResponse(
    await postForm(
      GOOGLE_TOKEN_ENDPOINT,
      {
        client_id: config.clientId,
        client_secret: config.clientSecret,
        grant_type: "refresh_token",
        refresh_token: tokens.refreshToken,
      },
      fetcher,
    ),
    tokens.refreshToken,
  );
  await storeSearchConsoleTokens(shopId, refreshed);
  return refreshed.accessToken;
}

async function getGoogleJson(
  url: string,
  accessToken: string,
  init: RequestInit,
  fetcher: typeof fetch,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url, {
      ...init,
      headers: {
        ...init.headers,
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    if (
      error instanceof TypeError ||
      (error instanceof DOMException && error.name === "TimeoutError")
    ) {
      throw new SearchConsoleApiError(
        "request",
        "Could not reach Google. Check the provider status and try again.",
      );
    }
    throw error;
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new SearchConsoleApiError(
      "protocol",
      "Google returned an unreadable response.",
    );
  }
  if (!response.ok) {
    throw new SearchConsoleApiError(
      response.status === 401 || response.status === 403
        ? "authorization"
        : "request",
      "Google rejected the Search Console request. Reconnect the Google account and verify property access.",
    );
  }
  return body;
}

export async function listSearchConsoleSites(
  shopId: string,
  fetcher: typeof fetch = fetch,
): Promise<SearchConsoleSite[]> {
  const accessToken = await getSearchConsoleAccessToken(shopId, fetcher);
  const body = await getGoogleJson(
    `${GOOGLE_API_ROOT}/sites`,
    accessToken,
    { method: "GET" },
    fetcher,
  );
  if (!isRecord(body) || !Array.isArray(body.siteEntry)) {
    throw new SearchConsoleApiError(
      "protocol",
      "Google returned an incomplete Search Console property list.",
    );
  }
  const sites: SearchConsoleSite[] = [];
  for (const site of body.siteEntry) {
    if (
      isRecord(site) &&
      typeof site.siteUrl === "string" &&
      typeof site.permissionLevel === "string"
    ) {
      sites.push({
        siteUrl: site.siteUrl,
        permissionLevel: site.permissionLevel,
      });
    }
  }
  return sites;
}

export function parseSearchConsoleRows(value: unknown): SearchConsoleRow[] {
  if (!isRecord(value) || !Array.isArray(value.rows)) {
    throw new SearchConsoleApiError(
      "protocol",
      "Google returned an incomplete Search Console analytics response.",
    );
  }
  if (value.rows.length >= ANALYTICS_ROW_LIMIT) {
    throw new SearchConsoleApiError(
      "request",
      "This date range exceeds the 25,000-row sync limit. Choose a shorter range and try again.",
    );
  }
  const rows: SearchConsoleRow[] = [];
  for (const row of value.rows) {
    const date =
      isRecord(row) &&
      Array.isArray(row.keys) &&
      typeof row.keys[0] === "string"
        ? row.keys[0]
        : "";
    const parsedDate = new Date(`${date}T00:00:00.000Z`);
    let pageUrlIsValid = false;
    if (isRecord(row) && Array.isArray(row.keys) && typeof row.keys[2] === "string") {
      try {
        const pageUrl = new URL(row.keys[2]);
        pageUrlIsValid =
          ["http:", "https:"].includes(pageUrl.protocol) &&
          !pageUrl.username &&
          !pageUrl.password;
      } catch {
        pageUrlIsValid = false;
      }
    }
    if (
      !isRecord(row) ||
      !Array.isArray(row.keys) ||
      row.keys.length !== 3 ||
      typeof row.keys[0] !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(row.keys[0]) ||
      !Number.isFinite(parsedDate.getTime()) ||
      parsedDate.toISOString().slice(0, 10) !== row.keys[0] ||
      typeof row.keys[1] !== "string" ||
      row.keys[1].length > 1000 ||
      typeof row.keys[2] !== "string" ||
      row.keys[2].length > 2048 ||
      !pageUrlIsValid ||
      typeof row.clicks !== "number" ||
      !Number.isInteger(row.clicks) ||
      row.clicks < 0 ||
      typeof row.impressions !== "number" ||
      !Number.isInteger(row.impressions) ||
      row.impressions < 0 ||
      row.clicks > row.impressions ||
      typeof row.ctr !== "number" ||
      !Number.isFinite(row.ctr) ||
      row.ctr < 0 ||
      row.ctr > 1 ||
      typeof row.position !== "number" ||
      !Number.isFinite(row.position) ||
      row.position < 0
    ) {
      throw new SearchConsoleApiError(
        "protocol",
        "Google returned an invalid Search Console analytics row.",
      );
    }
    rows.push({
      date,
      query: row.keys[1],
      page: row.keys[2],
      clicks: row.clicks,
      impressions: row.impressions,
      clickThroughRate: row.ctr,
      averagePosition: row.position,
    });
  }
  return rows;
}

export async function querySearchConsoleAnalytics(
  shopId: string,
  propertyUrl: string,
  startDate: string,
  endDate: string,
  fetcher: typeof fetch = fetch,
) {
  const accessToken = await getSearchConsoleAccessToken(shopId, fetcher);
  const response = await getGoogleJson(
    `${GOOGLE_API_ROOT}/sites/${encodeURIComponent(propertyUrl)}/searchAnalytics/query`,
    accessToken,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        startDate,
        endDate,
        dimensions: ["date", "query", "page"],
        rowLimit: ANALYTICS_ROW_LIMIT,
        dataState: "final",
      }),
    },
    fetcher,
  );
  return parseSearchConsoleRows(response);
}
