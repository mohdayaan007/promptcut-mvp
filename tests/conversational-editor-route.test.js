import test from "node:test";
import assert from "node:assert/strict";
import { createConversationalEditHandler } from "../src/app/api/conversational-editor/edit/route.js";

const SUBSCRIBER_ID = "11111111-1111-4111-8111-111111111111";

function projectWithSources(count) {
  const sources = Array.from({ length: count }, (_, index) => ({
    sourceId: `source-${index + 1}`,
    ordinal: index + 1,
    name: `Video ${index + 1}.mp4`,
    duration: 8,
    width: 320,
    height: 240,
    hasAudio: true
  }));
  const timeline = sources.map((source, index) => ({ clipId: `clip-${index + 1}`, sourceId: source.sourceId, start: 0, end: source.duration }));
  return {
    id: "browser-local-id-is-not-ownership-proof",
    serverIdentity: { projectId: "server-project-test", token: "server-signed-test-token" },
    revision: 1,
    sources,
    timeline,
    plan: { version: "2", operations: [{ type: "sequence", clips: timeline.map(({ sourceId, start, end }) => ({ sourceId, start, end })) }] }
  };
}

function handler({ session = { subscriber_id: SUBSCRIBER_ID }, env = {}, agentRunner = async () => { throw new Error("Claude preflight blocked: disabled"); } } = {}) {
  return createConversationalEditHandler({
    env: { NODE_ENV: "test", CUSTOMER_CHECKOUT_ORIGIN: "http://localhost", ...env },
    sessionResolver: async () => session,
    projectIdentityVerifier: (token, subscriberId) => token === "server-signed-test-token" && subscriberId === SUBSCRIBER_ID ? { projectId: "server-project-test" } : null,
    agentRunner
  });
}

async function post(handle, project, prompt, extra = {}) {
  return handle(new Request("http://localhost/api/conversational-editor/edit", {
    method: "POST",
    headers: { "Content-Type": "application/json", origin: "http://localhost" },
    body: JSON.stringify({ project, prompt, ...extra })
  }));
}

test("authenticated server-owned projects accept one through five selected videos", async () => {
  const handle = handler();
  const response = await post(handle, projectWithSources(1), "Remove the first five seconds of Video 1");
  assert.equal(response.status, 200);
  const edit = await response.json();
  assert.deepEqual(edit.project.timeline, [{ clipId: "clip-1", sourceId: "source-1", start: 5, end: 8 }]);
  const tooMany = await post(handle, projectWithSources(6), "Trim Video 1");
  assert.equal(tooMany.status, 400);
});

test("unauthenticated edit requests are rejected before fallback or agent execution", async () => {
  let agentCalls = 0;
  const handle = handler({ session: null, agentRunner: async () => { agentCalls += 1; } });
  const response = await post(handle, projectWithSources(1), "Remove the first five seconds of Video 1");
  assert.equal(response.status, 401);
  assert.equal(agentCalls, 0);
});

test("a client-supplied ID or another account's ownership proof cannot authorize a project", async () => {
  const handle = createConversationalEditHandler({
    env: { NODE_ENV: "test", CUSTOMER_CHECKOUT_ORIGIN: "http://localhost" },
    sessionResolver: async () => ({ subscriber_id: "different-account" }),
    projectIdentityVerifier: () => null,
    agentRunner: async () => assert.fail("unowned project must not reach agent")
  });
  const response = await post(handle, { ...projectWithSources(1), id: "attacker-chosen", projectId: "another-user" }, "Remove the first five seconds of Video 1");
  assert.equal(response.status, 404);
  assert.match((await response.json()).error, /not available to the signed-in account/);
});

