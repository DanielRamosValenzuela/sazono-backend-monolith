export class IntervalGate {
  private readonly lastAllowedAt = new Map<string, number>();

  constructor(private readonly intervalMs: number) {}

  allow(key: string, now: number = Date.now()): boolean {
    const last = this.lastAllowedAt.get(key);

    if (last !== undefined && now - last < this.intervalMs) {
      return false;
    }

    this.lastAllowedAt.set(key, now);

    return true;
  }
}
