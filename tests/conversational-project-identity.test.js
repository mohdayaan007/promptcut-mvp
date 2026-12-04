import test from "node:test";
import assert from "node:assert/strict";
import { createConversationalProjectIdentity, verifyConversationalProjectIdentity } from "../src/lib/editor-core/conversational-project-identity.js";
import { createConversationalProjectIdentityHandler } from "../src/app/api/conversational-editor/projects/route.js";

const SECRET = "public-editor-identity-test-secret-with-more-than-thirty-two-characters";
const SUBSCRIBER_A = "subscriber-account-a";
const SUBSCRIBER_B = "subscriber-account-b";

async function withSecret(callback) {
  const previous = process.env.CUSTOMER_AUTH_TOKEN_SECRET;
  process.env.CUSTOMER_AUTH_TOKEN_SECRET = SECRET;
  try { return await callback(); }
  finally {
    if (previous === undefined) delete process.env.CUSTOMER_AUTH_TOKEN_SECRET;
    else process.env.CUSTOMER_AUTH_TOKEN_SECRET = previous;
  }
}

test("server-signed project identities are bound to the authenticated subscriber", () => withSecret(() => {
  const identity = createConversationalProjectIdentity(SUBSCRIBER_A);
  assert.match(identity.projectId, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(verifyConversationalProjectIdentity(identity.token, SUBSCRIBER_A), { projectId: identity.projectId });
  assert.equal(verifyConversationalProjectIdentity(identity.token, SUBSCRIBER_B), null);
  assert.equal(verifyConversationalProjectIdentity(`${identity.token.slice(0, -1)}x`, SUBSCRIBER_A), null);
}));

test("project identity endpoint issues a server ID and ignores supplied project IDs", async () => withSecret(async () => {
  const handler = createConversationalProjectIdentityHandler({ sessionResolver: async () => ({ subscriber_id: SUBSCRIBER_A }) });
  const response = await handler(new Request("https://cliponaut.test/api/conversational-editor/projects", {
    method: "POST", headers: { origin: "https://cliponaut.test", "content-type": "application/json" },
    body: JSON.stringify({ projectId: "attacker-chosen", ownerId: SUBSCRIBER_B })
  }));
  assert.equal(response.status, 200);
  const { identity } = await response.json();
  assert.notEqual(identity.projectId, "attacker-chosen");
  assert.deepEqual(verifyConversationalProjectIdentity(identity.token, SUBSCRIBER_A), { projectId: identity.projectId });
  assert.equal(verifyConversationalProjectIdentity(identity.token, SUBSCRIBER_B), null);
}));

test("project identity endpoint requires the existing authenticated Cliponaut session", async () => {
  let issued = false;
  const handler = createConversationalProjectIdentityHandler({
    sessionResolver: async () => null,
    identityFactory: () => { issued = true; return { projectId: "never", token: "never" }; }
  });
  const response = await handler(new Request("https://cliponaut.test/api/conversational-editor/projects", { method: "POST" }));
  assert.equal(response.status, 401);
  assert.equal(issued, false);
});
