import assert from "node:assert/strict";
import test from "node:test";
import { createClaudeSpendingLedger, FOUNDER_CLAUDE_CEILING_MICROS } from "../src/lib/editor-core/claude-spending-ledger.js";

const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const PROJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RUN_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

class FakePool {
  accounts = new Map();
  reservations = new Map();
  lock = Promise.resolve();
  connect() { return Promise.resolve(new FakeClient(this)); }
}

class FakeClient {
  constructor(pool) { this.pool = pool; this.releaseLock = null; }
  async query(sql, params = []) {
    const q = sql.replace(/\s+/g, " ").trim();
    if (q === "BEGIN") {
      const previous = this.pool.lock;
      this.pool.lock = new Promise((resolve) => { this.releaseLock = resolve; });
      await previous;
      this.accountsBefore = structuredClone(this.pool.accounts);
      this.reservationsBefore = structuredClone(this.pool.reservations);
      return { rows: [] };
    }
    if (q === "COMMIT") { this.releaseLock?.(); this.releaseLock = null; return { rows: [] }; }
    if (q === "ROLLBACK") {
      if (this.accountsBefore) this.pool.accounts = this.accountsBefore;
      if (this.reservationsBefore) this.pool.reservations = this.reservationsBefore;
      this.releaseLock?.(); this.releaseLock = null; return { rows: [] };
    }
    if (q.startsWith("INSERT INTO claude_spend_accounts")) {
      if (!this.pool.accounts.has(params[0])) this.pool.accounts.set(params[0], {
        subscriber_id: params[0], ceiling_micros: params[1], spent_micros: 0,
        input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
        hour_window_started_at: null, hour_request_count: 0, day_window_started_at: null, day_request_count: 0
      });
      return { rows: [] };
    }
    if (q.startsWith("SELECT * FROM claude_spend_accounts")) return { rows: [this.pool.accounts.get(params[0])].filter(Boolean).map((row) => structuredClone(row)) };
    if (q.startsWith("SELECT COALESCE(SUM(reserved_micros)")) {
      const pending = [...this.pool.reservations.values()].filter((row) => row.subscriber_id === params[0] && ["reserved", "held"].includes(row.state)).reduce((sum, row) => sum + row.reserved_micros, 0);
      return { rows: [{ pending_micros: pending }] };
    }
    if (q === "SELECT now() AS current_time") return { rows: [{ current_time: new Date() }] };
    if (q.startsWith("INSERT INTO claude_spend_reservations")) {
      const [id, subscriber_id, project_id, run_id, model, reserved_micros] = params;
      this.pool.reservations.set(id, { id, subscriber_id, project_id, run_id, model, reserved_micros, state: "reserved", successful_edit_operations: [] });
      return { rows: [] };
    }
    if (q.startsWith("UPDATE claude_spend_accounts SET ceiling_micros")) {
      const row = this.pool.accounts.get(params[0]);
      row.ceiling_micros = Math.min(row.ceiling_micros, params[1]);
      if (params[2] === 0) row.hour_window_started_at = new Date();
      if (params[3] === 0) row.day_window_started_at = new Date();
      row.hour_request_count = params[2] + 1;
      row.day_request_count = params[3] + 1;
      return { rows: [] };
    }
    if (q.startsWith("UPDATE claude_spend_accounts SET spent_micros")) {
      const [owner, spent, input, output, cacheRead, cacheCreate] = params;
      const row = this.pool.accounts.get(owner);
      Object.assign(row, { spent_micros: spent, input_tokens: row.input_tokens + input, output_tokens: row.output_tokens + output, cache_read_input_tokens: row.cache_read_input_tokens + cacheRead, cache_creation_input_tokens: row.cache_creation_input_tokens + cacheCreate });
      return { rows: [] };
    }
    if (q.startsWith("SELECT * FROM claude_spend_reservations")) {
      const row = this.pool.reservations.get(params[0]);
      return { rows: row?.subscriber_id === params[1] && row.state === "reserved" ? [structuredClone(row)] : [] };
    }
    if (q.startsWith("UPDATE claude_spend_reservations SET state='settled'")) {
      const [id, owner, cost, input, output, cacheRead, cacheCreate] = params;
      Object.assign(this.pool.reservations.get(id), { subscriber_id: owner, state: "settled", actual_cost_micros: cost, input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheCreate });
      return { rows: [] };
    }
    if (q.startsWith("UPDATE claude_spend_reservations SET state='held'")) {
      const [id, owner, failure] = params;
      const row = this.pool.reservations.get(id);
      const matched = row?.subscriber_id === owner && row.state === "reserved";
      if (matched) Object.assign(row, { state: "held", failure_code: failure });
      return { rows: [], rowCount: matched ? 1 : 0 };
    }
    if (q.startsWith("UPDATE claude_spend_reservations SET successful_edit_operations")) {
      const [owner, run, project, operations] = params;
      const matches = [...this.pool.reservations.values()].filter((row) => row.subscriber_id === owner && row.run_id === run && row.project_id === project);
      matches.forEach((row) => { row.successful_edit_operations = JSON.parse(operations); });
      return { rows: [], rowCount: matches.length };
    }
    throw new Error(`Unexpected fake SQL: ${q}`);
  }
  release() { this.releaseLock?.(); this.releaseLock = null; }
}

