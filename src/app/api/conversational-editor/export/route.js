import { customerSessionToken } from "@/lib/customer-auth";
import { verifyConversationalProjectIdentity } from "@/lib/editor-core/conversational-project-identity";
import { isTrustedCustomerOrigin } from "@/lib/customer-request-origin";
import { getActiveConversationalExport, getCustomerSession } from "@/lib/jobs/job-store";
import { jsonError, PublicRequestError, safeJobResponse } from "@/lib/jobs/http";

export const runtime = "nodejs";

export function createConversationalExportRecoveryHandler({
  env = process.env,
  sessionResolver = (request) => getCustomerSession(customerSessionToken(request)),
  projectIdentityVerifier = verifyConversationalProjectIdentity,
  activeExportFinder = getActiveConversationalExport
} = {}) {
  return async function POST(request) {
    try {
      if (!isTrustedCustomerOrigin(request, env)) throw new PublicRequestError("This export request must come from the configured Cliponaut origin.", 403);
      const { projectIdentity, revision } = await request.json();
      if (!Number.isInteger(revision) || revision < 1) throw new PublicRequestError("The saved export revision is invalid.");
      const session = await sessionResolver(request);
      if (!session?.subscriber_id) throw new PublicRequestError("Sign in with Google to recover this export.", 401);
      const ownership = projectIdentityVerifier(projectIdentity?.token, session.subscriber_id);
      if (!ownership || ownership.projectId !== projectIdentity?.projectId) throw new PublicRequestError("This project is not available to the signed-in account.", 404);
      const active = await activeExportFinder(session.subscriber_id, { projectId: ownership.projectId, revision });
      return Response.json(active ? { ...safeJobResponse(active.job), accessToken: active.accessToken, existing: true } : { existing: false }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) { return jsonError(error); }
  };
}

export const POST = createConversationalExportRecoveryHandler();
