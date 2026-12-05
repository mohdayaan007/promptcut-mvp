import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";
import pg from "pg";
import { createClaudeSpendingLedger, FOUNDER_CLAUDE_CEILING_MICROS } from "../src/lib/editor-core/claude-spending-ledger.js";

const databaseUrl = process.env.CLAUDE_LEDGER_TEST_DATABASE_URL;
const enabled = Boolean(databaseUrl);
const describe = enabled ? test : test.skip;
const { Pool } = pg;
let pool;
let subscriberA;
let subscriberB;
const projectA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const projectB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function requireDisposableLocalUrl(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error("CLAUDE_LEDGER_TEST_DATABASE_URL must be a local disposable PostgreSQL URL"); }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") throw new Error("Claude ledger integration requires PostgreSQL");
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname)) throw new Error("Claude ledger integration refuses non-local database hosts");
  if (decodeURIComponent(parsed.pathname.slice(1)) !== "cliponaut_claude_test") throw new Error("Claude ledger integration requires the isolated cliponaut_claude_test database");
  if (decodeURIComponent(parsed.username) !== "cliponaut_test") throw new Error("Claude ledger integration requires the isolated cliponaut_test database role");
  return parsed.toString();
}

before(async () => {
  if (!enabled) return;
  const connectionString = requireDisposableLocalUrl(databaseUrl);
  pool = new Pool({ connectionString, max: 8, connectionTimeoutMillis: 3_000 });
  const existing = await pool.query(
    "SELECT to_regclass('public.subscriber_identities') AS identities, to_regclass('public.claude_spend_accounts') AS accounts, to_regclass('public.claude_spend_reservations') AS reservations"
  );
  assert.deepEqual(existing.rows[0], { identities: null, accounts: null, reservations: null }, "the disposable database must be empty before setup");

  // Match the production account table columns needed by the foreign key. The
  // migration itself is then executed by PostgreSQL against this real schema.
  await pool.query(`CREATE TABLE subscriber_identities (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    google_subject TEXT UNIQUE,
    google_email_authority TEXT NOT NULL DEFAULT 'unknown' CHECK (google_email_authority IN ('unknown','gmail','workspace','external')),
    google_hosted_domain TEXT,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  const migration = await readFile(new URL("../scripts/migrations/20261205_claude_agent_spending.sql", import.meta.url), "utf8");
  await pool.query(migration);
  subscriberA = crypto.randomUUID();
  subscriberB = crypto.randomUUID();
  await pool.query("INSERT INTO subscriber_identities (id,email,google_subject,verified_at) VALUES ($1,$2,$3,now()),($4,$5,$6,now())", [subscriberA, `${subscriberA}@test.invalid`, `google-${subscriberA}`, subscriberB, `${subscriberB}@test.invalid`, `google-${subscriberB}`]);
});

after(async () => {
  await pool?.end();
});

describe("real PostgreSQL Claude spending ledger", async (t) => {
  await t.test("applies migration and reserves the cumulative $1 account ceiling atomically", async () => {
    const ledger = createClaudeSpendingLedger({ poolProvider: () => pool });
    const runId = crypto.randomUUID();
    await ledger.reserve({ ownerSubscriberId: subscriberA, serverProjectId: projectA, runId, model: "offline-test-model", reserveMicros: 400_000 });
    await ledger.reserve({ ownerSubscriberId: subscriberA, serverProjectId: projectB, runId, model: "offline-test-model", reserveMicros: 600_000 });
    await assert.rejects(
      ledger.reserve({ ownerSubscriberId: subscriberA, serverProjectId: projectA, runId: crypto.randomUUID(), model: "offline-test-model", reserveMicros: 1 }),
      /cumulative \$1 spending ceiling/
    );
    await ledger.reserve({ ownerSubscriberId: subscriberB, serverProjectId: projectA, runId: crypto.randomUUID(), model: "offline-test-model", reserveMicros: 1 });
    const foreignKeys = await pool.query("SELECT confrelid::regclass::text AS table_name FROM pg_constraint WHERE conrelid='claude_spend_accounts'::regclass AND contype='f'");
    assert.ok(foreignKeys.rows.some((row) => row.table_name === "subscriber_identities"));
    assert.equal(FOUNDER_CLAUDE_CEILING_MICROS, 1_000_000);
  });

  await t.test("serializes concurrent reservations across projects for one account", async () => {
    const ledger = createClaudeSpendingLedger({ poolProvider: () => pool });
    const owner = crypto.randomUUID();
    await pool.query("INSERT INTO subscriber_identities (id,email) VALUES ($1,$2)", [owner, `${owner}@concurrency.test.invalid`]);
    const outcomes = await Promise.allSettled([
      ledger.reserve({ ownerSubscriberId: owner, serverProjectId: projectA, runId: crypto.randomUUID(), model: "offline-test-model", reserveMicros: 600_000 }),
      ledger.reserve({ ownerSubscriberId: owner, serverProjectId: projectB, runId: crypto.randomUUID(), model: "offline-test-model", reserveMicros: 600_000 })
    ]);
    assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter((result) => result.status === "rejected").length, 1);
    const account = await pool.query("SELECT spent_micros, ceiling_micros FROM claude_spend_accounts WHERE subscriber_id=$1", [owner]);
    const pending = await pool.query("SELECT SUM(reserved_micros)::bigint AS total FROM claude_spend_reservations WHERE subscriber_id=$1 AND state IN ('reserved','held')", [owner]);
    assert.equal(Number(account.rows[0].spent_micros), 0);
    assert.equal(Number(account.rows[0].ceiling_micros), FOUNDER_CLAUDE_CEILING_MICROS);
    assert.equal(Number(pending.rows[0].total), 600_000);
  });

  await t.test("persists settled provider usage and held unknown outcomes across pool restart", async () => {
    const ledger = createClaudeSpendingLedger({ poolProvider: () => pool });
    const owner = crypto.randomUUID();
    await pool.query("INSERT INTO subscriber_identities (id,email) VALUES ($1,$2)", [owner, `${owner}@restart.test.invalid`]);
    const settled = await ledger.reserve({ ownerSubscriberId: owner, serverProjectId: projectA, runId: crypto.randomUUID(), model: "offline-test-model", reserveMicros: 200_000 });
    await ledger.settle({ ownerSubscriberId: owner, reservationId: settled.reservationId, actualMicros: 37_500, usage: { inputTokens: 900, outputTokens: 120, cacheReadInputTokens: 30, cacheCreationInputTokens: 15 } });
    const uncertain = await ledger.reserve({ ownerSubscriberId: owner, serverProjectId: projectA, runId: crypto.randomUUID(), model: "offline-test-model", reserveMicros: 400_000 });
    await ledger.hold({ ownerSubscriberId: owner, reservationId: uncertain.reservationId, failureCode: "provider_failure" });

    await pool.end();
    pool = new Pool({ connectionString: requireDisposableLocalUrl(databaseUrl), max: 8, connectionTimeoutMillis: 3_000 });
    const restartedLedger = createClaudeSpendingLedger({ poolProvider: () => pool });
    const rows = await pool.query("SELECT spent_micros,input_tokens,output_tokens,cache_read_input_tokens,cache_creation_input_tokens FROM claude_spend_accounts WHERE subscriber_id=$1", [owner]);
    assert.deepEqual(Object.fromEntries(Object.entries(rows.rows[0]).map(([key, value]) => [key, Number(value)])), {
      spent_micros: 37_500, input_tokens: 900, output_tokens: 120, cache_read_input_tokens: 30, cache_creation_input_tokens: 15
    });
    const held = await pool.query("SELECT state,failure_code FROM claude_spend_reservations WHERE id=$1", [uncertain.reservationId]);
    assert.deepEqual(held.rows[0], { state: "held", failure_code: "provider_failure" });
    await assert.rejects(
      restartedLedger.reserve({ ownerSubscriberId: owner, serverProjectId: projectB, runId: crypto.randomUUID(), model: "offline-test-model", reserveMicros: 600_001 }),
      /cumulative \$1 spending ceiling/
    );
  });

  await t.test("enforces the hourly provider-call limit with durable account rows", async () => {
    const ledger = createClaudeSpendingLedger({ poolProvider: () => pool });
    const owner = crypto.randomUUID();
    await pool.query("INSERT INTO subscriber_identities (id,email) VALUES ($1,$2)", [owner, `${owner}@rate-limit.test.invalid`]);
    for (let index = 0; index < 20; index += 1) {
      await ledger.reserve({ ownerSubscriberId: owner, serverProjectId: projectA, runId: crypto.randomUUID(), model: "offline-test-model", reserveMicros: 1 });
    }
    await assert.rejects(
      ledger.reserve({ ownerSubscriberId: owner, serverProjectId: projectB, runId: crypto.randomUUID(), model: "offline-test-model", reserveMicros: 1 }),
      /rate limit/
    );
    const row = await pool.query("SELECT hour_request_count,day_request_count FROM claude_spend_accounts WHERE subscriber_id=$1", [owner]);
    assert.equal(row.rows[0].hour_request_count, 20);
    assert.equal(row.rows[0].day_request_count, 20);
  });
});
