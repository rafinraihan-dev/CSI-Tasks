import type Database from 'better-sqlite3';
import { JunctionRepository, JunctionState } from '../domain';

export class SqliteJunctionRepository implements JunctionRepository {
  constructor(private readonly db: Database.Database) {}

  save(state: JunctionState): void {
    this.db
      .prepare(
        `INSERT INTO junctions (id, name, version, state_json, updated_at)
         VALUES (@id, @name, @version, @json, @updatedAt)
         ON CONFLICT(id) DO UPDATE SET
           name = @name, version = @version,
           state_json = @json, updated_at = @updatedAt`,
      )
      .run({
        id: state.id,
        name: state.name,
        version: state.version,
        json: JSON.stringify(state),
        updatedAt: state.updatedAt,
      });
  }

  findById(id: string): JunctionState | undefined {
    const row = this.db
      .prepare('SELECT state_json FROM junctions WHERE id = ?')
      .get(id) as { state_json: string } | undefined;
    return row ? (JSON.parse(row.state_json) as JunctionState) : undefined;
  }

  findAll(): JunctionState[] {
    const rows = this.db
      .prepare('SELECT state_json FROM junctions ORDER BY id')
      .all() as { state_json: string }[];
    return rows.map((r) => JSON.parse(r.state_json) as JunctionState);
  }
}