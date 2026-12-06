import { Direction, DIRECTIONS, VehicleType } from './types';

export const VEHICLE_TYPES: VehicleType[] = ['EMERGENCY', 'TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE'];
export const EVENT_TYPES = ['VEHICLE_ARRIVED', 'VEHICLE_CLEARED'] as const;
export type TelemetryEventType = (typeof EVENT_TYPES)[number];

export class MalformedInputError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Malformed input: ${issues.join('; ')}`);
    this.name = 'MalformedInputError';
  }
}

export interface TelemetryEvent {
  junctionId: string;
  eventId: string;
  eventType: TelemetryEventType;
  vehicleId: string;
  vehicleType: VehicleType;
  direction: Direction;
  sequenceNo: number;
  timestamp: string;
}

/** What we remember per vehicle. Queues are COUNTED from these records, never incremented. */
export interface VehicleRecord {
  lastSeq: number;
  present: boolean;
  direction: Direction;
  vehicleType: VehicleType;
}

export function parseTelemetry(raw: unknown): TelemetryEvent {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new MalformedInputError(['body must be a JSON object']);
  }
  const r = raw as Record<string, unknown>;
  const issues: string[] = [];

  const str = (key: string): string => {
    const v = r[key];
    if (typeof v !== 'string' || v.trim() === '' || v.length > 128) {
      issues.push(`${key} must be a non-empty string (max 128 chars)`);
      return '';
    }
    return v.trim();
  };
  const oneOf = <T extends string>(key: string, allowed: readonly T[]): T => {
    const v = r[key];
    if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
      issues.push(`${key} must be one of ${allowed.join(', ')}`);
      return allowed[0];
    }
    return v as T;
  };

  const junctionId = str('junction_id');
  const eventId = str('event_id');
  const vehicleId = str('vehicle_id');
  const eventType = oneOf('event_type', EVENT_TYPES);
  const vehicleType = oneOf('vehicle_type', VEHICLE_TYPES);
  const direction = oneOf('direction', DIRECTIONS);

  const seq = r['sequence_no'];
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) {
    issues.push('sequence_no must be a non-negative integer');
  }
  const ts = r['timestamp'];
  if (typeof ts !== 'string' || Number.isNaN(Date.parse(ts))) {
    issues.push('timestamp must be a valid ISO-8601 string');
  }
  if (issues.length) throw new MalformedInputError(issues);

  return {
    junctionId,
    eventId,
    eventType,
    vehicleId,
    vehicleType,
    direction,
    sequenceNo: seq as number,
    timestamp: ts as string,
  };
}

/**
 * Out-of-order rule: an event whose sequence_no is <= the last one accepted for
 * that vehicle is STALE and ignored. A CLEARED for a vehicle we never saw is
 * stored as "not present", so a late ARRIVED (lower sequence_no) is stale too.
 */
export function decideTelemetry(
  prev: VehicleRecord | undefined,
  e: TelemetryEvent,
): { outcome: 'APPLIED' | 'STALE'; record: VehicleRecord } {
  if (prev && e.sequenceNo <= prev.lastSeq) {
    return { outcome: 'STALE', record: prev };
  }
  if (e.eventType === 'VEHICLE_ARRIVED') {
    return {
      outcome: 'APPLIED',
      record: { lastSeq: e.sequenceNo, present: true, direction: e.direction, vehicleType: e.vehicleType },
    };
  }
  return {
    outcome: 'APPLIED',
    record: {
      lastSeq: e.sequenceNo,
      present: false,
      direction: prev?.direction ?? e.direction,
      vehicleType: prev?.vehicleType ?? e.vehicleType,
    },
  };
}