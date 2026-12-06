import {
  assertLegalTransition,
  assertNoConflictingGreens,
  CommandRejectedError,
  DEFAULT_SAFETY_CONFIG,
  MIN_ALL_RED_MS,
  MIN_YELLOW_MS,
  SafetyConfig,
  SafetyViolationError,
} from './safety';
import { allRed, deriveStage, signalsFor } from './signals';
import { AuditEntry, Axis, JunctionState, SignalMap, Stage } from './types';

export interface OutgoingCommand {
  junctionId: string;
  commandId: string;
  signals: SignalMap;
}

export interface StepResult {
  state: JunctionState;
  commands: OutgoingCommand[]; // to send to the controller
  audit: AuditEntry[]; // to append to the audit log
}

export type ControllerResult = 'ACK' | 'NACK' | 'OFFLINE';

export interface ControllerReport {
  commandId?: string; // optional only for OFFLINE (controller dropped while idle)
  result: ControllerResult;
}

const elapsedMs = (fromIso: string, now: Date) => now.getTime() - new Date(fromIso).getTime();

function entry(
  s: JunctionState,
  eventType: string,
  now: Date,
  details: Record<string, unknown>,
): AuditEntry {
  return { junctionId: s.id, timestamp: now.toISOString(), eventType, mode: s.mode, details };
}

/**
 * Pure, framework-agnostic. Every method takes the current state + an explicit
 * `now` and returns the next state plus side effects to perform. It never
 * mutates its input, never sleeps and never touches I/O.
 */
export class JunctionStateMachine {
  constructor(private readonly config: SafetyConfig = DEFAULT_SAFETY_CONFIG) {
    // The 5s / 2s clearance times are hard invariants: config may not weaken them.
    if (config.yellowMs < MIN_YELLOW_MS || config.allRedMs < MIN_ALL_RED_MS) {
      throw new SafetyViolationError(
        'CLEARANCE_SEQUENCE',
        `YELLOW must be >= ${MIN_YELLOW_MS}ms and ALL_RED >= ${MIN_ALL_RED_MS}ms`,
      );
    }
  }

  createInitialState(id: string, name: string, now: Date): JunctionState {
    return {
      id,
      name,
      version: 1,
      mode: 'AUTOMATIC',
      desiredSignals: allRed(),
      actualSignals: allRed(),
      controllerStatus: 'UNKNOWN',
      queues: { NORTH: 0, SOUTH: 0, EAST: 0, WEST: 0 },
      updatedAt: now.toISOString(),
      stage: 'ALL_RED',
      activeAxis: null,
      targetAxis: null,
      stageConfirmedAt: now.toISOString(),
      pendingCommand: null,
      degradedReason: null,
    };
  }

  /** Intent: "this axis should get GREEN". Never sets signals directly. */
  requestGreen(state: JunctionState, axis: Axis, now: Date): StepResult {
    if (state.mode === 'DEGRADED') {
      throw new CommandRejectedError(
        'JUNCTION_DEGRADED',
        'Junction is DEGRADED/FAIL_SAFE; recover it before requesting green',
      );
    }

    let s: JunctionState;
    const audit: AuditEntry[] = [];

    if (state.stage === 'GREEN' && state.activeAxis === axis) {
      if (state.targetAxis === null) return { state, commands: [], audit }; // already green
      s = this.touch(state, { targetAxis: null }, now); // cancels a pending change
    } else {
      if (state.targetAxis === axis) return { state, commands: [], audit }; // idempotent
      s = this.touch(state, { targetAxis: axis }, now);
    }
    audit.push(entry(s, 'GREEN_REQUESTED', now, { axis }));

    const stepped = this.advance(s, now);
    return {
      state: stepped.state,
      commands: stepped.commands,
      audit: [...audit, ...stepped.audit],
    };
  }

  /** Driven by a non-blocking timer (Task 3). Safe to call as often as you like. */
  tick(state: JunctionState, now: Date): StepResult {
    const p = state.pendingCommand;
    if (p && state.mode !== 'DEGRADED' && elapsedMs(p.sentAt, now) > this.config.ackTimeoutMs) {
      const d = this.degrade(
        state,
        'COMMAND_TIMEOUT',
        now,
        { controllerStatus: 'UNKNOWN' },
        { commandId: p.commandId, desiredSignals: state.desiredSignals, actualSignals: state.actualSignals },
      );
      return { state: d.state, commands: [], audit: d.audit };
    }
    return this.advance(state, now);
  }

