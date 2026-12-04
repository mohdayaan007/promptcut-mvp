import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { normalizeConversationalProjectIdentity } from "../src/lib/client/conversational-project-identity.js";

test("Start editing click does not pass React's PointerEvent as project identity", async () => {
  const source = await readFile("src/components/cliponaut/ConversationalEditor.js", "utf8");
  assert.match(source, /onClick=\{\(\) => startEditing\(\)\}/);
  assert.match(source, /normalizeConversationalProjectIdentity\([\s\S]*?knownIdentity === null/);
  assert.match(source, /await startEditingRef\.current\?\.\(identity\)/, "Google sign-in still supplies the server identity explicitly");

  const pointerEvent = new Event("click");
  assert.throws(() => normalizeConversationalProjectIdentity(pointerEvent), /verified Cliponaut project identity/);
  assert.deepEqual(normalizeConversationalProjectIdentity({ projectId: "server-project", token: "signed-token", extra: pointerEvent }), {
    projectId: "server-project",
    token: "signed-token"
  });
});
