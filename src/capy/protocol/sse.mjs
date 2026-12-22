import { CapyError } from "../domain/errors.mjs";
const DEFAULT_MAX_BUFFER_BYTES = 4 * 1024 * 1024;
const LINE_BREAK = /\r\n|\r|\n/u;
const RETRY_DIGITS = /^\d+$/u;
const utf8 = new TextEncoder;
function byteLength(text) {
  return utf8.encode(text).length;
}
function findFrameBoundary(buffer) {
  let cursor = 0;
  for (;; ) {
    const first = LINE_BREAK.exec(buffer.slice(cursor));
    if (!first)
      return null;
    const start = cursor + first.index;
    const afterFirst = start + first[0].length;
    const second = LINE_BREAK.exec(buffer.slice(afterFirst));
    if (!second)
      return null;
    if (second.index === 0) {
      return { index: start, length: first[0].length + second[0].length };
    }
    cursor = afterFirst;
  }
}

export class SseParser {
  buffer = "";
  bufferBytes = 0;
  maxBufferBytes;
  constructor(options = {}) {
    this.maxBufferBytes = Math.max(1024, options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES);
  }
  feed(chunk) {
    this.buffer += chunk;
    this.bufferBytes += byteLength(chunk);
    if (this.bufferBytes > this.maxBufferBytes) {
      this.buffer = "";
      this.bufferBytes = 0;
      throw new CapyError("upstream_unavailable", `SSE 帧超过 ${Math.round(this.maxBufferBytes / (1024 * 1024))} MB 上限，上游可能不是事件流`);
    }
    const frames = [];
    for (;; ) {
      const boundary = findFrameBoundary(this.buffer);
      if (!boundary)
        break;
      const raw = this.buffer.slice(0, boundary.index);
      const consumed = this.buffer.slice(0, boundary.index + boundary.length);
      this.buffer = this.buffer.slice(boundary.index + boundary.length);
      this.bufferBytes -= byteLength(consumed);
      const frame = parseFrame(raw);
      if (frame)
        frames.push(frame);
    }
    return frames;
  }
  end() {
    const raw = this.buffer;
    this.buffer = "";
    this.bufferBytes = 0;
    const frame = raw.trim() ? parseFrame(raw) : null;
    return frame ? [frame] : [];
  }
}
function parseFrame(raw) {
  let event = "";
  let data = null;
  let id = "";
  let retry;
  for (const line of raw.split(LINE_BREAK)) {
    if (!line || line.startsWith(":"))
      continue;
    const colon = line.indexOf(":");
    const field = colon >= 0 ? line.slice(0, colon) : line;
    const value = colon >= 0 ? line.slice(colon + 1).replace(/^ /u, "") : "";
    if (field === "event")
      event = value;
    else if (field === "data")
      data = data === null ? value : `${data}
${value}`;
    else if (field === "id")
      id = value;
    else if (field === "retry") {
      const text = value.trim();
      if (RETRY_DIGITS.test(text)) {
        const n = Number(text);
        if (Number.isFinite(n) && n >= 0)
          retry = n;
      }
    }
  }
  if (!event && data === null && retry === undefined)
    return null;
  return {
    event,
    data: data ?? "",
    ...id ? { id } : {},
    ...retry === undefined ? {} : { retry }
  };
}
export async function* decodeSseStream(source) {
  const decoder = new TextDecoder;
  const parser = new SseParser;
  for await (const chunk of source) {
    for (const frame of parser.feed(decoder.decode(chunk, { stream: true }))) {
      yield frame;
    }
  }
  const tail = decoder.decode();
  for (const frame of parser.feed(tail))
    yield frame;
  for (const frame of parser.end())
    yield frame;
}
