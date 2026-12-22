import { randomBytes, randomUUID } from "node:crypto";
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function ulid(now = Date.now(), random = randomBytes(10)) {
  let time = Math.max(0, Number(now) || 0);
  const timeChars = new Array(10);
  for (let i = 9;i >= 0; i -= 1) {
    timeChars[i] = ALPHABET[time % 32] ?? "0";
    time = Math.floor(time / 32);
  }
  let bits = 0n;
  for (const byte of random)
    bits = bits << 8n | BigInt(byte);
  const randomChars = new Array(16);
  for (let i = 15;i >= 0; i -= 1) {
    randomChars[i] = ALPHABET[Number(bits & 31n)] ?? "0";
    bits >>= 5n;
  }
  return timeChars.join("") + randomChars.join("");
}

export class SystemIds {
  ulid(now) {
    return ulid(now);
  }
  uuid() {
    return randomUUID();
  }
}
