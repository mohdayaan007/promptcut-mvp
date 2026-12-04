/** Copy only the server-issued identity fields into a plain IndexedDB-safe record. */
export function normalizeConversationalProjectIdentity(value) {
  if (!value || typeof value !== "object" || typeof value.projectId !== "string" || !value.projectId || typeof value.token !== "string" || !value.token) {
    throw new Error("A verified Cliponaut project identity is required before saving.");
  }
  return { projectId: value.projectId, token: value.token };
}
