import { Axis, Direction, SignalMap, Stage } from './types';

export const AXIS_DIRECTIONS: Record<Axis, Direction[]> = {
  NS: ['NORTH', 'SOUTH'],
  EW: ['EAST', 'WEST'],
};

export function axisOf(d: Direction): Axis {
  return d === 'NORTH' || d === 'SOUTH' ? 'NS' : 'EW';
}

export function otherAxis(a: Axis): Axis {
  return a === 'NS' ? 'EW' : 'NS';
}

export function allRed(): SignalMap {
  return { NORTH: 'RED', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' };
}

/** The ONLY way signal maps are built: from a stage + axis, never from client input. */
export function signalsFor(stage: Stage, axis: Axis | null): SignalMap {
  const signals = allRed();
  if (stage === 'ALL_RED') return signals;
  if (!axis) throw new Error(`Stage ${stage} requires an axis`);
  for (const d of AXIS_DIRECTIONS[axis]) {
    signals[d] = stage === 'GREEN' ? 'GREEN' : 'YELLOW';
  }
  return signals;
}

export function deriveStage(signals: SignalMap): { stage: Stage; axis: Axis | null } {
  const dirs = Object.keys(signals) as Direction[];
  const green = dirs.find((d) => signals[d] === 'GREEN');
  if (green) return { stage: 'GREEN', axis: axisOf(green) };
  const yellow = dirs.find((d) => signals[d] === 'YELLOW');
  if (yellow) return { stage: 'YELLOW', axis: axisOf(yellow) };
  return { stage: 'ALL_RED', axis: null };
}