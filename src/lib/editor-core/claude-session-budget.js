import { createHash, randomUUID } from "node:crypto";
import { access, chmod, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const LEDGER_VERSION = 1;
const LOCK_WAIT_MS = 10_000;
const LOCK_RETRY_MS = 25;
const REQUEST_PROTOCOL_OVERHEAD_TOKENS = 2_048;

export class ClaudeSessionBudgetError extends Error {
  constructor(message = "Claude session budget could not be verified; no provider request was started.") {
    super(message);
    this.name = "ClaudeSessionBudgetError";
  }
}

function toCeilingMicros(value) {
  const usd = Number(value);
  if (!Number.isFinite(usd) || usd <= 0 || usd > Number.MAX_SAFE_INTEGER / 1_000_000) {
    throw new ClaudeSessionBudgetError("Claude session budget ceiling is invalid.");
  }
  return Math.floor(usd * 1_000_000 + Number.EPSILON);
}

function assertSafeAmount(value, label, allowZero = false) {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) {
    throw new ClaudeSessionBudgetError(`Claude session ${label} is invalid.`);
  }
}

function newLedger(ceilingMicros) {
  return {
    version: LEDGER_VERSION,
    ceilingMicros,
    spentMicros: 0,
    requestCount: 0,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
    reservations: {},
    updatedAt: new Date().toISOString()
  };
}

function validateLedger(ledger) {
  if (!ledger || typeof ledger !== "object" || ledger.version !== LEDGER_VERSION
    || !Number.isSafeInteger(ledger.ceilingMicros) || ledger.ceilingMicros < 1
    || !Number.isSafeInteger(ledger.spentMicros) || ledger.spentMicros < 0
    || !Number.isSafeInteger(ledger.requestCount) || ledger.requestCount < 0
    || !ledger.usage || typeof ledger.usage !== "object"
    || !ledger.reservations || typeof ledger.reservations !== "object" || Array.isArray(ledger.reservations)) {
    throw new ClaudeSessionBudgetError("Claude session budget ledger is invalid; no provider request was started.");
  }
  for (const key of ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"]) {
    if (!Number.isSafeInteger(ledger.usage[key]) || ledger.usage[key] < 0) {
      throw new ClaudeSessionBudgetError("Claude session usage ledger is invalid; no provider request was started.");
    }
  }
  for (const [id, reservation] of Object.entries(ledger.reservations)) {
    if (!id || !reservation || typeof reservation !== "object") {
      throw new ClaudeSessionBudgetError("Claude session reservation ledger is invalid; no provider request was started.");
    }
    assertSafeAmount(reservation.reservedMicros, "reservation");
  }
  if (!Number.isSafeInteger(reservedMicros(ledger))) {
    throw new ClaudeSessionBudgetError("Claude session reservation total is invalid; no provider request was started.");
  }
  return ledger;
}

function reservedMicros(ledger) {
  return Object.values(ledger.reservations || {}).reduce((sum, item) => sum + Number(item?.reservedMicros || 0), 0);
}

async function readLedger(filePath) {
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    throw new ClaudeSessionBudgetError();
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch {
    throw new ClaudeSessionBudgetError("Claude session budget ledger cannot be parsed; no provider request was started.");
  }
  return validateLedger(parsed);
}

async function pathExists(filePath) {
  try { await access(filePath); return true; }
  catch (error) {
    if (error?.code === "ENOENT") return false;
    throw new ClaudeSessionBudgetError();
  }
}

async function readSessionLedger(filePath, markerPath, sessionDigest, ceilingMicros) {
  const [hasLedger, hasMarker] = await Promise.all([pathExists(filePath), pathExists(markerPath)]);
  if (hasLedger !== hasMarker) throw new ClaudeSessionBudgetError("Claude session budget state is incomplete; no provider request was started.");
  if (!hasLedger) return { ledger: newLedger(ceilingMicros), isNew: true };
  let marker;
  try { marker = JSON.parse(await readFile(markerPath, "utf8")); }
  catch { throw new ClaudeSessionBudgetError("Claude session budget marker cannot be verified; no provider request was started."); }
  if (marker?.version !== LEDGER_VERSION || marker?.sessionDigest !== sessionDigest) {
    throw new ClaudeSessionBudgetError("Claude session budget marker is invalid; no provider request was started.");
  }
  return { ledger: await readLedger(filePath), isNew: false };
}

async function writeSessionMarker(markerPath, sessionDigest) {
  let handle;
  try {
    handle = await open(markerPath, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify({ version: LEDGER_VERSION, sessionDigest, createdAt: new Date().toISOString() })}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
  } catch {
    try { await handle?.close(); } catch {}
    throw new ClaudeSessionBudgetError("Claude session budget marker could not be persisted; no provider request was started.");
  }
}

