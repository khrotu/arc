import { createCipheriv, createDecipheriv, randomBytes, type CipherKey } from "node:crypto";
export interface AesGcmEnvelope {
  iv: Buffer;
  tag: Buffer;
  data: Buffer;
}
export function aesGcmEncrypt(key: CipherKey, plaintext: Buffer, aad?: Buffer): AesGcmEnvelope {
  assertAes256Key(key);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  if (aad && aad.length > 0) cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), data };
}
export function aesGcmDecrypt(key: CipherKey, env: AesGcmEnvelope, aad?: Buffer): Buffer {
  assertAes256Key(key);
  if (env.iv.length !== 12) throw new Error("bad IV length");
  if (env.tag.length !== 16) throw new Error("bad auth tag length");
  const decipher = createDecipheriv("aes-256-gcm", key, env.iv);
  if (aad && aad.length > 0) decipher.setAAD(aad);
  decipher.setAuthTag(env.tag);
  return Buffer.concat([decipher.update(env.data), decipher.final()]);
}
function assertAes256Key(key: CipherKey): void {
  const len = typeof key === "string" ? Buffer.byteLength(key) : (key as Buffer).length;
  if (len !== 32) throw new Error(`bad key length: expected 32 bytes, got ${len}`);
}