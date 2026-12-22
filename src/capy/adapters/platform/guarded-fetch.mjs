import { lookup as dnsLookup } from "node:dns/promises";
import { CapyError } from "../../domain/errors.mjs";
import { isBlockedHostname, isBlockedIp, isIpLiteral } from "../../domain/net.mjs";
const DEFAULT_PORTS = [80, 443];
const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_REDIRECTS = 3;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
function defaultLookup(hostname) {
  return dnsLookup(hostname, { all: true, verbatim: true });
}
function toUrl(input) {
  if (input instanceof URL)
    return new URL(input.toString());
  if (typeof input === "string")
    return new URL(input);
  return new URL(input.url);
}
function combineSignals(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal)
    return timeout;
  const ctor = AbortSignal;
  if (typeof ctor.any === "function")
    return ctor.any([signal, timeout]);
  const controller = new AbortController;
  const abort = () => controller.abort();
  if (signal.aborted || timeout.aborted) {
    abort();
    return controller.signal;
  }
  signal.addEventListener("abort", abort, { once: true });
  timeout.addEventListener("abort", abort, { once: true });
  return controller.signal;
}
async function cancelBody(response) {
  try {
    await response.body?.cancel();
  } catch {}
}
function dropCredentials(init) {
  if (!init.headers)
    return init;
  const headers = new Headers(init.headers);
  headers.delete("authorization");
  headers.delete("cookie");
  headers.delete("proxy-authorization");
  return { ...init, headers };
}
export function createGuardedFetch(baseFetch, options = {}) {
  const allowPorts = options.allowPorts ?? DEFAULT_PORTS;
  const requireHttps = options.requireHttps === true;
  const maxRedirects = Math.max(0, Math.trunc(options.maxRedirects ?? DEFAULT_MAX_REDIRECTS));
  const timeoutMs = Math.max(1, Math.trunc(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const lookup = options.lookup ?? defaultLookup;
  const blocked = (reason) => {
    options.onBlock?.(reason);
    return new CapyError("invalid_request", `目标地址被拒绝：${reason}`, { detail: reason });
  };
  const assertAllowed = async (url) => {
    if (url.username || url.password)
      throw blocked("URL 不允许携带 userinfo");
    if (url.protocol !== "http:" && url.protocol !== "https:")
      throw blocked(`不支持的协议 ${url.protocol}`);
    if (requireHttps && url.protocol !== "https:")
      throw blocked("只允许 https");
    const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    if (!allowPorts.includes(port))
      throw blocked(`端口 ${port} 不在白名单`);
    const host = url.hostname.replace(/^\[/u, "").replace(/\]$/u, "");
    if (!host)
      throw blocked("URL 缺少主机名");
    if (isBlockedHostname(host))
      throw blocked(`主机 ${host} 指向本机/内网`);
    if (isIpLiteral(host))
      return;
    if (options.skipDnsCheck)
      return;
    const addrs = await lookup(host).catch(() => null);
    if (!addrs || addrs.length === 0)
      throw blocked(`DNS 无结果：${host}`);
    for (const addr of addrs) {
      if (isBlockedIp(addr.address))
        throw blocked(`DNS 解析到内网地址（${addr.address}）`);
    }
  };
  const guarded = async (input, init = {}) => {
    let current = toUrl(input);
    let remaining = maxRedirects;
    let currentInit = init;
    for (;; ) {
      await assertAllowed(current);
      const response = await baseFetch(current.toString(), {
        ...currentInit,
        redirect: "manual",
        signal: combineSignals(init.signal ?? undefined, timeoutMs)
      });
      if (!REDIRECT_STATUS.has(response.status))
        return response;
      if (remaining <= 0)
        return response;
      const location = response.headers.get("location");
      if (!location)
        return response;
      const next = new URL(location, current);
      await cancelBody(response);
      if (next.host !== current.host)
        currentInit = dropCredentials(currentInit);
      current = next;
      remaining -= 1;
    }
  };
  return guarded;
}