async function writeLedger(filePath, ledger) {
  const directory = path.dirname(filePath);
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(ledger)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temporaryPath, filePath);
    const directoryHandle = await open(directory, "r");
    try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
  } catch {
    try { await handle?.close(); } catch {}
    try { await unlink(temporaryPath); } catch {}
    throw new ClaudeSessionBudgetError("Claude session budget could not be persisted; no edit will be reported as successful.");
  }
}

async function withSessionLock(lockPath, work) {
  let lockHandle;
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (!lockHandle && Date.now() < deadline) {
    let createdLock = false;
    try {
      lockHandle = await open(lockPath, "wx", 0o600);
      createdLock = true;
      await lockHandle.writeFile(`${process.pid}\n${new Date().toISOString()}\n`, "utf8");
      await lockHandle.sync();
    } catch (error) {
      try { await lockHandle?.close(); } catch {}
      lockHandle = null;
      if (createdLock) { try { await unlink(lockPath); } catch {} }
      if (error?.code !== "EEXIST") throw new ClaudeSessionBudgetError();
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }
  if (!lockHandle) throw new ClaudeSessionBudgetError("Claude session budget is busy and could not be verified; request rejected before inference.");
  try {
    return await work();
  } finally {
    try { await lockHandle.close(); } catch { throw new ClaudeSessionBudgetError(); }
    try { await unlink(lockPath); } catch { throw new ClaudeSessionBudgetError(); }
  }
}

/** Durable local MVP ledger. Each project gets an opaque, server-derived filename and an exclusive cross-process lock. */
export function createClaudeSessionBudgetLedger({ directory = path.join(homedir(), ".cliponaut", "claude-session-budgets") } = {}) {
  const ledgerDirectory = path.resolve(directory);

  function pathsFor(projectId) {
    if (typeof projectId !== "string" || !projectId.trim() || projectId.length > 100) {
      throw new ClaudeSessionBudgetError("Claude session identity is invalid; no provider request was started.");
    }
    const digest = createHash("sha256").update(projectId).digest("hex");
    const filePath = path.join(ledgerDirectory, `${digest}.json`);
    return { filePath, markerPath: path.join(ledgerDirectory, `${digest}.session`), lockPath: path.join(ledgerDirectory, `${digest}.lock`), digest };
  }

  async function withLedger(projectId, work) {
    const { filePath, markerPath, lockPath, digest } = pathsFor(projectId);
    try {
      await mkdir(ledgerDirectory, { recursive: true, mode: 0o700 });
      await chmod(ledgerDirectory, 0o700);
    }
    catch { throw new ClaudeSessionBudgetError(); }
    try { return await withSessionLock(lockPath, async () => work({ filePath, markerPath, digest })); }
    catch (error) {
      if (error instanceof ClaudeSessionBudgetError) throw error;
      throw new ClaudeSessionBudgetError();
    }
  }

  return Object.freeze({
    async reserve({ projectId, ceilingUsd, reserveMicros }) {
      assertSafeAmount(reserveMicros, "request reservation");
      const configuredCeilingMicros = toCeilingMicros(ceilingUsd);
      return withLedger(projectId, async ({ filePath, markerPath, digest }) => {
        const state = await readSessionLedger(filePath, markerPath, digest, configuredCeilingMicros);
        const ledger = state.ledger;
        if (state.isNew) {
          await writeSessionMarker(markerPath, digest);
          await writeLedger(filePath, ledger);
        }
        const priorCeilingMicros = ledger.ceilingMicros;
        ledger.ceilingMicros = Math.min(ledger.ceilingMicros, configuredCeilingMicros);
        const pending = reservedMicros(ledger);
        const total = ledger.spentMicros + pending + reserveMicros;
        if (!Number.isSafeInteger(total)) throw new ClaudeSessionBudgetError("Claude session budget total is invalid.");
        if (total > ledger.ceilingMicros) {
          if (priorCeilingMicros !== ledger.ceilingMicros) {
            ledger.updatedAt = new Date().toISOString();
            await writeLedger(filePath, ledger);
          }
          throw new ClaudeSessionBudgetError("Claude session spending ceiling would be exceeded; request rejected before inference.");
        }
        const reservationId = randomUUID();
        ledger.reservations[reservationId] = { reservedMicros: reserveMicros, createdAt: new Date().toISOString() };
        ledger.updatedAt = new Date().toISOString();
        await writeLedger(filePath, ledger);
        return { reservationId, ceilingMicros: ledger.ceilingMicros, spentMicros: ledger.spentMicros, reservedMicros: reservedMicros(ledger) };
      });
    },

    async settle({ projectId, reservationId, actualMicros, usage }) {
      assertSafeAmount(actualMicros, "actual request cost", true);
      for (const key of ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"]) {
        if (!Number.isSafeInteger(usage?.[key]) || usage[key] < 0) throw new ClaudeSessionBudgetError("Provider token usage cannot be verified; reservation remains held.");
      }
      return withLedger(projectId, async ({ filePath, markerPath, digest }) => {
        const state = await readSessionLedger(filePath, markerPath, digest, 1);
        if (state.isNew) throw new ClaudeSessionBudgetError("Claude session reservation ledger is missing; provider usage cannot be verified.");
        const ledger = validateLedger(state.ledger);
        const reservation = ledger.reservations[reservationId];
        if (!reservation) throw new ClaudeSessionBudgetError("Claude session reservation is missing; provider usage cannot be verified.");
        const nextSpent = ledger.spentMicros + actualMicros;
        if (!Number.isSafeInteger(nextSpent)) throw new ClaudeSessionBudgetError("Claude session spend total is invalid.");
        ledger.spentMicros = nextSpent;
        for (const key of Object.keys(ledger.usage)) {
          const next = ledger.usage[key] + usage[key];
          if (!Number.isSafeInteger(next)) throw new ClaudeSessionBudgetError("Claude session token total is invalid.");
          ledger.usage[key] = next;
        }
        ledger.requestCount += 1;
        delete ledger.reservations[reservationId];
        ledger.updatedAt = new Date().toISOString();
        await writeLedger(filePath, ledger);
        return {
          spentMicros: ledger.spentMicros,
          reservedMicros: reservedMicros(ledger),
          ceilingMicros: ledger.ceilingMicros,
          withinCeiling: ledger.spentMicros + reservedMicros(ledger) <= ledger.ceilingMicros
        };
      });
    },

    async snapshot(projectId, ceilingUsd = 1) {
      const configuredCeilingMicros = toCeilingMicros(ceilingUsd);
      return withLedger(projectId, async ({ filePath, markerPath, digest }) => {
        const { ledger } = await readSessionLedger(filePath, markerPath, digest, configuredCeilingMicros);
        return structuredClone(ledger);
      });
    }
  });
}

export function maximumClaudeRequestCostMicros({ requestBytes, maxRequestBytes, maxOutputTokens, inputOverheadTokens = REQUEST_PROTOCOL_OVERHEAD_TOKENS, inputUsdPerMillion, cacheReadUsdPerMillion = inputUsdPerMillion, cacheCreationUsdPerMillion = inputUsdPerMillion, outputUsdPerMillion }) {
  if (!Number.isSafeInteger(requestBytes) || requestBytes < 1 || requestBytes > maxRequestBytes
    || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1
    || !Number.isSafeInteger(inputOverheadTokens) || inputOverheadTokens < 0) {
    throw new ClaudeSessionBudgetError("Claude request size could not be bounded before inference.");
  }
  const rates = [inputUsdPerMillion, cacheReadUsdPerMillion, cacheCreationUsdPerMillion, outputUsdPerMillion];
  if (rates.some((rate) => !Number.isFinite(rate) || rate <= 0)) throw new ClaudeSessionBudgetError("Claude model rates are not configured for budget reservation.");
  const maximumInputRate = Math.max(inputUsdPerMillion, cacheReadUsdPerMillion, cacheCreationUsdPerMillion);
  const micros = Math.ceil((requestBytes + inputOverheadTokens) * maximumInputRate + maxOutputTokens * outputUsdPerMillion);
  assertSafeAmount(micros, "request reservation");
  return micros;
}

export function claudeUsageCostMicros(usage, rates) {
  const values = [usage?.inputTokens, usage?.outputTokens, usage?.cacheReadInputTokens, usage?.cacheCreationInputTokens];
  if (values.some((value) => !Number.isSafeInteger(value) || value < 0)) throw new ClaudeSessionBudgetError("Provider token usage cannot be verified.");
  const [inputRate, outputRate, cacheReadRate = inputRate, cacheCreationRate = inputRate] = rates;
  if ([inputRate, outputRate, cacheReadRate, cacheCreationRate].some((rate) => !Number.isFinite(rate) || rate <= 0)) {
    throw new ClaudeSessionBudgetError("Claude model rates are not configured for actual usage accounting.");
  }
  const micros = Math.ceil(usage.inputTokens * inputRate + usage.outputTokens * outputRate
    + usage.cacheReadInputTokens * cacheReadRate + usage.cacheCreationInputTokens * cacheCreationRate);
  assertSafeAmount(micros, "actual request cost", true);
  return micros;
}