  /** Feedback from the controller. This is the ONLY way actualSignals changes. */
  applyControllerReport(state: JunctionState, report: ControllerReport, now: Date): StepResult {
    if (report.result === 'OFFLINE') {
      const audit = [entry(state, 'CONTROLLER_OFFLINE', now, { commandId: report.commandId ?? null })];
      if (state.mode === 'DEGRADED') {
        return { state: this.touch(state, { controllerStatus: 'OFFLINE' }, now), commands: [], audit };
      }
      const d = this.degrade(
        state,
        'CONTROLLER_OFFLINE',
        now,
        { controllerStatus: 'OFFLINE' },
        { desiredSignals: state.desiredSignals, actualSignals: state.actualSignals },
      );
      return { state: d.state, commands: [], audit: [...audit, ...d.audit] };
    }

    const p = state.pendingCommand;
    if (!p || p.commandId !== report.commandId) {
      return {
        state,
        commands: [],
        audit: [
          entry(state, 'CONTROLLER_REPORT_IGNORED', now, {
            report,
            reason: p ? 'COMMAND_ID_MISMATCH' : 'NO_PENDING_COMMAND',
          }),
        ],
      };
    }

    if (report.result === 'ACK') {
      assertNoConflictingGreens(p.signals);
      const wasLate = state.mode === 'DEGRADED';
      const acked = this.touch(
        state,
        {
          actualSignals: p.signals,
          pendingCommand: null,
          stageConfirmedAt: now.toISOString(),
          controllerStatus: 'ONLINE',
        },
        now,
      );
      const ackAudit = entry(acked, 'CONTROLLER_ACK', now, { commandId: p.commandId, late: wasLate, actualSignals: p.signals });
      const next = this.advance(acked, now);
      return { state: next.state, commands: next.commands, audit: [ackAudit, ...next.audit] };
    }

    // NACK: controller refused, so actual did NOT change. Cancel the intent and degrade.
    const { stage, axis } = deriveStage(state.actualSignals);
    const nackAudit = entry(state, 'CONTROLLER_NACK', now, { commandId: p.commandId });
    const d = this.degrade(
      state,
      'COMMAND_NACK',
      now,
      {
        desiredSignals: state.actualSignals,
        stage,
        activeAxis: axis,
        stageConfirmedAt: now.toISOString(), // restart dwell: conservative
        pendingCommand: null,
        controllerStatus: 'ONLINE',
      },
      { commandId: p.commandId, rejectedDesired: state.desiredSignals, actualSignals: state.actualSignals },
    );
    return { state: d.state, commands: [], audit: [nackAudit, ...d.audit] };
  }

  /** Operator intent: leave DEGRADED. Allowed only when everything is provably safe. */
  requestRecovery(state: JunctionState, now: Date): StepResult {
    const refuse = (code: string, msg: string): never => {
      throw new CommandRejectedError(code, msg);
    };
    if (state.mode !== 'DEGRADED') refuse('NOT_DEGRADED', 'Junction is not degraded');
    if (state.pendingCommand) refuse('COMMAND_IN_FLIGHT', 'A command is still awaiting the controller');
    if (state.controllerStatus !== 'ONLINE') refuse('CONTROLLER_NOT_ONLINE', 'Controller is not ONLINE');
    if (JSON.stringify(state.desiredSignals) !== JSON.stringify(state.actualSignals)) {
      refuse('STATE_DIVERGED', 'desired and actual signals still differ');
    }
    if (state.stage !== 'ALL_RED') refuse('NOT_IN_SAFE_STATE', 'Wait until the junction reaches ALL_RED');

    const s = this.touch(state, { mode: 'AUTOMATIC', degradedReason: null }, now);
    return { state: s, commands: [], audit: [entry(s, 'RECOVERED', now, { from: 'DEGRADED' })] };
  }

  // ---------------------------------------------------------------- internals

  /** Moves the desired cycle one step forward, only when it is safe to do so. */
  private advance(state: JunctionState, now: Date): StepResult {
    const none: StepResult = { state, commands: [], audit: [] };
    if (state.pendingCommand || !state.stageConfirmedAt) return none; // wait for the controller

    const elapsed = elapsedMs(state.stageConfirmedAt, now); // measured from the ACK, not the send
    const failSafe = state.mode === 'DEGRADED';
    const target = failSafe ? null : state.targetAxis;

    switch (state.stage) {
      case 'GREEN':
        if (failSafe || (target && target !== state.activeAxis)) {
          return this.issue(state, 'YELLOW', state.activeAxis, now, failSafe ? 'FAIL_SAFE' : 'CLEARANCE');
        }
        return none;
      case 'YELLOW':
        return elapsed >= this.config.yellowMs
          ? this.issue(state, 'ALL_RED', null, now, failSafe ? 'FAIL_SAFE' : 'CLEARANCE')
          : none;
      case 'ALL_RED':
        return target && elapsed >= this.config.allRedMs
          ? this.issue(state, 'GREEN', target, now, 'GRANT')
          : none;
    }
    return none;
  }

  /** Builds the next desired state + a command. Re-validates against ACTUAL signals. */
  private issue(state: JunctionState, stage: Stage, axis: Axis | null, now: Date, reason: string): StepResult {
    const next = signalsFor(stage, axis);
    assertLegalTransition(state.actualSignals, next); // last line of defence
    const commandId = `${state.id}:${state.version + 1}`; // deterministic, unique per change
    const s = this.touch(
      state,
      {
        desiredSignals: next,
        stage,
        activeAxis: stage === 'ALL_RED' ? null : axis,
        targetAxis: stage === 'GREEN' ? null : state.targetAxis,
        stageConfirmedAt: null,
        pendingCommand: { commandId, signals: next, sentAt: now.toISOString() },
      },
      now,
    );
    return {
      state: s,
      commands: [{ junctionId: s.id, commandId, signals: next }],
      audit: [
        entry(s, 'COMMAND_SENT', now, {
          commandId,
          stage,
          axis,
          reason,
          desiredSignals: next,
          actualSignals: state.actualSignals,
        }),
      ],
    };
  }

  private degrade(
    state: JunctionState,
    reason: string,
    now: Date,
    patch: Partial<JunctionState>,
    details: Record<string, unknown>,
  ): { state: JunctionState; audit: AuditEntry[] } {
    const s = this.touch(
      state,
      { ...patch, mode: 'DEGRADED', degradedReason: reason, targetAxis: null },
      now,
    );
    return { state: s, audit: [entry(s, 'ENTERED_DEGRADED', now, { reason, ...details })] };
  }

  private touch(state: JunctionState, patch: Partial<JunctionState>, now: Date): JunctionState {
    return { ...state, ...patch, version: state.version + 1, updatedAt: now.toISOString() };
  }
}