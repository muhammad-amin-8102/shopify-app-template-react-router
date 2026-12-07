export const MAX_KEYWORD_IMPORT_BYTES = 1_000_000;
export const MAX_KEYWORD_IMPORT_ROWS = 500;

export type ImportedKeyword = {
  keyword: string;
  normalized: string;
  targetUrl: string | null;
  countryCode: string;
  searchEngine: string;
  searchLanguage: string;
  intent: string | null;
  campaign: string | null;
  notes: string | null;
};

type CsvResult =
  | { ok: false; error: string }
  | { ok: true; keywords: ImportedKeyword[]; duplicates: number };

function parseCsvRows(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index];
    if (quoted) {
      if (character === '"' && csv[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"' && field.length === 0) {
      quoted = true;
    } else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && csv[index + 1] === "\n") index += 1;
      row.push(field);
      field = "";
      if (row.some((cell) => cell.trim())) rows.push(row);
      row = [];
    } else {
      field += character;
    }
  }

  if (quoted) throw new Error("CSV contains an unclosed quoted field.");
  row.push(field);
  if (row.some((cell) => cell.trim())) rows.push(row);
  return rows;
}

function validHttpsUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function normalizeKeywordText(keyword: string) {
  return keyword
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("en-US");
}

export function parseKeywordCsv(
  csv: string,
  defaultCountryCode: string | null,
): CsvResult {
  if (new TextEncoder().encode(csv).byteLength > MAX_KEYWORD_IMPORT_BYTES) {
    return { ok: false, error: "CSV must be 1 MB or smaller." };
  }

  let rows: string[][];
  try {
    rows = parseCsvRows(csv);
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "CSV could not be parsed.",
    };
  }

  if (rows.length < 2) {
    return { ok: false, error: "CSV must include a header and at least one keyword row." };
  }
  if (rows.length - 1 > MAX_KEYWORD_IMPORT_ROWS) {
    return {
      ok: false,
      error: `Import no more than ${MAX_KEYWORD_IMPORT_ROWS} keyword rows at a time.`,
    };
  }

  const headers = rows[0].map((header, index) =>
    header
      .replace(index === 0 ? /^\uFEFF/ : /$^/, "")
      .trim()
      .toLowerCase(),
  );
  const allowedHeaders = new Set([
    "keyword",
    "targeturl",
    "countrycode",
    "searchengine",
    "searchlanguage",
    "intent",
    "campaign",
    "notes",
  ]);
  if (
    headers[0] !== "keyword" ||
    new Set(headers).size !== headers.length ||
    headers.some((header) => !allowedHeaders.has(header))
  ) {
    return {
      ok: false,
      error:
        "CSV headers must start with keyword and may include targetUrl, countryCode, searchEngine, searchLanguage, intent, campaign, and notes.",
    };
  }

  const defaultCountry = (defaultCountryCode || "US").toUpperCase();
  if (!/^[A-Z]{2}$/.test(defaultCountry)) {
    return { ok: false, error: "The store's default country setting is invalid." };
  }

  const keywords: ImportedKeyword[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  for (const [rowIndex, cells] of rows.slice(1).entries()) {
    if (cells.length > headers.length) {
      return {
        ok: false,
        error: `CSV row ${rowIndex + 2} has more values than the header.`,
      };
    }
    const values = Object.fromEntries(
      headers.map((header, index) => [header, (cells[index] ?? "").trim()]),
    );
    const keyword = values.keyword ?? "";
    if (!keyword || keyword.length > 255) {
      return {
        ok: false,
        error: `CSV row ${rowIndex + 2} needs a keyword of 1–255 characters.`,
      };
    }

    const targetUrl = values.targeturl || null;
    const countryCode = (values.countrycode || defaultCountry).toUpperCase();
    const searchEngine = (values.searchengine || "google").toLowerCase();
    const searchLanguage = (values.searchlanguage || "en").toLowerCase();
    const intent = values.intent?.toLowerCase() || null;
    const campaign = values.campaign || null;
    const notes = values.notes || null;
    if (
      (targetUrl !== null &&
        (targetUrl.length > 2048 || !validHttpsUrl(targetUrl))) ||
      !/^[A-Z]{2}$/.test(countryCode) ||
      searchEngine !== "google" ||
      !/^[a-z]{2}(?:-[a-z]{2})?$/.test(searchLanguage) ||
      (intent !== null &&
        !["informational", "commercial", "transactional", "navigational"].includes(
          intent,
        )) ||
      (campaign !== null && campaign.length > 120) ||
      (notes !== null && notes.length > 2000)
    ) {
      return {
        ok: false,
        error: `CSV row ${rowIndex + 2} contains an unsupported or oversized value.`,
      };
    }

    const normalized = normalizeKeywordText(keyword);
    if (normalized.length > 255) {
      return {
        ok: false,
        error: `CSV row ${rowIndex + 2} expands beyond the 255-character normalized keyword limit.`,
      };
    }
    const uniqueKey = `${normalized}\u0000${countryCode}\u0000${searchEngine}`;
    if (seen.has(uniqueKey)) {
      duplicates += 1;
      continue;
    }
    seen.add(uniqueKey);
    keywords.push({
      keyword,
      normalized,
      targetUrl,
      countryCode,
      searchEngine,
      searchLanguage,
      intent,
      campaign,
      notes,
    });
  }

  return { ok: true, keywords, duplicates };
}

function csvCell(value: string | number | null) {
  const text = value === null ? "" : String(value);
  const safeText = /^[\s]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}

export function buildKeywordCsv(
  keywords: Array<ImportedKeyword & { latestPosition: number | null }>,
) {
  const headers = [
    "keyword",
    "targetUrl",
    "countryCode",
    "searchEngine",
    "searchLanguage",
    "intent",
    "campaign",
    "notes",
    "latestPosition",
  ];
  const rows = keywords.map((keyword) =>
    [
      keyword.keyword,
      keyword.targetUrl,
      keyword.countryCode,
      keyword.searchEngine,
      keyword.searchLanguage,
      keyword.intent,
      keyword.campaign,
      keyword.notes,
      keyword.latestPosition,
    ]
      .map(csvCell)
      .join(","),
  );
  return `\uFEFF${[headers.map(csvCell).join(","), ...rows].join("\r\n")}\r\n`;
}
