export function estimateTokens(text) {
  if (!text)
    return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (isCjk(ch))
      cjk += 1;
    else
      other += 1;
  }
  return cjk + Math.ceil(other / 4);
}
function isCjk(ch) {
  const code = ch.codePointAt(0) ?? 0;
  return code >= 11904 && code <= 40959 || code >= 63744 && code <= 64255 || code >= 131072 && code <= 195103 || code >= 12352 && code <= 12543 || code >= 44032 && code <= 55215;
}
export const IMAGE_TOKENS = 85;
const PDF_BYTES_PER_CHUNK = 1e5;
const PDF_TOKENS_PER_CHUNK = 100;
export function estimateTokensOfMessages(messages) {
  let tokens = 0;
  for (const message of messages) {
    tokens += estimateTokens(messageText(message));
    for (const part of partsOf(message)) {
      if (isImagePart(part))
        tokens += IMAGE_TOKENS;
      else if (isFilePart(part))
        tokens += pdfTokens(part);
    }
  }
  return tokens;
}
function partsOf(message) {
  return typeof message.content === "string" ? [] : message.content;
}
function isImagePart(part) {
  return part.type === "image_url" || part.type === "input_image" || part.type === "image";
}
function isFilePart(part) {
  return part.type === "file" || part.type === "input_file";
}
function messageText(message) {
  const content = message.content;
  let text = "";
  if (typeof content === "string") {
    text = content;
  } else {
    for (const part of content) {
      if (part.type === "text" || part.type === "input_text" || part.type === "output_text") {
        text += part.text;
      }
    }
  }
  for (const call of message.toolCalls ?? [])
    text += `${call.name}${call.arguments}`;
  return text;
}
function pdfTokens(part) {
  const mediaType = String(part.mediaType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (mediaType !== "application/pdf")
    return 0;
  const data = typeof part.data === "string" ? part.data : "";
  if (!data)
    return 0;
  const payload = data.startsWith("data:") ? data.split(",", 2)[1] ?? "" : data;
  const compact = payload.replace(/\s/gu, "");
  if (!compact)
    return 0;
  const bytes = Math.floor(compact.length * 3 / 4);
  if (bytes <= 0)
    return 0;
  return Math.ceil(bytes / PDF_BYTES_PER_CHUNK) * PDF_TOKENS_PER_CHUNK;
}
