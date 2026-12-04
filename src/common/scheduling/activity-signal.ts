import { EventEmitter } from 'node:events';

export type ActivityKind = 'kick' | 'hold';

export class ActivitySignal {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  emit(kind: ActivityKind = 'kick'): void {
    this.emitter.emit('activity', kind);
  }

  on(handler: (kind: ActivityKind) => void): () => void {
    this.emitter.on('activity', handler);

    return () => {
      this.emitter.off('activity', handler);
    };
  }
}
