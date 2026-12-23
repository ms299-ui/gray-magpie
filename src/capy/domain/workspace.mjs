import { CapyError } from "./errors.mjs";

const KINDS = new Set(["linked", "worktree"]);

function invalid(message) {
  throw new CapyError("invalid_request", message);
}

function nonEmptyString(value, field) {
  if (typeof value !== "string" || !value.trim())
    invalid(`${field} 必须是非空字符串`);
  return value.trim();
}

function stringMap(value, field) {
  if (value === undefined)
    return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value))
    invalid(`${field} 必须是对象`);
  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    const name = String(key).trim();
    if (!name)
      invalid(`${field} 的键不能为空`);
    out[name] = nonEmptyString(raw, `${field}.${name}`);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseText(text) {
  const value = text.trim();
  if (!value)
    return undefined;
  if (value.startsWith("{")) {
    try {
      return JSON.parse(value);
    } catch {
      invalid("MAGPIE_CAPY_WORKSPACE 不是合法 JSON");
    }
  }
  if (value === "worktree")
    return { kind: "worktree" };
  if (value.startsWith("worktree:")) {
    const rest = value.slice("worktree:".length).trim();
    const repos = rest ? rest.split(",").map((item) => item.trim()).filter(Boolean) : [];
    return { kind: "worktree", ...repos.length > 0 ? { repos } : {} };
  }
  if (value.startsWith("linked:")) {
    const root = value.slice("linked:".length).trim();
    if (!root)
      invalid("MAGPIE_CAPY_WORKSPACE=linked: 后面需要目录");
    return { kind: "linked", root };
  }
  invalid("MAGPIE_CAPY_WORKSPACE 格式应为 linked:<目录>、worktree[:repo1,repo2] 或 JSON");
}

export function normalizeWorkspace(value) {
  if (value === undefined || value === null)
    return undefined;
  let raw = value;
  if (typeof raw === "string")
    raw = parseText(raw);
  if (raw === undefined)
    return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    invalid("workspace 必须是对象");
  const kind = String(raw.kind ?? "").trim();
  if (!KINDS.has(kind))
    invalid("workspace.kind 只能是 linked 或 worktree");
  if (kind === "linked") {
    const root = nonEmptyString(raw.root, "workspace.root");
    const roots = stringMap(raw.roots, "workspace.roots");
    return {
      kind: "linked",
      root,
      ...roots ? { roots } : {},
    };
  }
  const out = { kind: "worktree" };
  if (raw.repos !== undefined) {
    if (!Array.isArray(raw.repos))
      invalid("workspace.repos 必须是数组");
    const repos = raw.repos.map((item) => nonEmptyString(item, "workspace.repos[]"));
    if (repos.length > 0)
      out.repos = repos;
  }
  const base = stringMap(raw.base, "workspace.base");
  if (base)
    out.base = base;
  if (raw.startFromOrigin !== undefined) {
    if (typeof raw.startFromOrigin !== "boolean")
      invalid("workspace.startFromOrigin 必须是布尔值");
    out.startFromOrigin = raw.startFromOrigin;
  }
  if (raw.root !== undefined)
    out.root = nonEmptyString(raw.root, "workspace.root");
  return out;
}

export function workspaceFromEnv(env = process.env) {
  return normalizeWorkspace(env.MAGPIE_CAPY_WORKSPACE);
}
