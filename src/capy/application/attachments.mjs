import { CapyError } from "../domain/errors.mjs";
import { isBlockedHostname } from "../domain/net.mjs";
import { UA } from "../adapters/capy/client-version.mjs";
export const ATTACHMENT_LIMITS = {
  maxFiles: 32,
  maxTotalBytes: 128 * 1024 * 1024,
  maxFileBytes: 262144000
};
const DATA_URL = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/u;
const BARE_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;
function mediaTypeOf(value, fallback = "application/octet-stream") {
  const text = String(value ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/u.test(text) ? text : fallback;
}
function safeName(name, mediaType, index) {
  const base = String(name ?? "").split(/[\\/]/u).pop()?.replace(/[\u0000-\u001f<>:"|?*]/gu, "").trim();
  if (base)
    return Array.from(base).slice(0, 200).join("");
  const ext = mediaType.split("/")[1]?.replace(/[^a-z0-9]/giu, "") || "bin";
  return `attachment-${index + 1}.${ext}`;
}
function limitsOf(partial) {
  if (!partial)
    return ATTACHMENT_LIMITS;
  return {
    maxFiles: partial.maxFiles ?? ATTACHMENT_LIMITS.maxFiles,
    maxTotalBytes: partial.maxTotalBytes ?? ATTACHMENT_LIMITS.maxTotalBytes,
    maxFileBytes: partial.maxFileBytes ?? ATTACHMENT_LIMITS.maxFileBytes
  };
}
function assertSize(bytes, name, limits) {
  if (bytes.length > limits.maxFileBytes) {
    throw new CapyError("invalid_request", `附件 ${name} 超过单文件上限（250 MB）`);
  }
}
function decodeDataUrl(value, fallbackType, limits) {
  const match = DATA_URL.exec(value);
  if (!match)
    return null;
  const mediaType = mediaTypeOf(match[1], fallbackType);
  const raw = match[3] ?? "";
  let bytes;
  if (match[2]) {
    if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(raw) || raw.length % 4 !== 0) {
      throw new CapyError("invalid_request", "附件 data URL 的 base64 载荷无效");
    }
    bytes = Buffer.from(raw, "base64");
  } else {
    let decoded;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      throw new CapyError("invalid_request", "附件 data URL 的百分号转义无效");
    }
    bytes = Buffer.from(decoded, "utf8");
  }
  if (bytes.length === 0) {
    throw new CapyError("invalid_request", "附件 data URL 为空（0 字节）");
  }
  assertSize(bytes, "data URL", limits);
  return { mediaType, bytes };
}
function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new CapyError("invalid_request", "附件 URL 不是合法地址");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new CapyError("invalid_request", "附件只支持 http/https URL 或 data URL");
  }
  if (url.username || url.password) {
    throw new CapyError("invalid_request", "附件 URL 不允许携带用户名/密码");
  }
  if (isBlockedHostname(url.hostname)) {
    throw new CapyError("invalid_request", "附件 URL 指向本机/内网地址，已拒绝（SSRF）");
  }
  return url;
}
async function readCapped(response, name, limits, signal) {
  if (!response.body)
    return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;; ) {
      const { done, value } = await reader.read();
      if (done)
        break;
      if (!value || value.length === 0)
        continue;
      total += value.length;
      if (total > limits.maxFileBytes) {
        await reader.cancel().catch(() => {
          return;
        });
        throw new CapyError("invalid_request", `附件 ${name} 超过单文件上限（250 MB）`);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof CapyError)
      throw error;
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new CapyError("upstream_timeout", "下载远程附件超时", { cause: error });
    }
    if (signal?.aborted) {
      throw new CapyError("upstream_unavailable", "下载远程附件已取消", { cause: error });
    }
    throw new CapyError("upstream_unavailable", `下载远程附件失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
async function readRemote(fetchImpl, raw, name, signal, limits) {
  const url = assertPublicUrl(raw);
  let response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "GET",
      headers: { accept: "image/*,application/pdf,*/*;q=0.8", "user-agent": UA },
      ...signal ? { signal } : {}
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new CapyError("upstream_timeout", "下载远程附件超时", { cause: error });
    }
    throw new CapyError("upstream_unavailable", `下载远程附件失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!response.ok)
    throw new CapyError("invalid_request", `下载远程附件失败（HTTP ${response.status}）`);
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limits.maxFileBytes) {
    await response.body?.cancel().catch(() => {
      return;
    });
    throw new CapyError("invalid_request", "远程附件超过单文件上限（250 MB）");
  }
  const bytes = await readCapped(response, name, limits, signal);
  return {
    name: safeName(name || url.pathname.split("/").pop(), mediaTypeOf(response.headers.get("content-type")), 0),
    mediaType: mediaTypeOf(response.headers.get("content-type")),
    bytes
  };
}
async function resolvePart(fetchImpl, part, index, signal, limits) {
  const fallbackType = part.type === "image_url" || part.type === "input_image" || part.type === "image" ? "image/png" : part.mediaType ?? "application/octet-stream";
  const isImagePart = part.type === "image_url" || part.type === "input_image" || part.type === "image";
  const source = isImagePart ? part.url : "data" in part && typeof part.data === "string" ? part.data : part.url ?? "";
  const name = safeName(part.name, fallbackType, index);
  if (!source)
    throw new CapyError("invalid_request", "附件缺少内容（data URL / http(s) URL / base64）");
  if (source.startsWith("data:")) {
    const decoded = decodeDataUrl(source, fallbackType, limits);
    if (!decoded)
      throw new CapyError("invalid_request", "附件 data URL 无法解析");
    return { name, mediaType: decoded.mediaType, bytes: decoded.bytes };
  }
  if (/^https?:\/\//iu.test(source)) {
    return readRemote(fetchImpl, source, name, signal, limits);
  }
  const text = source.trim();
  if (BARE_BASE64.test(text) && text.length % 4 === 0) {
    const bytes = Buffer.from(text, "base64");
    assertSize(bytes, name, limits);
    return { name, mediaType: fallbackType, bytes };
  }
  throw new CapyError("invalid_request", "附件内容不是 data URL / http(s) URL / base64");
}
export async function collectAttachments(messages, options) {
  const limits = limitsOf(options.limits);
  const directFetch = options.directFetch ?? options.fetchImpl;
  const cleaned = [];
  const attachments = [];
  let totalBytes = 0;
  for (const message of messages) {
    if (typeof message.content === "string") {
      cleaned.push(message);
      continue;
    }
    const parts = [];
    for (const part of message.content) {
      if (part.type === "text" || part.type === "input_text" || part.type === "output_text") {
        parts.push(part);
        continue;
      }
      if (part.type === "image_url" || part.type === "input_image" || part.type === "image" || part.type === "file" || part.type === "input_file") {
        if (attachments.length >= limits.maxFiles) {
          throw new CapyError("invalid_request", `附件数量超过上限（最多 ${limits.maxFiles} 个）`);
        }
        const attachment = await resolvePart(directFetch, part, attachments.length, options.signal, limits);
        totalBytes += attachment.bytes.length;
        if (totalBytes > limits.maxTotalBytes) {
          throw new CapyError("invalid_request", "附件总大小超过上限（128 MiB）");
        }
        attachments.push(attachment);
        const image = /^image\//u.test(attachment.mediaType);
        parts.push({
          type: "text",
          text: `${image ? "[图片" : "[附件"}: ${attachment.name}]`
        });
        continue;
      }
    }
    cleaned.push({ ...message, content: parts });
  }
  return { messages: cleaned, attachments };
}
