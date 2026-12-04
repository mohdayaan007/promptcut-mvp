import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createConversationalEditHandler } from "../src/app/api/conversational-editor/edit/route.js";
import { runClaudeProjectEditingAgent } from "../src/lib/editor-core/claude-editing-agent.js";
import { createConversationalProjectTools } from "../src/lib/editor-core/conversational-agent-tools.js";
import { createClaudeSessionBudgetLedger } from "../src/lib/editor-core/claude-session-budget.js";

const secret = "simulated-server-only-secret";
const budgetDirectory = mkdtempSync(path.join(tmpdir(), "cliponaut-conversational-agent-budget-"));
after(() => rmSync(budgetDirectory, { recursive: true, force: true }));
const env = { ANTHROPIC_API_KEY: secret, CLAUDE_MODEL: "claude-sonnet-5-5", CLIPONAUT_CLAUDE_MAX_USD: "1.22", CLIPONAUT_CLAUDE_SPEND_APPROVED: "true", CLIPONAUT_CLAUDE_BUDGET_LEDGER_DIR: budgetDirectory, CLIPONAUT_PUBLIC_CLAUDE_ENABLED: "true" };
const TEST_SUBSCRIBER_ID = "subscriber-test-1";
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
  return { id, serverIdentity: { projectId: "server-project-test", token: "signed-project-token" }, revision: 1, sources, timeline, plan: { version: "2", operations: [{ type: "sequence", clips: timeline.map(({ sourceId, start, end }) => ({ sourceId, start, end })) }] }, messages: [{ id: "welcome", role: "assistant", text: "Ready." }] };
}

function providerResponse(content, stop_reason, usage = {}) {
  return { ok: true, async json() { return { content, stop_reason, usage: { input_tokens: 120, output_tokens: 25, ...usage } }; } };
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

function makeHandler(fetchImpl, captured) {
  return createConversationalEditHandler({
    env,
    sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }),
    projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: "server-project-test" } : null,
    agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env, fetchImpl })
  });
}

async function submit(handler, project, prompt) {
  return handler(new Request("http://localhost/api/conversational-editor/edit", {
    method: "POST", headers: { "Content-Type": "application/json", origin: "http://localhost" }, body: JSON.stringify({ project, prompt })
  }));
}

test("simulated Claude edits the current five-source project across trim, reorder, undo and filename follow-up", async () => {
  const { fetchImpl, captured } = simulatedFetch();
  const handler = makeHandler(fetchImpl, captured);
  let project = makeProject();
  for (const { prompt } of commands) {
    const response = await submit(handler, project, prompt);
    assert.equal(response.status, 200, await response.clone().text());
    const edit = await response.json();
    assert.equal(edit.mode, "claude_agent");
    assert.match(edit.confirmation, /(?:Removed|Moved|Undid)/);
    assert.equal(JSON.stringify(edit).includes(secret), false, "server key must not be returned to the browser");
    project = { ...edit.project, revision: project.revision + 1, messages: [...project.messages, { id: `u-${project.revision}`, role: "user", text: prompt }, { id: `a-${project.revision}`, role: "assistant", text: edit.confirmation }] };
  }
  assert.deepEqual(project.timeline.map((clip) => clip.sourceId), ["source-1", "source-2", "source-3", "source-5", "source-4"]);
  assert.equal(project.timeline[0].start, 5, "undo and the later move must preserve the earlier trim");
  assert.equal(project.editHistory.length, 1, "undo removes only the move it reversed");
  assert.equal(project.editHistory[0].beforeOrder[0], "source-1");
  assert.ok(captured.length >= 8, "each operation request and provider completion were simulated");
  const spending = await createClaudeSessionBudgetLedger({ directory: budgetDirectory }).snapshot(project.id, 1.22);
  assert.equal(spending.requestCount, captured.length);
  assert.equal(spending.usage.inputTokens, captured.length * 120);
  assert.equal(spending.usage.outputTokens, captured.length * 25);
  assert.equal(spending.spentMicros, captured.length * 490);
  assert.equal(spending.reservedMicros || Object.values(spending.reservations).reduce((sum, item) => sum + item.reservedMicros, 0), 0);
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

test("unsupported simulated tool calls do not produce a successful edit response", async () => {
  const fetchImpl = async () => providerResponse([{ type: "tool_use", id: "bad", name: "delete_source_files", input: {} }], "tool_use");
  const response = await submit(makeHandler(fetchImpl, []), makeProject(), "Delete the original file.");
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error, "No supported edit was executed. The saved project is unchanged.");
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
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error, "No supported edit was executed. The saved project is unchanged.");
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
  await assert.rejects(runClaudeProjectEditingAgent({ prompt: "trim", context, tools, env: { ...env, CLIPONAUT_CLAUDE_SPEND_APPROVED: "false" }, fetchImpl }), /explicit founder spending approval/);
  await assert.rejects(runClaudeProjectEditingAgent({ prompt: "trim", context, tools, env: { ...env, CLIPONAUT_CLAUDE_MAX_USD: "0.001" }, fetchImpl }), /session spending ceiling would be exceeded/);
  assert.equal(captured.length, 0, "no simulated provider transport was reached before preflight passed");
});

