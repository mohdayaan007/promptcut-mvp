import { claudeUsageCostMicros, createClaudeSessionBudgetLedger, maximumClaudeRequestCostMicros } from "./claude-session-budget.js";
import { ClaudeSpendingLedgerError, createClaudeSpendingLedger, FOUNDER_CLAUDE_CEILING_MICROS } from "./claude-spending-ledger.js";
import { randomUUID } from "node:crypto";

// Small Anthropic Messages API loop for the existing Cliponaut edit tools.
// This module deliberately has no filesystem or shell tool access.
const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
export const CLAUDE_AGENT_LIMITS = Object.freeze({
  maxRequests: 8,
  maxTokensPerResponse: 2048,
  maxRequestBytes: 65_536,
  maxRevisionPasses: 2,
  maxChangesPerRevision: 3,
  maxRenderCalls: 1
});

const CAPTION_POSITIONS = ["top-left", "top-center", "top-right", "upper-third", "center", "center-left", "center-right", "bottom-left", "bottom-center", "bottom-right"];
const CAPTION_PRESENTATIONS = ["luxury_editorial", "vibrant_social", "clean_skincare"];

export const CLAUDE_EDITING_TOOL_SCHEMAS = Object.freeze([
  Object.freeze({
    name: "inspect_edit",
    description: "Inspect the authenticated existing Director plan, source-bound editing capabilities, and first-cut quality findings. Call before proposing edits.",
    input_schema: { type: "object", properties: {}, additionalProperties: false }
  }),
  Object.freeze({
    name: "revise_edit",
    description: "Create a new receipt-bound version using a supported caption-style patch. Echo all inspection bindings exactly. Sequence, footage, transcript, narration, and title decisions are immutable.",
    input_schema: {
      type: "object",
      properties: {
        inspectionId: { type: "string", minLength: 1 },
        receiptId: { type: "string", minLength: 1 },
        basePlanSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        transcriptFingerprint: { type: "string", pattern: "^[a-f0-9]{64}$" },
        sourceBindings: { type: "array", minItems: 1, items: { type: "object", properties: {
          sourceId: { type: "string", minLength: 1 }, sha256: { type: "string", pattern: "^[a-f0-9]{64}$" }
        }, required: ["sourceId", "sha256"], additionalProperties: false } },
        target: { type: "string", const: "captions" },
        set: {
          type: "object", minProperties: 1, maxProperties: CLAUDE_AGENT_LIMITS.maxChangesPerRevision,
          properties: {
            position: { type: "string", enum: CAPTION_POSITIONS },
            size: { anyOf: [{ type: "string", enum: ["small", "medium", "large"] }, { type: "number", minimum: 12, maximum: 200 }] },
            color: { type: "string", maxLength: 32 },
            weight: { type: "string", enum: ["regular", "bold"] },
            font: { type: "string", minLength: 1, maxLength: 80 },
            presentation: { type: "string", enum: CAPTION_PRESENTATIONS }
          },
          additionalProperties: false
        }
      },
      required: ["inspectionId", "receiptId", "basePlanSha256", "transcriptFingerprint", "sourceBindings", "target", "set"],
      additionalProperties: false
    }
  }),
  Object.freeze({
    name: "render_preview",
    description: "Render a revision created in this tool session through the existing HyperFrames pathway and return its output location and validation.",
    input_schema: { type: "object", properties: { revisionId: { type: "string", minLength: 1 } }, required: ["revisionId"], additionalProperties: false }
  })
]);

function positiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function readConfiguration(env, limits = CLAUDE_AGENT_LIMITS, requireFullCeiling = true, requireProjectCacheRates = false) {
  const apiKey = typeof env.ANTHROPIC_API_KEY === "string" ? env.ANTHROPIC_API_KEY.trim() : "";
  if (!apiKey) throw new Error("Claude preflight blocked: ANTHROPIC_API_KEY is required");
  const maxUsd = positiveNumber(env.CLIPONAUT_CLAUDE_MAX_USD);
  if (maxUsd === null) throw new Error("Claude preflight blocked: CLIPONAUT_CLAUDE_MAX_USD must be explicitly set to a positive ceiling");
  const model = String(env.CLAUDE_MODEL || "claude-sonnet-5-5").trim();
  const defaultRates = model === "claude-sonnet-5-5" ? { input: 2, output: 10 } : null;
  const inputRate = positiveNumber(env.CLAUDE_INPUT_USD_PER_MILLION) ?? defaultRates?.input;
  const outputRate = positiveNumber(env.CLAUDE_OUTPUT_USD_PER_MILLION) ?? defaultRates?.output;
  if (!model || inputRate === null || inputRate === undefined || outputRate === null || outputRate === undefined) {
    throw new Error("Claude preflight blocked: configure CLAUDE_MODEL with CLAUDE_INPUT_USD_PER_MILLION and CLAUDE_OUTPUT_USD_PER_MILLION for non-default pricing");
  }
  const configuredCacheReadRate = positiveNumber(env.CLAUDE_CACHE_READ_USD_PER_MILLION);
  const configuredCacheCreationRate = positiveNumber(env.CLAUDE_CACHE_CREATION_USD_PER_MILLION);
  if (requireProjectCacheRates && model !== "claude-sonnet-5-5" && (!configuredCacheReadRate || !configuredCacheCreationRate)) {
    throw new Error("Claude preflight blocked: configure cache-read and cache-creation rates for this project model");
  }
  const cacheReadRate = configuredCacheReadRate ?? inputRate;
  const cacheCreationRate = configuredCacheCreationRate ?? inputRate * 2;
  const maximumInputTokens = limits.maxRequests * limits.maxRequestBytes;
  const maximumOutputTokens = limits.maxRequests * limits.maxTokensPerResponse;
  const maximumInputRate = requireFullCeiling ? inputRate : Math.max(inputRate, cacheReadRate, cacheCreationRate);
  const estimatedMaximumUsd = maximumInputTokens * maximumInputRate / 1_000_000 + maximumOutputTokens * outputRate / 1_000_000;
  if (requireFullCeiling && maxUsd + Number.EPSILON < estimatedMaximumUsd) {
    throw new Error(`Claude preflight blocked: configured ceiling is below conservative maximum $${estimatedMaximumUsd.toFixed(6)}`);
  }
  return { apiKey, model, maxUsd, inputRate, outputRate, cacheReadRate, cacheCreationRate, maximumInputRate, estimatedMaximumUsd };
}

export const PROJECT_AGENT_LIMITS = Object.freeze({ maxRequests: 4, maxTokensPerResponse: 1200, maxRequestBytes: 65_536, maxToolCalls: 5 });

const PROJECT_AGENT_FAILURE_CATEGORIES = new Set(["preflight", "spending", "provider_transport", "provider_http", "provider_response", "provider_usage", "settlement", "internal", "unknown"]);
const PROJECT_AGENT_STAGES = new Set(["preflight", "reservation", "provider_request", "provider_response", "response_parse", "usage_validation", "settlement", "agent"]);
const PROJECT_AGENT_RESERVATION_STATES = new Set(["not_attempted", "reserved", "held", "settled", "hold_unknown", "unknown"]);

/** A safe, structured project-agent failure. It deliberately excludes prompts and provider response bodies. */
export class ClaudeProjectAgentError extends Error {
  constructor(message, { category = "unknown", stage = "agent", reservationState = "unknown", providerHttpStatus = null, runId = null } = {}) {
    super(message);
    this.name = "ClaudeProjectAgentError";
    this.category = PROJECT_AGENT_FAILURE_CATEGORIES.has(category) ? category : "unknown";
    this.stage = PROJECT_AGENT_STAGES.has(stage) ? stage : "agent";
    this.reservationState = PROJECT_AGENT_RESERVATION_STATES.has(reservationState) ? reservationState : "unknown";
    this.providerHttpStatus = Number.isInteger(providerHttpStatus) && providerHttpStatus >= 100 && providerHttpStatus <= 599 ? providerHttpStatus : null;
    this.runId = typeof runId === "string" && runId ? runId : null;
  }
}

/** Return only diagnostics that are safe to log or expose to an authenticated caller. */
export function claudeProjectAgentFailureDetails(error) {
  if (error instanceof ClaudeProjectAgentError) {
    return {
      category: error.category,
      stage: error.stage,
      reservationState: error.reservationState,
      ...(error.providerHttpStatus === null ? {} : { providerHttpStatus: error.providerHttpStatus }),
      ...(error.runId ? { runId: error.runId } : {})
    };
  }
  return { category: "unknown", stage: "agent", reservationState: "unknown" };
}

