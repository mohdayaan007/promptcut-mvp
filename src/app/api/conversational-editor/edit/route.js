import { runClaudeProjectEditingAgent } from "@/lib/editor-core/claude-editing-agent";
import { conversationalAgentContext, createConversationalProjectTools, summarizeConversationalEditResult } from "@/lib/editor-core/conversational-agent-tools";
import { verifyConversationalProjectIdentity } from "@/lib/editor-core/conversational-project-identity";
import { applyConversationalEdit } from "@/lib/editor-core/conversational-edit";
import { MAX_VIDEO_COUNT } from "@/lib/media/media-config";
import { customerSessionToken } from "@/lib/customer-auth";
import { getCustomerSession } from "@/lib/jobs/job-store";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 100_000;

function sameOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try { return new URL(origin).host === new URL(request.url).host; } catch { return false; }
}

function responseError(message, status = 400) { return Response.json({ error: message }, { status }); }

function fallbackEdit(project, prompt) {
  const sourceCatalog = project.sources.map((source, index) => ({ sourceId: source.sourceId, index, ordinal: source.ordinal, filename: source.name, name: source.name, duration: source.duration, width: source.width, height: source.height, hasAudio: source.hasAudio }));
  const edit = applyConversationalEdit({ project, prompt, sourceCatalog });
  const priorOrder = project.timeline.map((clip) => clip.sourceId);
  const nextOrder = edit.timeline.map((clip) => clip.sourceId);
  const editHistory = Array.isArray(project.editHistory) ? [...project.editHistory] : [];
  if (priorOrder.some((sourceId, index) => nextOrder[index] !== sourceId)) editHistory.push({ type: "move", beforeOrder: priorOrder, afterOrder: nextOrder, at: new Date().toISOString() });
  const nextProject = { ...project, plan: edit.plan, timeline: edit.timeline, editHistory: editHistory.slice(-30) };
  return { project: nextProject, confirmation: edit.confirmation, mode: "deterministic_fallback" };
}

export function createConversationalEditHandler({
  env = process.env,
  agentRunner = runClaudeProjectEditingAgent,
  sessionResolver = (request) => getCustomerSession(customerSessionToken(request)),
  projectIdentityVerifier = verifyConversationalProjectIdentity
} = {}) {
  return async function POST(request) {
    try {
      if (!sameOrigin(request)) return responseError("This project request must come from the same browser origin.", 403);
      const rawBody = await request.text();
      if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) return responseError("The current project request exceeds the 100 KB limit.", 413);
      let body;
      try { body = JSON.parse(rawBody); } catch { return responseError("The project request is not valid JSON."); }
      const { project, prompt } = body || {};
      const session = await sessionResolver(request);
      if (!session?.subscriber_id) return responseError("Sign in with Google to edit this project.", 401);
      if (!project || !Array.isArray(project.sources) || project.sources.length < 1 || project.sources.length > MAX_VIDEO_COUNT || !Array.isArray(project.timeline) || !project.plan || typeof prompt !== "string") {
        return responseError("The saved project must contain between one and five source videos, a current timeline, and a valid instruction.");
      }
      if (!prompt.trim() || prompt.length > 500) return responseError("Enter an editing instruction under 500 characters.");
      const ownership = projectIdentityVerifier(project.serverIdentity?.token, session.subscriber_id);
      if (!ownership || ownership.projectId !== project.serverIdentity?.projectId) return responseError("This project is not available to the signed-in account.", 404);

      // Public inference is a server-only opt-in. Browser fields such as provider,
      // model, or spending approval are never read here.
      if (env.CLIPONAUT_PUBLIC_CLAUDE_ENABLED !== "true") {
        try { return Response.json(fallbackEdit(project, prompt.trim())); }
        catch {
          return responseError("AI editing is disabled for the public beta. No provider request was made and the project is unchanged.", 503);
        }
      }
      const tools = createConversationalProjectTools(project);
      let result;
      try {
        result = await agentRunner({ prompt: prompt.trim(), context: conversationalAgentContext(project), tools, env });
      } catch (error) {
        const message = error instanceof Error ? error.message : "The editing agent could not process this request.";
        if (message.startsWith("Claude preflight blocked:")) {
          try { return Response.json(fallbackEdit(project, prompt.trim())); }
          catch {
            return responseError("AI editing is unavailable because Claude is not configured and approved, and this request is outside the supported local trim/reorder edits. Nothing was changed.", 503);
          }
        }
        return responseError(message, 503);
      }
      const successful = (result?.toolResults || []).filter((entry) => entry && Array.isArray(entry.applied) && entry.project);
      if (!successful.length) {
        return responseError("No supported edit was executed. The saved project is unchanged.", 422);
      }
      const executed = successful.at(-1);
      const confirmation = summarizeConversationalEditResult(executed.applied, executed.project);
      return Response.json({ project: executed.project, timeline: executed.project.timeline, plan: executed.project.plan, confirmation, mode: "claude_agent", model: result.model || null, usage: result.usage || null });
    } catch (error) {
      return responseError(error instanceof Error ? error.message : "This instruction could not be applied.", 400);
    }
  };
}

export const POST = createConversationalEditHandler();
