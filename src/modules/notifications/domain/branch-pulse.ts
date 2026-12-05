export type BranchPulseTopic = 'kitchen' | 'floor' | 'alerts';

export const BRANCH_PULSE_TOPICS: readonly BranchPulseTopic[] = [
  'kitchen',
  'floor',
  'alerts',
];

export const PULSE_DEFAULT_WAIT_SECONDS = 25;

export const PULSE_MAX_WAIT_SECONDS = 28;

export const BRANCH_PULSE_BUMP_EVENT = 'branch-pulse.bump';

export interface BranchPulseBumpEvent {
  branchId: string;
  topics: BranchPulseTopic[];
}

export interface BranchPulseSnapshot {
  cursor: number;
  changed: BranchPulseTopic[];
}
