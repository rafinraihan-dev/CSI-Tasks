# Factory Logistics & Bay Interlock System (Backend)

NestJS + TypeScript + SQLite backend for a junction interlock system. This submission is a **partial, safety-focused core**: layered architecture, a tested safety state machine, and idempotent telemetry with a persistent, immutable audit log. Items not built are listed honestly in section 5.

## Run locally

Requires Node.js 18+ (developed on Node 24, Windows).

```bash
cd backend
npm install
npm test                 # unit tests
npm run start:dev        # http://localhost:3001/api
```

Health check: `GET http://localhost:3001/api/health`. The SQLite file is created at `backend/data/factory.db` on first start.

## API reference

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness check |
| POST | `/api/junctions` | Create junction. Body: `{"id":"B","name":"Junction B"}`. 409 if the id exists |
| GET | `/api/junctions`, `/api/junctions/:id` | List or fetch junction state |
| POST | `/api/telemetry/events` | Idempotent ingestion. Returns `outcome`: `APPLIED`, `DUPLICATE` or `STALE`, plus `queues`. 400 on malformed payload, 404 on unknown junction |
| GET | `/api/junctions/:id/history` | Audit log (newest first). Query: `event_type`, `direction`, `mode`, `limit` (max 500) |

Telemetry body:

```json
{
  "junction_id": "A",
  "event_id": "e1",
  "event_type": "VEHICLE_ARRIVED",
  "vehicle_id": "v1",
  "vehicle_type": "TRUCK",
  "direction": "NORTH",
  "sequence_no": 2,
  "timestamp": "2026-01-01T00:00:00Z"
}
```

A Postman collection is in `docs/postman-collection.json`.

## 1. Architecture & Concurrency Strategy

```
src/
  domain/              pure TypeScript: no Nest, HTTP or DB imports
  persistence/         SQLite implementations of the domain ports
  controller-adapter/  simulated PLC implementing the ControllerPort
  transport/           REST controllers (Nest)
  app/                 module wiring, DI tokens, JunctionService
```

- **Domain** holds the types, ports (interfaces), the safety rules, the state machine and telemetry validation. It can be tested with no HTTP or browser, and it is (unit tests run with plain Jest).
- **Persistence** implements the domain ports with `better-sqlite3`. Junction state is stored as JSON; the audit log is its own table.
- **Transport** contains only HTTP concerns and delegates to the service.
- **Nothing is hardcoded to "Junction A".** Junction ids are plain data; Junction B was created through the API.

**Concurrency strategy.** `better-sqlite3` is synchronous and the app is a single Node process, so a request's database work runs start to finish without interleaving with another request. Each telemetry event is also applied inside a **single DB transaction** (dedupe insert, ledger update, queue recount, state save, audit append), so it is all-or-nothing. Deduplication relies on a `PRIMARY KEY` on `event_id` (`INSERT OR IGNORE`), so two identical events arriving milliseconds apart cannot both be applied. The `version` field on junction state is in place for optimistic locking when scaling to multiple instances (not implemented).

## 2. Scheduling & State Machine

**State machine (implemented and tested, 11 tests).** `JunctionStateMachine` takes `(state, intent, now)` and returns the next state, commands to send, and audit entries. It never sleeps and never does I/O.

- **Invariant 1, no conflicting greens:** checked on every desired signal map before it is sent and again on every ACK.
- **Invariant 2, clearance sequence:** per-direction colour changes are whitelisted (`RED → GREEN → YELLOW → RED`). A direction can only turn GREEN if the conflicting axis was RED. YELLOW lasts at least 5s and ALL_RED at least 2s, **measured from the controller's ACK**, not from the send time. The configuration refuses values below 5s / 2s.
- **Invariant 3, no direct state writes:** no method accepts signal values. Signal maps are built only by `signalsFor(stage, axis)`. Clients can only express intents.
- **Invariant 4, desired vs actual:** `desiredSignals` is set when a command is issued; `actualSignals` changes only on a matching controller ACK. An ACK timeout (3s), a NACK or an OFFLINE report moves the junction to `DEGRADED`, which fail-safes to ALL_RED through the normal GREEN → YELLOW → ALL_RED sequence.
- **Recovery** from DEGRADED requires the controller ONLINE, nothing in flight, desired equal to actual, and stage ALL_RED.

