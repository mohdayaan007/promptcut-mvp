import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createConversationalEditHandler } from "../src/app/api/conversational-editor/edit/route.js";
import { runClaudeProjectEditingAgent } from "../src/lib/editor-core/claude-editing-agent.js";
import { createConversationalProjectTools } from "../src/lib/editor-core/conversational-agent-tools.js";

const secret = "simulated-server-only-secret";
const env = { NODE_ENV: "test", CUSTOMER_CHECKOUT_ORIGIN: "http://localhost", ANTHROPIC_API_KEY: secret, CLAUDE_MODEL: "claude-sonnet-5-5", CLAUDE_INPUT_USD_PER_MILLION: "2", CLAUDE_OUTPUT_USD_PER_MILLION: "10", CLAUDE_CACHE_READ_USD_PER_MILLION: "2", CLAUDE_CACHE_CREATION_USD_PER_MILLION: "4", CLIPONAUT_CLAUDE_MAX_USD: "1", CLIPONAUT_CLAUDE_SPEND_APPROVED: "true", CLIPONAUT_CLAUDE_FOUNDER_TEST_ENABLED: "true", CLIPONAUT_CLAUDE_FOUNDER_SUBSCRIBER_ID: "11111111-1111-4111-8111-111111111111", CLIPONAUT_PUBLIC_CLAUDE_ENABLED: "true" };
const TEST_SUBSCRIBER_ID = env.CLIPONAUT_CLAUDE_FOUNDER_SUBSCRIBER_ID;
const SERVER_PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let nextProjectId = 1;
const commands = [
  { prompt: "rmv frst 5 secs frm vid 1", operations: [{ type: "trim_start", sourceId: "source-1", seconds: 5 }] },
  { prompt: "put the 3rd video before the second one", operations: [{ type: "move_before", sourceId: "source-3", beforeSourceId: "source-2" }] },
  { prompt: "nah undo that last move, but keep my trim", operations: [{ type: "undo_last_move" }] },
  { prompt: "move the lotion texture clip after the product hero shot", operations: [{ type: "move_after", sourceId: "source-4", afterSourceId: "source-5" }] }
];

function makeProject(id = `project-five-videos-${nextProjectId++}`) {
  const names = ["Video 1.mp4", "Video 2.mp4", "Video 3.mp4", "Lotion Texture Clip.mp4", "Product Hero Shot.mp4"];
  const sources = names.map((name, index) => ({ sourceId: `source-${index + 1}`, clipId: `clip-${index + 1}`, ordinal: index + 1, name, duration: 8, width: 320, height: 240, hasAudio: true, size: 1024 }));
  const timeline = sources.map((source) => ({ clipId: source.clipId, sourceId: source.sourceId, start: 0, end: source.duration }));
  return { id, serverIdentity: { projectId: SERVER_PROJECT_ID, token: "signed-project-token" }, revision: 1, sources, timeline, plan: { version: "2", operations: [{ type: "sequence", clips: timeline.map(({ sourceId, start, end }) => ({ sourceId, start, end })) }] }, messages: [{ id: "welcome", role: "assistant", text: "Ready." }] };
}

function providerResponse(content, stop_reason, usage = {}) {
  return { ok: true, async json() { return { content, stop_reason, usage: { input_tokens: 120, output_tokens: 25, ...usage } }; } };
}

function createMemorySpendingLedger() {
  const accounts = new Map();
  const reservations = new Map();
  return {
    accounts,
    reservations,
    async reserve({ ownerSubscriberId, serverProjectId, runId, model, reserveMicros }) {
      const pending = [...reservations.values()].filter((entry) => entry.owner === ownerSubscriberId && ["reserved", "held"].includes(entry.state)).reduce((sum, entry) => sum + entry.reservedMicros, 0);
      const account = accounts.get(ownerSubscriberId) || { spentMicros: 0, usage: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } };
      if (account.spentMicros + pending + reserveMicros > 1_000_000) throw Object.assign(new Error("ceiling"), { name: "ClaudeSpendingLedgerError" });
      accounts.set(ownerSubscriberId, account);
      const reservationId = randomUUID();
      reservations.set(reservationId, { reservationId, owner: ownerSubscriberId, serverProjectId, runId, model, reservedMicros: reserveMicros, state: "reserved", successfulEditOperations: [] });
      return { reservationId };
    },
    async settle({ ownerSubscriberId, reservationId, actualMicros, usage }) {
      const reservation = reservations.get(reservationId);
      assert.equal(reservation?.owner, ownerSubscriberId);
      assert.equal(reservation?.state, "reserved");
      reservation.state = "settled";
      reservation.actualMicros = actualMicros;
      Object.assign(reservation, usage);
      const account = accounts.get(ownerSubscriberId);
      account.spentMicros += actualMicros;
      for (const key of Object.keys(account.usage)) account.usage[key] += usage[key];
      const pending = [...reservations.values()].filter((entry) => entry.owner === ownerSubscriberId && ["reserved", "held"].includes(entry.state)).reduce((sum, entry) => sum + entry.reservedMicros, 0);
      return { withinCeiling: account.spentMicros + pending <= 1_000_000 };
    },
    async hold({ ownerSubscriberId, reservationId, failureCode }) {
      const reservation = reservations.get(reservationId);
      if (reservation?.owner === ownerSubscriberId && reservation.state === "reserved") Object.assign(reservation, { state: "held", failureCode });
    },
    async recordRunResult({ ownerSubscriberId, runId, serverProjectId, operations }) {
      const matches = [...reservations.values()].filter((entry) => entry.owner === ownerSubscriberId && entry.runId === runId && entry.serverProjectId === serverProjectId);
      if (!matches.length) throw new Error("private run audit missing");
      matches.forEach((entry) => { entry.successfulEditOperations = [...operations]; });
    }
  };
}

