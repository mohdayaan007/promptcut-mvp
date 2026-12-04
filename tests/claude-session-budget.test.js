import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ClaudeSessionBudgetError,
  claudeUsageCostMicros,
  createClaudeSessionBudgetLedger,
  maximumClaudeRequestCostMicros
} from "../src/lib/editor-core/claude-session-budget.js";

async function withLedger(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "cliponaut-claude-budget-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { ledger: createClaudeSessionBudgetLedger({ directory }), directory };
}

test("session spend and provider token usage persist across ledger instances", async (t) => {
  const { ledger, directory } = await withLedger(t);
  const reservation = await ledger.reserve({ projectId: "project-persist", ceilingUsd: 0.1, reserveMicros: 60_000 });
  const settled = await ledger.settle({ projectId: "project-persist", reservationId: reservation.reservationId, actualMicros: 35_000,
    usage: { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 4, cacheCreationInputTokens: 6 } });
  assert.equal(settled.withinCeiling, true);

  const restartedLedger = createClaudeSessionBudgetLedger({ directory });
  const persisted = await restartedLedger.snapshot("project-persist", 0.1);
  assert.equal(persisted.spentMicros, 35_000);
  assert.deepEqual(persisted.usage, { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 4, cacheCreationInputTokens: 6 });
  assert.equal(persisted.requestCount, 1);
  await assert.rejects(restartedLedger.reserve({ projectId: "project-persist", ceilingUsd: 0.1, reserveMicros: 65_001 }), ClaudeSessionBudgetError);
});

test("concurrent reservations for one project cannot spend the same remaining allowance", async (t) => {
  const { ledger } = await withLedger(t);
  const results = await Promise.allSettled([
    ledger.reserve({ projectId: "project-concurrent", ceilingUsd: 0.1, reserveMicros: 60_000 }),
    ledger.reserve({ projectId: "project-concurrent", ceilingUsd: 0.1, reserveMicros: 60_000 })
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected" && result.reason instanceof ClaudeSessionBudgetError).length, 1);
  const snapshot = await ledger.snapshot("project-concurrent", 0.1);
  assert.equal(Object.keys(snapshot.reservations).length, 1);
  assert.equal(Object.values(snapshot.reservations)[0].reservedMicros, 60_000);
});

test("four sequential request reservations cannot exceed one shared session ceiling", async (t) => {
  const { ledger } = await withLedger(t);
  const projectId = "project-four-requests";
  const completed = [];
  for (let index = 0; index < 4; index += 1) {
    try {
      const reservation = await ledger.reserve({ projectId, ceilingUsd: 0.1, reserveMicros: 40_000 });
      completed.push(reservation.reservationId);
      await ledger.settle({ projectId, reservationId: reservation.reservationId, actualMicros: 30_000,
        usage: { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } });
    } catch (error) {
      assert.ok(error instanceof ClaudeSessionBudgetError);
      break;
    }
  }
  assert.equal(completed.length, 3, "the fourth request is blocked before inference when remaining allowance is too small");
  const snapshot = await ledger.snapshot(projectId, 0.1);
  assert.equal(snapshot.spentMicros, 90_000);
  assert.equal(snapshot.requestCount, 3);
  assert.equal(snapshot.spentMicros + Object.values(snapshot.reservations).reduce((sum, item) => sum + item.reservedMicros, 0), 90_000);
});

test("lowering a session ceiling is durable and a later configuration cannot raise it", async (t) => {
  const { ledger } = await withLedger(t);
  const reserved = await ledger.reserve({ projectId: "project-ceiling", ceilingUsd: 0.2, reserveMicros: 20_000 });
  await ledger.settle({ projectId: "project-ceiling", reservationId: reserved.reservationId, actualMicros: 10_000,
    usage: { inputTokens: 10, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } });
  await assert.rejects(ledger.reserve({ projectId: "project-ceiling", ceilingUsd: 0.015, reserveMicros: 6_000 }), /ceiling would be exceeded/);
  const snapshot = await ledger.snapshot("project-ceiling", 0.5);
  assert.equal(snapshot.ceilingMicros, 15_000);
  await assert.rejects(ledger.reserve({ projectId: "project-ceiling", ceilingUsd: 0.5, reserveMicros: 6_000 }), /ceiling would be exceeded/);
});

test("corrupt session ledgers fail closed", async (t) => {
  const { ledger, directory } = await withLedger(t);
  const reservation = await ledger.reserve({ projectId: "project-corrupt", ceilingUsd: 0.1, reserveMicros: 10_000 });
  const digest = createHash("sha256").update("project-corrupt").digest("hex");
  await writeFile(path.join(directory, `${digest}.json`), "not-json\n");
  await assert.rejects(ledger.settle({ projectId: "project-corrupt", reservationId: reservation.reservationId, actualMicros: 1,
    usage: { inputTokens: 1, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } }), /cannot be parsed/);
});

test("a missing ledger for a known project session cannot reset its allowance", async (t) => {
  const { ledger, directory } = await withLedger(t);
  await ledger.reserve({ projectId: "project-ledger-loss", ceilingUsd: 0.1, reserveMicros: 10_000 });
  const digest = createHash("sha256").update("project-ledger-loss").digest("hex");
  await unlink(path.join(directory, `${digest}.json`));
  await assert.rejects(ledger.reserve({ projectId: "project-ledger-loss", ceilingUsd: 0.1, reserveMicros: 1 }), /budget state is incomplete/);
});

test("request reservation and actual usage costs account for cache token categories conservatively", () => {
  const reserved = maximumClaudeRequestCostMicros({ requestBytes: 1_000, maxRequestBytes: 65_536, maxOutputTokens: 1_200,
    inputUsdPerMillion: 2, cacheReadUsdPerMillion: 2, cacheCreationUsdPerMillion: 4, outputUsdPerMillion: 10 });
  assert.equal(reserved, 24_192);
  assert.equal(claudeUsageCostMicros({ inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 20, cacheCreationInputTokens: 30 }, [2, 10, 2, 4]), 460);
});
