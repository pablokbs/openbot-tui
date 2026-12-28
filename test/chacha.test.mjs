import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { decryptChaCha20Poly1305, encryptChaCha20Poly1305 } from "../src/remote/chacha20-poly1305.mjs";

const RFC_KEY = Buffer.from("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f", "hex");
const RFC_NONCE = Buffer.from("070000004041424344454647", "hex");
const RFC_AAD = Buffer.from("50515253c0c1c2c3c4c5c6c7", "hex");
const RFC_PLAINTEXT = Buffer.from(
  "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.",
  "utf8",
);
const RFC_CIPHERTEXT =
  "d31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d6" +
  "3dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b36" +
  "92ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc" +
  "3ff4def08e4b7a9de576d26586cec64b6116";
const RFC_TAG = "1ae10b594f09e26a7e902ecbd0600691";

test("ChaCha20-Poly1305 fallback matches the RFC 8439 vector", () => {
  const sealed = encryptChaCha20Poly1305(RFC_KEY, RFC_NONCE, RFC_PLAINTEXT, RFC_AAD);
  assert.equal(sealed.toString("hex"), RFC_CIPHERTEXT + RFC_TAG);
  assert.deepEqual(decryptChaCha20Poly1305(RFC_KEY, RFC_NONCE, sealed, RFC_AAD), RFC_PLAINTEXT);
});

test("ChaCha20-Poly1305 fallback matches the native Node cipher", () => {
  for (const length of [0, 1, 15, 16, 63, 64, 65, 1024, 32751]) {
    const key = randomBytes(32);
    const nonce = randomBytes(12);
    const plaintext = randomBytes(length);
    const aad = randomBytes(length % 23);
    const nativeCipher = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
    nativeCipher.setAAD(aad);
    const nativeBody = Buffer.concat([nativeCipher.update(plaintext), nativeCipher.final()]);
    const nativeSealed = Buffer.concat([nativeBody, nativeCipher.getAuthTag()]);
    const fallbackSealed = encryptChaCha20Poly1305(key, nonce, plaintext, aad);
    assert.deepEqual(fallbackSealed, nativeSealed, `length ${length}`);
    assert.deepEqual(decryptChaCha20Poly1305(key, nonce, nativeSealed, aad), plaintext);
    const nativeDecipher = createDecipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
    nativeDecipher.setAAD(aad);
    nativeDecipher.setAuthTag(fallbackSealed.subarray(-16));
    const opened = Buffer.concat([nativeDecipher.update(fallbackSealed.subarray(0, -16)), nativeDecipher.final()]);
    assert.deepEqual(opened, plaintext);
  }
});

test("ChaCha20-Poly1305 fallback rejects tampered records", () => {
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const sealed = encryptChaCha20Poly1305(key, nonce, Buffer.from("secret"));
  const tampered = Buffer.from(sealed);
  tampered[0] ^= 1;
  assert.throws(
    () => decryptChaCha20Poly1305(key, nonce, tampered),
    /Unable to authenticate data/u,
  );
  const wrongNonce = Buffer.from(nonce);
  wrongNonce[0] ^= 1;
  assert.throws(() => decryptChaCha20Poly1305(key, wrongNonce, sealed), /Unable to authenticate data/u);
});