function simulatedFetch() {
  const captured = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    captured.push({ url, headers: options.headers, body });
    const current = body.messages.findLast((message) => typeof message.content === "string" && message.content.includes("CURRENT EDITING REQUEST:"));
    if (!current) return providerResponse([{ type: "text", text: "Applied." }], "end_turn");
    const command = commands.find(({ prompt }) => current.content.endsWith(prompt));
    if (!command) return providerResponse([{ type: "text", text: "I cannot safely resolve that request." }], "end_turn");
    const toolUse = { type: "tool_use", id: `call-${captured.length}`, name: "apply_project_edits", input: { operations: command.operations } };
    if (body.messages.some((message) => Array.isArray(message.content) && message.content.some((item) => item.type === "tool_result"))) {
      return providerResponse([{ type: "text", text: "The requested edit was applied." }], "end_turn");
    }
    return providerResponse([toolUse], "tool_use");
  };
  return { fetchImpl, captured };
}

function makeHandler(fetchImpl, captured, spendingLedger = createMemorySpendingLedger()) {
  return createConversationalEditHandler({
    env,
    sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }),
    projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: SERVER_PROJECT_ID } : null,
    spendingLedger,
    agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env, fetchImpl, spendingLedger })
  });
}

async function submit(handler, project, prompt) {
  return handler(new Request("http://localhost/api/conversational-editor/edit", {
    method: "POST", headers: { "Content-Type": "application/json", origin: "http://localhost" }, body: JSON.stringify({ project, prompt })
  }));
}

test("simulated Claude edits the current five-source project across trim, reorder, undo and filename follow-up", async () => {
  const { fetchImpl, captured } = simulatedFetch();
  const ledger = createMemorySpendingLedger();
  const handler = makeHandler(fetchImpl, captured, ledger);
  let project = makeProject();
  for (const { prompt } of commands) {
    const response = await submit(handler, project, prompt);
    assert.equal(response.status, 200, await response.clone().text());
    const edit = await response.json();
    assert.equal(edit.mode, "claude_agent");
    assert.equal(edit.edited, true);
    assert.equal("usage" in edit, false, "provider token usage stays server-side");
    assert.equal("model" in edit, false, "provider metadata stays server-side");
    assert.match(edit.confirmation, /(?:Removed|Moved|Undid)/);
    assert.equal(JSON.stringify(edit).includes(secret), false, "server key must not be returned to the browser");
    project = { ...edit.project, revision: project.revision + 1, messages: [...project.messages, { id: `u-${project.revision}`, role: "user", text: prompt }, { id: `a-${project.revision}`, role: "assistant", text: edit.confirmation }] };
  }
  assert.deepEqual(project.timeline.map((clip) => clip.sourceId), ["source-1", "source-2", "source-3", "source-5", "source-4"]);
  assert.equal(project.timeline[0].start, 5, "undo and the later move must preserve the earlier trim");
  assert.equal(project.editHistory.length, 1, "undo removes only the move it reversed");
  assert.equal(project.editHistory[0].beforeOrder[0], "source-1");
  assert.ok(captured.length >= 8, "each operation request and provider completion were simulated");
  const spending = ledger.accounts.get(TEST_SUBSCRIBER_ID);
  assert.equal([...ledger.reservations.values()].length, captured.length);
  assert.equal(spending.usage.inputTokens, captured.length * 120);
  assert.equal(spending.usage.outputTokens, captured.length * 25);
  assert.equal(spending.spentMicros, captured.length * 490);
  assert.equal([...ledger.reservations.values()].filter((entry) => entry.state === "reserved" || entry.state === "held").length, 0);
  assert.ok([...ledger.reservations.values()].some((entry) => entry.successfulEditOperations.includes("trim_start")));
  const firstContext = captured[0].body.messages.at(-1).content;
  assert.match(firstContext, /Lotion Texture Clip\.mp4/);
  assert.match(firstContext, /Product Hero Shot\.mp4/);
  assert.match(firstContext, /source-1/);
  assert.match(firstContext, /currentTimeline/);
  assert.equal(captured[0].headers["x-api-key"], secret, "credential is sent only from server-side agent code");
  const contextualRequest = captured.find(({ body }) => body.messages.some((message) => typeof message.content === "string" && message.content.includes("CURRENT EDITING REQUEST:") && message.content.endsWith(commands[2].prompt)));
  assert.ok(contextualRequest);
  assert.ok(contextualRequest.body.messages.some((message) => message.role === "user" && message.content === commands[1].prompt), "previous user turn is part of contextual history");
  assert.equal(captured.every(({ body }) => body.tools[0].name === "apply_project_edits"), true);
  assert.equal(captured.every(({ body }) => body.max_tokens === 1200), true);
});

test("one simulated tool call applies multiple operations against the current state", async () => {
  const { captured } = simulatedFetch();
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    captured.push({ url, headers: options.headers, body });
    if (body.messages.some((message) => Array.isArray(message.content) && message.content.some((item) => item.type === "tool_result"))) return providerResponse([{ type: "text", text: "Done." }], "end_turn");
    return providerResponse([{ type: "tool_use", id: "multi", name: "apply_project_edits", input: { operations: [commands[0].operations[0], commands[1].operations[0]] } }], "tool_use");
  };
  const response = await submit(makeHandler(fetchImpl, captured), makeProject(), "Trim Video 1 and move Video 3 before Video 2.");
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.project.timeline[0].start, 5);
  assert.deepEqual(result.project.timeline.map((clip) => clip.sourceId), ["source-1", "source-3", "source-2", "source-4", "source-5"]);
});

