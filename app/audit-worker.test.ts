import assert from "node:assert/strict";
import { test } from "node:test";
import {
  handleAuditTrigger,
  type AuditBatchSummary,
} from "./audit-worker.ts";

const summary: AuditBatchSummary = {
  enqueued: 3,
  completed: 3,
  failed: 0,
  superseded: 0,
  queued: 0,
};

function scheduledRequest() {
  return new Request("https://worker.example/", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-neon-trigger-invocation-id": "invocation-1",
    },
    body: JSON.stringify({
      version: 1,
      invocation_id: "invocation-1",
      trigger: {
        type: "schedule",
        id: "trigger-1",
        name: "hourly-article-audit",
      },
      data: { scheduled_at: "2026-11-14T02:00:00Z" },
    }),
  });
}

test("rejects scheduled audit requests without Neon trigger provenance", async () => {
  let processed = false;
  const request = new Request("https://worker.example/", {
    method: "POST",
    body: JSON.stringify({
      version: 1,
      invocation_id: "invocation-1",
      trigger: {
        type: "schedule",
        id: "trigger-1",
        name: "hourly-article-audit",
      },
      data: { scheduled_at: "2026-11-14T02:00:00Z" },
    }),
  });
  const response = await handleAuditTrigger(request, async () => {
    processed = true;
    return summary;
  });

  assert.equal(response.status, 401);
  assert.equal(processed, false);
});

test("rejects trigger invocation ID mismatches", async () => {
  let processed = false;
  const request = scheduledRequest();
  request.headers.set("x-neon-trigger-invocation-id", "different-invocation");
  const response = await handleAuditTrigger(request, async () => {
    processed = true;
    return summary;
  });

  assert.equal(response.status, 401);
  assert.equal(processed, false);
});

test("rejects storage triggers on the scheduled audit route", async () => {
  let processed = false;
  const request = new Request("https://worker.example/", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-neon-trigger-invocation-id": "invocation-1",
    },
    body: JSON.stringify({
      version: 1,
      invocation_id: "invocation-1",
      trigger: {
        type: "storage_object_created",
        id: "trigger-1",
        name: "on-upload",
      },
      data: { bucket_name: "assets", object_key: "article.jpg" },
    }),
  });
  const response = await handleAuditTrigger(request, async () => {
    processed = true;
    return summary;
  });

  assert.equal(response.status, 400);
  assert.equal(processed, false);
});

test("processes a valid scheduled delivery and returns the batch summary", async () => {
  let processCount = 0;
  const response = await handleAuditTrigger(scheduledRequest(), async () => {
    processCount += 1;
    return summary;
  });

  assert.equal(response.status, 200);
  assert.equal(processCount, 1);
  assert.deepEqual(await response.json(), summary);
});

test("returns an error response when the batch processor fails", async () => {
  const response = await handleAuditTrigger(scheduledRequest(), async () => {
    throw new Error("database unavailable");
  });

  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    error: "Scheduled article audit run failed.",
  });
});
