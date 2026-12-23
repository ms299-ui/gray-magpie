import { accountKey } from "../domain/account.mjs";
import { buildPrompt } from "../domain/chat.mjs";
import { CapyError, isAccountSuspended } from "../domain/errors.mjs";
import { DeviceUseCase } from "./device.mjs";
import { PublicSseNormalizer } from "./stream.mjs";
const JWT_TTL_MS = 50000;
const MAX_JWT_ENTRIES = 128;

export class ChatUseCase {
  options;
  jwtCache = new Map;
  jwtInflight = new Map;
  constructor(options) {
    this.options = options;
  }
  async resolveTarget(session, jwt, run) {
    if (this.options.projectId || this.options.workspace || this.options.deviceId) {
      return {
        projectId: this.options.projectId,
        deviceId: this.options.deviceId,
        workspace: this.options.workspace,
      };
    }
    if (!run.workDir || !this.options.workspaceResolver)
      return undefined;
    const headlessDeviceId = await this.options.device.storedId?.(session)
      || this.options.device.peek?.(session)?.id
      || "";
    return await this.options.workspaceResolver
      .resolve(session, jwt, run.workDir, run.signal, { headlessDeviceId })
      .catch(() => undefined);
  }
  async* stream(session, request, run = {}) {
    const jwt = await this.sessionJwt(session, run.signal);
    const target = await this.resolveTarget(session, jwt, run);
    const targetDeviceId = target?.deviceId;
    const useHeadless = !targetDeviceId || await this.options.device.owns?.(session, targetDeviceId);
    const device = useHeadless ? await this.options.device.ensure(session, run.signal) : null;
    const deviceId = targetDeviceId || device.id;
    const projectId = target?.projectId;
    const workspace = target?.workspace;
    const toolInstruction = this.options.toolsEnabled ? this.options.tools.instruction(request.tools ?? [], request.toolChoice) : "";
    const prompt = buildPrompt(request.messages, { toolInstruction, nonce: this.options.ids.uuid() });
    const modelId = run.modelId ?? request.model;
    const create = async (promptVariant) => {
      const requestId = this.options.ids.ulid();
      const jamId = `jam_${this.options.ids.ulid()}`;
      if (useHeadless && workspace?.kind === "linked" && workspace.root)
        this.options.device.bindWorkspace?.(session, jamId, workspace.root);
      return await this.options.app.createJam(jwt, session.orgId, {
        jamId,
        requestId,
        clientKey: requestId,
        message: prompt,
        modelId,
        deviceId,
        ...projectId ? { projectId } : {},
        ...workspace ? { workspace } : {},
        ...run.reasoningMode ? { reasoningMode: run.reasoningMode } : {},
        ...run.files && run.files.length > 0 ? { files: run.files } : {},
        ...promptVariant ? { promptVariant } : {}
      }, run.signal, session.clientId);
    };
    let thread;
    try {
      thread = await create(run.promptVariant);
    } catch (error) {
      if (isAccountSuspended(error)) {
        this.options.device.noteSuspended?.(session);
        throw error;
      }
      if (run.promptVariant === "minimal" && error instanceof CapyError && error.status === 403) {
        run.onVariantFallback?.();
        try {
          thread = await create();
        } catch (fallbackError) {
          if (isAccountSuspended(fallbackError))
            this.options.device.noteSuspended?.(session);
          throw fallbackError;
        }
      } else {
        throw error;
      }
    }
    if (thread.primaryMachine.kind !== "device") {
      throw new CapyError("upstream_unavailable", "Capy 没有把线程放到设备（返回了云端机器）");
    }
    run.onThread?.(thread);
    const createBlocked = askError(thread);
    if (createBlocked)
      throw createBlocked;
    if (thread.ask === undefined) {
      let detail;
      try {
        detail = await this.options.app.getJam(jwt, session.orgId, thread.id, run.signal, session.clientId);
      } catch (error) {
        if (isAccountSuspended(error))
          this.options.device.noteSuspended?.(session);
        throw error;
      }
      const blocked = askError(detail);
      if (blocked)
        throw blocked;
    }
    let completedNormally = false;
    try {
      const realtime = this.options.realtime;
      if (realtime) {
        let emitted = false;
        try {
          for await (const event of realtime.stream({
            token: jwt,
            refreshToken: () => this.sessionJwt(session, run.signal),
            jamId: thread.id,
            signal: run.signal
          })) {
            if (event.type === "delta" || event.type === "reasoning") {
              emitted = true;
              yield event;
              continue;
            }
            if (event.type === "done") {
              if (!emitted)
                break;
              completedNormally = true;
              yield event;
              return;
            }
            if (event.type === "failed") {
              const failure = await this.jamFailure(jwt, session.orgId, thread.id, run.signal, session.clientId);
              yield {
                type: "error",
                error: failure ?? new CapyError("upstream_error", "Capy 线程失败，但没有返回错误详情")
              };
              return;
            }
            if (event.type === "error") {
              if (isAccountSuspended(event.error))
                this.options.device.noteSuspended?.(session);
              yield event;
              return;
            }
            yield event;
          }
          if (emitted) {
            completedNormally = true;
            yield { type: "done" };
            return;
          }
        } catch (error) {
          if (isAbort(error))
            throw error;
          if (emitted) {
            if (isAccountSuspended(error))
              this.options.device.noteSuspended?.(session);
            yield {
              type: "error",
              error: error instanceof CapyError ? error : new CapyError("upstream_unavailable", errorMessage(error), { cause: error })
            };
            return;
          }
        }
      }
      const normalizer = new PublicSseNormalizer;
      for await (const frame of this.options.publicApi.streamThread(session.accessToken, thread.id, run.signal)) {
        for (const event of normalizer.push(frame))
          yield event;
        if (normalizer.completed)
          break;
      }
      if (!normalizer.text && !normalizer.hasError) {
        const failure = await this.jamFailure(jwt, session.orgId, thread.id, run.signal, session.clientId);
        if (failure) {
          yield { type: "error", error: failure };
          return;
        }
      }
      const finishEvents = normalizer.finish();
      for (const event of finishEvents)
        yield event;
      if (finishEvents.some((event) => event.type === "done"))
        completedNormally = true;
    } catch (error) {
      if (error instanceof CapyError) {
        yield { type: "error", error };
        return;
      }
      if (isAbort(error))
        throw error;
      yield {
        type: "error",
        error: new CapyError("upstream_unavailable", errorMessage(error), { cause: error })
      };
    } finally {
      if (!completedNormally) {
        try {
          await this.options.app.interruptJam(jwt, session.orgId, thread.id, run.signal, session.clientId);
        } catch {}
      }
    }
  }
  async jamFailure(jwt, orgId, jamId, signal, clientId = "") {
    const detail = await this.options.app.getJam(jwt, orgId, jamId, signal, clientId).catch(() => null);
    const blocked = askError(detail);
    if (blocked)
      return blocked;
    if (detail?.status !== "failed")
      return null;
    const events = await this.options.app.getJamEvents(jwt, orgId, jamId, signal, clientId).catch(() => []);
    for (const event of [...events].reverse()) {
      if (event.kind !== "error")
        continue;
      const code = event.payload?.code ?? "";
      const message = event.payload?.message ?? "Capy 线程失败";
      return mapJamError(code, message);
    }
    return new CapyError("upstream_error", "Capy 线程失败，但没有返回错误详情");
  }
  async cancel(session, jamId) {
    try {
      const jwt = await this.sessionJwt(session);
      await this.options.app.interruptJam(jwt, session.orgId, jamId, undefined, session.clientId);
    } catch {}
  }
  async sessionJwt(session, signal) {
    const key = `${accountKey(session)}:${session.clerk.sessionId}`;
    const hit = this.jwtCache.get(key);
    const now = this.options.clock.now();
    if (hit) {
      if (hit.expiresAt > now)
        return hit.jwt;
      this.jwtCache.delete(key);
    }
    const inflight = this.jwtInflight.get(key);
    if (inflight)
      return await inflight;
    const task = (async () => {
      const jwt = await this.options.app.sessionJwt(session.clerk, signal);
      while (this.jwtCache.size >= MAX_JWT_ENTRIES) {
        const oldest = this.jwtCache.keys().next().value;
        if (oldest === undefined)
          break;
        this.jwtCache.delete(oldest);
      }
      this.jwtCache.set(key, { jwt, expiresAt: this.options.clock.now() + JWT_TTL_MS });
      return jwt;
    })();
    this.jwtInflight.set(key, task);
    try {
      return await task;
    } finally {
      if (this.jwtInflight.get(key) === task)
        this.jwtInflight.delete(key);
    }
  }
}
function askError(detail) {
  const ask = detail?.ask;
  if (!ask)
    return null;
  if (ask.kind === "credits") {
    return new CapyError("insufficient_quota", ask.text || "Capy 额度不足");
  }
  if (ask.kind === "desktop") {
    return new CapyError("upstream_unavailable", ask.text || "Capy 线程需要人工/桌面端操作");
  }
  return new CapyError("upstream_error", ask.text || `Capy 线程阻塞：${ask.kind}`);
}
function mapJamError(code, message) {
  if (code === "region_unsupported")
    return new CapyError("region_unsupported", message, { detail: code });
  if (code === "unauthorized")
    return new CapyError("session_expired", message, { detail: code });
  if (code === "forbidden")
    return new CapyError("upstream_error", message, { status: 403, detail: code });
  if (code === "rate_limited")
    return new CapyError("rate_limited", message, { detail: code });
  if (/quota|credit/iu.test(code))
    return new CapyError("insufficient_quota", message, { detail: code });
  if (/ModelSelection/iu.test(code))
    return new CapyError("model_not_found", message, { detail: code });
  return new CapyError("upstream_error", message, { detail: code });
}
function isAbort(error) {
  return error instanceof DOMException && error.name === "AbortError";
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
