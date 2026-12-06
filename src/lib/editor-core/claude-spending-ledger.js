import { randomUUID } from "node:crypto";
import { getJobStorePool } from "@/lib/jobs/job-store";

export const FOUNDER_CLAUDE_CEILING_MICROS = 1_000_000;
export const CLAUDE_ACCOUNT_LIMITS = Object.freeze({ providerCallsPerHour: 20, providerCallsPerDay: 60 });

export class ClaudeSpendingLedgerError extends Error {
  constructor(message = "Claude spending controls could not be verified; no provider request was started.") {
    super(message);
    this.name = "ClaudeSpendingLedgerError";
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function uuid(value, label) {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw new ClaudeSpendingLedgerError(`The server-verified ${label} is invalid; request rejected before inference.`);
  return value;
}

function integer(value, label, allowZero = false) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < (allowZero ? 0 : 1)) throw new ClaudeSpendingLedgerError(`Claude ${label} could not be verified; request rejected before inference.`);
  return parsed;
}

function normalizedUsage(usage) {
  const result = {
    inputTokens: usage?.inputTokens,
    outputTokens: usage?.outputTokens,
    cacheReadInputTokens: usage?.cacheReadInputTokens,
    cacheCreationInputTokens: usage?.cacheCreationInputTokens
  };
  for (const value of Object.values(result)) integer(value, "provider token usage", true);
  return result;
}

async function transaction(pool, operation) {
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client?.query("ROLLBACK"); } catch {}
    if (error instanceof ClaudeSpendingLedgerError) throw error;
    throw new ClaudeSpendingLedgerError();
  } finally {
    try { client?.release(); } catch {}
  }
}

