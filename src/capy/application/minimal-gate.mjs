export class MinimalVariantGate {
  disabledByDefault;
  unsupported = new Map;
  constructor(disabledByDefault) {
    this.disabledByDefault = disabledByDefault;
  }
  isUnsupported(key) {
    return this.unsupported.get(key) ?? this.disabledByDefault;
  }
  markUnsupported(key) {
    this.unsupported.set(key, true);
  }
}