test("the project agent enforces its aggregate operation bound across tool turns", async () => {
  const captured = [];
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    captured.push(body);
    const toolResultCount = body.messages.filter((message) => Array.isArray(message.content)
      && message.content.some((item) => item.type === "tool_result")).length;
    if (!toolResultCount) {
      return providerResponse([{ type: "tool_use", id: "bounded-operations-initial", name: "apply_project_edits", input: { operations: [
        { type: "trim_start", sourceId: "source-1", seconds: 1 },
        { type: "trim_start", sourceId: "source-2", seconds: 1 },
        { type: "trim_start", sourceId: "source-3", seconds: 1 },
        { type: "trim_start", sourceId: "source-4", seconds: 1 }
      ] } }], "tool_use");
    }
    if (toolResultCount === 1) {
      return providerResponse([{ type: "tool_use", id: "bounded-operations-overflow", name: "apply_project_edits", input: { operations: [
        { type: "trim_start", sourceId: "source-5", seconds: 1 },
        { type: "trim_start", sourceId: "source-5", seconds: 1 }
      ] } }], "tool_use");
    }
    return providerResponse([{ type: "text", text: "Simulated agent stopped after the bounded operation rejection." }], "end_turn");
  };
  const handler = makeHandler(fetchImpl, captured);
  const response = await submit(handler, makeProject("project-operation-bound"), "Trim the first four clips, then make another adjustment.");
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json();
  assert.equal(result.edited, true);
  assert.deepEqual(result.project.timeline.slice(0, 4).map((clip) => clip.start), [1, 1, 1, 1]);
  assert.equal(result.project.timeline[4].start, 0, "the sixth requested operation is rejected before it can mutate the candidate");
  const rejection = captured.at(-1).messages.findLast((message) => Array.isArray(message.content))?.content.find((item) => item.type === "tool_result");
  assert.match(rejection?.content || "", /Maximum five project edit operations reached/);
});

test("unsupported simulated tool calls do not produce a successful edit response", async () => {
  const fetchImpl = async () => providerResponse([{ type: "tool_use", id: "bad", name: "delete_source_files", input: {} }], "tool_use");
  const ledger = createMemorySpendingLedger();
  const response = await submit(makeHandler(fetchImpl, [], ledger), makeProject(), "Delete the original file.");
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.edited, false);
  assert.match(result.confirmation, /project is unchanged/);
  assert.ok([...ledger.reservations.values()].every((entry) => entry.state === "settled"), "invalid tool output is accounted for but never reported as an edit");
});

test("a rejected edit cannot be reported as successful even if the simulated model claims it completed", async () => {
  let callCount = 0;
  const fetchImpl = async () => {
    callCount += 1;
    return callCount === 1
      ? providerResponse([{ type: "tool_use", id: "bad-ref", name: "apply_project_edits", input: { operations: [{ type: "move_before", sourceId: "source-3", beforeSourceId: "missing-source" }] } }], "tool_use")
      : providerResponse([{ type: "text", text: "Done, I moved it." }], "end_turn");
  };
  const response = await submit(makeHandler(fetchImpl, []), makeProject(), "Move Video 3 before Video 2.");
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.edited, false);
  assert.equal(result.project.timeline[0].start, 0);
  assert.doesNotMatch(result.confirmation, /Done, I moved it/);
  assert.match(result.confirmation, /project is unchanged/);
});

test("a failed multi-operation tool call rolls back earlier operations atomically", async () => {
  const tools = createConversationalProjectTools(makeProject());
  await assert.rejects(tools.apply_project_edits({ operations: [
    commands[0].operations[0],
    { type: "move_before", sourceId: "source-2", beforeSourceId: "missing-source" }
  ] }), /not currently on the timeline/);
  const result = await tools.apply_project_edits({ operations: [commands[0].operations[0]] });
  assert.equal(result.project.timeline[0].start, 5, "the rejected call's trim was rolled back before this retry");
});

test("Claude project preflight blocks paid provider activity without explicit approval or a sufficient ceiling", async () => {
  const { fetchImpl, captured } = simulatedFetch();
  const project = makeProject();
  const tools = (await import("../src/lib/editor-core/conversational-agent-tools.js")).createConversationalProjectTools(project);
  const context = (await import("../src/lib/editor-core/conversational-agent-tools.js")).conversationalAgentContext(project);
  const agentOptions = { ownerSubscriberId: TEST_SUBSCRIBER_ID, serverProjectId: SERVER_PROJECT_ID, spendingLedger: createMemorySpendingLedger() };
  await assert.rejects(runClaudeProjectEditingAgent({ ...agentOptions, prompt: "trim", context, tools, env: { ...env, CLIPONAUT_CLAUDE_SPEND_APPROVED: "false" }, fetchImpl }), /founder-only testing is disabled/);
  await assert.rejects(runClaudeProjectEditingAgent({ ...agentOptions, prompt: "trim", context, tools, env: { ...env, CLIPONAUT_CLAUDE_MAX_USD: "0.001" }, fetchImpl }), /ceiling must be exactly \$1/);
  await assert.rejects(runClaudeProjectEditingAgent({ ...agentOptions, prompt: "trim", context, tools, env: { ...env, CLAUDE_CACHE_CREATION_USD_PER_MILLION: undefined }, fetchImpl }), /explicitly configure/);
  assert.equal(captured.length, 0, "no simulated provider transport was reached before preflight passed");
});

test("session budget exhaustion rejects through the route without deterministic fallback or success", async () => {
  const { captured } = simulatedFetch();
  const budget = createMemorySpendingLedger();
  const logs = [];
  budget.accounts.set(TEST_SUBSCRIBER_ID, { spentMicros: 999_999, usage: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } });
  const handler = createConversationalEditHandler({ env, spendingLedger: budget, logger: { error: (entry) => logs.push(entry) }, sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }), projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: SERVER_PROJECT_ID } : null, agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env, spendingLedger: budget, fetchImpl: async (...args) => { captured.push(args); return simulatedFetch().fetchImpl(...args); } }) });
  const project = makeProject();
  const response = await submit(handler, project, commands[0].prompt);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.match(body.error, /could not complete/);
  assert.deepEqual(body.diagnostic, { category: "spending", stage: "reservation", reservationState: "not_attempted" });
  assert.match(logs[0], /"category":"spending"/);
  assert.equal(captured.length, 0, "budget rejection occurs before the provider transport");
});