/** Durable, per-authenticated-account PostgreSQL spending ledger. Project IDs are audit data only. */
export function createClaudeSpendingLedger({ poolProvider = getJobStorePool } = {}) {
  return Object.freeze({
    async reserve({ ownerSubscriberId, serverProjectId, runId, model, reserveMicros }) {
      const owner = uuid(ownerSubscriberId, "Cliponaut account ID");
      const project = uuid(serverProjectId, "server project ID");
      const run = uuid(runId, "agent run ID");
      const amount = integer(reserveMicros, "maximum request cost");
      if (amount > FOUNDER_CLAUDE_CEILING_MICROS || typeof model !== "string" || !model.trim() || model.length > 120) {
        throw new ClaudeSpendingLedgerError("Claude request exceeds the configured founder-account bounds; no provider request was started.");
      }

      return transaction(poolProvider(), async (client) => {
        await client.query(
          "INSERT INTO claude_spend_accounts (subscriber_id, ceiling_micros) VALUES ($1,$2) ON CONFLICT (subscriber_id) DO NOTHING",
          [owner, FOUNDER_CLAUDE_CEILING_MICROS]
        );
        const accountResult = await client.query("SELECT * FROM claude_spend_accounts WHERE subscriber_id=$1 FOR UPDATE", [owner]);
        const account = accountResult.rows[0];
        if (!account) throw new ClaudeSpendingLedgerError();

        const spent = integer(account.spent_micros, "cumulative spend", true);
        const ceiling = Math.min(integer(account.ceiling_micros, "account ceiling"), FOUNDER_CLAUDE_CEILING_MICROS);
        const pendingResult = await client.query(
          "SELECT COALESCE(SUM(reserved_micros),0) AS pending_micros FROM claude_spend_reservations WHERE subscriber_id=$1 AND state IN ('reserved','held')",
          [owner]
        );
        const pending = integer(pendingResult.rows[0]?.pending_micros ?? 0, "pending reservations", true);
        const dbNow = (await client.query("SELECT now() AS current_time")).rows[0]?.current_time;
        const now = new Date(dbNow).getTime();
        if (!Number.isFinite(now)) throw new ClaudeSpendingLedgerError();
        const oldHour = account.hour_window_started_at ? now - new Date(account.hour_window_started_at).getTime() >= 3_600_000 : true;
        const oldDay = account.day_window_started_at ? now - new Date(account.day_window_started_at).getTime() >= 86_400_000 : true;
        const hourCount = oldHour ? 0 : integer(account.hour_request_count, "hourly request count", true);
        const dayCount = oldDay ? 0 : integer(account.day_request_count, "daily request count", true);
        if (hourCount >= CLAUDE_ACCOUNT_LIMITS.providerCallsPerHour || dayCount >= CLAUDE_ACCOUNT_LIMITS.providerCallsPerDay) {
          throw new ClaudeSpendingLedgerError("The founder Claude request rate limit was reached; no provider request was started.");
        }
        if (spent + pending + amount > ceiling) {
          throw new ClaudeSpendingLedgerError("The founder account's cumulative $1 spending ceiling would be exceeded; request rejected before inference.");
        }

        const reservationId = randomUUID();
        await client.query(
          `INSERT INTO claude_spend_reservations
            (id,subscriber_id,project_id,run_id,model,reserved_micros,state)
           VALUES ($1,$2,$3,$4,$5,$6,'reserved')`,
          [reservationId, owner, project, run, model, amount]
        );
        await client.query(
          `UPDATE claude_spend_accounts SET ceiling_micros=LEAST(ceiling_micros,$2),
             hour_window_started_at=CASE WHEN $3=0 THEN now() ELSE hour_window_started_at END,
             day_window_started_at=CASE WHEN $4=0 THEN now() ELSE day_window_started_at END,
             hour_request_count=$3+1, day_request_count=$4+1, updated_at=now()
           WHERE subscriber_id=$1`,
          [owner, ceiling, hourCount, dayCount]
        );
        return { reservationId };
      });
    },

    async settle({ ownerSubscriberId, reservationId, actualMicros, usage }) {
      const owner = uuid(ownerSubscriberId, "Cliponaut account ID");
      const reservation = uuid(reservationId, "reservation ID");
      const cost = integer(actualMicros, "estimated provider cost", true);
      const tokens = normalizedUsage(usage);
      return transaction(poolProvider(), async (client) => {
        const accountResult = await client.query("SELECT * FROM claude_spend_accounts WHERE subscriber_id=$1 FOR UPDATE", [owner]);
        const reservationResult = await client.query(
          "SELECT * FROM claude_spend_reservations WHERE id=$1 AND subscriber_id=$2 AND state='reserved' FOR UPDATE",
          [reservation, owner]
        );
        const account = accountResult.rows[0];
        const savedReservation = reservationResult.rows[0];
        if (!account || !savedReservation) throw new ClaudeSpendingLedgerError("The provider usage reservation is missing; the edit is blocked.");

        const spent = integer(Number(account.spent_micros) + cost, "cumulative spend", true);
        const ceiling = Math.min(integer(account.ceiling_micros, "account ceiling"), FOUNDER_CLAUDE_CEILING_MICROS);
        await client.query(
          `UPDATE claude_spend_accounts SET spent_micros=$2,input_tokens=input_tokens+$3,
             output_tokens=output_tokens+$4,cache_read_input_tokens=cache_read_input_tokens+$5,
             cache_creation_input_tokens=cache_creation_input_tokens+$6,updated_at=now()
           WHERE subscriber_id=$1`,
          [owner, spent, tokens.inputTokens, tokens.outputTokens, tokens.cacheReadInputTokens, tokens.cacheCreationInputTokens]
        );
        await client.query(
          `UPDATE claude_spend_reservations SET state='settled',actual_cost_micros=$3,
             input_tokens=$4,output_tokens=$5,cache_read_input_tokens=$6,
             cache_creation_input_tokens=$7,settled_at=now(),updated_at=now()
           WHERE id=$1 AND subscriber_id=$2`,
          [reservation, owner, cost, tokens.inputTokens, tokens.outputTokens, tokens.cacheReadInputTokens, tokens.cacheCreationInputTokens]
        );
        const pendingResult = await client.query(
          "SELECT COALESCE(SUM(reserved_micros),0) AS pending_micros FROM claude_spend_reservations WHERE subscriber_id=$1 AND state IN ('reserved','held')",
          [owner]
        );
        const pending = integer(pendingResult.rows[0]?.pending_micros ?? 0, "pending reservations", true);
        return { withinCeiling: cost <= integer(savedReservation.reserved_micros, "request reservation") && spent + pending <= ceiling };
      });
    },

    async hold({ ownerSubscriberId, reservationId, failureCode = "provider_failure" }) {
      const owner = uuid(ownerSubscriberId, "Cliponaut account ID");
      const reservation = uuid(reservationId, "reservation ID");
      const allowedCodes = new Set(["provider_failure", "invalid_response", "invalid_usage", "settlement_failure"]);
      const code = allowedCodes.has(failureCode) ? failureCode : "provider_failure";
      await transaction(poolProvider(), async (client) => {
        const updated = await client.query(
          "UPDATE claude_spend_reservations SET state='held',failure_code=$3,updated_at=now() WHERE id=$1 AND subscriber_id=$2 AND state='reserved'",
          [reservation, owner, code]
        );
        if (updated.rowCount !== 1) throw new ClaudeSpendingLedgerError("The provider usage reservation could not be held; its accounting state is unknown.");
      });
    },

    async recordRunResult({ ownerSubscriberId, runId, serverProjectId, operations }) {
      const owner = uuid(ownerSubscriberId, "Cliponaut account ID");
      const run = uuid(runId, "agent run ID");
      const project = uuid(serverProjectId, "server project ID");
      const safeOperations = [...new Set((Array.isArray(operations) ? operations : [])
        .filter((operation) => typeof operation === "string" && /^[a-z_]{1,40}$/.test(operation)))].slice(0, 20);
      await transaction(poolProvider(), async (client) => {
        const updated = await client.query(
          `UPDATE claude_spend_reservations SET successful_edit_operations=$4::jsonb,updated_at=now()
           WHERE subscriber_id=$1 AND run_id=$2 AND project_id=$3`,
          [owner, run, project, JSON.stringify(safeOperations)]
        );
        if (!updated.rowCount) throw new ClaudeSpendingLedgerError("The private Claude run record could not be verified.");
      });
    }
  });
}