function projectAgentFailure(message, details) {
  return new ClaudeProjectAgentError(message, details);
}

async function holdProjectReservation({ spendingLedger, ownerSubscriberId, reservationId, failureCode }) {
  try {
    await spendingLedger.hold({ ownerSubscriberId, reservationId, failureCode });
    return "held";
  } catch {
    // Never infer that a failed hold released the reservation; accounting must treat it as unknown.
    return "hold_unknown";
  }
}

function validateProjectToolCall(call, schemas) {
  const schema = schemas.find((entry) => entry.name === call?.name);
  if (!schema || !call?.input || typeof call.input !== "object" || Array.isArray(call.input)) throw new Error("Claude requested an unsupported project editing tool");
  if (call.name !== "apply_project_edits" || Object.keys(call.input).length !== 1 || !Array.isArray(call.input.operations)
    || call.input.operations.length < 1 || call.input.operations.length > PROJECT_AGENT_LIMITS.maxToolCalls) throw new Error("The project edit request does not match the supported operation schema");
  const allowed = {
    trim_start: ["type", "sourceId", "seconds"],
    move_before: ["type", "sourceId", "beforeSourceId"],
    move_after: ["type", "sourceId", "afterSourceId"],
    undo_last_move: ["type"],
    add_text_layer: ["type", "text", "start", "end", "font", "size", "color", "weight", "position", "x", "y", "zIndex", "alignment", "offsetY", "lineHeight", "letterSpacing", "runs", "animation"],
    update_text_layer: ["type", "layerId", "set"],
    update_text_run: ["type", "layerId", "runId", "set"],
    update_text_span: ["type", "layerId", "runId", "start", "end", "set"],
    undo_last_edit: ["type"]
  };
  for (const operation of call.input.operations) {
    if (!operation || typeof operation !== "object" || Array.isArray(operation) || !allowed[operation.type]
      || Object.keys(operation).some((key) => !allowed[operation.type].includes(key))) throw new Error("The project edit request contains an unsupported operation or field");
    if (operation.type === "trim_start" && (typeof operation.sourceId !== "string" || !Number.isFinite(operation.seconds) || operation.seconds <= 0 || operation.seconds > 180)) throw new Error("The trim operation is outside the supported range");
    if (["move_before", "move_after"].includes(operation.type) && (typeof operation.sourceId !== "string" || typeof operation[operation.type === "move_before" ? "beforeSourceId" : "afterSourceId"] !== "string")) throw new Error("The move operation is missing a stable source ID");
    if (operation.type === "update_text_span" && (typeof operation.layerId !== "string" || typeof operation.runId !== "string" || !Number.isInteger(operation.start) || !Number.isInteger(operation.end) || operation.start < 0 || operation.end <= operation.start || !operation.set || typeof operation.set !== "object" || Array.isArray(operation.set))) throw new Error("The text span operation is missing a valid stable segment and grapheme range");
  }
}

