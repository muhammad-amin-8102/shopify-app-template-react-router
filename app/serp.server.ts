export type DataForSeoCredentials = {
  login: string;
  password: string;
};

export type SerpKeywordInput = {
  keyword: string;
  targetUrl: string | null;
  countryCode: string;
  searchLanguage: string;
};

export type SerpRankingResult = {
  position: number | null;
  resultUrl: string | null;
};

export type SerpOrganicResult = {
  position: number;
  domain: string;
  url: string;
  title: string | null;
};

export class SerpProviderError extends Error {
  readonly code: "configuration" | "request" | "protocol" | "target";

  constructor(
    code: SerpProviderError["code"],
    message: string,
  ) {
    super(message);
    this.name = "SerpProviderError";
    this.code = code;
  }
}

export function parseDataForSeoCredentials(value: string): DataForSeoCredentials {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new SerpProviderError(
      "configuration",
      "Configure DataForSEO credentials as a JSON object with login and password fields.",
    );
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("login" in parsed) ||
    !("password" in parsed) ||
    typeof parsed.login !== "string" ||
    typeof parsed.password !== "string" ||
    !parsed.login.trim() ||
    !parsed.password
  ) {
    throw new SerpProviderError(
      "configuration",
      "Configure DataForSEO credentials as a JSON object with login and password fields.",
    );
  }
  return { login: parsed.login.trim(), password: parsed.password };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizedHostname(value: string) {
  try {
    return new URL(value).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

function locationName(countryCode: string) {
  const name = new Intl.DisplayNames(["en"], { type: "region" }).of(
    countryCode.toUpperCase(),
  );
  if (!name || name.toUpperCase() === countryCode.toUpperCase()) {
    throw new SerpProviderError(
      "configuration",
      "Choose a supported two-letter country code before checking rankings.",
    );
  }
  return name;
}

export async function fetchDataForSeoOrganicResults(
  credentials: DataForSeoCredentials,
  keyword: SerpKeywordInput,
  fetcher: typeof fetch = fetch,
): Promise<SerpOrganicResult[]> {
  let response: Response;
  try {
    response = await fetcher(
      "https://api.dataforseo.com/v3/serp/google/organic/live/advanced",
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${credentials.login}:${credentials.password}`).toString("base64")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([
          {
            keyword: keyword.keyword,
            location_name: locationName(keyword.countryCode),
            language_code: keyword.searchLanguage,
            device: "desktop",
            depth: 10,
          },
        ]),
        signal: AbortSignal.timeout(30_000),
      },
    );
  } catch (error) {
    if (
      error instanceof TypeError ||
      (error instanceof DOMException && error.name === "TimeoutError")
    ) {
      throw new SerpProviderError(
        "request",
        "Could not reach DataForSEO. Check the provider status and try again.",
      );
    }
    throw error;
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new SerpProviderError(
      "protocol",
      "DataForSEO returned an unreadable response.",
    );
  }
  if (!response.ok || !isRecord(payload) || !Array.isArray(payload.tasks)) {
    throw new SerpProviderError(
      "request",
      "DataForSEO could not complete the ranking request. Verify the provider account and request settings.",
    );
  }
  const task = payload.tasks[0];
  if (
    !isRecord(task) ||
    typeof task.status_code !== "number" ||
    task.status_code !== 20000
  ) {
    throw new SerpProviderError(
      "request",
      "DataForSEO reported a failed ranking task.",
    );
  }
  const results = task.result;
  if (!Array.isArray(results)) {
    throw new SerpProviderError(
      "protocol",
      "DataForSEO returned an incomplete ranking response.",
    );
  }
  const firstResult = results[0];
  if (!isRecord(firstResult)) {
    throw new SerpProviderError(
      "protocol",
      "DataForSEO returned an incomplete ranking response.",
    );
  }
  const items = firstResult.items;
  if (!Array.isArray(items)) {
    throw new SerpProviderError(
      "protocol",
      "DataForSEO returned an incomplete ranking response.",
    );
  }

  const organicResults: SerpOrganicResult[] = [];
  for (const item of items) {
    if (!isRecord(item)) {
      throw new SerpProviderError(
        "protocol",
        "DataForSEO returned an invalid search result item.",
      );
    }
    if (item.type !== "organic") {
      continue;
    }
    if (
      typeof item.url !== "string" ||
      item.url.length > 2048 ||
      !Number.isInteger(item.rank_group) ||
      Number(item.rank_group) < 1 ||
      Number(item.rank_group) > 10
    ) {
      throw new SerpProviderError(
        "protocol",
        "DataForSEO returned an incomplete organic search result.",
      );
    }
    const domain = normalizedHostname(item.url);
    if (!domain) {
      throw new SerpProviderError(
        "protocol",
        "DataForSEO returned an invalid organic result URL.",
      );
    }
    organicResults.push({
      position: Number(item.rank_group),
      domain,
      url: item.url,
      title: typeof item.title === "string" ? item.title.slice(0, 1000) : null,
    });
  }
  return organicResults;
}

export async function fetchDataForSeoRanking(
  credentials: DataForSeoCredentials,
  keyword: SerpKeywordInput,
  fetcher: typeof fetch = fetch,
): Promise<SerpRankingResult> {
  const targetHostname = keyword.targetUrl
    ? normalizedHostname(keyword.targetUrl)
    : null;
  if (!targetHostname) {
    throw new SerpProviderError(
      "target",
      "Set a valid target URL for this keyword before checking its SERP position.",
    );
  }
  const results = await fetchDataForSeoOrganicResults(credentials, keyword, fetcher);
  const match = results.find((result) => result.domain === targetHostname);
  return match
    ? { position: match.position, resultUrl: match.url }
    : { position: null, resultUrl: null };
}
