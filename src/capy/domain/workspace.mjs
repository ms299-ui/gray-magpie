import { execFileSync } from "node:child_process";
import path from "node:path";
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

export function detectGitRepo(root) {
  try {
    const url = execFileSync("git", ["-C", root, "remote", "get-url", "origin"], {
      encoding: "utf8",
      timeout: 1500,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const match = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/iu.exec(url);
    return match ? `${match[1]}/${match[2]}` : "";
  } catch {
    return "";
  }
}

function looksWindows(value) {
  return /^[A-Za-z]:[\\/]/u.test(String(value ?? "")) || /^\\\\/u.test(String(value ?? ""));
}

function pathImpl(platform, ...values) {
  if (platform === "win32" || platform === "linux" || platform === "darwin")
    return platform === "win32" ? path.win32 : path.posix;
  return values.some(looksWindows) ? path.win32 : path.posix;
}

export function normalizePathForMatch(value, platform) {
  const p = pathImpl(platform, value);
  const resolved = p.resolve(String(value ?? ""));
  return p === path.win32 ? resolved.toLowerCase() : resolved;
}

export function isPathInside(root, target, platform) {
  const p = pathImpl(platform, root, target);
  const base = normalizePathForMatch(root, p === path.win32 ? "win32" : "linux");
  const abs = normalizePathForMatch(target, p === path.win32 ? "win32" : "linux");
  const rel = p.relative(base, abs);
  return rel === "" || rel !== ".." && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel);
}

export function matchWorkspaceRoot(workDir, candidates, platform = process.platform) {
  let best;
  let bestLength = -1;
  for (const candidate of candidates ?? []) {
    if (!candidate || typeof candidate.root !== "string" || !candidate.root.trim())
      continue;
    if (!isPathInside(candidate.root, workDir, platform))
      continue;
    const length = normalizePathForMatch(candidate.root, platform).length;
    if (length > bestLength) {
      best = candidate;
      bestLength = length;
    }
  }
  if (!best)
    return undefined;
  return {
    deviceId: best.deviceId,
    name: typeof best.name === "string" ? best.name : "",
    root: best.root,
    repos: Array.isArray(best.repos) ? best.repos : [],
    connected: best.connected === true,
  };
}

export function matchProject(projects, repos, root) {
  const wanted = new Set((repos ?? []).filter((repo) => typeof repo === "string" && repo).map((repo) => repo.toLowerCase()));
  for (const project of projects ?? []) {
    if (!project || typeof project !== "object")
      continue;
    const projectRepos = Array.isArray(project.repos) ? project.repos : [];
    if (projectRepos.some((repo) => wanted.has(String(repo).toLowerCase())))
      return project;
  }
  const cleaned = String(root ?? "").replace(/[\\/]+$/u, "");
  const base = (cleaned.split(/[\\/]/u).pop() ?? "").toLowerCase();
  if (!base)
    return undefined;
  const byName = (projects ?? []).filter((project) => {
    if (!project || typeof project !== "object")
      return false;
    return String(project.name ?? "").toLowerCase() === base || String(project.code ?? "").toLowerCase() === base;
  });
  return byName.length === 1 ? byName[0] : undefined;
}
