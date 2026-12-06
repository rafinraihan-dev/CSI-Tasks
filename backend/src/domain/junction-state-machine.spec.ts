import { JunctionStateMachine, ControllerReport } from './junction-state-machine';
import {
  assertLegalTransition,
  assertNoConflictingGreens,
  CommandRejectedError,
  SafetyViolationError,
} from './safety';
import { allRed, signalsFor } from './signals';
import { JunctionState, SignalMap } from './types';

const T0 = new Date('2026-01-01T00:00:00.000Z').getTime();
const at = (ms: number) => new Date(T0 + ms);

/** Simulated clock: ticks every `stepMs`, auto-ACKing every command immediately. */
function run(m: JunctionStateMachine, start: JunctionState, fromMs: number, toMs: number, stepMs = 100) {
  let state = start;
  const timeline: { ms: number; signals: SignalMap }[] = [{ ms: fromMs, signals: state.actualSignals }];
  for (let ms = fromMs; ms <= toMs; ms += stepMs) {
    state = m.tick(state, at(ms)).state;
    while (state.pendingCommand) {
      const report: ControllerReport = { commandId: state.pendingCommand.commandId, result: 'ACK' };
      state = m.applyControllerReport(state, report, at(ms)).state;
    }
    timeline.push({ ms, signals: state.actualSignals });
  }
  return { state, timeline };
}

describe('safety rules (pure functions)', () => {
  it('rejects NORTH/SOUTH and EAST/WEST both GREEN', () => {
    const bad: SignalMap = { NORTH: 'GREEN', SOUTH: 'RED', EAST: 'GREEN', WEST: 'RED' };
    expect(() => assertNoConflictingGreens(bad)).toThrow(SafetyViolationError);
  });

  it('rejects a direct GREEN -> GREEN swap between axes', () => {
    expect(() => assertLegalTransition(signalsFor('GREEN', 'NS'), signalsFor('GREEN', 'EW'))).toThrow(
      SafetyViolationError,
    );
  });

  it('rejects skipping YELLOW or ALL_RED', () => {
    expect(() => assertLegalTransition(signalsFor('GREEN', 'NS'), allRed())).toThrow(SafetyViolationError);
    expect(() => assertLegalTransition(signalsFor('YELLOW', 'NS'), signalsFor('GREEN', 'EW'))).toThrow(
      SafetyViolationError,
    );
  });

  it('does not allow weakening the 5s / 2s clearance times', () => {
    expect(() => new JunctionStateMachine({ yellowMs: 1000, allRedMs: 2000, ackTimeoutMs: 3000 })).toThrow(
      SafetyViolationError,
    );
  });
});

