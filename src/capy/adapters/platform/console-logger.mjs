import { redact, redactFields } from "../../observability/redact.mjs";

export class ConsoleLogger {
  prefix;
  constructor(prefix = "capy") {
    this.prefix = prefix;
  }
  event(name, fields) {
    this.write("info", name, fields);
  }
  warn(message, fields) {
    this.write("warn", message, fields);
  }
  write(level, message, fields) {
    const payload = {
      level,
      at: new Date().toISOString(),
      plugin: this.prefix,
      event: redact(message),
      ...fields ? redactFields(fields) : {}
    };
    try {
      console.error(JSON.stringify(payload));
    } catch {}
  }
}
