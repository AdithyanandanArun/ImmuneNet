export type FixRouterOptions = { matchProbability?: number; lookupMs?: number; agentMs?: number; reuseMs?: number; missMs?: number; alpha?: number };

export class FixRouter {
  private probability: number;
  private lookupMs: number;
  private readonly agentMs: number;
  private readonly reuseMs: number;
  private readonly missMs: number;
  private readonly alpha: number;

  constructor(options: FixRouterOptions = {}) {
    this.probability = options.matchProbability ?? 0.15;
    this.lookupMs = options.lookupMs ?? 400;
    this.agentMs = options.agentMs ?? 120_000;
    this.reuseMs = options.reuseMs ?? 20_000;
    this.missMs = options.missMs ?? 0;
    this.alpha = options.alpha ?? 0.2;
  }

  benefit() {
    return this.probability * (this.agentMs - this.reuseMs) - this.lookupMs - (1 - this.probability) * this.missMs;
  }

  shouldSearchRemote(query: string) {
    return process.env.IMMUNENET_ROUTING === "off" || (query.trim().length >= 12 && this.benefit() >= 0);
  }

  recordLookup(latencyMs: number, matched: boolean) {
    this.lookupMs = this.lookupMs * (1 - this.alpha) + latencyMs * this.alpha;
    this.probability = this.probability * (1 - this.alpha) + Number(matched) * this.alpha;
  }
}
