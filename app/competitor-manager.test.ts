import assert from "node:assert/strict";
import { test } from "node:test";
import {
  matchesCompetitorDomain,
  normalizeCompetitorDomain,
} from "./competitor-manager.ts";

test("normalizes competitor domains and rejects URL paths or credentials", () => {
  assert.equal(
    normalizeCompetitorDomain("https://www.Example.com/"),
    "example.com",
  );
  assert.equal(normalizeCompetitorDomain("example.com"), "example.com");
  assert.equal(normalizeCompetitorDomain("example.com/blog"), null);
  assert.equal(normalizeCompetitorDomain("https://user:pass@example.com"), null);
});

test("matches competitor hostnames without matching lookalike domains", () => {
  assert.equal(matchesCompetitorDomain("www.example.com", "example.com"), true);
  assert.equal(matchesCompetitorDomain("shop.example.com", "example.com"), true);
  assert.equal(matchesCompetitorDomain("notexample.com", "example.com"), false);
});
