import { validateEditPlan } from "@/lib/editor-core/plan-validator";

function exportSourceId(index) { return `source-${index + 1}`; }

/**
 * Converts browser-local source identities into the server-owned upload
 * catalog. Media bytes remain in IndexedDB until the private multipart upload
 * begins; only the validated edit metadata crosses this boundary.
 */
export function prepareConversationalExport(project) {
  if (!project?.serverIdentity?.projectId || !project?.serverIdentity?.token || !Array.isArray(project.sources) || !Array.isArray(project.timeline) || !project.plan) {
    throw new Error("This saved project is missing the information required for export.");
  }
  const sourceIds = new Map(project.sources.map((source, index) => [source.sourceId, exportSourceId(index)]));
  if (sourceIds.size !== project.sources.length || sourceIds.size < 1 || sourceIds.size > 5) throw new Error("This saved project has invalid source identities.");
  const sourceCatalog = project.sources.map((source, index) => ({
    sourceId: exportSourceId(index), index, ordinal: index + 1, filename: source.name, name: source.name,
    duration: source.duration, width: source.width, height: source.height, hasAudio: Boolean(source.hasAudio)
  }));
  const operations = project.plan.operations.map((operation) => {
    const sourceId = operation.sourceId === undefined ? undefined : sourceIds.get(operation.sourceId);
    if (operation.sourceId !== undefined && !sourceId) throw new Error("The export could not match a saved source video.");
    if (operation.type !== "sequence") return sourceId ? { ...operation, sourceId } : structuredClone(operation);
    const clips = operation.clips.map((clip) => {
      const mapped = sourceIds.get(clip.sourceId);
      if (!mapped) throw new Error("The export could not match a saved timeline clip.");
      return { ...clip, sourceId: mapped };
    });
    return { ...operation, clips };
  });
  const plan = validateEditPlan({ ...project.plan, operations }, { sourceCatalog });
  return {
    projectIdentity: { projectId: project.serverIdentity.projectId, token: project.serverIdentity.token },
    revision: project.revision,
    plan,
    sourceCatalog
  };
}
