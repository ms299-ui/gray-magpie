const PATTERNS = [
  [/capydc_[A-Za-z0-9_-]{6,}/gu, "capydc_…"],
  [/capyd_[A-Za-z0-9_-]{6,}/gu, "capyd_…"],
  [/capy_[A-Za-z0-9_-]{6,}/gu, "capy_…"],
  [/(authorization\s*[:=]\s*bearer\s+)[^\s"',}]+/giu, "$1[redacted]"],
  [/\b(bearer\s+)[A-Za-z0-9._~+\/=-]{8,}/giu, "$1[redacted]"],
  [/(authorization\s*[:=]\s*)(?:basic|digest|negotiate|ntlm)\s+[^\s"',}]+/giu, "$1[redacted]"],
  [
    /("(?:sid|sessionId|session_id|session|token|id_token|access_token|refresh_token|api_key|apikey|secret|password)"\s*:\s*)"[^"]*"/giu,
    '$1"[redacted]"'
  ],
  [/(cookie\s*[:=]\s*)[^"',}\n]+/giu, "$1[redacted]"],
  [/__client=[^;,\s"']+/gu, "__client=[redacted]"],
  [/__session(?:_[A-Za-z0-9]+)?=[^;,\s"']+/gu, "__session=[redacted]"],
  [/\bsess_[A-Za-z0-9_-]{6,}/giu, "sess_…"],
  [/\bsk-[A-Za-z0-9_-]{8,}/gu, "sk-…"],
  [/\bghp_[A-Za-z0-9]{10,}/gu, "ghp_…"],
  [/\bAIza[A-Za-z0-9_-]{10,}/gu, "AIza…"],
  [/\bgh[pousr]_[A-Za-z0-9]{10,}/gu, "gh*_…"],
  [/([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]*@/giu, "$1[redacted]@"],
  [
    /(^|[?&;,{\[\s"])((?:sid|sessionId|session_id|session|session_token|access_token|refresh_token|id_token|token|api_key|apikey|secret|password)\s*[:=]\s*)[^&;,\s"'}#]+/giu,
    "$1$2[redacted]"
  ],
  [
    /([?&](?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|Signature|AWSAccessKeyId)=)[^&\s"']+/giu,
    "$1[redacted]"
  ],
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu, "[jwt]"]
];
const SECRET_KEY = /(?:^|[-_.])(?:password|passphrase|secret|token|credential|credentials|authorization|cookie|session|api-?key|private-?key|signature|bearer|jwt|client-?secret)(?:$|[-_.])/u;
const MAX_LENGTH = 512;
export function truncate(value) {
  const text = String(value ?? "");
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…[len=${text.length}]` : text;
}
export function isSecretKey(key) {
  const normalized = String(key ?? "").replace(/([a-z0-9])([A-Z])/gu, "$1-$2").toLowerCase();
  if (!normalized)
    return false;
  return SECRET_KEY.test(normalized);
}
export function redact(value) {
  let text = String(value);
  if (!text)
    return text;
  for (const [pattern, replacement] of PATTERNS)
    text = text.replace(pattern, replacement);
  return text;
}
const MAX_DEPTH = 4;
function redactValue(value, depth) {
  if (value === null || value === undefined)
    return value;
  if (typeof value === "number" || typeof value === "boolean")
    return value;
  if (typeof value === "string")
    return truncate(redact(value));
  if (typeof value === "bigint")
    return truncate(redact(value.toString()));
  if (value instanceof Error)
    return truncate(redact(value.message));
  if (depth >= MAX_DEPTH)
    return "[depth-limit]";
  if (Array.isArray(value))
    return value.map((item) => redactValue(item, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = isSecretKey(key) ? "[redacted]" : redactValue(item, depth + 1);
    }
    return out;
  }
  return truncate(redact(String(value)));
}
export function redactFields(fields) {
  if (!fields)
    return;
  const out = {};
  for (const [key, value] of Object.entries(fields)) {
    out[key] = isSecretKey(key) ? "[redacted]" : redactValue(value, 0);
  }
  return out;
}