/** Claude Messages API session for live browser projects. Only the project edit tool is exposed. */
export async function runClaudeProjectEditingAgent({ prompt, context, tools, ownerSubscriberId, serverProjectId, env = process.env, fetchImpl = globalThis.fetch, spendingLedger = createClaudeSpendingLedger() } = {}) {
  const founderId = String(env.CLIPONAUT_CLAUDE_FOUNDER_SUBSCRIBER_ID || "");
  if (env.CLIPONAUT_CLAUDE_FOUNDER_TEST_ENABLED !== "true" || env.CLIPONAUT_CLAUDE_SPEND_APPROVED !== "true"
    || !founderId || ownerSubscriberId !== founderId) {
    throw projectAgentFailure("Claude preflight blocked: founder-only testing is disabled or this authenticated account is not approved", { category: "preflight", stage: "preflight", reservationState: "not_attempted" });
  }
  if (env.CLIPONAUT_CLAUDE_MAX_USD !== "1") throw projectAgentFailure("Claude preflight blocked: the founder account ceiling must be exactly $1.00", { category: "preflight", stage: "preflight", reservationState: "not_attempted" });
  const pricingKeys = ["CLAUDE_MODEL", "CLAUDE_INPUT_USD_PER_MILLION", "CLAUDE_OUTPUT_USD_PER_MILLION", "CLAUDE_CACHE_READ_USD_PER_MILLION", "CLAUDE_CACHE_CREATION_USD_PER_MILLION"];
  if (!env.CLAUDE_MODEL?.trim() || pricingKeys.slice(1).some((key) => positiveNumber(env[key]) === null)) {
    throw projectAgentFailure("Claude preflight blocked: verify and explicitly configure the selected model's input, output, and cache prices before a live test", { category: "preflight", stage: "preflight", reservationState: "not_attempted" });
  }
  let config;
  try { config = readConfiguration(env, PROJECT_AGENT_LIMITS, false, true); }
  catch (error) { throw projectAgentFailure(String(error?.message || "Claude preflight blocked."), { category: "preflight", stage: "preflight", reservationState: "not_attempted" }); }
  if (typeof prompt !== "string" || !prompt.trim() || Buffer.byteLength(prompt, "utf8") > 2_000) throw projectAgentFailure("Claude project agent requires a bounded editing request", { category: "preflight", stage: "preflight", reservationState: "not_attempted" });
  if (!context || typeof context !== "object" || Buffer.byteLength(JSON.stringify(context), "utf8") > 32_000) throw projectAgentFailure("The current project context is invalid or exceeds the bounded context limit", { category: "preflight", stage: "preflight", reservationState: "not_attempted" });
  if (Object.keys(tools || {}).length !== 1 || typeof tools?.apply_project_edits !== "function") throw projectAgentFailure("Claude project agent requires only the validated apply_project_edits tool", { category: "preflight", stage: "preflight", reservationState: "not_attempted" });
  if (typeof fetchImpl !== "function") throw projectAgentFailure("Fetch is unavailable for the Anthropic Messages API", { category: "preflight", stage: "preflight", reservationState: "not_attempted" });
  if (typeof serverProjectId !== "string" || !serverProjectId) throw projectAgentFailure("Claude preflight blocked: the server-verified project identity is required", { category: "preflight", stage: "preflight", reservationState: "not_attempted" });
  const runId = randomUUID();
  const schemas = (await import("./conversational-agent-tools.js")).CONVERSATIONAL_AGENT_TOOLS;
  const recent = (context.recentConversation || []).filter((message) => ["user", "assistant"].includes(message?.role) && typeof message.text === "string").slice(-12);
  const messages = [
    ...recent.map((message) => ({ role: message.role, content: message.text.slice(0, 1000) })),
    { role: "user", content: `CURRENT PROJECT CONTEXT (authoritative for this request):\n${JSON.stringify({ ...context, recentConversation: undefined })}\n\nCURRENT EDITING REQUEST:\n${prompt.trim()}` }
  ];
  const diagnostics = { requestCount: 0, toolExecutions: [], stopReason: null };
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
  const toolResults = [];
  let actualCostMicros = 0;
  let finalText = "";
  for (let index = 0; index < PROJECT_AGENT_LIMITS.maxRequests; index += 1) {
    const body = {
      model: config.model,
      max_tokens: PROJECT_AGENT_LIMITS.maxTokensPerResponse,
      system: "You are Cliponaut's project-scoped conversational editor. Interpret colloquial instructions using the authoritative current project, recent conversation, selected textLayerId, textLayers, typographyFontCatalog, and typographyLayoutInspection. Use apply_project_edits for every change. Supported edits include trim_start, move_before, move_after, undo_last_move, add_text_layer, update_text_layer, update_text_run, update_text_span, and undo_last_edit. Create a timed title with a stable server-generated layerId and runIds. Choose professional pairings only from typographyFontCatalog; use placement presets or normalized x/y, zIndex, alignment, lineHeight, tracking, and the reusable animation.entrance / animation.reveal fields when useful. A character reveal uses reveal.by=character and its interval; a word reveal uses reveal.by=word. Design title copy for the safe frame: preserve requested line breaks exactly; when no breaks are requested, choose an intentional word-level hierarchy and sensible word boundaries rather than arbitrary character wrapping. The shared renderer validates bundled-font advances and fits valid layers without changing persisted text or run identities. After typography tool calls, read layoutInspection: it reports deterministic safe-frame bounds, line count, reveal stages, fitted scale, and title overlaps for the candidate. A safe result needs no extra provider call. If findings conflict with the creator's request (for example an unwanted overlap or a cramped hierarchy), make at most one targeted typography correction through apply_project_edits, then use its recheck; preserve wording, timing, unrelated layers, footage, and explicit line breaks. If an edit is rejected as unrenderable, do not claim success or retry with unbounded alternatives. Update a selected or contextually referenced existing layer with update_text_layer; when replacing its complete runs, echo every stable runId supplied in context. For a complete established segment, use update_text_run. To revise or style only part of an existing run, use update_text_span with that run's stable runId and the authoritative zero-based, end-exclusive grapheme offsets supplied by textSpanIndexing; it safely splits the target and preserves unrelated spans. Rich runs must concatenate exactly to the resulting title text. Use exact requested timing, bounded styles, and don't modify footage while styling text. Use undo_last_edit for contextual undo and preserve all unrelated title, clip, and trim state. Resolve ordinals against current timeline position and filenames against stable source IDs. Ask if genuinely ambiguous. Never claim a change unless the tool result confirms it; reject unsupported requests.",
      tools: schemas,
      messages
    };
    if (Buffer.byteLength(JSON.stringify(body), "utf8") > PROJECT_AGENT_LIMITS.maxRequestBytes) throw projectAgentFailure("Claude preflight blocked: current project conversation exceeds the request-size cost limit", { category: "preflight", stage: "preflight", reservationState: "not_attempted", runId });
    const requestBody = JSON.stringify(body);
    const requestBytes = Buffer.byteLength(requestBody, "utf8");
    let reservation;
    try {
      const reserveMicros = maximumClaudeRequestCostMicros({
        requestBytes,
        maxRequestBytes: PROJECT_AGENT_LIMITS.maxRequestBytes,
        maxOutputTokens: PROJECT_AGENT_LIMITS.maxTokensPerResponse,
        inputUsdPerMillion: config.inputRate,
        cacheReadUsdPerMillion: config.cacheReadRate,
        cacheCreationUsdPerMillion: config.cacheCreationRate,
        outputUsdPerMillion: config.outputRate
      });
      if (reserveMicros > FOUNDER_CLAUDE_CEILING_MICROS) throw projectAgentFailure("The conservative maximum for one Claude request exceeds the founder account ceiling.", { category: "spending", stage: "reservation", reservationState: "not_attempted", runId });
      reservation = await spendingLedger.reserve({ ownerSubscriberId, serverProjectId, runId, model: config.model, reserveMicros });
    } catch (error) {
      if (error instanceof ClaudeProjectAgentError) throw error;
      if (error?.name === "ClaudeSessionBudgetError" || error instanceof ClaudeSpendingLedgerError || error?.name === "ClaudeSpendingLedgerError") {
        throw projectAgentFailure("Claude session budget could not be verified; no provider request was started.", { category: "spending", stage: "reservation", reservationState: "not_attempted", runId });
      }
      throw projectAgentFailure("Claude session budget could not be verified; no provider request was started.", { category: "internal", stage: "reservation", reservationState: "not_attempted", runId });
    }
    diagnostics.requestCount += 1;
    let response;
    try {
      response = await fetchImpl(API_URL, { method: "POST", headers: { "content-type": "application/json", "x-api-key": config.apiKey, "anthropic-version": API_VERSION }, body: requestBody, signal: AbortSignal.timeout(120_000) });
    } catch {
      const reservationState = await holdProjectReservation({ spendingLedger, ownerSubscriberId, reservationId: reservation.reservationId, failureCode: "provider_failure" });
      throw projectAgentFailure("Claude provider request failed; its reserved allowance remains held and the edit was not returned.", { category: "provider_transport", stage: "provider_request", reservationState, runId });
    }
    if (!response?.ok) {
      const reservationState = await holdProjectReservation({ spendingLedger, ownerSubscriberId, reservationId: reservation.reservationId, failureCode: "provider_failure" });
      throw projectAgentFailure("Claude provider returned an unsuccessful response; its reserved allowance remains held.", { category: "provider_http", stage: "provider_response", reservationState, providerHttpStatus: Number(response?.status), runId });
    }
    let result;
    try { result = await response.json(); } catch {
      const reservationState = await holdProjectReservation({ spendingLedger, ownerSubscriberId, reservationId: reservation.reservationId, failureCode: "invalid_response" });
      throw projectAgentFailure("Claude provider response could not be verified; its reserved allowance remains held.", { category: "provider_response", stage: "response_parse", reservationState, runId });
    }
    let projectUsage;
    let requestCostMicros;
    try {
      projectUsage = strictProjectUsage(result);
      requestCostMicros = claudeUsageCostMicros(projectUsage, [config.inputRate, config.outputRate, config.cacheReadRate, config.cacheCreationRate]);
    } catch {
      const reservationState = await holdProjectReservation({ spendingLedger, ownerSubscriberId, reservationId: reservation.reservationId, failureCode: "invalid_usage" });
      throw projectAgentFailure("Claude provider usage could not be verified; its reserved allowance remains held.", { category: "provider_usage", stage: "usage_validation", reservationState, runId });
    }
    let settled;
    try { settled = await spendingLedger.settle({ ownerSubscriberId, reservationId: reservation.reservationId, actualMicros: requestCostMicros, usage: projectUsage }); }
    catch {
      const reservationState = await holdProjectReservation({ spendingLedger, ownerSubscriberId, reservationId: reservation.reservationId, failureCode: "settlement_failure" });
      throw projectAgentFailure("Claude provider usage could not be durably accounted for; the reserved allowance remains held.", { category: "settlement", stage: "settlement", reservationState, runId });
    }
    actualCostMicros += requestCostMicros;
    if (!settled.withinCeiling) throw projectAgentFailure("Claude session budget blocked: provider usage exceeded the reserved session allowance; no edit was applied.", { category: "spending", stage: "settlement", reservationState: "settled", runId });
    for (const [key, value] of Object.entries(projectUsage)) usage[key] += value;
    if (!Array.isArray(result?.content)) throw projectAgentFailure("Anthropic Messages API response has no content blocks", { category: "provider_response", stage: "response_parse", reservationState: "settled", runId });
    diagnostics.stopReason = typeof result.stop_reason === "string" ? result.stop_reason : "unknown";
    messages.push({ role: "assistant", content: result.content });
    const calls = result.content.filter((block) => block?.type === "tool_use");
    if (!calls.length) {
      finalText = collectText(result.content);
      return { text: finalText, toolResults, runId, model: config.model, usage, estimatedUsageCostUsd: actualCostMicros / 1_000_000, conservativeMaximumCostUsd: config.estimatedMaximumUsd, configuredCostCeilingUsd: config.maxUsd, diagnostics };
    }
    if (diagnostics.stopReason !== "tool_use") throw projectAgentFailure("Anthropic response included project edit tools without stop_reason=tool_use", { category: "provider_response", stage: "response_parse", reservationState: "settled", runId });
    const results = [];
    for (const call of calls) {
      const started = Date.now();
      const callCount = call?.name === "apply_project_edits" && Array.isArray(call.input?.operations) ? call.input.operations.length : 0;
      let output;
      let isError = false;
      try {
        validateProjectToolCall(call, schemas);
        const usedOperationCount = diagnostics.toolExecutions.reduce((sum, entry) => sum + entry.callCount, 0);
        if (usedOperationCount + callCount > PROJECT_AGENT_LIMITS.maxToolCalls) throw new Error("Maximum five project edit operations reached for this request");
        output = await tools[call.name](call.input);
        toolResults.push(output);
      } catch (error) {
        isError = true;
        output = String(error?.message || "Project edit was rejected").replace(/[\r\n\t]+/g, " ").slice(0, 300);
      }
      diagnostics.toolExecutions.push({ name: String(call.name || "unknown").slice(0, 40), status: isError ? "rejected" : "completed", callCount, durationMs: Math.max(0, Date.now() - started) });
      results.push({ type: "tool_result", tool_use_id: call.id, content: JSON.stringify(output), ...(isError ? { is_error: true } : {}) });
    }
    messages.push({ role: "user", content: results });
  }
  return { text: finalText, toolResults, runId, model: config.model, usage, estimatedUsageCostUsd: actualCostMicros / 1_000_000, conservativeMaximumCostUsd: config.estimatedMaximumUsd, configuredCostCeilingUsd: config.maxUsd, diagnostics: { ...diagnostics, stopReason: "request_limit" } };
}

