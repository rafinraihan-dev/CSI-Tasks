import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type Database from 'better-sqlite3';
import type { AuditLogRepository, JunctionRepository, JunctionState } from '../domain';
import {
  decideTelemetry,
  DIRECTIONS,
  JunctionStateMachine,
  MalformedInputError,
  parseTelemetry,
  VehicleRecord,
} from '../domain';
import type { Direction, JunctionMode } from '../domain';
import { AUDIT_REPO, DB, JUNCTION_REPO } from './tokens';

@Injectable()
export class JunctionService {
  private readonly machine = new JunctionStateMachine();

  constructor(
    @Inject(DB) private readonly db: Database.Database,
    @Inject(JUNCTION_REPO) private readonly junctions: JunctionRepository,
    @Inject(AUDIT_REPO) private readonly audit: AuditLogRepository,
  ) {}

  createJunction(body: unknown): JunctionState {
    const r = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    const issues: string[] = [];
    if (typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(r.id)) {
      issues.push('id must be 1-32 chars: letters, digits, _ or -');
    }
    if (typeof r.name !== 'string' || r.name.trim() === '' || r.name.length > 100) {
      issues.push('name must be a non-empty string (max 100 chars)');
    }
    if (issues.length) throw new BadRequestException({ message: 'Malformed input', issues });

    const id = r.id as string;
    const name = (r.name as string).trim();

    return this.db.transaction(() => {
      if (this.junctions.findById(id)) throw new ConflictException(`Junction ${id} already exists`);
      const now = new Date();
      const state = this.machine.createInitialState(id, name, now);
      this.junctions.save(state);
      this.audit.append({
        junctionId: id,
        timestamp: now.toISOString(),
        eventType: 'JUNCTION_CREATED',
        mode: state.mode,
        details: { name },
      });
      return state;
    })();
  }

  list(): JunctionState[] {
    return this.junctions.findAll();
  }

  get(id: string): JunctionState {
    const s = this.junctions.findById(id);
    if (!s) throw new NotFoundException(`Junction ${id} not found`);
    return s;
  }

  ingestTelemetry(raw: unknown) {
    let e;
    try {
      e = parseTelemetry(raw);
    } catch (err) {
      if (err instanceof MalformedInputError) {
        throw new BadRequestException({ message: 'Malformed input', issues: err.issues });
      }
      throw err;
    }

    // One transaction = one atomic, serialized unit of work per event.
    return this.db.transaction(() => {
      const state = this.junctions.findById(e.junctionId);
      if (!state) throw new NotFoundException(`Junction ${e.junctionId} not found`);
      const now = new Date();
      const base = {
        eventId: e.eventId,
        vehicleId: e.vehicleId,
        vehicleType: e.vehicleType,
        sequenceNo: e.sequenceNo,
      };

      // 1. Deduplicate by event_id (primary key makes this race-proof)
      const inserted = this.db
        .prepare('INSERT OR IGNORE INTO processed_events (event_id, junction_id, received_at) VALUES (?, ?, ?)')
        .run(e.eventId, e.junctionId, now.toISOString());
      if (inserted.changes === 0) {
        this.audit.append({
          junctionId: e.junctionId,
          timestamp: now.toISOString(),
          eventType: 'EVENT_DUPLICATE_IGNORED',
          direction: e.direction,
          mode: state.mode,
          details: base,
        });
        return { outcome: 'DUPLICATE' as const, queues: state.queues };
      }

      // 2. Out-of-order check using the per-vehicle ledger
      const row = this.db
        .prepare('SELECT last_seq, present, direction, vehicle_type FROM vehicle_ledger WHERE junction_id = ? AND vehicle_id = ?')
        .get(e.junctionId, e.vehicleId) as
        | { last_seq: number; present: number; direction: Direction; vehicle_type: VehicleRecord['vehicleType'] }
        | undefined;
      const prev: VehicleRecord | undefined = row
        ? { lastSeq: row.last_seq, present: row.present === 1, direction: row.direction, vehicleType: row.vehicle_type }
        : undefined;

      const decision = decideTelemetry(prev, e);
      if (decision.outcome === 'STALE') {
        this.audit.append({
          junctionId: e.junctionId,
          timestamp: now.toISOString(),
          eventType: 'EVENT_STALE_IGNORED',
          direction: e.direction,
          mode: state.mode,
          details: { ...base, lastSeenSeq: prev?.lastSeq },
        });
        return { outcome: 'STALE' as const, queues: state.queues };
      }

      // 3. Apply: update ledger, then COUNT queues (so they can never go below 0)
      const rec = decision.record;
      this.db
        .prepare(
          `INSERT INTO vehicle_ledger (junction_id, vehicle_id, last_seq, present, direction, vehicle_type)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(junction_id, vehicle_id) DO UPDATE SET
             last_seq = excluded.last_seq, present = excluded.present,
             direction = excluded.direction, vehicle_type = excluded.vehicle_type`,
        )
        .run(e.junctionId, e.vehicleId, rec.lastSeq, rec.present ? 1 : 0, rec.direction, rec.vehicleType);

      const queues = { NORTH: 0, SOUTH: 0, EAST: 0, WEST: 0 } as Record<Direction, number>;
      const counts = this.db
        .prepare('SELECT direction, COUNT(*) AS n FROM vehicle_ledger WHERE junction_id = ? AND present = 1 GROUP BY direction')
        .all(e.junctionId) as { direction: Direction; n: number }[];
      for (const c of counts) if (DIRECTIONS.includes(c.direction)) queues[c.direction] = c.n;

      this.junctions.save({ ...state, queues, version: state.version + 1, updatedAt: now.toISOString() });
      this.audit.append({
        junctionId: e.junctionId,
        timestamp: now.toISOString(),
        eventType: e.eventType,
        direction: e.direction,
        mode: state.mode,
        details: { ...base, queues },
      });
      return { outcome: 'APPLIED' as const, queues };
    })();
  }

  history(
    id: string,
    q: { event_type?: string; direction?: string; mode?: string; limit?: string },
  ) {
    this.get(id); // 404 if unknown
    const n = Number(q.limit);
    const limit = Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 500) : 100;
    return this.audit.query({
      junctionId: id,
      eventType: q.event_type || undefined,
      direction: (q.direction as Direction) || undefined,
      mode: (q.mode as JunctionMode) || undefined,
      limit,
    });
  }
}