import type Database from 'better-sqlite3';
import { AuditEntry, AuditFilter, AuditLogRepository } from '../domain';

export class SqliteAuditLogRepository implements AuditLogRepository {
  constructor(private readonly db: Database.Database) {}

  append(e: AuditEntry): void {
    this.db
      .prepare(
        `INSERT INTO audit_log (junction_id, timestamp, event_type, direction, mode, details)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        e.junctionId,
        e.timestamp,
        e.eventType,
        e.direction ?? null,
        e.mode ?? null,
        JSON.stringify(e.details),
      );
  }

  query(f: AuditFilter): AuditEntry[] {
    const where = ['junction_id = @junctionId'];
    if (f.eventType) where.push('event_type = @eventType');
    if (f.direction) where.push('direction = @direction');
    if (f.mode) where.push('mode = @mode');

    const rows = this.db
      .prepare(
        `SELECT * FROM audit_log WHERE ${where.join(' AND ')}
         ORDER BY id DESC LIMIT @limit`,
      )
      .all({
        junctionId: f.junctionId,
        eventType: f.eventType ?? null,
        direction: f.direction ?? null,
        mode: f.mode ?? null,
        limit: f.limit ?? 100,
      }) as any[];

    return rows.map((r) => ({
      id: r.id,
      junctionId: r.junction_id,
      timestamp: r.timestamp,
      eventType: r.event_type,
      direction: r.direction ?? undefined,
      mode: r.mode ?? undefined,
      details: JSON.parse(r.details),
    }));
  }
}