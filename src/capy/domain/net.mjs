export const BLOCKED_V4 = [
  { base: [0, 0, 0, 0], bits: 8 },
  { base: [10, 0, 0, 0], bits: 8 },
  { base: [100, 64, 0, 0], bits: 10 },
  { base: [127, 0, 0, 0], bits: 8 },
  { base: [169, 254, 0, 0], bits: 16 },
  { base: [172, 16, 0, 0], bits: 12 },
  { base: [192, 0, 0, 0], bits: 24 },
  { base: [192, 0, 2, 0], bits: 24 },
  { base: [192, 88, 99, 0], bits: 24 },
  { base: [192, 168, 0, 0], bits: 16 },
  { base: [198, 18, 0, 0], bits: 15 },
  { base: [198, 51, 100, 0], bits: 24 },
  { base: [203, 0, 113, 0], bits: 24 },
  { base: [224, 0, 0, 0], bits: 4 },
  { base: [240, 0, 0, 0], bits: 4 },
  { base: [255, 255, 255, 255], bits: 32 }
];
function toNumber(octets) {
  const [a, b, c, d] = octets;
  return a * 16777216 + b * 65536 + c * 256 + d >>> 0;
}
export function parseIpv4(text) {
  const value = String(text ?? "").trim();
  if (!value)
    return null;
  const parts = value.split(".");
  if (parts.length !== 4)
    return null;
  const octets = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/u.test(part))
      return null;
    const n = Number(part);
    if (n > 255)
      return null;
    octets.push(n);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}
function groupOf(text) {
  return /^[0-9a-f]{1,4}$/u.test(text) ? Number.parseInt(text, 16) : null;
}
export function parseIpv6(text) {
  let value = String(text ?? "").trim().toLowerCase();
  if (!value)
    return null;
  if (value.startsWith("[") && value.endsWith("]"))
    value = value.slice(1, -1);
  const zone = value.indexOf("%");
  if (zone >= 0)
    value = value.slice(0, zone);
  if (!value.includes(":"))
    return null;
  let embeddedV4 = null;
  const lastColon = value.lastIndexOf(":");
  const tail = value.slice(lastColon + 1);
  if (tail.includes(".")) {
    embeddedV4 = parseIpv4(tail);
    if (!embeddedV4)
      return null;
    const [a, b, c, d] = embeddedV4;
    const hi = (a * 256 + b).toString(16);
    const lo = (c * 256 + d).toString(16);
    value = `${value.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = value.split("::");
  if (halves.length > 2)
    return null;
  const headText = halves[0] ?? "";
  const tailText = halves.length === 2 ? halves[1] ?? "" : "";
  const head = headText ? headText.split(":") : [];
  const tailGroups = halves.length === 2 && tailText ? tailText.split(":") : [];
  if (halves.length === 1 && tailGroups.length > 0)
    return null;
  const headNumbers = [];
  for (const part of head) {
    const n = groupOf(part);
    if (n === null)
      return null;
    headNumbers.push(n);
  }
  const tailNumbers = [];
  for (const part of tailGroups) {
    const n = groupOf(part);
    if (n === null)
      return null;
    tailNumbers.push(n);
  }
  let groups;
  if (halves.length === 1) {
    if (headNumbers.length !== 8)
      return null;
    groups = headNumbers;
  } else {
    const missing = 8 - headNumbers.length - tailNumbers.length;
    if (missing < 1)
      return null;
    groups = [...headNumbers, ...new Array(missing).fill(0), ...tailNumbers];
  }
  const g0 = groups[0];
  const g1 = groups[1];
  const g5 = groups[5];
  const g6 = groups[6];
  const g7 = groups[7];
  const isV4Mapped = g0 === 0 && g1 === 0 && groups.slice(1, 5).every((g) => g === 0) && g5 === 65535;
  const v4 = isV4Mapped ? [g6 >> 8 & 255, g6 & 255, g7 >> 8 & 255, g7 & 255] : embeddedV4;
  return { groups, isV4Mapped, v4 };
}
export function isBlockedIpv4(octets) {
  if (octets.length !== 4)
    return true;
  const value = toNumber([octets[0], octets[1], octets[2], octets[3]]);
  for (const range of BLOCKED_V4) {
    const mask = range.bits >= 32 ? 4294967295 : 4294967295 << 32 - range.bits >>> 0;
    if ((value & mask) >>> 0 === (toNumber(range.base) & mask) >>> 0)
      return true;
  }
  return false;
}
export function isBlockedIpv6(address) {
  const groups = address.groups;
  if (groups.length !== 8)
    return true;
  if (address.isV4Mapped && address.v4)
    return isBlockedIpv4(address.v4);
  if (groups.slice(0, 6).every((g) => g === 0))
    return true;
  const g0 = groups[0];
  const g1 = groups[1];
  if ((g0 & 65024) === 64512)
    return true;
  if ((g0 & 65472) === 65152)
    return true;
  if ((g0 & 65472) === 65216)
    return true;
  if ((g0 & 65280) === 65280)
    return true;
  if (g0 === 8193 && g1 === 3512)
    return true;
  if (g0 === 100 && g1 === 65435)
    return true;
  if (g0 === 8194)
    return true;
  if (g0 === 256 && groups.slice(1, 4).every((g) => g === 0))
    return true;
  return false;
}
export function isBlockedIp(ip) {
  const v4 = parseIpv4(ip);
  if (v4)
    return isBlockedIpv4(v4);
  const v6 = parseIpv6(ip);
  if (v6)
    return isBlockedIpv6(v6);
  return true;
}
export function isIpLiteral(host) {
  return parseIpv4(host) !== null || parseIpv6(host) !== null;
}
export function isBlockedHostname(host) {
  const value = String(host ?? "").trim().toLowerCase().replace(/^\[/u, "").replace(/\]$/u, "").replace(/\.$/u, "");
  if (!value)
    return true;
  if (value === "localhost" || value.endsWith(".localhost") || value.endsWith(".local") || value.endsWith(".internal") || value.endsWith(".home.arpa") || value === "metadata") {
    return true;
  }
  const v4 = parseIpv4(value);
  if (v4)
    return isBlockedIpv4(v4);
  const v6 = parseIpv6(value);
  if (v6)
    return isBlockedIpv6(v6);
  return false;
}