test("provider transport failures hold the reservation and never return a model success claim", async () => {
  const budget = createMemorySpendingLedger();
  const logs = [];
  const handler = createConversationalEditHandler({
    env,
    spendingLedger: budget,
    logger: { error: (entry) => logs.push(entry) },
    sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }),
    projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: SERVER_PROJECT_ID } : null,
    agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env, spendingLedger: budget, fetchImpl: async () => { throw new Error("simulated network failure"); } })
  });
  const response = await submit(handler, makeProject(), "Move Video 3 before Video 2.");
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal("project" in body, false);
  assert.doesNotMatch(body.error, /Moved Video/);
  assert.deepEqual(body.diagnostic, { category: "provider_transport", stage: "provider_request", reservationState: "held" });
  assert.match(logs[0], /"reservationState":"held"/);
  assert.equal(budget.reservations.size, 1);
  assert.equal([...budget.reservations.values()][0].state, "held");
});

test("simulated provider HTTP failures preserve held reservations and expose only safe status diagnostics", async () => {
  for (const status of [400, 429, 500]) {
    const budget = createMemorySpendingLedger();
    const logs = [];
    const handler = createConversationalEditHandler({
      env,
      spendingLedger: budget,
      logger: { error: (entry) => logs.push(entry) },
      sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }),
      projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: SERVER_PROJECT_ID } : null,
      agentRunner: (request) => runClaudeProjectEditingAgent({
        ...request,
        env,
        spendingLedger: budget,
        fetchImpl: async () => ({ ok: false, status, async json() { return { private_provider_detail: "must not be logged" }; } })
      })
    });
    const response = await submit(handler, makeProject(), "Move Video 3 before Video 2.");
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.deepEqual(body.diagnostic, { category: "provider_http", stage: "provider_response", reservationState: "held", providerHttpStatus: status });
    assert.equal(JSON.stringify({ body, logs }).includes("private_provider_detail"), false);
    assert.equal([...budget.reservations.values()][0].state, "held");
  }
});

test("simulated malformed provider usage is categorized without returning an edit", async () => {
  const budget = createMemorySpendingLedger();
  const logs = [];
  const handler = createConversationalEditHandler({
    env,
    spendingLedger: budget,
    logger: { error: (entry) => logs.push(entry) },
    sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }),
    projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: SERVER_PROJECT_ID } : null,
    agentRunner: (request) => runClaudeProjectEditingAgent({
      ...request,
      env,
      spendingLedger: budget,
      fetchImpl: async () => ({ ok: true, async json() { return { content: [{ type: "text", text: "private provider text" }], stop_reason: "end_turn", usage: { input_tokens: "not-a-number", output_tokens: 1 } }; } })
    })
  });
  const response = await submit(handler, makeProject(), "Move Video 3 before Video 2.");
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.deepEqual(body.diagnostic, { category: "provider_usage", stage: "usage_validation", reservationState: "held" });
  assert.equal(JSON.stringify({ body, logs }).includes("private provider text"), false);
  assert.equal([...budget.reservations.values()][0].state, "held");
});

test("four consecutive browser instructions remain under one cumulative ceiling with worst-case simulated usage", async () => {
  const cappedEnv = env;
  const project = makeProject();
  const captured = [];
  const budget = createMemorySpendingLedger();
  budget.accounts.set(TEST_SUBSCRIBER_ID, { spentMicros: 800_000, usage: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } });
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    captured.push({ body, url });
    const requestMessage = body.messages.findLast((message) => typeof message.content === "string" && message.content.includes("CURRENT EDITING REQUEST:"));
    const command = commands.find(({ prompt }) => requestMessage?.content.endsWith(prompt));
    const hasResult = body.messages.some((message) => Array.isArray(message.content) && message.content.some((item) => item.type === "tool_result"));
    const content = hasResult
      ? [{ type: "text", text: "The request completed." }]
      : command
        ? [{ type: "tool_use", id: `budget-call-${captured.length}`, name: "apply_project_edits", input: { operations: command.operations } }]
        : [{ type: "text", text: "No supported edit." }];
    return providerResponse(content, hasResult || !command ? "end_turn" : "tool_use", {
      input_tokens: 0,
      cache_creation_input_tokens: Buffer.byteLength(options.body, "utf8"),
      output_tokens: 1_200
    });
  };
  const handler = createConversationalEditHandler({ env: cappedEnv, spendingLedger: budget, sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }), projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: SERVER_PROJECT_ID } : null, agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env: cappedEnv, spendingLedger: budget, fetchImpl }) });
  let currentProject = project;
  let rejected = 0;
  for (const { prompt } of commands) {
    const requestsBeforeInstruction = captured.length;
    const response = await submit(handler, currentProject, prompt);
    if (response.status === 200) {
      const edit = await response.json();
      currentProject = { ...edit.project, revision: currentProject.revision + 1, messages: [...currentProject.messages, { id: `user-${currentProject.revision}`, role: "user", text: prompt }, { id: `assistant-${currentProject.revision}`, role: "assistant", text: edit.confirmation }] };
      continue;
    }
    rejected += 1;
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /could not complete/);
    assert.ok(captured.length <= requestsBeforeInstruction + 1, "budget rejection may follow a tool-use response, but blocks the next paid request before inference");
  }
  const ledger = budget.accounts.get(TEST_SUBSCRIBER_ID);
  const reserved = [...budget.reservations.values()].filter((item) => item.state === "reserved" || item.state === "held").reduce((sum, item) => sum + item.reservedMicros, 0);
  assert.ok(rejected >= 1, "the cumulative ceiling rejects one or more instructions before the sequence can exceed it");
  assert.ok(ledger.spentMicros + reserved <= 1_000_000);
  assert.equal(budget.reservations.size, captured.length);
});

test("simulated Claude selects typography tools through the project route and retains contextual edits", async () => {
  const prompts = [
    "Add 'Nivea Exploration' at 0:05 for 3 seconds using Cormorant Garamond.",
    "Make only 'Exploration' champagne gold and increase its letter spacing; keep Nivea white.",
    "Move that title a little higher and make Exploration slightly smaller.",
    "Undo the last change."
  ];
  const captured = [];
  const project = makeProject();
  const simulatedFetchFor = ({ prompt, context }) => async (_url, options) => {
    const body = JSON.parse(options.body);
    captured.push(body);
    const hasToolResult = body.messages.some((message) => Array.isArray(message.content) && message.content.some((item) => item.type === "tool_result"));
    if (hasToolResult) return providerResponse([{ type: "text", text: "Simulated tool execution completed." }], "end_turn");
    const layer = context.textLayers?.[0];
    let operations;
    if (prompt === prompts[0]) operations = [{ type: "add_text_layer", text: "Nivea Exploration", start: 5, end: 8, font: "cormorantGaramond", size: 54, position: "upper-third", runs: [
      { text: "Nivea", font: "cormorantGaramond", size: 54, color: "#FFFFFF", weight: "regular" },
      { text: " Exploration", font: "cormorantGaramond", size: 54, color: "#FFFFFF", weight: "regular" }
    ] }];
    else if (prompt === prompts[1] && layer) operations = [{ type: "update_text_layer", layerId: layer.layerId, set: { runs: [
      { ...layer.runs[0], color: "#FFFFFF" }, { ...layer.runs[1], color: "#D8BD87", letterSpacing: 1.5 }
    ] } }];
    else if (prompt === prompts[2] && layer) operations = [{ type: "update_text_layer", layerId: layer.layerId, set: { offsetY: -0.035, runs: [
      { ...layer.runs[0] }, { ...layer.runs[1], size: 48 }
    ] } }];
    else if (prompt === prompts[3]) operations = [{ type: "undo_last_edit" }];
    else return providerResponse([{ type: "text", text: "I cannot safely resolve this request." }], "end_turn");
    return providerResponse([{ type: "tool_use", id: `sim-typography-${captured.length}`, name: "apply_project_edits", input: { operations } }], "tool_use");
  };
  const typographyLedger = createMemorySpendingLedger();
  const handler = createConversationalEditHandler({ env: { ...env, CLIPONAUT_PUBLIC_CLAUDE_ENABLED: "true" }, spendingLedger: typographyLedger, sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }), projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: SERVER_PROJECT_ID } : null, agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env: { ...env, CLIPONAUT_PUBLIC_CLAUDE_ENABLED: "true" }, spendingLedger: typographyLedger, fetchImpl: simulatedFetchFor(request) }) });
  let current = project;
  for (const prompt of prompts) {
    const response = await submit(handler, current, prompt);
    assert.equal(response.status, 200, await response.clone().text());
    const edit = await response.json();
    assert.equal(edit.mode, "claude_agent");
    current = { ...edit.project, revision: current.revision + 1, messages: [...current.messages, { id: `u-${current.revision}`, role: "user", text: prompt }, { id: `a-${current.revision}`, role: "assistant", text: edit.confirmation }] };
  }
  const title = current.plan.operations.find((operation) => operation.type === "title");
  assert.equal(title.layerId, current.selectedTextLayerId);
  assert.equal(title.start, 5);
  assert.equal(title.end, 8);
  assert.equal(title.runs[0].color, "#FFFFFF");
  assert.equal(title.runs[1].color, "#D8BD87");
  assert.equal(title.runs[1].letterSpacing, 1.5);
  assert.equal(title.offsetY, 0);
  assert.equal(title.runs[1].size, 54, "undo restores the existing layer's prior word size and position");
  assert.deepEqual(current.timeline, project.timeline, "typography edits preserve footage and sequence");
  assert.ok(captured.some((body) => body.tools[0].input_schema.properties.operations.items.oneOf.some((schema) => schema.properties.type.const === "add_text_layer")));
  assert.ok(captured.some((body) => body.messages.some((message) => typeof message.content === "string" && message.content.includes("currentPlan") && message.content.includes("title-"))), "follow-up requests receive the current persisted title context");
});

test("simulated Claude uses V2 typography tools for independent layers, a targeted run revision, and undo", async () => {
  // These deterministic tool responses test the integration contract only;
  // they deliberately do not make a claim about live-model understanding.
  const prompts = [
    "Make this skincare video feel premium and luxurious. Add typography that would suit an expensive beauty brand.",
    "Make only the N in NIVEA bigger, and make LOTION use a different supported font.",
    "Undo those typography changes."
  ];
  const captured = [];
  const project = makeProject("project-agentic-typography-v2");
  // Typography V2 is validated against the portrait creator workflow; the
  // generic five-source fixture above intentionally uses tiny landscape
  // dimensions for timeline-only tests.
  project.sources = project.sources.map((source) => ({ ...source, width: 540, height: 960 }));
  const simulatedFetchFor = ({ prompt, context }) => async (_url, options) => {
    const body = JSON.parse(options.body);
    captured.push(body);
    const hasToolResult = body.messages.some((message) => Array.isArray(message.content) && message.content.some((item) => item.type === "tool_result"));
    if (hasToolResult) return providerResponse([{ type: "text", text: "Simulated V2 typography edit completed." }], "end_turn");

    const bodyLayer = context.textLayers?.find((layer) => layer.text === "BODY LOTION");
    const lotion = bodyLayer?.runs?.find((run) => run.text === "LOTION");
    const niveaLayer = context.textLayers?.find((layer) => layer.text === "NIVEA");
    const nivea = niveaLayer?.runs?.[0];
    let operations;
    if (prompt === prompts[0]) {
      operations = [
        {
          type: "add_text_layer", text: "NIVEA", start: 3, end: 12, font: "instrumentSerif", size: 72, color: "#FFFFFF", weight: "regular",
          position: "top-center", zIndex: 3,
          animation: { entrance: { type: "fade", duration: 0.35 }, reveal: { by: "character", interval: 1 } },
          runs: [{ text: "NIVEA", font: "instrumentSerif", size: 72, color: "#FFFFFF", weight: "regular" }]
        },
        {
          type: "add_text_layer", text: "BODY LOTION", start: 5, end: 14, font: "dmSans", size: 50, color: "#FFFFFF", weight: "regular",
          x: 0.5, y: 0.86, alignment: "center", zIndex: 2, lineHeight: 1,
          animation: { entrance: { type: "scale", duration: 0.4 } },
          runs: [
            { text: "BODY ", font: "dmSans", size: 50, color: "#FFFFFF", weight: "regular" },
            { text: "LOTION", font: "cormorantGaramond", size: 68, color: "#64C98B", weight: "bold", letterSpacing: 1.2 }
          ]
        },
        {
          type: "add_text_layer", text: "RADIANCE\nRITUAL", start: 7, end: 14, font: "instrumentSerif", size: 132, color: "#F8F1E6", weight: "regular",
          x: 0.5, y: 0.5, alignment: "center", zIndex: 1, lineHeight: 0.9,
          animation: { entrance: { type: "slide", duration: 0.45, direction: "up", distance: 0.06 } },
          runs: [{ text: "RADIANCE\nRITUAL", font: "instrumentSerif", size: 132, color: "#F8F1E6", weight: "regular" }]
        }
      ];
    } else if (prompt === prompts[1] && bodyLayer && lotion && niveaLayer && nivea) {
      operations = [
        { type: "update_text_span", layerId: niveaLayer.layerId, runId: nivea.runId, start: 0, end: 1, set: { font: "playfairDisplay", size: 92 } },
        { type: "update_text_run", layerId: bodyLayer.layerId, runId: lotion.runId, set: { font: "playfairDisplay", size: 92, color: "#79D69D" } }
      ];
    } else if (prompt === prompts[2]) {
      operations = [{ type: "undo_last_edit" }, { type: "undo_last_edit" }];
    } else {
      return providerResponse([{ type: "text", text: "I cannot safely resolve this request." }], "end_turn");
    }
    return providerResponse([{ type: "tool_use", id: `sim-v2-${captured.length}`, name: "apply_project_edits", input: { operations } }], "tool_use");
  };
  const ledger = createMemorySpendingLedger();
  const handler = createConversationalEditHandler({
    env: { ...env, CLIPONAUT_PUBLIC_CLAUDE_ENABLED: "true" }, spendingLedger: ledger,
    sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }),
    projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: SERVER_PROJECT_ID } : null,
    agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env: { ...env, CLIPONAUT_PUBLIC_CLAUDE_ENABLED: "true" }, spendingLedger: ledger, fetchImpl: simulatedFetchFor(request) })
  });

  let current = project;
  const snapshots = [];
  for (const prompt of prompts) {
    const response = await submit(handler, current, prompt);
    assert.equal(response.status, 200, await response.clone().text());
    const edit = await response.json();
    assert.equal(edit.mode, "claude_agent");
    current = { ...edit.project, revision: current.revision + 1, messages: [...current.messages, { id: `u-v2-${current.revision}`, role: "user", text: prompt }, { id: `a-v2-${current.revision}`, role: "assistant", text: edit.confirmation }] };
    snapshots.push(structuredClone(current));
  }

  const initialTitles = snapshots[0].plan.operations.filter((operation) => operation.type === "title");
  const revisedTitles = snapshots[1].plan.operations.filter((operation) => operation.type === "title");
  const restoredTitles = snapshots[2].plan.operations.filter((operation) => operation.type === "title");
  assert.equal(initialTitles.length, 3, "one tool call produces three independently timed layers");
  assert.equal(new Set(initialTitles.map((title) => title.layerId)).size, 3, "each layer has a stable identity");
  assert.ok(initialTitles.every((title) => title.runs.every((run) => /^run-/.test(run.runId))), "the server owns stable segment identities");
  const nivea = initialTitles.find((title) => title.text === "NIVEA");
  const initialBody = initialTitles.find((title) => title.text === "BODY LOTION");
  const revisedBody = revisedTitles.find((title) => title.text === "BODY LOTION");
  const revisedNivea = revisedTitles.find((title) => title.layerId === nivea.layerId);
  assert.deepEqual(nivea.animation.reveal, { by: "character", interval: 1 });
  assert.equal(nivea.position, "top-center");
  assert.equal(initialBody.y, 0.86);
  assert.equal(initialBody.runs[0].color, "#FFFFFF");
  assert.equal(initialBody.runs[0].font, "dmSans");
  assert.equal(initialBody.runs[1].color, "#64C98B");
  assert.equal(initialBody.runs[1].font, "cormorantGaramond");
  assert.equal(revisedNivea.text, "NIVEA");
  assert.equal(revisedNivea.runs[0].runId, nivea.runs[0].runId);
  assert.deepEqual(revisedNivea.runs[0], { ...nivea.runs[0], text: "N", font: "playfairDisplay", size: 92 }, "the valid agent tool call can target one character in a one-run title");
  assert.deepEqual(revisedNivea.runs[1], { ...nivea.runs[0], runId: revisedNivea.runs[1].runId, text: "IVEA" }, "the untouched suffix retains its original style");
  assert.deepEqual(revisedBody.runs[0], initialBody.runs[0], "the BODY segment is unchanged");
  assert.equal(revisedBody.runs[1].runId, initialBody.runs[1].runId);
  assert.equal(revisedBody.runs[1].font, "playfairDisplay");
  assert.equal(revisedBody.runs[1].size, 92);
  assert.deepEqual(restoredTitles, initialTitles, "undo restores the exact prior typography composition");
  assert.deepEqual(current.timeline, project.timeline, "typography revisions never alter footage or sequencing");

  const initialRequest = captured.find((body) => body.messages.some((message) => typeof message.content === "string" && message.content.endsWith(prompts[0])));
  const followUpRequest = captured.find((body) => body.messages.some((message) => typeof message.content === "string" && message.content.endsWith(prompts[1])));
  assert.match(initialRequest.messages.at(-1).content, /typographyFontCatalog/);
  assert.match(initialRequest.messages.at(-1).content, /instrumentSerif/);
  assert.match(followUpRequest.messages.at(-1).content, /run-/);
  const operationSchemas = initialRequest.tools[0].input_schema.properties.operations.items.oneOf;
  assert.ok(operationSchemas.some((schema) => schema.properties.type.const === "update_text_run"));
  assert.ok(operationSchemas.some((schema) => schema.properties.type.const === "update_text_span"));
});

test("simulated agent receives deterministic layout findings and corrects one provisional typography collision", async () => {
  // This is an offline tool-loop contract test, not evidence that a live
  // provider understands arbitrary creative language.
  const project = makeProject("project-layout-self-correction");
  project.sources = project.sources.map((source) => ({ ...source, width: 540, height: 960 }));
  const calls = [];
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    const priorToolResult = body.messages.findLast((message) => Array.isArray(message.content) && message.content.some((item) => item.type === "tool_result"));
    if (!priorToolResult) {
      return providerResponse([{ type: "tool_use", id: "layout-initial", name: "apply_project_edits", input: { operations: [
        { type: "add_text_layer", text: "NIVEA", start: 3, end: 8, font: "bodoniModa", size: 86, color: "#FFFFFF", weight: "regular", position: "center", runs: [{ text: "NIVEA", font: "bodoniModa", size: 86, color: "#FFFFFF", weight: "regular" }] },
        { type: "add_text_layer", text: "BODY LOTION", start: 3, end: 8, font: "dmSans", size: 52, color: "#FFFFFF", weight: "regular", position: "center", runs: [{ text: "BODY ", font: "dmSans", size: 52, color: "#FFFFFF", weight: "regular" }, { text: "LOTION", font: "cormorantGaramond", size: 62, color: "#64C98B", weight: "bold" }] }
      ] } }], "tool_use");
    }
    const result = JSON.parse(priorToolResult.content.find((item) => item.type === "tool_result").content);
    if (result.layoutInspection?.correctionRecommended) {
      const bodyLayer = result.project.plan.operations.find((operation) => operation.type === "title" && operation.text === "BODY LOTION");
      return providerResponse([{ type: "tool_use", id: "layout-correction", name: "apply_project_edits", input: { operations: [{ type: "update_text_layer", layerId: bodyLayer.layerId, set: { position: "bottom-center" } }] } }], "tool_use");
    }
    return providerResponse([{ type: "text", text: "Simulated layout correction completed." }], "end_turn");
  };
  const ledger = createMemorySpendingLedger();
  const handler = createConversationalEditHandler({
    env, spendingLedger: ledger, sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }),
    projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: SERVER_PROJECT_ID } : null,
    agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env, spendingLedger: ledger, fetchImpl })
  });
  const response = await submit(handler, project, "Make both titles feel premium, but do not let them crowd each other.");
  assert.equal(response.status, 200, await response.clone().text());
  const edit = await response.json();
  assert.equal(edit.edited, true);
  const titles = edit.project.plan.operations.filter((operation) => operation.type === "title");
  assert.equal(titles.find((title) => title.text === "NIVEA").position, "center");
  assert.equal(titles.find((title) => title.text === "BODY LOTION").position, "bottom-center", "the follow-up changes only the collided title");
  const firstFinding = JSON.parse(calls[1].messages.findLast((message) => Array.isArray(message.content)).content[0].content);
  const finalFinding = JSON.parse(calls[2].messages.findLast((message) => Array.isArray(message.content)).content[0].content);
  assert.equal(firstFinding.layoutInspection.correctionRecommended, true, "the initial candidate returns structured collision evidence to the same agent");
  assert.equal(finalFinding.layoutInspection.correctionRecommended, false, "the one bounded correction is rechecked before the project is saved");
  assert.match(calls[0].system, /typographyLayoutInspection/);
  assert.match(calls[0].system, /at most one targeted typography correction/);
});

test("an unresolved measured typography collision never becomes a successful saved revision", async () => {
  const project = makeProject("project-layout-collision-rejected");
  project.sources = project.sources.map((source) => ({ ...source, width: 540, height: 960 }));
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.messages.some((message) => Array.isArray(message.content) && message.content.some((item) => item.type === "tool_result"))) {
      return providerResponse([{ type: "text", text: "Simulated model stopped without correcting the overlap." }], "end_turn");
    }
    return providerResponse([{ type: "tool_use", id: "layout-unresolved", name: "apply_project_edits", input: { operations: [
      { type: "add_text_layer", text: "NIVEA", start: 3, end: 8, font: "bodoniModa", size: 86, color: "#FFFFFF", weight: "regular", position: "center", runs: [{ text: "NIVEA", font: "bodoniModa", size: 86, color: "#FFFFFF", weight: "regular" }] },
      { type: "add_text_layer", text: "BODY LOTION", start: 3, end: 8, font: "dmSans", size: 52, color: "#FFFFFF", weight: "regular", position: "center", runs: [{ text: "BODY LOTION", font: "dmSans", size: 52, color: "#FFFFFF", weight: "regular" }] }
    ] } }], "tool_use");
  };
  const ledger = createMemorySpendingLedger();
  const handler = createConversationalEditHandler({
    env, spendingLedger: ledger, sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }),
    projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: SERVER_PROJECT_ID } : null,
    agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env, spendingLedger: ledger, fetchImpl })
  });
  const response = await submit(handler, project, "Put two premium labels in the same place.");
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.edited, false);
  assert.deepEqual(result.project, project, "the provisional collision cannot leak through the route as a revision");
  assert.match(result.confirmation, /saved project is unchanged/);
});

test("a later non-typography tool call cannot hide an unresolved typography collision", async () => {
  const project = makeProject("project-layout-collision-followed-by-move");
  project.sources = project.sources.map((source) => ({ ...source, width: 540, height: 960 }));
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    const toolResultCount = body.messages.filter((message) => Array.isArray(message.content)
      && message.content.some((item) => item.type === "tool_result")).length;
    if (!toolResultCount) {
      return providerResponse([{ type: "tool_use", id: "layout-then-move-initial", name: "apply_project_edits", input: { operations: [
        { type: "add_text_layer", text: "NIVEA", start: 3, end: 8, font: "bodoniModa", size: 86, color: "#FFFFFF", weight: "regular", position: "center", runs: [{ text: "NIVEA", font: "bodoniModa", size: 86, color: "#FFFFFF", weight: "regular" }] },
        { type: "add_text_layer", text: "BODY LOTION", start: 3, end: 8, font: "dmSans", size: 52, color: "#FFFFFF", weight: "regular", position: "center", runs: [{ text: "BODY LOTION", font: "dmSans", size: 52, color: "#FFFFFF", weight: "regular" }] }
      ] } }], "tool_use");
    }
    if (toolResultCount === 1) {
      return providerResponse([{ type: "tool_use", id: "layout-then-move-follow-up", name: "apply_project_edits", input: { operations: [
        { type: "move_after", sourceId: "source-1", afterSourceId: "source-2" }
      ] } }], "tool_use");
    }
    return providerResponse([{ type: "text", text: "Simulated model stopped after a non-typography call." }], "end_turn");
  };
  const ledger = createMemorySpendingLedger();
  const handler = createConversationalEditHandler({
    env, spendingLedger: ledger, sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }),
    projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: SERVER_PROJECT_ID } : null,
    agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env, spendingLedger: ledger, fetchImpl })
  });
  const response = await submit(handler, project, "Add two labels, then move the first clip after the second.");
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.edited, false);
  assert.deepEqual(result.project, project, "the final route inspection rejects the earlier unresolved collision instead of saving a later move");
  assert.match(result.confirmation, /saved project is unchanged/);
});

test("a later clip move cannot save a title that becomes unsafe in its new output frame", async () => {
  const project = makeProject("project-layout-profile-change-rejected");
  project.sources = project.sources.map((source, index) => ({
    ...source,
    width: index === 1 ? 960 : 540,
    height: index === 1 ? 540 : 960
  }));
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    const toolResultCount = body.messages.filter((message) => Array.isArray(message.content)
      && message.content.some((item) => item.type === "tool_result")).length;
    if (!toolResultCount) {
      return providerResponse([{ type: "tool_use", id: "profile-change-title", name: "apply_project_edits", input: { operations: [
        { type: "add_text_layer", text: "NIVEA", start: 3, end: 8, font: "bodoniModa", size: 90, color: "#FFFFFF", weight: "regular", position: "center", x: 0.5, y: 0.85, runs: [{ text: "NIVEA", font: "bodoniModa", size: 90, color: "#FFFFFF", weight: "regular" }] }
      ] } }], "tool_use");
    }
    if (toolResultCount === 1) {
      return providerResponse([{ type: "tool_use", id: "profile-change-move", name: "apply_project_edits", input: { operations: [
        { type: "move_before", sourceId: "source-2", beforeSourceId: "source-1" }
      ] } }], "tool_use");
    }
    return providerResponse([{ type: "text", text: "Simulated model stopped after changing the primary output clip." }], "end_turn");
  };
  const ledger = createMemorySpendingLedger();
  const handler = createConversationalEditHandler({
    env, spendingLedger: ledger, sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }),
    projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: SERVER_PROJECT_ID } : null,
    agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env, spendingLedger: ledger, fetchImpl })
  });
  const response = await submit(handler, project, "Add a lower title, then place the landscape clip first.");
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.edited, false);
  assert.deepEqual(result.project, project, "a final safe-frame violation cannot leak through after a profile-changing move");
  assert.match(result.confirmation, /saved project is unchanged/);
});

test("invalid simulated typography tool calls return no successful edit", async () => {
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    const hasToolResult = body.messages.some((message) => Array.isArray(message.content) && message.content.some((item) => item.type === "tool_result"));
    return hasToolResult
      ? providerResponse([{ type: "text", text: "I added the title." }], "end_turn")
      : providerResponse([{ type: "tool_use", id: "invalid-title", name: "apply_project_edits", input: { operations: [{ type: "add_text_layer", text: "Outside duration", start: 41, end: 43, font: "cormorantGaramond" }] } }], "tool_use");
  };
  const handler = makeHandler(fetchImpl, []);
  const response = await submit(handler, makeProject(), "Add a title outside the composition.");
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.edited, false);
  assert.equal(result.project.timeline[0].start, 0);
  assert.equal(result.mode, "claude_agent_no_edit");
  assert.match(result.confirmation, /safely apply/);
});
