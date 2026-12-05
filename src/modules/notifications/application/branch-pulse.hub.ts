import { EventEmitter } from 'node:events';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  BRANCH_PULSE_TOPICS,
  type BranchPulseSnapshot,
  type BranchPulseTopic,
} from '../domain/branch-pulse';

type BranchPulseState = {
  seq: number;
  topics: Record<BranchPulseTopic, number>;
};

const SHUTDOWN = Symbol('branch-pulse-shutdown');

@Injectable()
export class BranchPulseHub implements OnModuleDestroy {
  private readonly emitter = new EventEmitter();
  private readonly branches = new Map<string, BranchPulseState>();
  private readonly base = Date.now();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  bump(branchId: string, topics: readonly BranchPulseTopic[]): void {
    const valid = topics.filter((topic) => BRANCH_PULSE_TOPICS.includes(topic));

    if (valid.length === 0) {
      return;
    }

    const state = this.branches.get(branchId) ?? this.createState();

    this.branches.set(branchId, state);
    state.seq += 1;

    for (const topic of valid) {
      state.topics[topic] = state.seq;
    }

    this.emitter.emit(branchId);
  }

  snapshot(branchId: string, since?: number): BranchPulseSnapshot {
    const state = this.branches.get(branchId);
    const cursor = state?.seq ?? this.base;

    if (since === undefined) {
      return { cursor, changed: [] };
    }

    if (since < this.base || since > cursor) {
      return { cursor, changed: [...BRANCH_PULSE_TOPICS] };
    }

    return {
      cursor,
      changed: BRANCH_PULSE_TOPICS.filter(
        (topic) => (state?.topics[topic] ?? this.base) > since,
      ),
    };
  }

  wait(
    branchId: string,
    since: number | undefined,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<BranchPulseSnapshot> {
    const initial = this.snapshot(branchId, since);

    if (
      since === undefined ||
      initial.changed.length > 0 ||
      timeoutMs <= 0 ||
      signal?.aborted
    ) {
      return Promise.resolve(initial);
    }

    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.emitter.off(branchId, finish);
        this.emitter.off(SHUTDOWN, finish);
        signal?.removeEventListener('abort', finish);
        resolve(Promise.resolve().then(() => this.snapshot(branchId, since)));
      };
      const timer = setTimeout(finish, timeoutMs);

      this.emitter.on(branchId, finish);
      this.emitter.on(SHUTDOWN, finish);
      signal?.addEventListener('abort', finish, { once: true });
    });
  }

  onModuleDestroy(): void {
    this.emitter.emit(SHUTDOWN);
  }

  private createState(): BranchPulseState {
    return {
      seq: this.base,
      topics: { kitchen: this.base, floor: this.base, alerts: this.base },
    };
  }
}
