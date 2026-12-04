export interface AdaptiveLoopOptions {
  run: () => Promise<boolean>;
  busyMs: number;
  idleMs: number;
  holdMs: number;
  onError: (error: unknown) => void;
}

const KICK_DELAY_MS = 25;

export class AdaptiveLoop {
  private readonly run: () => Promise<boolean>;
  private readonly busyMs: number;
  private readonly idleMs: number;
  private readonly holdMs: number;
  private readonly onError: (error: unknown) => void;
  private timer: NodeJS.Timeout | null = null;
  private nextAt = 0;
  private running = false;
  private rerun = false;
  private busyUntil = 0;
  private stopped = false;

  constructor(options: AdaptiveLoopOptions) {
    this.run = options.run;
    this.busyMs = options.busyMs;
    this.idleMs = Math.max(options.idleMs, options.busyMs);
    this.holdMs = options.holdMs;
    this.onError = options.onError;
  }

  start(): void {
    this.stopped = false;
    this.busyUntil = Date.now() + this.holdMs;
    this.schedule(this.busyMs);
  }

  stop(): void {
    this.stopped = true;

    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  kick(): void {
    if (this.stopped) {
      return;
    }

    const now = Date.now();

    this.busyUntil = now + this.holdMs;

    if (this.running) {
      this.rerun = true;

      return;
    }

    if (this.nextAt > now + KICK_DELAY_MS) {
      this.schedule(KICK_DELAY_MS);
    }
  }

  hold(): void {
    if (this.stopped) {
      return;
    }

    const now = Date.now();

    this.busyUntil = now + this.holdMs;

    if (!this.running && this.nextAt > now + this.busyMs) {
      this.schedule(this.busyMs);
    }
  }

  private schedule(delayMs: number): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }

    this.nextAt = Date.now() + delayMs;
    this.timer = setTimeout(() => {
      void this.fire();
    }, delayMs);
    this.timer.unref();
  }

  private async fire(): Promise<void> {
    if (this.stopped) {
      return;
    }

    if (this.running) {
      this.rerun = true;

      return;
    }

    this.running = true;

    try {
      if (await this.run()) {
        this.busyUntil = Date.now() + this.holdMs;
      }
    } catch (error) {
      this.onError(error);
    } finally {
      this.running = false;

      if (!this.stopped) {
        if (this.rerun) {
          this.rerun = false;
          this.schedule(KICK_DELAY_MS);
        } else {
          this.schedule(
            Date.now() < this.busyUntil ? this.busyMs : this.idleMs,
          );
        }
      }
    }
  }
}
