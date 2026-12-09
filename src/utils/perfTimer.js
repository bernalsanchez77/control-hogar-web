/**
 * Lightweight console milestone timer for measuring cold-start and resume latency.
 * Uses `performance.now()` when available with `Date.now()` fallback.
 */
class PerfTimer {
  constructor() {
    this.flows = new Map();
  }

  _now() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  start(flow, label) {
    this.flows.set(flow, this._now());
    if (label) {
      console.log(`[Perf][${flow}] ${label}: 0ms`);
    }
  }

  mark(flow, label) {
    if (!this.flows.has(flow)) {
      return null;
    }
    const elapsed = Math.round(this._now() - this.flows.get(flow));
    console.log(`[Perf][${flow}] ${label}: ${elapsed}ms`);
    return elapsed;
  }

  reset(flow) {
    if (flow) {
      this.flows.delete(flow);
    } else {
      this.flows.clear();
    }
  }
}

const perfTimer = new PerfTimer();
export default perfTimer;
