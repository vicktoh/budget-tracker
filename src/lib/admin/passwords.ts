// No look-alike characters (0/O, 1/l/I), so a password read aloud or copied
// from a note is typed correctly.
const ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * Temporary password an Admin hands to a new user. Uses the Web Crypto
 * random source (browser and Node), not Math.random, so it cannot be
 * predicted. 10 random characters from a 56-character alphabet give about
 * 58 bits of entropy, plus a fixed prefix and symbol for password rules.
 */
export function generateTemporaryPassword(length = 10): string {
  let out = "";
  const bytes = new Uint8Array(32);
  while (out.length < length) {
    globalThis.crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      // 256 is not a multiple of 56: skip values in the biased tail.
      if (byte >= 224 || out.length >= length) continue;
      out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return `Kano-${out}!`;
}

export const TEMPORARY_PASSWORD_MIN_LENGTH = 8;
