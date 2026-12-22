import { spawn } from "node:child_process";
import crypto from "node:crypto";
const V10_PREFIX = "v10";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const AES_KEY_BYTES = 32;
const DPAPI_TIMEOUT_MS = 15000;
export function powershellExecutable(env = process.env) {
  const systemRoot = String(env.SystemRoot ?? "").trim() || "C:\\Windows";
  return `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}
function powershell(script, stdin) {
  const encodedScript = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    const child = spawn(powershellExecutable(), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-EncodedCommand", encodedScript], { windowsHide: true });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled)
        return;
      settled = true;
      try {
        child.kill("SIGKILL");
      } catch {}
      reject(new Error("DPAPI timed out"));
    }, DPAPI_TIMEOUT_MS);
    timer.unref?.();
    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      if (settled)
        return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (settled)
        return;
      settled = true;
      clearTimeout(timer);
      if (code === 0)
        resolve(stdout.trim());
      else
        reject(new Error(`powershell exited ${String(code)}: ${stderr.slice(0, 200)}`));
    });
    try {
      child.stdin?.end(stdin);
    } catch (error) {
      if (settled)
        return;
      settled = true;
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
export async function dpapiUnprotect(blob) {
  if (process.platform !== "win32")
    throw new Error("DPAPI 只在 Windows 可用");
  const encoded = Buffer.from(blob).toString("base64");
  const script = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$raw=[Console]::In.ReadToEnd().Trim()
$b=[Convert]::FromBase64String($raw)
$p=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Convert]::ToBase64String($p)`;
  return Buffer.from(await powershell(script, encoded), "base64");
}
export async function dpapiProtect(text) {
  if (process.platform !== "win32")
    throw new Error("DPAPI 只在 Windows 可用");
  const encoded = Buffer.from(text, "utf8").toString("base64");
  const script = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$raw=[Console]::In.ReadToEnd().Trim()
$b=[Convert]::FromBase64String($raw)
$p=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Convert]::ToBase64String($p)`;
  return powershell(script, encoded);
}
export function decryptChromiumAesGcm(ciphertextBase64, key) {
  const raw = Buffer.from(ciphertextBase64, "base64");
  if (raw.length < V10_PREFIX.length + NONCE_BYTES + TAG_BYTES) {
    throw new Error("ciphertext 长度异常");
  }
  if (raw.subarray(0, V10_PREFIX.length).toString("latin1") !== V10_PREFIX) {
    throw new Error("ciphertext 不是 v10 格式");
  }
  const nonce = raw.subarray(V10_PREFIX.length, V10_PREFIX.length + NONCE_BYTES);
  const body = raw.subarray(V10_PREFIX.length + NONCE_BYTES, raw.length - TAG_BYTES);
  const tag = raw.subarray(raw.length - TAG_BYTES);
  const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(key), nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8").trim();
}
export function coerceAesKey(value) {
  let key = null;
  if (Buffer.isBuffer(value))
    key = value;
  else if (ArrayBuffer.isView(value))
    key = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  else if (value instanceof ArrayBuffer)
    key = Buffer.from(value);
  else if (typeof value === "string" && /^[0-9a-fA-F]{64}$/u.test(value.trim())) {
    key = Buffer.from(value.trim(), "hex");
  }
  if (!key || key.length !== AES_KEY_BYTES)
    throw new Error("AES key 必须是 32 字节");
  return key;
}