**Scheduler scoring: designed, not implemented.** Planned formula per axis:

```
score(axis) = Σ over waiting vehicles [ 3 + priority(type) + 0.5 × waitSeconds ] + starvation
priority: EMERGENCY 1000, TRUCK 8, FORKLIFT 5, EMPLOYEE_VEHICLE 2
starvation = 0 while oldest wait < 30s, else 200 + 5 × (oldestWait − 30)
```

Planned stability rules: hold a confirmed green for at least 10s, and switch only if the challenger scores more than 1.25× the current axis.

## 3. Crash Recovery Protocol

**What persists today:** junction state (mode, desired and actual signals, queues, pending command) and the audit log are written to SQLite (WAL mode, `synchronous=FULL`) in the same transaction as each change. The audit log is immutable: DB triggers abort any `UPDATE` or `DELETE`. Restarting the server was verified to keep the junction and its history.

**Planned protocol if killed mid-transition (not fully implemented):**
1. On startup, load every junction from the database.
2. Treat any `pendingCommand` as **unconfirmed**: do not assume it executed, because `actualSignals` is only set by an ACK.
3. Enter DEGRADED (reason `RESTART_RECOVERY`) and drive the desired state to ALL_RED through the normal sequence.
4. Once the controller reports ONLINE and desired equals actual, an operator runs recovery to return to AUTOMATIC.
5. Duplicate telemetry replayed after the restart is harmless because of the persisted `processed_events` table and per-vehicle sequence ledger.

## 4. Assumptions / Questions / Requirement Issues

- The spec's telemetry event has no junction or direction, but a queue needs both. I added required `junction_id` and `direction` fields.
- `sequence_no` is assumed to be monotonic **per vehicle**. An event with a sequence number at or below the last accepted one for that vehicle is ignored as stale. A CLEARED that arrives first is stored as "not present", so a late ARRIVED is also stale.
- Queues are **counted** from a per-vehicle ledger, never incremented or decremented, so they cannot go below 0 and replays cannot double count.
- `event_id` is deduplicated globally and permanently (stored in `processed_events`).
- Unspecified in the brief: what happens to the vehicle priority order beyond the ranking, behaviour when the controller keeps NACKing (a retry limit is a next step), and how long a manual override should last.
- Trade-off: SQLite is synchronous and single-process, which is simple and safe here, but would need per-junction queues or optimistic locking to scale out.

## 5. Implementation Status & Next Steps

**Completed**
- Layered architecture (transport, domain, persistence, controller adapter)
- Safety state machine with all 4 invariants (11 unit tests)
- Idempotent telemetry ingestion with validation, dedupe, out-of-order handling and non-negative queues (2 further unit tests)
- Persistent junction state and immutable audit log; filterable history endpoint
- Dynamic junction creation

**Partially implemented**
- Controller adapter: records commands only; `POST /api/controller/ack` is not wired to the state machine
- Concurrency: transaction-based, single process only
- Crash recovery: state persists, but the startup recovery routine is design only
- Scheduler: formula documented, not coded

**Not built**
- Timer loop to drive the state machine in real time
- Emergency preemption and manual override (`POST /api/junctions/:id/commands`)
- Operator Console frontend (Next.js)
- MQTT (optional)

**Next steps**
1. Wire the state machine to a non-blocking timer and to `POST /api/controller/ack`.
2. Implement the scheduler and emergency/manual arbitration.
3. Per-junction actor queue and startup recovery routine.
4. Operator Console (junction view, simulation panel, stress test, audit filters).

## 6. AI / Tool Usage

- Claude was used to propose the architecture, generate the code and tests, and explain errors.
- I reviewed the code, ran the unit tests and exercised every endpoint manually with `curl`, including duplicate, out-of-order, malformed-payload and restart-persistence checks.
- I ran all the tests and manual API checks myself and verified persistence across restarts.