test("session budget exhaustion rejects through the route without deterministic fallback or success", async () => {
  const { captured } = simulatedFetch();
  const tinyBudgetEnv = { ...env, CLIPONAUT_CLAUDE_MAX_USD: "0.001" };
  const handler = createConversationalEditHandler({ env: tinyBudgetEnv, sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }), projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: "server-project-test" } : null, agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env: tinyBudgetEnv, fetchImpl: async (...args) => { captured.push(args); return simulatedFetch().fetchImpl(...args); } }) });
  const project = makeProject();
  const response = await submit(handler, project, commands[0].prompt);
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /session spending ceiling would be exceeded/);
  assert.equal(captured.length, 0, "budget rejection occurs before the provider transport");
});

test("four consecutive browser instructions remain under one cumulative ceiling with worst-case simulated usage", async () => {
  const cappedEnv = { ...env, CLIPONAUT_CLAUDE_MAX_USD: "0.1" };
  const project = makeProject();
  const captured = [];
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
      input_tokens: Buffer.byteLength(options.body, "utf8"),
      output_tokens: 1_200
    });
  };
  const handler = createConversationalEditHandler({ env: cappedEnv, sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }), projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: "server-project-test" } : null, agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env: cappedEnv, fetchImpl }) });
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
    assert.match((await response.json()).error, /session spending ceiling would be exceeded/);
    assert.ok(captured.length <= requestsBeforeInstruction + 1, "budget rejection may follow a tool-use response, but blocks the next paid request before inference");
  }
  const ledger = await createClaudeSessionBudgetLedger({ directory: budgetDirectory }).snapshot(project.id, 0.1);
  const reserved = Object.values(ledger.reservations).reduce((sum, item) => sum + item.reservedMicros, 0);
  assert.ok(rejected >= 1, "the cumulative ceiling rejects one or more instructions before the sequence can exceed it");
  assert.ok(ledger.spentMicros + reserved <= ledger.ceilingMicros);
  assert.equal(ledger.requestCount, captured.length);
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
  const handler = createConversationalEditHandler({ env: { ...env, CLIPONAUT_PUBLIC_CLAUDE_ENABLED: "true" }, sessionResolver: async () => ({ subscriber_id: TEST_SUBSCRIBER_ID }), projectIdentityVerifier: (token, subscriberId) => token === "signed-project-token" && subscriberId === TEST_SUBSCRIBER_ID ? { projectId: "server-project-test" } : null, agentRunner: (request) => runClaudeProjectEditingAgent({ ...request, env: { ...env, CLIPONAUT_PUBLIC_CLAUDE_ENABLED: "true" }, fetchImpl: simulatedFetchFor(request) }) });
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
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error, "No supported edit was executed. The saved project is unchanged.");
});