function makeLedger(pool = new FakePool()) { return { ledger: createClaudeSpendingLedger({ poolProvider: () => pool }), pool }; }

test("account-level reservations serialize concurrent calls across project IDs", async () => {
  const { ledger, pool } = makeLedger();
  const results = await Promise.allSettled([
    ledger.reserve({ ownerSubscriberId: OWNER_A, serverProjectId: PROJECT_A, runId: RUN_A, model: "mock", reserveMicros: 600_000 }),
    ledger.reserve({ ownerSubscriberId: OWNER_A, serverProjectId: PROJECT_B, runId: RUN_A, model: "mock", reserveMicros: 600_000 })
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.equal(pool.reservations.size, 1);
});

test("settlement stores token usage, estimated cost and successful operations under the authenticated owner", async () => {
  const { ledger, pool } = makeLedger();
  const reservation = await ledger.reserve({ ownerSubscriberId: OWNER_A, serverProjectId: PROJECT_A, runId: RUN_A, model: "mock", reserveMicros: 100_000 });
  await ledger.settle({ ownerSubscriberId: OWNER_A, reservationId: reservation.reservationId, actualMicros: 12_000, usage: { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 5, cacheCreationInputTokens: 8 } });
  await ledger.recordRunResult({ ownerSubscriberId: OWNER_A, serverProjectId: PROJECT_A, runId: RUN_A, operations: ["trim_start", "move_before"] });
  assert.equal(pool.accounts.get(OWNER_A).spent_micros, 12_000);
  assert.equal(pool.accounts.get(OWNER_A).input_tokens, 100);
  assert.deepEqual(pool.reservations.get(reservation.reservationId).successful_edit_operations, ["trim_start", "move_before"]);
  await assert.rejects(ledger.recordRunResult({ ownerSubscriberId: OWNER_B, serverProjectId: PROJECT_A, runId: RUN_A, operations: ["trim_start"] }), /private Claude run record could not be verified/);
});

test("unknown provider outcomes hold their reservation against the account-wide ceiling", async () => {
  const { ledger, pool } = makeLedger();
  const reservation = await ledger.reserve({ ownerSubscriberId: OWNER_A, serverProjectId: PROJECT_A, runId: RUN_A, model: "mock", reserveMicros: FOUNDER_CLAUDE_CEILING_MICROS });
  await ledger.hold({ ownerSubscriberId: OWNER_A, reservationId: reservation.reservationId });
  assert.equal(pool.reservations.get(reservation.reservationId).state, "held");
  await assert.rejects(ledger.reserve({ ownerSubscriberId: OWNER_A, serverProjectId: PROJECT_B, runId: RUN_A, model: "mock", reserveMicros: 1 }), /cumulative \$1 spending ceiling/);
});

test("a missing reservation cannot be reported as safely held", async () => {
  const { ledger } = makeLedger();
  await assert.rejects(
    ledger.hold({ ownerSubscriberId: OWNER_A, reservationId: RUN_A }),
    /could not be held; its accounting state is unknown/
  );
});

test("account rate limits are durable across project requests", async () => {
  const { ledger, pool } = makeLedger();
  for (let index = 0; index < 20; index += 1) await ledger.reserve({ ownerSubscriberId: OWNER_A, serverProjectId: PROJECT_A, runId: RUN_A, model: "mock", reserveMicros: 1 });
  await assert.rejects(ledger.reserve({ ownerSubscriberId: OWNER_A, serverProjectId: PROJECT_B, runId: RUN_A, model: "mock", reserveMicros: 1 }), /rate limit/);
  assert.equal(pool.accounts.get(OWNER_A).hour_request_count, 20);
});

test("client IDs and invalid usage cannot operate on the PostgreSQL ledger", async () => {
  const { ledger } = makeLedger();
  await assert.rejects(ledger.reserve({ ownerSubscriberId: "client-owner", serverProjectId: PROJECT_A, runId: RUN_A, model: "mock", reserveMicros: 1 }), /account ID is invalid/);
  await assert.rejects(ledger.settle({ ownerSubscriberId: OWNER_A, reservationId: RUN_A, actualMicros: 1, usage: { inputTokens: 0, outputTokens: -1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } }), /provider token usage could not be verified/);
});
