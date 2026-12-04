import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { safeLocalReturnPath } from "../src/lib/local-return-path.js";

test("editor sign-in resumes project creation with the selected files still in editor state", async () => {
  const source = await readFile("src/components/cliponaut/ConversationalEditor.js", "utf8");
  assert.match(source, /if \(startError\.status === 401\) setSignInRequired\(true\)/);
  assert.match(source, /Your selected videos are still held in this page/);
  assert.match(source, /onCredential: async \(\{ credential, nonce \}\)/);
  assert.match(source, /await startEditingRef\.current\?\.\(identity\)/);
  assert.match(source, /knownIdentity === null[\s\S]*?await requestServerProjectIdentity\(\)/);
});

test("empty homepage upload and primary start editing CTA route into the new editor", async () => {
  const home = await readFile("src/app/page.js", "utf8");
  const empty = await readFile("src/components/cliponaut/EmptyEditorState.js", "utf8");
  assert.match(home, /onSelectVideo=\{\(\) => router\.push\("\/editor"\)\}/);
  assert.match(empty, /href="\/editor">Start editing in Cliponaut/);
  const header = await readFile("src/components/cliponaut/AppHeader.js", "utf8");
  assert.match(header, /href="\/editor">Edit with chat/);
});

test("account return path only accepts same-origin local destinations", async () => {
  assert.equal(safeLocalReturnPath("/editor", "https://cliponaut.com"), "/editor");
  assert.equal(safeLocalReturnPath("/editor?from=account#upload", "https://cliponaut.com"), "/editor?from=account#upload");
  assert.equal(safeLocalReturnPath("//evil.example/", "https://cliponaut.com"), null);
  assert.equal(safeLocalReturnPath("https://evil.example/", "https://cliponaut.com"), null);
  assert.equal(safeLocalReturnPath("/\\evil.example", "https://cliponaut.com"), null);
  const account = await readFile("src/app/account/page.js", "utf8");
  assert.match(account, /window\.location\.assign\(destination\)/);
});