describe('JunctionStateMachine', () => {
  const m = new JunctionStateMachine();
  const fresh = () => m.createInitialState('A', 'Junction A', at(0));

  it('cycles GREEN -> YELLOW -> ALL_RED -> GREEN with enforced dwell times', () => {
    let s = m.requestGreen(fresh(), 'NS', at(0)).state;
    const first = run(m, s, 0, 3000);
    expect(first.state.actualSignals.NORTH).toBe('GREEN');
    expect(first.timeline.find((p) => p.signals.NORTH === 'GREEN')!.ms).toBeGreaterThanOrEqual(2000);

    s = m.requestGreen(first.state, 'EW', at(3000)).state;
    const second = run(m, s, 3000, 11000);

    expect(second.state.actualSignals.EAST).toBe('GREEN');
    expect(second.state.actualSignals.NORTH).toBe('RED');
    // 5s yellow + 2s all-red must have elapsed before EW went green
    expect(second.timeline.find((p) => p.signals.EAST === 'GREEN')!.ms).toBeGreaterThanOrEqual(3000 + 5000 + 2000);
    expect(second.timeline.some((p) => p.signals.NORTH === 'YELLOW')).toBe(true);

    // every consecutive pair of actual states must be legal and conflict-free
    const all = [...first.timeline, ...second.timeline];
    for (let i = 1; i < all.length; i++) {
      assertNoConflictingGreens(all[i].signals);
      assertLegalTransition(all[i - 1].signals, all[i].signals);
    }
  });

  it('does not treat a sent command as executed (desired vs actual)', () => {
    const s = m.requestGreen(fresh(), 'NS', at(0)).state;
    const sent = m.tick(s, at(2000));
    expect(sent.commands).toHaveLength(1);
    expect(sent.state.desiredSignals.NORTH).toBe('GREEN');
    expect(sent.state.actualSignals.NORTH).toBe('RED'); // not confirmed yet
  });

  it('enters DEGRADED on ACK timeout, then fail-safes to ALL_RED after a late ACK', () => {
    const s = m.requestGreen(fresh(), 'NS', at(0)).state;
    const sent = m.tick(s, at(2000));
    const timedOut = m.tick(sent.state, at(2000 + 3001));
    expect(timedOut.state.mode).toBe('DEGRADED');
    expect(timedOut.state.desiredSignals.NORTH).toBe('GREEN'); // diverged from actual
    expect(timedOut.state.actualSignals.NORTH).toBe('RED');
    expect(timedOut.audit[0].eventType).toBe('ENTERED_DEGRADED');

    // late ACK: controller did execute GREEN, so fail-safe starts clearing it
    const late = m.applyControllerReport(
      timedOut.state,
      { commandId: sent.state.pendingCommand!.commandId, result: 'ACK' },
      at(6000),
    );
    expect(late.state.actualSignals.NORTH).toBe('GREEN');
    expect(late.state.controllerStatus).toBe('ONLINE');
    expect(late.commands[0].signals.NORTH).toBe('YELLOW');

    const settled = run(m, late.state, 6000, 20000);
    expect(settled.state.stage).toBe('ALL_RED');
    for (const p of settled.timeline) assertNoConflictingGreens(p.signals);

    const recovered = m.requestRecovery(settled.state, at(20000));
    expect(recovered.state.mode).toBe('AUTOMATIC');
  });

  it('handles NACK: actual unchanged, desired rolled back, DEGRADED', () => {
    const s = m.requestGreen(fresh(), 'NS', at(0)).state;
    const sent = m.tick(s, at(2000)).state;
    const r = m.applyControllerReport(sent, { commandId: sent.pendingCommand!.commandId, result: 'NACK' }, at(2100));
    expect(r.state.mode).toBe('DEGRADED');
    expect(r.state.pendingCommand).toBeNull();
    expect(r.state.desiredSignals).toEqual(r.state.actualSignals);
    expect(r.audit.map((a) => a.eventType)).toEqual(['CONTROLLER_NACK', 'ENTERED_DEGRADED']);
    expect(() => m.requestGreen(r.state, 'EW', at(2200))).toThrow(CommandRejectedError);
  });

  it('handles OFFLINE: DEGRADED with controller OFFLINE', () => {
    const r = m.applyControllerReport(fresh(), { result: 'OFFLINE' }, at(100));
    expect(r.state.mode).toBe('DEGRADED');
    expect(r.state.controllerStatus).toBe('OFFLINE');
  });

  it('ignores an ACK for an unknown command id', () => {
    const s = m.requestGreen(fresh(), 'NS', at(0)).state;
    const sent = m.tick(s, at(2000)).state;
    const r = m.applyControllerReport(sent, { commandId: 'bogus', result: 'ACK' }, at(2100));
    expect(r.state).toBe(sent);
    expect(r.audit[0].eventType).toBe('CONTROLLER_REPORT_IGNORED');
  });

  it('refuses recovery while the junction is not in a safe state', () => {
    const d = m.applyControllerReport(fresh(), { result: 'OFFLINE' }, at(100)).state;
    expect(() => m.requestRecovery(d, at(200))).toThrow(CommandRejectedError); // controller not ONLINE
  });
});