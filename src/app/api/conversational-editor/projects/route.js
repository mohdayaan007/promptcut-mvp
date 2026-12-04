import { customerSessionToken } from "@/lib/customer-auth";
import { getCustomerSession } from "@/lib/jobs/job-store";
import { createConversationalProjectIdentity } from "@/lib/editor-core/conversational-project-identity";

export const runtime = "nodejs";

function sameOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try { return new URL(origin).host === new URL(request.url).host; } catch { return false; }
}

export function createConversationalProjectIdentityHandler({
  sessionResolver = (request) => getCustomerSession(customerSessionToken(request)),
  identityFactory = createConversationalProjectIdentity
} = {}) {
  return async function POST(request) {
    if (!sameOrigin(request)) return Response.json({ error: "Sign in from Cliponaut to start this project." }, { status: 403 });
    try {
      const session = await sessionResolver(request);
      if (!session?.subscriber_id) return Response.json({ error: "Sign in with Google to start editing. Your selected videos are still available in this browser." }, { status: 401 });
      // Project IDs are generated and signed by the server. Any client-supplied ID is ignored.
      const identity = identityFactory(session.subscriber_id);
      return Response.json({ identity }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      return Response.json({ error: "A secure project identity could not be created. No project data was changed." }, { status: 503 });
    }
  };
}

export const POST = createConversationalProjectIdentityHandler();
