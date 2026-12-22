export async function keyHash(value) {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(value));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  let hash = 5381;
  for (let i = 0;i < value.length; i += 1) {
    hash = (hash << 5) + hash + (value.charCodeAt(i) ?? 0) >>> 0;
  }
  return `djb2-${hash.toString(16)}`;
}
