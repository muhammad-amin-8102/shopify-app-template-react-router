import assert from "node:assert/strict";
import { test } from "node:test";
import {
  generateChatCompletion,
  listGeminiModels,
} from "./ai-gateway.server.ts";

test("Neon AI Gateway lists Gemini models and records completion usage", async () => {
  const originalFetch = globalThis.fetch;
  const originalBaseUrl = process.env.NEON_AI_GATEWAY_BASE_URL;
  const originalToken = process.env.NEON_AI_GATEWAY_TOKEN;
  const requests: { url: string; body?: string }[] = [];

  process.env.NEON_AI_GATEWAY_BASE_URL = "https://gateway.example.test";
  process.env.NEON_AI_GATEWAY_TOKEN = "test-token";
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), "Bearer test-token");
    requests.push({
      url,
      body: typeof init?.body === "string" ? init.body : undefined,
    });

    if (url.endsWith("/v1/models")) {
      return Response.json({
        data: [
          { id: "gemini-2.5-flash", enabled: true },
          {
            id: "gemini-4-argon",
            enabled: false,
            unavailable_reason: "paid_plan_required",
          },
          { id: "openai/gpt-example", enabled: true },
        ],
      });
    }

    return Response.json({
      choices: [{ message: { content: "Generated response" } }],
      usage: { prompt_tokens: 21, completion_tokens: 34, total_tokens: 55 },
    });
  };

  try {
    const models = await listGeminiModels();
    assert.deepEqual(models, [
      { id: "gemini-2.5-flash", enabled: true },
      {
        id: "gemini-4-argon",
        enabled: false,
        unavailableReason: "paid_plan_required",
      },
    ]);

    const completion = await generateChatCompletion({
      model: "gemini-4-argon",
      systemPrompt: "System",
      userPrompt: "User",
      temperature: 0.4,
      maxOutputTokens: 1024,
      retryCount: 0,
    });
    const requestBody = JSON.parse(requests[1].body ?? "{}") as Record<
      string,
      unknown
    >;

    assert.equal(completion.content, "Generated response");
    assert.deepEqual(completion.usage, {
      promptTokens: 21,
      completionTokens: 34,
      totalTokens: 55,
    });
    assert.equal(requests.length, 2);
    assert.equal(requestBody.model, "gemini-4-argon");
    assert.equal("temperature" in requestBody, false);
    assert.equal(requestBody.max_tokens, 1024);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBaseUrl === undefined) {
      delete process.env.NEON_AI_GATEWAY_BASE_URL;
    } else {
      process.env.NEON_AI_GATEWAY_BASE_URL = originalBaseUrl;
    }
    if (originalToken === undefined) {
      delete process.env.NEON_AI_GATEWAY_TOKEN;
    } else {
      process.env.NEON_AI_GATEWAY_TOKEN = originalToken;
    }
  }
});
