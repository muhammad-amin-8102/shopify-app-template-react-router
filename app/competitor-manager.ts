function hostname(value: string) {
  try {
    const candidate = value.includes("://") ? value : `https://${value}`;
    const url = new URL(candidate);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    ) {
      return null;
    }
    return url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function normalizeCompetitorDomain(value: string) {
  const parsed = hostname(value.trim());
  if (
    !parsed ||
    parsed.length > 255 ||
    !parsed.includes(".") ||
    !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d-]{2,63}$/i.test(parsed)
  ) {
    return null;
  }
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    if (url.pathname !== "/" || url.search || url.hash || url.port) return null;
  } catch {
    return null;
  }
  return parsed;
}

export function matchesCompetitorDomain(
  resultDomain: string,
  competitorDomain: string,
) {
  const result = hostname(resultDomain);
  const competitor = normalizeCompetitorDomain(competitorDomain);
  return Boolean(
    result &&
      competitor &&
      (result === competitor || result.endsWith(`.${competitor}`)),
  );
}
