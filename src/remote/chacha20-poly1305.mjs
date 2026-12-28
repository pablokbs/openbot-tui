// RFC 8439 ChaCha20-Poly1305 AEAD. Used when the runtime (Bun) lacks the
// cipher in node:crypto. Node 18+ uses its native implementation.
import { timingSafeEqual } from "node:crypto";

const TAG_BYTES = 16;
const CONSTANTS = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];

function rotl(value, bits) {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

function quarterRound(state, a, b, c, d) {
  state[a] = (state[a] + state[b]) >>> 0;
  state[d] = rotl(state[d] ^ state[a], 16);
  state[c] = (state[c] + state[d]) >>> 0;
  state[b] = rotl(state[b] ^ state[c], 12);
  state[a] = (state[a] + state[b]) >>> 0;
  state[d] = rotl(state[d] ^ state[a], 8);
  state[c] = (state[c] + state[d]) >>> 0;
  state[b] = rotl(state[b] ^ state[c], 7);
}

function chacha20Block(key, counter, nonce) {
  const state = new Uint32Array(16);
  state.set(CONSTANTS, 0);
  for (let i = 0; i < 8; i += 1) state[4 + i] = key.readUInt32LE(i * 4);
  state[12] = counter >>> 0;
  state[13] = nonce.readUInt32LE(0);
  state[14] = nonce.readUInt32LE(4);
  state[15] = nonce.readUInt32LE(8);
  const working = state.slice();
  for (let i = 0; i < 10; i += 1) {
    quarterRound(working, 0, 4, 8, 12);
    quarterRound(working, 1, 5, 9, 13);
    quarterRound(working, 2, 6, 10, 14);
    quarterRound(working, 3, 7, 11, 15);
    quarterRound(working, 0, 5, 10, 15);
    quarterRound(working, 1, 6, 11, 12);
    quarterRound(working, 2, 7, 8, 13);
    quarterRound(working, 3, 4, 9, 14);
  }
  const out = Buffer.allocUnsafe(64);
  for (let i = 0; i < 16; i += 1) out.writeUInt32LE((working[i] + state[i]) >>> 0, i * 4);
  return out;
}

function chacha20Xor(key, counter, nonce, input) {
  const output = Buffer.allocUnsafe(input.length);
  let offset = 0;
  let blockCounter = counter;
  while (offset < input.length) {
    const block = chacha20Block(key, blockCounter, nonce);
    blockCounter += 1;
    const length = Math.min(64, input.length - offset);
    for (let i = 0; i < length; i += 1) output[offset + i] = input[offset + i] ^ block[i];
    offset += length;
  }
  return output;
}

function littleEndianToBigInt(bytes) {
  let value = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) value = (value << 8n) | BigInt(bytes[i]);
  return value;
}

function bigIntToLittleEndian(value, length) {
  const out = Buffer.alloc(length);
  let remaining = value;
  for (let i = 0; i < length; i += 1) {
    out[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return out;
}

function poly1305(key, message) {
  const rBytes = Buffer.from(key.subarray(0, 16));
  rBytes[3] &= 15;
  rBytes[7] &= 15;
  rBytes[11] &= 15;
  rBytes[15] &= 15;
  rBytes[4] &= 252;
  rBytes[8] &= 252;
  rBytes[12] &= 252;
  const r = littleEndianToBigInt(rBytes);
  const s = littleEndianToBigInt(key.subarray(16, 32));
  const prime = (1n << 130n) - 5n;
  let accumulator = 0n;
  for (let offset = 0; offset < message.length; offset += 16) {
    const chunk = message.subarray(offset, Math.min(offset + 16, message.length));
    const number = littleEndianToBigInt(chunk) + (1n << BigInt(chunk.length * 8));
    accumulator = ((accumulator + number) * r) % prime;
  }
  const tag = (accumulator + s) & ((1n << 128n) - 1n);
  return bigIntToLittleEndian(tag, TAG_BYTES);
}

function padding(length) {
  return (16 - (length % 16)) % 16;
}

function validate(key, nonce) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error("Invalid ChaCha20 key.");
  if (!Buffer.isBuffer(nonce) || nonce.length !== 12) throw new Error("Invalid ChaCha20 nonce.");
}

function authenticate(key, nonce, ciphertext, aad) {
  const polyKey = chacha20Block(key, 0, nonce).subarray(0, 32);
  const aadBuffer = Buffer.from(aad ?? []);
  const lengthBlock = Buffer.alloc(16);
  lengthBlock.writeBigUInt64LE(BigInt(aadBuffer.length), 0);
  lengthBlock.writeBigUInt64LE(BigInt(ciphertext.length), 8);
  const macData = Buffer.concat([
    aadBuffer,
    Buffer.alloc(padding(aadBuffer.length)),
    ciphertext,
    Buffer.alloc(padding(ciphertext.length)),
    lengthBlock,
  ]);
  try {
    return poly1305(polyKey, macData);
  } finally {
    polyKey.fill(0);
    macData.fill(0);
  }
}

export function encryptChaCha20Poly1305(key, nonce, plaintext, aad = Buffer.alloc(0)) {
  validate(key, nonce);
  const input = Buffer.from(plaintext);
  const ciphertext = chacha20Xor(key, 1, nonce, input);
  const tag = authenticate(key, nonce, ciphertext, aad);
  return Buffer.concat([ciphertext, tag]);
}

export function decryptChaCha20Poly1305(key, nonce, record, aad = Buffer.alloc(0)) {
  validate(key, nonce);
  const data = Buffer.from(record);
  if (data.length < TAG_BYTES) throw new Error("Relay record is too short.");
  const ciphertext = data.subarray(0, data.length - TAG_BYTES);
  const tag = data.subarray(data.length - TAG_BYTES);
  const expected = authenticate(key, nonce, ciphertext, aad);
  if (!timingSafeEqual(tag, expected)) throw new Error("Unable to authenticate data");
  return chacha20Xor(key, 1, nonce, ciphertext);
}
