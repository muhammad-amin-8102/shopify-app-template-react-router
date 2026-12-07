import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  decryptCredential,
  encryptCredential,
} from "./credentials-encryption.server.ts";

const originalKey = process.env.CREDENTIAL_ENCRYPTION_KEY;

afterEach(() => {
  if (originalKey === undefined) {
    delete process.env.CREDENTIAL_ENCRYPTION_KEY;
  } else {
    process.env.CREDENTIAL_ENCRYPTION_KEY = originalKey;
  }
});

test("credential encryption round-trips with authenticated encryption", () => {
  process.env.CREDENTIAL_ENCRYPTION_KEY = "ab".repeat(32);
  const credential = encryptCredential("private-test-value");

  assert.notEqual(credential.encryptedSecret, "private-test-value");
  assert.equal(decryptCredential(credential), "private-test-value");
});

test("credential encryption uses a fresh IV for each value", () => {
  process.env.CREDENTIAL_ENCRYPTION_KEY = "cd".repeat(32);

  const first = encryptCredential("same-value");
  const second = encryptCredential("same-value");

  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.encryptedSecret, second.encryptedSecret);
});

test("tampered credential ciphertext is rejected", () => {
  process.env.CREDENTIAL_ENCRYPTION_KEY = "ef".repeat(32);
  const credential = encryptCredential("private-test-value");

  assert.throws(() =>
    decryptCredential({
      ...credential,
      encryptedSecret: Buffer.from("tampered").toString("base64"),
    }),
  );
});

test("credential encryption fails when its master key is missing or malformed", () => {
  delete process.env.CREDENTIAL_ENCRYPTION_KEY;
  assert.throws(() => encryptCredential("private-test-value"), {
    name: "CredentialEncryptionConfigError",
  });

  process.env.CREDENTIAL_ENCRYPTION_KEY = "not-a-key";
  assert.throws(() => encryptCredential("private-test-value"), {
    name: "CredentialEncryptionConfigError",
  });
});
