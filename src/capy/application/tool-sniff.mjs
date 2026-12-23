import { parseToolCalls } from "./tools.mjs";
export const SNIFF_LIMIT_BYTES = 64 * 1024;
const utf8 = new TextEncoder;
function byteLength(text) {
  return utf8.encode(text).length;
}

class ObjectScanner {
  depth = 0;
  started = false;
  inString = false;
  escaped = false;
  closed = false;
  feed(text) {
    for (const ch of text) {
      if (this.closed)
        return;
      if (this.inString) {
        if (this.escaped)
          this.escaped = false;
        else if (ch === "\\")
          this.escaped = true;
        else if (ch === '"')
          this.inString = false;
        continue;
      }
      if (ch === '"')
        this.inString = true;
      else if (ch === "{") {
        this.depth += 1;
        this.started = true;
      } else if (ch === "}") {
        this.depth -= 1;
        if (this.started && this.depth === 0)
          this.closed = true;
      }
    }
  }
  get isClosed() {
    return this.closed;
  }
}
export async function sniffToolPrefix(events, allowedNames, limitBytes = SNIFF_LIMIT_BYTES, onTool) {
  const iterator = events[Symbol.asyncIterator]();
  const buffered = [];
  const scanner = new ObjectScanner;
  let buffer = "";
  let bufferBytes = 0;
  const asText = () => ({ kind: "text", events: replay(buffered, iterator) });
  for (;; ) {
    let step;
    try {
      step = await iterator.next();
    } catch {
      return asText();
    }
    if (step.done)
      return asText();
    const event = step.value;
    buffered.push(event);
    if (event.type === "reasoning")
      continue;
    if (event.type === "delta") {
      buffer += event.text;
      bufferBytes += byteLength(event.text);
      const leading = buffer.trimStart();
      if (leading === "")
        continue;
      if (leading[0] !== "{")
        return asText();
      scanner.feed(event.text);
      if (scanner.isClosed) {
        const candidate = buffer.trim();
        const parsed = parseToolCalls(candidate, allowedNames);
        if (!parsed)
          return asText();
        try {
          onTool?.({ text: candidate, calls: parsed.calls });
        } catch {}
        await closeQuietly(iterator);
        return { kind: "tool", text: candidate, calls: parsed.calls };
      }
      if (bufferBytes > limitBytes)
        return asText();
      continue;
    }
    return asText();
  }
}
async function closeQuietly(iterator) {
  try {
    await iterator.return?.(undefined);
  } catch {}
}
async function* replay(buffered, iterator) {
  try {
    for (const event of buffered)
      yield event;
    for (;; ) {
      const step = await iterator.next();
      if (step.done)
        return;
      yield step.value;
    }
  } finally {
    try {
      await iterator.return?.(undefined);
    } catch {}
  }
}
