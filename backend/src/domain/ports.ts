import { AuditEntry, AuditFilter, JunctionState, SignalMap } from './types';

export interface JunctionRepository {
  save(state: JunctionState): void;
  findById(id: string): JunctionState | undefined;
  findAll(): JunctionState[];
}

export interface AuditLogRepository {
  append(entry: AuditEntry): void;
  query(filter: AuditFilter): AuditEntry[];
}

export interface ControllerPort {
  /** Fire-and-forget: sending does NOT mean the controller executed it. */
  sendCommand(junctionId: string, commandId: string, signals: SignalMap): void;
}

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };