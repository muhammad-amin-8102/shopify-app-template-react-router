import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeGeneratedJpeg,
  ImageGenerationError,
} from "./image-generation.server.ts";

test("decodes a JPEG result and accepts the expected data URI", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]).toString("base64");
  const decoded = decodeGeneratedJpeg(`data:image/jpeg;base64,${jpeg}`);

  assert.deepEqual([...decoded], [0xff, 0xd8, 0xff, 0x00]);
});

test("rejects malformed or non-JPEG image data", () => {
  assert.throws(() => decodeGeneratedJpeg("not-base64!"), ImageGenerationError);
  assert.throws(
    () => decodeGeneratedJpeg(Buffer.from("not jpeg").toString("base64")),
    ImageGenerationError,
  );
});
