import { createHash } from "node:crypto";
import { CapyError } from "../../domain/errors.mjs";
import { deriveClientId, normalizeClientId } from "../capy/endpoints.mjs";

const LOGIN_SOURCES = ["local", "browser", "cookie", "refresh"];

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value !== "string")
      continue;
    const trimmed = value.trim();
    if (trimmed)
      return trimmed;
  }
  return "";
}

function sourceOf(metadata) {
  const raw = typeof metadata.source === "string" ? metadata.source.trim().toLowerCase() : "";
  return LOGIN_SOURCES.includes(raw) ? raw : "refresh";
}

function shortHash(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

function parseRefresh(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value;
    const clientJwt = typeof record.clientJwt === "string" ? record.clientJwt : "";
    const sessionId = typeof record.sessionId === "string" ? record.sessionId : "";
    if (!clientJwt || !sessionId)
      return null;
    return {
      clientJwt,
      sessionId,
      ...typeof record.orgId === "string" && record.orgId ? { orgId: record.orgId } : {},
      ...typeof record.userId === "string" && record.userId ? { userId: record.userId } : {},
      ...typeof record.clientId === "string" && record.clientId ? { clientId: record.clientId } : {}
    };
  }
  const text = String(value ?? "").trim();
  if (!text.startsWith("{"))
    return null;
  try {
    return parseRefresh(JSON.parse(text));
  } catch {
    return null;
  }
}

export function sessionOfAuth(auth) {
  const record = auth && typeof auth === "object" && !Array.isArray(auth) ? auth : {};
  const access = typeof record.access === "string" ? record.access.trim() : "";
  if (!access)
    throw new CapyError("sign_in_required", "Capy 未登录，请重新登录");
  const refresh = parseRefresh(record.refresh);
  if (!refresh)
    throw new CapyError("sign_in_required", "Capy 登录态不完整，请重新登录");
  const metadata = record.metadata && typeof record.metadata === "object" && !Array.isArray(record.metadata) ? record.metadata : {};
  const orgId = firstNonEmpty(refresh.orgId, metadata.orgId);
  if (!orgId)
    throw new CapyError("sign_in_required", "Capy 登录态缺少组织，请重新登录");
  const uid = firstNonEmpty(refresh.userId, metadata.userId, record.uid);
  const accountId = firstNonEmpty(record.accountId) || uid || shortHash(access);
  const apiKeyId = typeof metadata.keyId === "string" ? metadata.keyId : "";
  const rawClientId = firstNonEmpty(refresh.clientId, metadata.clientId);
  const clientId = normalizeClientId(rawClientId) || deriveClientId(`${uid}:${orgId}:${refresh.clientJwt}`);
  return {
    accountId,
    uid,
    orgId,
    clientId,
    accessToken: access,
    clerk: { clientJwt: refresh.clientJwt, sessionId: refresh.sessionId },
    source: sourceOf(metadata),
    ...typeof metadata.name === "string" && metadata.name ? { displayName: metadata.name } : {},
    ...apiKeyId ? { apiKeyId } : {}
  };
}

export function authRecordOf(session, options = {}) {
  return {
    type: "success",
    access: session.accessToken,
    refresh: JSON.stringify({
      v: 1,
      clientJwt: session.clerk.clientJwt,
      sessionId: session.clerk.sessionId,
      orgId: session.orgId,
      userId: session.uid,
      clientId: session.clientId
    }),
    expires: options.expires ?? Date.now() + 7 * 24 * 3600000,
    accountId: session.accountId,
    uid: session.uid,
    metadata: {
      name: session.displayName ?? session.accountId,
      userId: session.uid,
      orgId: session.orgId,
      clientId: session.clientId,
      source: session.source,
      ...session.apiKeyId ? { keyId: session.apiKeyId } : {}
    }
  };
}

export function authRefreshOf(session, options = {}) {
  const record = authRecordOf(session, options);
  delete record.type;
  return record;
}
