import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createGoogleAuthorizationUrl,
  hashOAuthState,
  parseSearchConsoleRows,
  SearchConsoleApiError,
} from "./search-console.server.ts";

test("Google authorization requests only read-only Search Console access", () => {
  const url = new URL(
    createGoogleAuthorizationUrl(
      {
        clientId: "client-id",
        clientSecret: "client-secret",
        redirectUri: "https://app.example/auth/search-console/callback",
      },
      "opaque-state",
    ),
  );
  assert.equal(
    url.searchParams.get("scope"),
    "https://www.googleapis.com/auth/webmasters.readonly",
  );
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("state"), "opaque-state");
});

test("hashes OAuth state without retaining its raw value", () => {
  const hash = hashOAuthState("one-time-state");
  assert.match(hash, /^[a-f\d]{64}$/);
  assert.notEqual(hash, "one-time-state");
});

test("parses real Search Console analytics metrics and rejects malformed rows", () => {
  assert.deepEqual(
    parseSearchConsoleRows({
      rows: [
        {
          keys: ["2026-01-02", "blue shoes", "https://store.example/shoes"],
          clicks: 4,
          impressions: 80,
          ctr: 0.05,
          position: 3.2,
        },
      ],
    }),
    [
      {
        date: "2026-01-02",
        query: "blue shoes",
        page: "https://store.example/shoes",
        clicks: 4,
        impressions: 80,
        clickThroughRate: 0.05,
        averagePosition: 3.2,
      },
    ],
  );
  assert.throws(
    () => parseSearchConsoleRows({ rows: [{ keys: ["bad"], clicks: -1 }] }),
    (error: unknown) =>
      error instanceof SearchConsoleApiError && error.code === "protocol",
  );
  assert.throws(
    () =>
      parseSearchConsoleRows({
        rows: [
          {
            keys: ["2026-02-31", "query", "https://store.example"],
            clicks: 0,
            impressions: 0,
            ctr: 0,
            position: 0,
          },
        ],
      }),
    (error: unknown) =>
      error instanceof SearchConsoleApiError && error.code === "protocol",
  );
});