test("Claude stays disabled for public requests despite client-supplied provider settings", async () => {
  let agentCalls = 0;
  const handle = handler({
    env: { ANTHROPIC_API_KEY: "server-only-test-secret", CLIPONAUT_CLAUDE_SPEND_APPROVED: "true" },
    agentRunner: async () => { agentCalls += 1; throw new Error("must remain disabled"); }
  });
  const response = await post(handle, projectWithSources(1), "Add a timed title", { provider: "claude", model: "client-choice", spendingApproved: true, apiKey: "attacker-secret" });
  assert.equal(response.status, 503);
  const result = await response.json();
  assert.match(result.error, /Claude interpretation is unavailable for this account/);
  assert.match(result.error, /AI was not called/);
  assert.equal("project" in result, false);
  assert.equal(JSON.stringify(result).includes("server-only-test-secret"), false);
  assert.equal(agentCalls, 0);
});

test("client settings and the former public toggle cannot activate Claude for a non-founder account", async () => {
  let agentCalls = 0;
  const handle = handler({
    session: { subscriber_id: SUBSCRIBER_ID },
    env: {
      ANTHROPIC_API_KEY: "server-only-test-secret",
      CLIPONAUT_CLAUDE_FOUNDER_TEST_ENABLED: "true",
      CLIPONAUT_CLAUDE_SPEND_APPROVED: "true",
      CLIPONAUT_CLAUDE_MAX_USD: "1",
      CLIPONAUT_CLAUDE_FOUNDER_SUBSCRIBER_ID: "22222222-2222-4222-8222-222222222222",
      CLIPONAUT_PUBLIC_CLAUDE_ENABLED: "true"
    },
    agentRunner: async () => { agentCalls += 1; throw new Error("must remain disabled"); }
  });
  const response = await post(handle, projectWithSources(1), "Add a timed title", { provider: "claude", apiKey: "attacker-secret", spendingApproved: true });
  assert.equal(response.status, 503);
  assert.equal(agentCalls, 0);
  assert.equal(JSON.stringify(await response.json()).includes("attacker-secret"), false);
});

test("an approved founder agent failure does not silently fall back to deterministic parsing", async () => {
  const handle = handler({
    env: {
      CLIPONAUT_CLAUDE_FOUNDER_TEST_ENABLED: "true",
      CLIPONAUT_CLAUDE_SPEND_APPROVED: "true",
      CLIPONAUT_CLAUDE_MAX_USD: "1",
      CLIPONAUT_CLAUDE_FOUNDER_SUBSCRIBER_ID: SUBSCRIBER_ID
    },
    agentRunner: async () => { throw new Error("Claude preflight blocked: simulated missing credentials"); }
  });
  const response = await post(handle, projectWithSources(1), "Remove the first 5 seconds of Video 1");
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal("project" in body, false);
  assert.match(body.error, /could not complete/);
});

test("trim fallback remains available while paid Claude is disabled", async () => {
  const response = await post(handler(), projectWithSources(1), "Remove the first 5 seconds of Video 1");
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.mode, "deterministic_fallback");
  assert.equal(result.project.timeline[0].start, 5);
});

test("configured public origin permits edits through a proxy URL while cross-origin edits remain blocked", async () => {
  let agentCalls = 0;
  const handle = createConversationalEditHandler({
    env: { NODE_ENV: "production", CUSTOMER_CHECKOUT_ORIGIN: "https://cliponaut.com" },
    sessionResolver: async () => ({ subscriber_id: SUBSCRIBER_ID }),
    projectIdentityVerifier: () => ({ projectId: "server-project-test" }),
    agentRunner: async () => { agentCalls += 1; throw new Error("Claude preflight blocked: disabled"); }
  });
  const project = projectWithSources(1);
  async function request(origin) {
    return handle(new Request("http://promptcut-mvp-production-d720.up.railway.app:8080/api/conversational-editor/edit", {
      method: "POST", headers: { "Content-Type": "application/json", origin },
      body: JSON.stringify({ project, prompt: "Remove the first 5 seconds of Video 1" })
    }));
  }
  const response = await request("https://cliponaut.com");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).project.timeline[0].start, 5);
  assert.equal(agentCalls, 0, "public Claude remains disabled; the valid request uses the existing deterministic edit path");
  assert.equal((await request("https://attacker.example")).status, 403);
  assert.equal(agentCalls, 0, "cross-origin request never reaches the agent");
});
