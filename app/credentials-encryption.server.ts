import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export type EncryptedCredential = {
  encryptedSecret: string;
  iv: string;
  authTag: string;
};

export class CredentialEncryptionConfigError extends Error {
  constructor() {
    super(
      "CREDENTIAL_ENCRYPTION_KEY must be configured as 64 hexadecimal characters.",
    );
    this.name = "CredentialEncryptionConfigError";
  }
}

function getEncryptionKey() {
  const configuredKey = process.env.CREDENTIAL_ENCRYPTION_KEY;

  if (!configuredKey || !/^[\da-f]{64}$/i.test(configuredKey)) {
    throw new CredentialEncryptionConfigError();
  }

  return Buffer.from(configuredKey, "hex");
}

export function encryptCredential(secret: string): EncryptedCredential {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const encryptedSecret = Buffer.concat([
    cipher.update(secret, "utf8"),
    cipher.final(),
  ]);

  return {
    encryptedSecret: encryptedSecret.toString("base64"),
    iv: iv.toString("hex"),
    authTag: cipher.getAuthTag().toString("hex"),
  };
}

export function decryptCredential(
  credential: EncryptedCredential,
): string {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    getEncryptionKey(),
    Buffer.from(credential.iv, "hex"),
  );
  decipher.setAuthTag(Buffer.from(credential.authTag, "hex"));

  return Buffer.concat([
    decipher.update(Buffer.from(credential.encryptedSecret, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
