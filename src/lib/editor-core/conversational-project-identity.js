import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { hashCustomerToken } from "@/lib/customer-auth";

const TOKEN_DOMAIN = "cliponaut-conversational-project:v1:";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function ownerDigest(subscriberId) {
  if (typeof subscriberId !== "string" || !subscriberId.trim() || subscriberId.length > 100) {
    throw new Error("A verified Cliponaut account is required for this project.");
  }
  return createHash("sha256").update(subscriberId).digest("hex");
}

function sign(payload) {
  return hashCustomerToken(`${TOKEN_DOMAIN}${payload}`);
}

/** Create an opaque server-signed project identity bound to the authenticated Cliponaut account. */
export function createConversationalProjectIdentity(subscriberId) {
  const claims = { version: 1, projectId: randomUUID(), owner: ownerDigest(subscriberId) };
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return { projectId: claims.projectId, token: `${payload}.${sign(payload)}` };
}

/** The project ID alone is never an ownership proof; verify the server signature and current account. */
export function verifyConversationalProjectIdentity(token, subscriberId) {
  if (typeof token !== "string" || token.length > 2_000) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined || !/^[a-f0-9]{64}$/.test(signature)) return null;
  let expected;
  try { expected = sign(payload); } catch { return null; }
  const expectedBytes = Buffer.from(expected, "hex");
  const signatureBytes = Buffer.from(signature, "hex");
  if (expectedBytes.length !== signatureBytes.length || !timingSafeEqual(expectedBytes, signatureBytes)) return null;

  let claims;
  try { claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return null; }
  try {
    if (claims?.version !== 1 || !UUID_PATTERN.test(claims.projectId) || claims.owner !== ownerDigest(subscriberId)) return null;
  } catch { return null; }
  return Object.freeze({ projectId: claims.projectId });
}
