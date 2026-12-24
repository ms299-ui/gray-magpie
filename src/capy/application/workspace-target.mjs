import os from "node:os";
import { accountKey } from "../domain/account.mjs";
import { detectGitRepo, matchProject, matchWorkspaceRoot } from "../domain/workspace.mjs";

const CACHE_TTL_MS = 60_000;

export class WorkspaceResolver {
  app;
  clock;
  cache = new Map;
  inflight = new Map;
  constructor(options) {
    this.app = options.app;
    this.clock = options.clock;
  }
  now() {
    return this.clock?.now?.() ?? Date.now();
  }
  async load(session, jwt, signal) {
    const key = accountKey(session);
    const now = this.now();
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > now)
      return hit;
    const pending = this.inflight.get(key);
    if (pending)
      return await pending;
    const task = (async () => {
      const [projects, devices] = await Promise.all([
        typeof this.app.listProjects === "function"
          ? this.app.listProjects(jwt, session.orgId, signal, session.clientId).catch(() => null)
          : Promise.resolve(null),
        typeof this.app.listDeviceWorkspaces === "function"
          ? this.app.listDeviceWorkspaces(jwt, session.orgId, signal, session.clientId).catch(() => null)
          : Promise.resolve(null),
      ]);
      const failed = projects === null && devices === null;
      const value = {
        expiresAt: now + (failed ? 5000 : CACHE_TTL_MS),
        projects: projects ?? hit?.projects ?? [],
        devices: devices ?? hit?.devices ?? [],
      };
      this.cache.set(key, value);
      return value;
    })();
    this.inflight.set(key, task);
    try {
      return await task;
    } finally {
      if (this.inflight.get(key) === task)
        this.inflight.delete(key);
    }
  }
  async resolve(session, jwt, workDir, signal, options = {}) {
    if (typeof workDir !== "string" || !workDir.trim())
      return undefined;
    const { projects, devices } = await this.load(session, jwt, signal);
    const candidates = [];
    for (const device of devices) {
      for (const workspace of device.workspaces ?? []) {
        candidates.push({
          deviceId: device.id,
          name: device.name ?? "",
          connected: device.connected === true,
          root: workspace.root,
          repos: workspace.repos ?? [],
        });
      }
    }
    const matched = matchWorkspaceRoot(workDir, candidates);
    if (!matched)
      return undefined;
    const repos = matched.repos.length > 0 ? matched.repos : [detectGitRepo(matched.root)].filter(Boolean);
    const project = matchProject(projects, repos, matched.root);
    if (!project)
      return undefined;
    const headlessId = options.headlessDeviceId ?? "";
    const localHost = os.hostname().toLowerCase().split(".")[0];
    const preferred = candidates
      .filter((candidate) => candidate.root === matched.root)
      .sort((a, b) => {
        const aLocal = a.name.toLowerCase().split(".")[0] === localHost;
        const bLocal = b.name.toLowerCase().split(".")[0] === localHost;
        if (aLocal !== bLocal)
          return aLocal ? -1 : 1;
        const aExternal = a.deviceId !== headlessId && a.connected;
        const bExternal = b.deviceId !== headlessId && b.connected;
        if (aExternal !== bExternal)
          return aExternal ? -1 : 1;
        if (a.connected !== b.connected)
          return a.connected ? -1 : 1;
        return 0;
      })[0];
    return {
      projectId: project.id,
      deviceId: preferred?.connected ? preferred.deviceId : undefined,
      workspace: { kind: "linked", root: matched.root },
    };
  }
  clear() {
    this.cache.clear();
  }
}
