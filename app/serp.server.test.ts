import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fetchDataForSeoOrganicResults,
  fetchDataForSeoRanking,
  parseDataForSeoCredentials,
  SerpProviderError,
} from "./serp.server.ts";

test("validates encrypted DataForSEO credential payload shape", () => {
  assert.deepEqual(
    parseDataForSeoCredentials('{"login":"account","password":"secret"}'),
    { login: "account", password: "secret" },
  );
  assert.throws(
    () => parseDataForSeoCredentials("not-json"),
    (error: unknown) =>
      error instanceof SerpProviderError &&
      error.code === "configuration",
  );
});

test("stores the actual organic result for the target domain", async () => {
  let requestBody = "";
  const result = await fetchDataForSeoRanking(
    { login: "login", password: "password" },
    {
      keyword: "sample shoes",
      targetUrl: "https://www.store.example/products/shoes",
      countryCode: "US",
      searchLanguage: "en",
    },
    async (_input, init) => {
      requestBody = String(init?.body);
      return Response.json({
        tasks: [
          {
            status_code: 20000,
            result: [
              {
                items: [
                  {
                    type: "organic",
                    rank_group: 4,
                    url: "https://store.example/products/shoes",
                  },
                ],
              },
            ],
          },
        ],
      });
    },
  );

  assert.deepEqual(result, {
    position: 4,
    resultUrl: "https://store.example/products/shoes",
  });
  assert.deepEqual(JSON.parse(requestBody), [
    {
      keyword: "sample shoes",
      location_name: "United States",
      language_code: "en",
      device: "desktop",
      depth: 10,
    },
  ]);
});

test("returns validated organic results for competitor reports", async () => {
  const results = await fetchDataForSeoOrganicResults(
    { login: "login", password: "password" },
    {
      keyword: "sample shoes",
      targetUrl: null,
      countryCode: "US",
      searchLanguage: "en",
    },
    async () =>
      Response.json({
        tasks: [
          {
            status_code: 20000,
            result: [
              {
                items: [
                  {
                    type: "organic",
                    rank_group: 2,
                    url: "https://www.competitor.example/shoes",
                    title: "Competitor shoes",
                  },
                ],
              },
            ],
          },
        ],
      }),
  );
  assert.deepEqual(results, [
    {
      position: 2,
      domain: "competitor.example",
      url: "https://www.competitor.example/shoes",
      title: "Competitor shoes",
    },
  ]);
});

test("returns no rank only after a successful SERP response lacks the target", async () => {
  const result = await fetchDataForSeoRanking(
    { login: "login", password: "password" },
    {
      keyword: "sample shoes",
      targetUrl: "https://store.example",
      countryCode: "US",
      searchLanguage: "en",
    },
    async () =>
      Response.json({
        tasks: [
          {
            status_code: 20000,
            result: [{ items: [{ type: "organic", rank_group: 1, url: "https://other.example" }] }],
          },
        ],
      }),
  );

  assert.deepEqual(result, { position: null, resultUrl: null });
});

test("rejects malformed organic result items instead of reporting a false no-rank", async () => {
  await assert.rejects(
    fetchDataForSeoRanking(
      { login: "login", password: "password" },
      {
        keyword: "sample shoes",
        targetUrl: "https://store.example",
        countryCode: "US",
        searchLanguage: "en",
      },
      async () =>
        Response.json({
          tasks: [
            {
              status_code: 20000,
              result: [{ items: [{ type: "organic", url: "https://store.example" }] }],
            },
          ],
        }),
    ),
    (error: unknown) =>
      error instanceof SerpProviderError && error.code === "protocol",
  );
});

test("rejects SERP tasks without a successful numeric status code", async () => {
  await assert.rejects(
    fetchDataForSeoRanking(
      { login: "login", password: "password" },
      {
        keyword: "sample shoes",
        targetUrl: "https://store.example",
        countryCode: "US",
        searchLanguage: "en",
      },
      async () =>
        Response.json({
          tasks: [
            {
              status_code: "20000",
              result: [{ items: [] }],
            },
          ],
        }),
    ),
    (error: unknown) =>
      error instanceof SerpProviderError && error.code === "request",
  );
});
