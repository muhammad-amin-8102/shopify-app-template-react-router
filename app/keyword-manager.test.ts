import assert from "node:assert/strict";
import { test } from "node:test";
import { buildKeywordCsv, parseKeywordCsv } from "./keyword-manager.ts";

test("parses quoted CSV, normalizes duplicates, and applies the store country", () => {
  const result = parseKeywordCsv(
    'keyword,targetUrl,campaign,notes\r\n"  Blue, green shoes  ",https://store.example/products/shoes,"Fall, 2026","Quoted ""note"""\r\n"blue, green shoes",https://store.example/products/shoes,Fall,Duplicate',
    "ca",
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.keywords.length, 1);
  assert.equal(result.duplicates, 1);
  assert.equal(result.keywords[0].keyword, "Blue, green shoes");
  assert.equal(result.keywords[0].normalized, "blue, green shoes");
  assert.equal(result.keywords[0].countryCode, "CA");
  assert.equal(result.keywords[0].campaign, "Fall, 2026");
  assert.equal(result.keywords[0].notes, 'Quoted "note"');
});

test("rejects malformed, unsupported, or unsafe CSV input", () => {
  assert.equal(
    parseKeywordCsv('keyword\n"unclosed', "US").ok,
    false,
  );
  assert.equal(
    parseKeywordCsv("keyword,searchVolume\nshoes,100", "US").ok,
    false,
  );
  assert.equal(
    parseKeywordCsv("keyword,targetUrl\nshoes,http://store.example", "US").ok,
    false,
  );
});

test("rejects normalized keywords that exceed the database field limit", () => {
  const result = parseKeywordCsv(
    `keyword\n"${"ﬃ".repeat(100)}"`,
    "US",
  );
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.error, /normalized keyword limit/);
  }
});

test("exports quoted keyword values and neutralizes spreadsheet formulas", () => {
  const result = parseKeywordCsv(
    "keyword,targetUrl\n=IMPORTXML,https://store.example",
    "US",
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const csv = buildKeywordCsv([
    { ...result.keywords[0], latestPosition: null },
  ]);
  assert.match(csv, /"'=IMPORTXML"/);
  assert.match(csv, /"https:\/\/store\.example"/);
});
