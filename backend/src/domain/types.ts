export type Direction = 'NORTH' | 'SOUTH' | 'EAST' | 'WEST';
export type Axis = 'NS' | 'EW';
export type SignalColor = 'RED' | 'YELLOW' | 'GREEN';
export type SignalMap = Record<Direction, SignalColor>;
export type Stage = 'GREEN' | 'YELLOW' | 'ALL_RED';
export type JunctionMode = 'AUTOMATIC' | 'MANUAL' | 'EMERGENCY' | 'DEGRADED';
export type VehicleType = 'EMERGENCY' | 'TRUCK' | 'FORKLIFT' | 'EMPLOYEE_VEHICLE';
export type ControllerStatus = 'ONLINE' | 'OFFLINE' | 'UNKNOWN';

export const DIRECTIONS: Direction[] = ['NORTH', 'SOUTH', 'EAST', 'WEST'];

export interface PendingCommand {
  commandId: string;
  signals: SignalMap;
  sentAt: string; // ISO
}

export interface JunctionState {
  id: string; // dynamic, never hardcoded
  name: string;
  version: number; // increments on every change (optimistic locking in Task 3)
  mode: JunctionMode;
  desiredSignals: SignalMap; // what we asked the controller to show
  actualSignals: SignalMap; // what the controller confirmed (ground truth)
  controllerStatus: ControllerStatus;
  queues: Record<Direction, number>;
  updatedAt: string;

  // --- Task 2 additions ---
  stage: Stage; // stage of the DESIRED cycle
  activeAxis: Axis | null; // axis that is GREEN/YELLOW; null during ALL_RED
  targetAxis: Axis | null; // axis that should get GREEN next
  stageConfirmedAt: string | null; // when actual matched desired (null while waiting for ACK)
  pendingCommand: PendingCommand | null; // sent but not yet ACKed
  degradedReason: string | null;
}

export interface AuditEntry {
  id?: number;
  junctionId: string;
  timestamp: string;
  eventType: string;
  direction?: Direction;
  mode?: JunctionMode;
  details: Record<string, unknown>;
}

export interface AuditFilter {
  junctionId: string;
  eventType?: string;
  direction?: Direction;
  mode?: JunctionMode;
  limit?: number;
}