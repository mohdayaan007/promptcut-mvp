import assert from "node:assert/strict";
import test from "node:test";
import { createConversationalExportRecoveryHandler } from "../src/app/api/conversational-editor/export/route.js";
import { recoverConversationalExport, uploadAndQueueJob } from "../src/lib/client/direct-upload.js";
import { safeOutputDownloadFilename, signedAttachmentDownloadUrl, signedDownloadUrl } from "../src/lib/jobs/storage.js";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";

test("recovery returns only the active export owned by the signed-in project account", async () => {
  const handler = createConversationalExportRecoveryHandler({
    env: { NODE_ENV: "test", CUSTOMER_CHECKOUT_ORIGIN: "http://localhost" },
    sessionResolver: async () => ({ subscriber_id: OWNER }),
    projectIdentityVerifier: (token, subscriberId) => token === "project-token" && subscriberId === OWNER ? { projectId: PROJECT_ID } : null,
    activeExportFinder: async (subscriberId, identity) => subscriberId === OWNER && identity.projectId === PROJECT_ID && identity.revision === 3
      ? { job: { id: "export-job", status: "rendering", createdAt: "now", updatedAt: "now" }, accessToken: "private-job-token" }
      : null
  });
  const request = (projectIdentity = { projectId: PROJECT_ID, token: "project-token" }) => new Request("http://localhost/api/conversational-editor/export", {
    method: "POST", headers: { "Content-Type": "application/json", origin: "http://localhost" }, body: JSON.stringify({ projectIdentity, revision: 3 })
  });
  const accepted = await handler(request());
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { id: "export-job", status: "rendering", error: null, createdAt: "now", updatedAt: "now", accessToken: "private-job-token", existing: true });
  const denied = await handler(request({ projectId: PROJECT_ID, token: "another-account-token" }));
  assert.equal(denied.status, 404);
  assert.doesNotMatch(JSON.stringify(await denied.json()), /private-job-token/);
});

test("duplicate conversational upload sessions return the existing job without uploading media again", async () => {
  const file = { name: "source.mp4", size: 4, type: "video/mp4", slice: () => new Blob([new Uint8Array([1, 2, 3, 4])]) };
  const calls = [];
  let receivedSession;
  const existing = await uploadAndQueueJob({
    videos: [file], prompt: "Export saved conversational project.", exportQuality: "standard", conversationalExport: { projectIdentity: { projectId: PROJECT_ID, token: "project-token" }, revision: 3 },
    onSession: async (session) => { receivedSession = session; },
    fetchFn: async (url, options = {}) => {
      calls.push({ url, method: options.method });
      assert.equal(url, "/api/uploads");
      return Response.json({ id: "existing-job", status: "rendering", accessToken: "existing-token", existing: true });
    }
  });
  assert.deepEqual(calls, [{ url: "/api/uploads", method: "POST" }]);
  assert.deepEqual(receivedSession, { id: "existing-job", accessToken: "existing-token" });
  assert.equal(existing.id, "existing-job");
  assert.equal(existing.existing, true);
});

test("recovery client sends only project identity and revision", async () => {
  let request;
  const result = await recoverConversationalExport({ projectIdentity: { projectId: PROJECT_ID, token: "project-token" }, revision: 3 }, undefined, async (url, options) => {
    request = { url, body: JSON.parse(options.body) };
    return Response.json({ existing: false });
  });
  assert.deepEqual(request, { url: "/api/conversational-editor/export", body: { projectIdentity: { projectId: PROJECT_ID, token: "project-token" }, revision: 3 } });
  assert.deepEqual(result, { existing: false });
});

test("attachment signing forces a safe filename while normal playback remains inline", async () => {
  Object.assign(process.env, {
    STORAGE_BUCKET: "test-bucket", STORAGE_ENDPOINT: "https://storage.example", STORAGE_REGION: "auto",
    STORAGE_ACCESS_KEY_ID: "test-access", STORAGE_SECRET_ACCESS_KEY: "test-secret"
  });
  assert.equal(safeOutputDownloadFilename("../../NIVEA\r\n.mp4"), "NIVEA.mp4");
  assert.equal(safeOutputDownloadFilename("not-an-mp4"), "cliponaut-export.mp4");
  const inline = new URL(await signedDownloadUrl("jobs/job/output/cliponaut.mp4"));
  const attachment = new URL(await signedAttachmentDownloadUrl("jobs/job/output/cliponaut.mp4", "NIVEA export.mp4"));
  assert.equal(inline.searchParams.get("response-content-disposition"), null);
  assert.match(attachment.searchParams.get("response-content-disposition"), /^attachment; filename="NIVEA-export.mp4"/);
});
