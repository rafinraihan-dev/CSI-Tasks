import { Module } from '@nestjs/common';
import type Database from 'better-sqlite3';
import { openDatabase } from '../persistence/database';
import { SqliteJunctionRepository } from '../persistence/sqlite-junction.repository';
import { SqliteAuditLogRepository } from '../persistence/sqlite-audit.repository';
import { SimulatedController } from '../controller-adapter/simulated-controller';
import { HealthController } from '../transport/health.controller';
import { JunctionsController } from '../transport/junctions.controller';
import { TelemetryController } from '../transport/telemetry.controller';
import { JunctionService } from './junction.service';
import { AUDIT_REPO, CONTROLLER, DB, JUNCTION_REPO } from './tokens';

@Module({
  controllers: [HealthController, JunctionsController, TelemetryController],
  providers: [
    { provide: DB, useFactory: () => openDatabase() },
    { provide: JUNCTION_REPO, inject: [DB], useFactory: (db: Database.Database) => new SqliteJunctionRepository(db) },
    { provide: AUDIT_REPO, inject: [DB], useFactory: (db: Database.Database) => new SqliteAuditLogRepository(db) },
    { provide: CONTROLLER, useFactory: () => new SimulatedController() },
    JunctionService,
  ],
})
export class AppModule {}