function strictProjectUsage(response) {
  const raw = response?.usage;
  const usage = {
    inputTokens: raw?.input_tokens,
    outputTokens: raw?.output_tokens,
    cacheReadInputTokens: raw?.cache_read_input_tokens ?? 0,
    cacheCreationInputTokens: raw?.cache_creation_input_tokens ?? 0
  };
  for (const value of Object.values(usage)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("Claude session budget cannot be settled because provider token usage is missing or invalid; reservation remains held.");
  }
  return usage;
}

function toolError(message) {
  const safe = typeof message === "string" ? message.replace(/[\r\n\t]+/g, " ").slice(0, 300) : "Tool rejected the request";
  return safe || "Tool rejected the request";
}

function validateToolInput(name, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Tool input must be an object");
  const keys = Object.keys(input);
  if (name === "inspect_edit" && keys.length === 0) return;
  if (name === "revise_edit") {
    if (input.target !== "captions" || !input.set || typeof input.set !== "object" || Array.isArray(input.set)) {
      throw new Error("Only source-bound caption-style revisions are supported; sequence and narration edits are rejected");
    }
    const setKeys = Object.keys(input.set);
    if (!setKeys.length || setKeys.length > CLAUDE_AGENT_LIMITS.maxChangesPerRevision) {
      throw new Error(`A revision pass must contain one to ${CLAUDE_AGENT_LIMITS.maxChangesPerRevision} targeted changes`);
    }
    return;
  }
  if (name === "render_preview" && keys.length === 1 && typeof input.revisionId === "string" && input.revisionId.length) return;
  throw new Error("Tool input does not match the supported operation schema");
}

