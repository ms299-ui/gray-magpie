import { describeModel, EXTRA_FREE_MODELS, freeFirst, mergeCatalog } from "../domain/model.mjs";
import { CapyError, isAuthError } from "../domain/errors.mjs";
import { keyHash } from "./key-hash.mjs";
const DEFAULT_TTL_MS = 10 * 60000;

export class CatalogUseCase {
  options;
  inflight = new Map;
  constructor(options) {
    this.options = options;
  }
  async load(apiKey, signal) {
    const cacheKey = `catalog:${await keyHash(apiKey)}`;
    const hit = this.options.cache?.get(cacheKey);
    if (hit)
      return hit;
    const pending = this.inflight.get(cacheKey);
    if (pending)
      return await pending;
    const task = (async () => {
      const snapshot = await this.loadSnapshot(apiKey, signal);
      this.options.cache?.set(cacheKey, snapshot, this.options.cacheTtlMs ?? DEFAULT_TTL_MS);
      return snapshot;
    })();
    this.inflight.set(cacheKey, task);
    try {
      return await task;
    } finally {
      if (this.inflight.get(cacheKey) === task)
        this.inflight.delete(cacheKey);
    }
  }
  async loadSnapshot(apiKey, signal) {
    try {
      const live = await this.options.publicPort.listModels(apiKey, signal);
      return {
        models: this.describe(mergeCatalog(live.items, EXTRA_FREE_MODELS)),
        ...live.default ? { default: live.default } : {}
      };
    } catch (error) {
      if (isAuthError(error))
        throw error;
      if (this.options.fallback.length === 0) {
        throw new CapyError("upstream_unavailable", "Capy 模型目录不可用", { cause: error });
      }
      return {
        models: this.describe(mergeCatalog(this.options.fallback, EXTRA_FREE_MODELS))
      };
    }
  }
  describe(raw) {
    return freeFirst(raw.map((item) => describeModel(item, { toolsEnabled: this.options.toolsEnabled })));
  }
}
