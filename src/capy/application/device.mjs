import { accountKey } from "../domain/account.mjs";

export class DeviceUseCase {
  runtime;
  inflight = new Map;
  constructor(runtime) {
    this.runtime = runtime;
  }
  async ensure(session, signal) {
    const key = accountKey(session);
    const hit = this.inflight.get(key);
    if (hit)
      return await hit;
    const task = this.runtime.ensure(session, signal);
    this.inflight.set(key, task);
    try {
      return await task;
    } finally {
      this.inflight.delete(key);
    }
  }
  peek(session) {
    return this.runtime.peek(session);
  }
  noteSuspended(session) {
    this.runtime.noteSuspended?.(session);
  }
  close() {
    this.inflight.clear();
    this.runtime.close();
  }
}