function usageValues(response) {
  const usage = response?.usage || {};
  return {
    inputTokens: Number(usage.input_tokens || 0),
    outputTokens: Number(usage.output_tokens || 0),
    cacheReadInputTokens: Number(usage.cache_read_input_tokens || 0),
    cacheCreationInputTokens: Number(usage.cache_creation_input_tokens || 0)
  };
}

function collectText(content) {
  return (content || []).filter((block) => block?.type === "text").map((block) => block.text).join("\n").trim();
}

/** Run a bounded Claude session using only the already-created Cliponaut tools. */
export async function runClaudeEditingAgent({ prompt, tools, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  // All local approval checks happen before fetch can be reached.
  const config = readConfiguration(env);
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("Claude agent requires a non-empty editing request");
  for (const name of ["inspect_edit", "revise_edit", "render_preview"]) {
    if (typeof tools?.[name] !== "function") throw new Error(`Existing editing tool ${name} is required`);
  }
  if (Object.keys(tools).some((name) => !["inspect_edit", "revise_edit", "render_preview"].includes(name))) {
    throw new Error("Claude tool access must contain only the three supported Cliponaut operations");
  }
  if (typeof fetchImpl !== "function") throw new Error("Fetch is unavailable for the Anthropic Messages API");

  const messages = [{ role: "user", content: prompt.trim() }];
  const diagnostics = { requestCount: 0, toolExecutions: [], revisionPasses: 0, renderCalls: 0, stopReason: null };
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
  let finalText = "";

  for (let requestIndex = 0; requestIndex < CLAUDE_AGENT_LIMITS.maxRequests; requestIndex += 1) {
    const body = {
      model: config.model,
      max_tokens: CLAUDE_AGENT_LIMITS.maxTokensPerResponse,
      system: "You are Cliponaut's editing assistant. Inspect the existing edit first. Use only inspect_edit, revise_edit, and render_preview. Make no more than two revision passes and no more than three existing caption-style fields per pass. Do not change footage, sequence, title, transcript, narration, or source bindings. Keep edits minimal and explain any rejected proposal.",
      tools: CLAUDE_EDITING_TOOL_SCHEMAS,
      messages
    };
    const requestByteLength = Buffer.byteLength(JSON.stringify(body), "utf8");
    if (requestByteLength > CLAUDE_AGENT_LIMITS.maxRequestBytes) {
      throw new Error(`Claude preflight blocked: bounded request is ${requestByteLength} bytes, above the ${CLAUDE_AGENT_LIMITS.maxRequestBytes}-byte cost limit`);
    }
    diagnostics.requestCount += 1;
    let response;
    try {
      response = await fetchImpl(API_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": config.apiKey, "anthropic-version": API_VERSION },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000)
      });
    } catch {
      throw new Error("Anthropic Messages API request failed before a response was received");
    }
    if (!response?.ok) throw new Error(`Anthropic Messages API returned HTTP ${Number(response?.status) || "unknown"}`);
    let result;
    try { result = await response.json(); } catch { throw new Error("Anthropic Messages API returned invalid JSON"); }
    if (!Array.isArray(result?.content)) throw new Error("Anthropic Messages API response has no content blocks");
    for (const [key, value] of Object.entries(usageValues(result))) usage[key] += value;
    diagnostics.stopReason = typeof result.stop_reason === "string" ? result.stop_reason : "unknown";
    messages.push({ role: "assistant", content: result.content });

    const calls = result.content.filter((block) => block?.type === "tool_use");
    if (calls.length === 0) {
      finalText = collectText(result.content);
      return {
        text: finalText,
        model: config.model,
        usage,
        estimatedUsageCostUsd: usage.inputTokens * config.inputRate / 1_000_000 + usage.outputTokens * config.outputRate / 1_000_000,
        conservativeMaximumCostUsd: config.estimatedMaximumUsd,
        configuredCostCeilingUsd: config.maxUsd,
        diagnostics
      };
    }
    if (diagnostics.stopReason !== "tool_use") throw new Error("Anthropic response included tool calls without stop_reason=tool_use");

    const toolResults = [];
    for (const call of calls) {
      const started = Date.now();
      let resultContent;
      let isError = false;
      try {
        if (!Object.hasOwn(tools, call.name)) throw new Error("Claude requested an unsupported tool");
        validateToolInput(call.name, call.input);
        if (call.name === "revise_edit") {
          diagnostics.revisionPasses += 1;
          if (diagnostics.revisionPasses > CLAUDE_AGENT_LIMITS.maxRevisionPasses) {
            throw new Error(`Maximum ${CLAUDE_AGENT_LIMITS.maxRevisionPasses} revision passes reached`);
          }
        }
        if (call.name === "render_preview") {
          diagnostics.renderCalls += 1;
          if (diagnostics.renderCalls > CLAUDE_AGENT_LIMITS.maxRenderCalls) throw new Error("Only one preview render is allowed per Claude session");
        }
        const toolResult = await tools[call.name](call.input);
        resultContent = JSON.stringify(toolResult);
      } catch (error) {
        isError = true;
        resultContent = toolError(error?.message);
      }
      diagnostics.toolExecutions.push({ name: String(call.name || "unknown").slice(0, 40), status: isError ? "rejected" : "completed", durationMs: Math.max(0, Date.now() - started) });
      toolResults.push({ type: "tool_result", tool_use_id: call.id, content: resultContent, ...(isError ? { is_error: true } : {}) });
    }
    messages.push({ role: "user", content: toolResults });
  }
  return {
    text: finalText,
    model: config.model,
    usage,
    estimatedUsageCostUsd: usage.inputTokens * config.inputRate / 1_000_000 + usage.outputTokens * config.outputRate / 1_000_000,
    conservativeMaximumCostUsd: config.estimatedMaximumUsd,
    configuredCostCeilingUsd: config.maxUsd,
    diagnostics: { ...diagnostics, stopReason: "request_limit" }
  };
}

export function getClaudeEditingAgentPreflight(env = process.env) {
  const config = readConfiguration(env);
  return {
    model: config.model,
    maxRequests: CLAUDE_AGENT_LIMITS.maxRequests,
    maxTokensPerResponse: CLAUDE_AGENT_LIMITS.maxTokensPerResponse,
    maxRequestBytes: CLAUDE_AGENT_LIMITS.maxRequestBytes,
    conservativeMaximumCostUsd: config.estimatedMaximumUsd,
    configuredCostCeilingUsd: config.maxUsd,
    usagePricingUsdPerMillion: { input: config.inputRate, output: config.outputRate }
  };
}
