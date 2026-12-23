import { createHash } from "node:crypto";
import { textOfContent } from "../domain/chat.mjs";

export const DEFAULT_THREAD_TTL_MS = 30 * 60_000;
export const DEFAULT_THREAD_MAX = 256;

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

export function hashMessages(messages) {
  return digest(JSON.stringify(messages ?? []));
}

export function derivedSeed(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const systems = list
    .filter((message) => message.role === "system" || message.role === "developer")
    .map((message) => textOfContent(message.content).trim())
    .filter(Boolean);
  const firstUser = list.find((message) => message.role === "user");
  if (!firstUser)
    return "";
  const text = textOfContent(firstUser.content).trim();
  if (!text)
    return "";
  return digest(`${systems.join("\0")}\0${text}`).slice(0, 24);
}

export function conversationKeyOf({ accountKey, orgId, modelId, targetKey, conversation = {}, messages = [] }) {
  const sessionId = clean(conversation.sessionId);
  const subagentId = clean(conversation.subagentId);
  const parentSubagentId = clean(conversation.parentSubagentId);
  const conversationId = clean(conversation.conversationId);
  const declared = Boolean(sessionId || subagentId || conversationId || conversation.declared);
  if (!declared && messages.length < 3)
    return "";
  const parts = [
    String(accountKey ?? ""),
    String(orgId ?? ""),
    String(modelId ?? ""),
    String(targetKey ?? ""),
  ];
  if (sessionId)
    parts.push(`session:${sessionId}`);
  if (subagentId)
    parts.push(`subagent:${subagentId}`);
  if (parentSubagentId)
    parts.push(`parent:${parentSubagentId}`);
  if (conversationId)
    parts.push(`conv:${conversationId}`);
  if (!sessionId && !subagentId && !conversationId) {
    const seed = derivedSeed(messages);
    if (!seed)
      return "";
    parts.push(`derived:${seed}`);
  }
  return digest(parts.join("\0"));
}

export function lastUserText(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index];
    if (message.role !== "user")
      continue;
    const text = textOfContent(message.content).trim();
    if (text)
      return text;
  }
  return "";
}

export class ConversationRegistry {
  entries = new Map;
  responses = new Map;
  ttlMs;
  max;
  now;
  nextGeneration = 1;

  constructor({ ttlMs = DEFAULT_THREAD_TTL_MS, max = DEFAULT_THREAD_MAX, now = () => Date.now() } = {}) {
    this.ttlMs = Math.max(1_000, Number(ttlMs) || DEFAULT_THREAD_TTL_MS);
    this.max = Math.max(1, Number(max) || DEFAULT_THREAD_MAX);
    this.now = now;
  }

  sweep() {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (!entry.busy && now - entry.lastUsed > this.ttlMs) {
        entry.dropped = true;
        this.entries.delete(key);
      }
    }
    for (const [responseId, record] of this.responses) {
      if (record.entry?.dropped || now - record.lastUsed > this.ttlMs)
        this.responses.delete(responseId);
    }
    this.trim();
  }

  trim() {
    while (this.entries.size > this.max) {
      let oldestKey = "";
      let oldest = Infinity;
      for (const [key, entry] of this.entries) {
        if (entry.busy)
          continue;
        if (entry.lastUsed < oldest) {
          oldest = entry.lastUsed;
          oldestKey = key;
        }
      }
      if (!oldestKey)
        break;
      const entry = this.entries.get(oldestKey);
      if (entry)
        entry.dropped = true;
      this.entries.delete(oldestKey);
    }
    while (this.responses.size > this.max) {
      const oldest = this.responses.keys().next().value;
      if (oldest === undefined)
        break;
      this.responses.delete(oldest);
    }
  }

  get(key) {
    this.sweep();
    return this.entries.get(key);
  }

  async acquire(key, { waitMs = 0 } = {}) {
    this.sweep();
    const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
    for (;;) {
      const entry = this.entries.get(key);
      if (!entry) {
        const created = {
          key,
          jamId: "",
          busy: true,
          dropped: false,
          generation: 0,
          lastUsed: this.now(),
        };
        this.entries.set(key, created);
        return { entry: created, busy: false, release: () => this.release(key, created) };
      }
      if (!entry.busy) {
        entry.busy = true;
        return { entry, busy: false, release: () => this.release(key, entry) };
      }
      if (Date.now() >= deadline)
        return { entry, busy: true, release: () => {} };
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  release(key, entry) {
    entry.busy = false;
    entry.lastUsed = this.now();
    if (!entry.jamId && this.entries.get(key) === entry) {
      entry.dropped = true;
      this.entries.delete(key);
    }
  }

  bind(key, patch) {
    const previous = this.entries.get(key);
    if (previous)
      previous.dropped = true;
    const entry = {
      key,
      jamId: "",
      busy: false,
      dropped: false,
      generation: this.nextGeneration++,
      lastUsed: this.now(),
      ...patch,
    };
    this.entries.set(key, entry);
    this.trim();
    return entry;
  }

  bindIfCurrent(key, entry, patch) {
    if (!entry || this.entries.get(key) !== entry)
      return false;
    Object.assign(entry, patch, { busy: false, dropped: false, lastUsed: this.now() });
    if (!entry.generation)
      entry.generation = this.nextGeneration++;
    return true;
  }

  dropIfCurrent(key, entry) {
    if (!entry || this.entries.get(key) !== entry)
      return false;
    entry.dropped = true;
    this.entries.delete(key);
    return true;
  }

  drop(key) {
    const entry = this.entries.get(key);
    if (entry)
      entry.dropped = true;
    this.entries.delete(key);
  }

  bindResponse(responseId, entry) {
    if (!responseId || !entry)
      return;
    this.responses.set(responseId, { entry, lastUsed: this.now() });
    this.trim();
  }

  getResponse(responseId) {
    this.sweep();
    const record = this.responses.get(responseId);
    if (!record)
      return undefined;
    if (record.entry?.dropped) {
      this.responses.delete(responseId);
      return undefined;
    }
    return record.entry;
  }
}
