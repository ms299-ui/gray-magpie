export class SystemClock {
  now() {
    return Date.now();
  }
  async sleep(ms, signal) {
    await new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      let timer;
      const onAbort = () => {
        if (timer !== undefined)
          clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      };
      timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, Math.max(0, ms));
      timer.unref?.();
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}
