import { claudeProjectAgentFailureDetails, runClaudeProjectEditingAgent } from "@/lib/editor-core/claude-editing-agent";
import { conversationalAgentContext, createConversationalProjectTools, inspectConversationalTypographyLayout, summarizeConversationalEditResult } from "@/lib/editor-core/conversational-agent-tools";
import { verifyConversationalProjectIdentity } from "@/lib/editor-core/conversational-project-identity";
import { applyConversationalEdit } from "@/lib/editor-core/conversational-edit";
import { MAX_VIDEO_COUNT } from "@/lib/media/media-config";
import { customerSessionToken } from "@/lib/customer-auth";
import { getCustomerSession } from "@/lib/jobs/job-store";
import { isTrustedCustomerOrigin } from "@/lib/customer-request-origin";
import { createClaudeSpendingLedger } from "@/lib/editor-core/claude-spending-ledger";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 100_000;

function responseError(message, status = 400) { return Response.json({ error: message }, { status }); }

function logAgentFailure(logger, error) {
  const details = claudeProjectAgentFailureDetails(error);
  // Do not log an Error object: it can contain private provider content. These fields are allowlisted above.
  logger?.error?.(JSON.stringify({ event: "cliponaut_agent_failure", ...details }));
  return details;
}

function agentFailureResponse(error, logger) {
  const details = logAgentFailure(logger, error);
  const { runId, ...diagnostic } = details;
  return Response.json({
    error: "Claude editing could not complete this request. Any provider usage or open reservation remains recorded; no edit was returned.",
    diagnostic
  }, { status: 503 });
}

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
  spendingLedger = createClaudeSpendingLedger(),
  sessionResolver = (request) => getCustomerSession(customerSessionToken(request)),
  projectIdentityVerifier = verifyConversationalProjectIdentity,
  logger = console
} = {}) {
  return async function POST(request) {
    try {
      if (!isTrustedCustomerOrigin(request, env)) return responseError("This project request must come from the configured Cliponaut origin.", 403);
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

      // Paid inference is restricted to one server-configured Cliponaut account.
      // Browser fields such as provider, model, approval, cost or owner are ignored.
      const founderClaudeEnabled = env.CLIPONAUT_CLAUDE_FOUNDER_TEST_ENABLED === "true"
        && env.CLIPONAUT_CLAUDE_SPEND_APPROVED === "true"
        && env.CLIPONAUT_CLAUDE_MAX_USD === "1"
        && typeof env.CLIPONAUT_CLAUDE_FOUNDER_SUBSCRIBER_ID === "string"
        && session.subscriber_id === env.CLIPONAUT_CLAUDE_FOUNDER_SUBSCRIBER_ID;
      if (!founderClaudeEnabled) {
        try { return Response.json(fallbackEdit(project, prompt.trim())); }
        catch {
          return responseError("Claude interpretation is unavailable for this account. AI was not called and the project is unchanged.", 503);
        }
      }
      const tools = createConversationalProjectTools(project);
      let result;
      try {
        result = await agentRunner({ prompt: prompt.trim(), context: conversationalAgentContext(project), tools, ownerSubscriberId: session.subscriber_id, serverProjectId: ownership.projectId, env, spendingLedger });
      } catch (error) {
        return agentFailureResponse(error, logger);
      }
      const successful = (result?.toolResults || []).filter((entry) => entry && Array.isArray(entry.applied) && entry.project);
      if (!successful.length) {
        try {
          await spendingLedger.recordRunResult({ ownerSubscriberId: session.subscriber_id, runId: result.runId, serverProjectId: ownership.projectId, operations: [] });
        } catch (error) {
          return agentFailureResponse(error, logger);
        }
        return Response.json({ project, confirmation: "I couldn't safely apply an edit. Please clarify the source or supported change you want. The project is unchanged.", mode: "claude_agent_no_edit", edited: false });
      }
      const executed = successful.at(-1);
      // A later non-typography operation must not hide an earlier provisional
      // title result. Reinspect the final in-memory project when this run
      // touched typography, before the browser can persist any revision.
      let finalTypographyInspection = null;
      if (successful.some((entry) => entry.layoutInspection)) {
        try {
          finalTypographyInspection = inspectConversationalTypographyLayout(executed.project);
        } catch {
          try {
            await spendingLedger.recordRunResult({ ownerSubscriberId: session.subscriber_id, runId: result.runId, serverProjectId: ownership.projectId, operations: [] });
          } catch (error) {
            return agentFailureResponse(error, logger);
          }
          return Response.json({
            project,
            confirmation: "I could not safely verify the typography layout. The saved project is unchanged.",
            mode: "claude_agent_no_edit",
            edited: false
          });
        }
      }
      // An unsafe or colliding typography candidate is provisional only. The
      // project agent receives the structured finding in its tool result and
      // gets a bounded chance to correct it. If it stops or its follow-up is
      // rejected, do not leak that candidate into browser persistence.
      if (finalTypographyInspection && (!finalTypographyInspection.valid || finalTypographyInspection.correctionRecommended)) {
        try {
          await spendingLedger.recordRunResult({ ownerSubscriberId: session.subscriber_id, runId: result.runId, serverProjectId: ownership.projectId, operations: [] });
        } catch (error) {
          return agentFailureResponse(error, logger);
        }
        return Response.json({
          project,
          confirmation: "I could not safely finish the typography layout correction. The saved project is unchanged.",
          mode: "claude_agent_no_edit",
          edited: false
        });
      }
      try {
        const operationTypes = successful.flatMap((entry) => entry.applied.map((operation) => operation?.type).filter(Boolean));
        await spendingLedger.recordRunResult({ ownerSubscriberId: session.subscriber_id, runId: result.runId, serverProjectId: ownership.projectId, operations: operationTypes });
      } catch (error) {
        return agentFailureResponse(error, logger);
      }
      const confirmation = summarizeConversationalEditResult(executed.applied, executed.project);
      return Response.json({ project: executed.project, timeline: executed.project.timeline, plan: executed.project.plan, confirmation, mode: "claude_agent", edited: true });
    } catch (error) {
      return responseError(error instanceof Error ? error.message : "This instruction could not be applied.", 400);
    }
  };
}

export const POST = createConversationalEditHandler();
