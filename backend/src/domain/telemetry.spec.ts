import { decideTelemetry, MalformedInputError, parseTelemetry } from './telemetry';

const raw = (over: Record<string, unknown> = {}) => ({
  junction_id: 'A',
  event_id: 'e1',
  event_type: 'VEHICLE_ARRIVED',
  vehicle_id: 'v1',
  vehicle_type: 'TRUCK',
  direction: 'NORTH',
  sequence_no: 1,
  timestamp: '2026-01-01T00:00:00.000Z',
  ...over,
});

describe('telemetry', () => {
  it('rejects malformed payloads', () => {
    expect(() => parseTelemetry('nope')).toThrow(MalformedInputError);
    expect(() => parseTelemetry({})).toThrow(MalformedInputError);
    expect(() => parseTelemetry(raw({ vehicle_type: 'BIKE' }))).toThrow(MalformedInputError);
    expect(() => parseTelemetry(raw({ sequence_no: -1 }))).toThrow(MalformedInputError);
    expect(() => parseTelemetry(raw({ timestamp: 'yesterday' }))).toThrow(MalformedInputError);
  });

  it('ignores stale events and never produces a negative queue', () => {
    const arrived = decideTelemetry(undefined, parseTelemetry(raw({ sequence_no: 2 })));
    expect(arrived.record.present).toBe(true);

    const stale = decideTelemetry(arrived.record, parseTelemetry(raw({ event_type: 'VEHICLE_CLEARED', sequence_no: 1 })));
    expect(stale.outcome).toBe('STALE');

    // CLEARED first, then a late ARRIVED: the late ARRIVED must be stale
    const cleared = decideTelemetry(undefined, parseTelemetry(raw({ event_type: 'VEHICLE_CLEARED', sequence_no: 5 })));
    expect(cleared.record.present).toBe(false);
    const late = decideTelemetry(cleared.record, parseTelemetry(raw({ sequence_no: 4 })));
    expect(late.outcome).toBe('STALE');
  });
});