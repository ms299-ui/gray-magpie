import { describeModel, EXTRA_FREE_MODELS, freeFirst, mergeCatalog } from "../domain/model.mjs";
import { CapyError, isAuthError } from "../domain/errors.mjs";
import { keyHash } from "./key-hash.mjs";
const DEFAULT_TTL_MS = 10 * 60000;

export class CatalogUseCase {
  options;
  constructor(options) {
    this.options = options;
  }
  async load(apiKey, signal) {
    const cacheKey = `catalog:${await keyHash(apiKey)}`;
    const hit = this.options.cache?.get(cacheKey);
    if (hit)
      return hit;
    const snapshot = await this.loadSnapshot(apiKey, signal);
    this.options.cache?.set(cacheKey, snapshot, this.options.cacheTtlMs ?? DEFAULT_TTL_MS);
    return snapshot;
  }
  async loadSnapshot(apiKey, signal) {
    try {
      const live = await this.options.publicPort.listModels(apiKey, signal);
      return {
        models: this.describe(freeFirst(mergeCatalog(live.items, EXTRA_FREE_MODELS))),
        ...live.default ? { default: live.default } : {}
      };
    } catch (error) {
      if (isAuthError(error))
        throw error;
      if (this.options.fallback.length === 0) {
        throw new CapyError("upstream_unavailable", "Capy 模型目录不可用", { cause: error });
      }
      return {
        models: this.describe(freeFirst(mergeCatalog(this.options.fallback, EXTRA_FREE_MODELS)))
      };
    }
  }
  describe(raw) {
    return freeFirst(raw.map((item) => describeModel(item, { toolsEnabled: this.options.toolsEnabled })));
  }
}
