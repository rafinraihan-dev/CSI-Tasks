import { axisOf, AXIS_DIRECTIONS, otherAxis } from './signals';
import { DIRECTIONS, SignalColor, SignalMap } from './types';

export const MIN_YELLOW_MS = 5000;
export const MIN_ALL_RED_MS = 2000;

export interface SafetyConfig {
  yellowMs: number;
  allRedMs: number;
  ackTimeoutMs: number; // how long we wait for a controller ACK
}

export const DEFAULT_SAFETY_CONFIG: SafetyConfig = {
  yellowMs: MIN_YELLOW_MS,
  allRedMs: MIN_ALL_RED_MS,
  ackTimeoutMs: 3000,
};

/** A hard invariant would have been broken. This is a bug or an attack, never a normal rejection. */
export class SafetyViolationError extends Error {
  constructor(
    public readonly invariant: 'NO_CONFLICTING_GREENS' | 'CLEARANCE_SEQUENCE',
    message: string,
  ) {
    super(message);
    this.name = 'SafetyViolationError';
  }
}

/** A normal, expected refusal of an operator command (e.g. junction is degraded). */
export class CommandRejectedError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CommandRejectedError';
  }
}

/** Invariant 1: NORTH/SOUTH and EAST/WEST can never be GREEN at the same time. */
export function assertNoConflictingGreens(signals: SignalMap): void {
  const green = (axis: 'NS' | 'EW') => AXIS_DIRECTIONS[axis].some((d) => signals[d] === 'GREEN');
  if (green('NS') && green('EW')) {
    throw new SafetyViolationError(
      'NO_CONFLICTING_GREENS',
      'NORTH/SOUTH and EAST/WEST would be GREEN at the same time',
    );
  }
}

// Invariant 2: per direction, the only legal colour changes are
// RED -> GREEN -> YELLOW -> RED. Anything else skips a clearance step.
const ALLOWED_NEXT: Record<SignalColor, SignalColor[]> = {
  RED: ['RED', 'GREEN'],
  GREEN: ['GREEN', 'YELLOW'],
  YELLOW: ['YELLOW', 'RED'],
};

export function assertLegalTransition(prev: SignalMap, next: SignalMap): void {
  assertNoConflictingGreens(next);
  for (const d of DIRECTIONS) {
    if (!ALLOWED_NEXT[prev[d]].includes(next[d])) {
      throw new SafetyViolationError(
        'CLEARANCE_SEQUENCE',
        `${d}: ${prev[d]} -> ${next[d]} is illegal (only GREEN -> YELLOW -> RED -> GREEN)`,
      );
    }
    if (prev[d] === 'RED' && next[d] === 'GREEN') {
      for (const c of AXIS_DIRECTIONS[otherAxis(axisOf(d))]) {
        if (prev[c] !== 'RED') {
          throw new SafetyViolationError(
            'CLEARANCE_SEQUENCE',
            `${d} cannot turn GREEN while conflicting ${c} is ${prev[c]} (ALL_RED required first)`,
          );
        }
      }
    }
  }
}