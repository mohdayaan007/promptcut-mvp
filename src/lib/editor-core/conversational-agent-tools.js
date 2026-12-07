import { moveSequenceClip, removeOutputInterval, validateConversationPlan } from "./conversation-state.js";
import { createMediaProfile } from "./media-profile.js";
import { FONT_CATALOG } from "@/lib/title-config";
import { titleGraphemes, titleRevealStages } from "@/lib/typography/agentic-title-model";
import { TitleLayoutError, inspectTitleLayouts, titleLayoutPlan } from "@/lib/typography/agentic-title-layout";

const TITLE_POSITIONS = ["top-left", "top-center", "top-right", "upper-third", "center", "center-left", "center-right", "bottom-left", "bottom-center", "bottom-right"];
const TITLE_SIZE_SCHEMA = { anyOf: [{ type: "string", enum: ["small", "medium", "large"] }, { type: "number", minimum: 12, maximum: 200 }] };
const TITLE_RUN_PROPERTIES = {
  text: { type: "string", minLength: 1 }, font: { type: "string", minLength: 1 }, size: TITLE_SIZE_SCHEMA,
  color: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" }, weight: { type: "string", enum: ["regular", "bold"] },
  letterSpacing: { type: "number", minimum: -2, maximum: 12 }
};
const TITLE_RUN_SCHEMA = {
  type: "object",
  properties: TITLE_RUN_PROPERTIES,
  required: ["text"], additionalProperties: false
};
const EXISTING_TITLE_RUN_SCHEMA = {
  type: "object",
  properties: { runId: { type: "string", minLength: 1, maxLength: 100 }, ...TITLE_RUN_PROPERTIES },
  // Legacy layers predate segment identities. The executor requires IDs once
  // a layer has them, while permitting a one-time server migration for old
  // layers that genuinely have none.
  required: ["text"], additionalProperties: false
};
const TITLE_ANIMATION_SCHEMA = {
  type: "object", minProperties: 1, additionalProperties: false,
  properties: {
    entrance: {
      type: "object", additionalProperties: false,
      properties: {
        type: { type: "string", enum: ["fade", "slide", "scale"] }, duration: { type: "number", minimum: 0.05, maximum: 3 },
        direction: { type: "string", enum: ["up", "down"] }, distance: { type: "number", minimum: 0.01, maximum: 0.25 }
      }, required: ["type", "duration"]
    },
    reveal: {
      type: "object", additionalProperties: false,
      properties: { by: { type: "string", enum: ["character", "word"] }, interval: { type: "number", minimum: 0.05, maximum: 5 }, delay: { type: "number", minimum: 0, maximum: 10 } },
      required: ["by", "interval"]
    }
  }
};
const TITLE_STYLE_PROPERTIES = {
  start: { type: "number", minimum: 0 }, end: { type: "number", exclusiveMinimum: 0 }, font: { type: "string", minLength: 1, maxLength: 40 },
  size: TITLE_SIZE_SCHEMA, color: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" }, weight: { type: "string", enum: ["regular", "bold"] },
  position: { type: "string", enum: TITLE_POSITIONS }, x: { type: "number", minimum: 0.02, maximum: 0.98 }, y: { type: "number", minimum: 0.02, maximum: 0.98 },
  zIndex: { type: "integer", minimum: 0, maximum: 100 }, alignment: { type: "string", enum: ["left", "center", "right"] },
  offsetY: { type: "number", minimum: -0.2, maximum: 0.2 }, lineHeight: { type: "number", minimum: 0.8, maximum: 2.2 },
  letterSpacing: { type: "number", minimum: -2, maximum: 12 }, runs: { type: "array", minItems: 1, maxItems: 20, items: TITLE_RUN_SCHEMA },
  animation: TITLE_ANIMATION_SCHEMA
};
const UPDATE_TITLE_STYLE_PROPERTIES = {
  ...TITLE_STYLE_PROPERTIES,
  // A full rich-run replacement must echo identities already returned in
  // context. New layers remain server-assigned below.
  runs: { type: "array", minItems: 1, maxItems: 20, items: EXISTING_TITLE_RUN_SCHEMA }
};
const ADD_TEXT_LAYER_SCHEMA = {
  type: "object", properties: { type: { const: "add_text_layer" }, text: { type: "string", minLength: 1, maxLength: 500 }, ...TITLE_STYLE_PROPERTIES },
  required: ["type", "text", "start", "end", "font"], additionalProperties: false
};
const UPDATE_TEXT_LAYER_SCHEMA = {
  type: "object",
  properties: { type: { const: "update_text_layer" }, layerId: { type: "string", minLength: 1, maxLength: 100 }, set: { type: "object", minProperties: 1, maxProperties: 14, properties: UPDATE_TITLE_STYLE_PROPERTIES, additionalProperties: false } },
  required: ["type", "layerId", "set"], additionalProperties: false
};
const UPDATE_TEXT_RUN_SCHEMA = {
  type: "object",
  properties: {
    type: { const: "update_text_run" }, layerId: { type: "string", minLength: 1, maxLength: 100 }, runId: { type: "string", minLength: 1, maxLength: 100 },
    set: { type: "object", minProperties: 1, maxProperties: 5, properties: { font: { type: "string", minLength: 1, maxLength: 40 }, size: TITLE_SIZE_SCHEMA, color: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" }, weight: { type: "string", enum: ["regular", "bold"] }, letterSpacing: { type: "number", minimum: -2, maximum: 12 } }, additionalProperties: false }
  },
  required: ["type", "layerId", "runId", "set"], additionalProperties: false
};
const UPDATE_TEXT_SPAN_SCHEMA = {
  type: "object",
  properties: {
    type: { const: "update_text_span" }, layerId: { type: "string", minLength: 1, maxLength: 100 }, runId: { type: "string", minLength: 1, maxLength: 100 },
    // Offsets are zero-based, end-exclusive grapheme positions in the exact
    // current text for this run, as supplied in authoritative project context.
    start: { type: "integer", minimum: 0, maximum: 500 }, end: { type: "integer", minimum: 1, maximum: 500 },
    set: { type: "object", minProperties: 1, maxProperties: 6, properties: { text: { type: "string", minLength: 1, maxLength: 500 }, font: { type: "string", minLength: 1, maxLength: 40 }, size: TITLE_SIZE_SCHEMA, color: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" }, weight: { type: "string", enum: ["regular", "bold"] }, letterSpacing: { type: "number", minimum: -2, maximum: 12 } }, additionalProperties: false }
  },
  required: ["type", "layerId", "runId", "start", "end", "set"], additionalProperties: false
};

export const CONVERSATIONAL_AGENT_TOOLS = Object.freeze([Object.freeze({
  name: "apply_project_edits",
  description: "Apply one or more supported edits to the supplied current Cliponaut project. Use stable sourceId values from the project context. Resolve ordinal references against the current timeline order. Reject ambiguity and unsupported edits.",
  input_schema: {
    type: "object",
    properties: {
      operations: {
        type: "array", minItems: 1, maxItems: 5,
        items: { oneOf: [
          { type: "object", properties: { type: { const: "trim_start" }, sourceId: { type: "string", minLength: 1 }, seconds: { type: "number", exclusiveMinimum: 0, maximum: 180 } }, required: ["type", "sourceId", "seconds"], additionalProperties: false },
          { type: "object", properties: { type: { const: "move_before" }, sourceId: { type: "string", minLength: 1 }, beforeSourceId: { type: "string", minLength: 1 } }, required: ["type", "sourceId", "beforeSourceId"], additionalProperties: false },
          { type: "object", properties: { type: { const: "move_after" }, sourceId: { type: "string", minLength: 1 }, afterSourceId: { type: "string", minLength: 1 } }, required: ["type", "sourceId", "afterSourceId"], additionalProperties: false },
          { type: "object", properties: { type: { const: "undo_last_move" } }, required: ["type"], additionalProperties: false },
          ADD_TEXT_LAYER_SCHEMA,
          UPDATE_TEXT_LAYER_SCHEMA,
          UPDATE_TEXT_RUN_SCHEMA,
          UPDATE_TEXT_SPAN_SCHEMA,
          { type: "object", properties: { type: { const: "undo_last_edit" } }, required: ["type"], additionalProperties: false }
        ] }
      }
    }, required: ["operations"], additionalProperties: false
  }
})]);

function fail(message) { throw new Error(message); }
function sequenceOf(plan) { return plan.operations.find((operation) => operation.type === "sequence"); }
function round(value) { return Math.round(value * 1_000_000) / 1_000_000; }

function titleOutputDimensions(plan, sourceCatalog) {
  const sourceById = new Map(sourceCatalog.map((source) => [source.sourceId, source]));
  const sequence = sequenceOf(plan);
  const sourceIds = sequence
    ? [...new Set(sequence.clips.map((clip) => clip.sourceId))]
    : sourceCatalog.map((source) => source.sourceId);
  const media = sourceIds.map((sourceId) => sourceById.get(sourceId));
  if (!media.length || media.some((source) => !Number.isFinite(source?.width) || !Number.isFinite(source?.height) || source.width <= 0 || source.height <= 0)) {
    fail("The project does not have valid output dimensions for typography.");
  }
  const profile = createMediaProfile({ media, exportQuality: "standard" });
  return { width: profile.width, height: profile.height };
}

function validateChangedTitleLayouts(plan, sourceCatalog) {
  const dimensions = titleOutputDimensions(plan, sourceCatalog);
  const titles = plan.operations.filter((operation) => operation.type === "title");
  for (const title of titles) {
    try {
      for (const stage of titleRevealStages(title)) {
        titleLayoutPlan(title, { ...dimensions, visibleUnits: stage.visibleUnits });
      }
    } catch (error) {
      if (error instanceof TitleLayoutError) {
        fail("The requested title cannot fit in this project's output frame. The project is unchanged.");
      }
      throw error;
    }
  }
  const inspection = inspectTitleLayouts(titles, dimensions);
  if (!inspection.valid) fail("The requested title cannot fit in this project's output frame. The project is unchanged.");
  return inspection;
}

function ensureRunIds(runs) {
  return runs.map((run) => run.runId ? run : { ...run, runId: `run-${crypto.randomUUID()}` });
}
function preserveRunIds(runs, existingRuns) {
  const existingIds = new Set((existingRuns || []).map((run) => run.runId).filter(Boolean));
  if (!existingIds.size) return ensureRunIds(runs);
  if (runs.some((run) => !run.runId) || runs.some((run) => !existingIds.has(run.runId))) {
    fail("A full text-layer update must preserve the stable identities of its existing text segments.");
  }
  return runs;
}
function serverRunId() { return `run-${crypto.randomUUID()}`; }
function replaceRunSpan(title, runIndex, operation) {
  const run = title.runs?.[runIndex];
  const graphemes = titleGraphemes(run?.text);
  if (!Number.isInteger(operation.start) || !Number.isInteger(operation.end) || operation.start < 0 || operation.end <= operation.start || operation.end > graphemes.length) {
    fail("The text span must be a non-empty range inside the current segment's grapheme boundaries.");
  }
  const beforeText = graphemes.slice(0, operation.start).join("");
  const targetText = graphemes.slice(operation.start, operation.end).join("");
  const afterText = graphemes.slice(operation.end).join("");
  const replacementText = operation.set.text === undefined ? targetText : operation.set.text;
  if (typeof replacementText !== "string" || !replacementText.length || replacementText.length > 500) {
    fail("The replacement text must be a non-empty bounded string.");
  }
  // Keep the targeted segment's identity. Prefixes and suffixes inherit the
  // exact old style but receive new server identities for later follow-ups.
  const replacements = [
    beforeText ? { ...run, runId: serverRunId(), text: beforeText } : null,
    { ...run, ...operation.set, runId: run.runId, text: replacementText },
    afterText ? { ...run, runId: serverRunId(), text: afterText } : null
  ].filter(Boolean);
  const runs = title.runs.flatMap((entry, index) => index === runIndex ? replacements : [entry]);
  const text = runs.map((entry) => entry.text).join("");
  if (runs.length > 20 || !text.length || text.length > 500) fail("The requested text span would exceed supported title bounds.");
  return { runs, text };
}
function nextTitleLayerOrder(plan) {
  const current = plan.operations.filter((operation) => operation.type === "title");
  const highest = current.reduce((value, title, index) => Math.max(value, Number.isInteger(title.zIndex) ? title.zIndex : index), -1);
  return Math.min(100, highest + 1);
}

function validateProject(project) {
  if (!project || typeof project !== "object" || typeof project.id !== "string" || project.id.length > 100) fail("The current project is invalid.");
  if (!Array.isArray(project.sources) || project.sources.length < 1 || project.sources.length > 5 || !Array.isArray(project.timeline) || !project.plan) fail("The project must contain one to five source videos and a current timeline.");
  const sourceIds = new Set();
  const sourceCatalog = project.sources.map((source, index) => {
    if (!source || typeof source.sourceId !== "string" || !source.sourceId || sourceIds.has(source.sourceId) || typeof source.name !== "string" || !source.name || source.name.length > 255
      || !Number.isFinite(source.duration) || source.duration <= 0 || !Number.isInteger(source.ordinal) || source.ordinal < 1 || source.ordinal > 5) fail("A source video has invalid or duplicate identity metadata.");
    sourceIds.add(source.sourceId);
    return { sourceId: source.sourceId, index, ordinal: source.ordinal, filename: source.name, name: source.name, duration: source.duration, width: source.width, height: source.height, hasAudio: source.hasAudio };
  });
  const timelineIds = new Set();
  for (const clip of project.timeline) {
    if (!clip || typeof clip.clipId !== "string" || !clip.clipId || timelineIds.has(clip.clipId) || !sourceIds.has(clip.sourceId)) fail("The timeline contains an unknown source or duplicate clip identity.");
    timelineIds.add(clip.clipId);
  }
  const plan = validateConversationPlan(project.plan, sourceCatalog);
  const planned = sequenceOf(plan)?.clips || [];
  if (planned.length !== project.timeline.length || planned.some((clip, index) => {
    const timelineClip = project.timeline[index];
    return clip.sourceId !== timelineClip.sourceId || Math.abs(clip.start - timelineClip.start) > 0.001 || Math.abs(clip.end - timelineClip.end) > 0.001;
  })) fail("The current project plan and timeline do not match.");
  return { sourceCatalog, plan };
}

function timelineFromPlan(plan, priorTimeline) {
  const ids = new Map(priorTimeline.map((clip) => [clip.sourceId, clip.clipId]));
  return sequenceOf(plan).clips.map((clip) => {
    const clipId = ids.get(clip.sourceId);
    if (!clipId) fail(`The edit lost stable clip identity for ${clip.sourceId}.`);
    return { clipId, sourceId: clip.sourceId, start: round(clip.start), end: round(clip.end) };
  });
}

function currentIndex(timeline, sourceId) {
  const indexes = timeline.map((clip, index) => clip.sourceId === sourceId ? index : -1).filter((index) => index >= 0);
  if (indexes.length !== 1) fail(indexes.length ? `${sourceId} appears more than once in the current timeline; the edit is ambiguous.` : `${sourceId} is not currently on the timeline.`);
  return indexes[0];
}

function applyMove(plan, timeline, sourceId, targetId, direction, sourceCatalog) {
  if (sourceId === targetId) fail("A clip cannot be moved relative to itself.");
  const from = currentIndex(timeline, sourceId);
  const target = currentIndex(timeline, targetId);
  if (from === target || (direction === "before" && from < target) || (direction === "after" && from > target)) return { plan, timeline, moved: false };
  const to = target;
  const result = moveSequenceClip(plan, from, to, sourceCatalog);
  const nextPlan = validateConversationPlan(result.plan, sourceCatalog);
  const nextTimeline = timelineFromPlan(nextPlan, timeline);
  return { plan: nextPlan, timeline: nextTimeline, moved: true, transitionRemovedCount: result.transitionRemovedCount };
}

function undoLastMove(plan, timeline, history, sourceCatalog) {
  let historyIndex = -1;
  for (let index = history.length - 1; index >= 0; index -= 1) if (history[index]?.type === "move") { historyIndex = index; break; }
  if (historyIndex < 0) fail("There is no previous move to undo. The project is unchanged.");
  const move = history[historyIndex];
  const currentOrder = timeline.map((clip) => clip.sourceId);
  if (!Array.isArray(move.beforeOrder) || move.beforeOrder.length !== currentOrder.length || move.beforeOrder.some((id) => !currentOrder.includes(id))) fail("The saved move cannot be safely undone in the current timeline.");
  let nextPlan = plan;
  let nextTimeline = timeline;
  for (let index = 0; index < move.beforeOrder.length; index += 1) {
    const from = nextTimeline.findIndex((clip) => clip.sourceId === move.beforeOrder[index]);
    if (from !== index) {
      const result = moveSequenceClip(nextPlan, from, index, sourceCatalog);
      nextPlan = validateConversationPlan(result.plan, sourceCatalog);
      nextTimeline = timelineFromPlan(nextPlan, nextTimeline);
    }
  }
  const nextHistory = history.filter((_, index) => index !== historyIndex);
  return { plan: nextPlan, timeline: nextTimeline, history: nextHistory };
}

function restoreTypography(plan, history) {
  const historyIndex = history.findLastIndex((entry) => entry?.type === "typography");
  if (historyIndex < 0) fail("There is no previous typography change to undo.");
  const priorTitles = history[historyIndex].beforeTitles;
  if (!Array.isArray(priorTitles)) fail("The saved typography change cannot be safely undone.");
  const operations = plan.operations.filter((operation) => operation.type !== "title").concat(structuredClone(priorTitles));
  return { plan: { ...plan, operations }, history: history.filter((_, index) => index !== historyIndex) };
}

/** Create a per-request, project-bound edit tool. All changes stay in memory until the browser persists the returned project. */
export function createConversationalProjectTools(inputProject) {
  const { sourceCatalog } = validateProject(inputProject);
  let project = structuredClone(inputProject);
  let plan = validateConversationPlan(project.plan, sourceCatalog);
  let timeline = structuredClone(project.timeline);
  let history = Array.isArray(project.editHistory) ? structuredClone(project.editHistory).slice(-30) : [];
  const applied = [];

  return {
    async apply_project_edits({ operations }) {
      if (!Array.isArray(operations) || !operations.length || operations.length > 5) fail("Provide one to five supported edit operations.");
      // Typography operations append to history before the candidate layout is
      // checked. Keep an independent snapshot so a failed fit cannot leak an
      // undo entry from the rejected candidate.
      const checkpoint = { project, plan, timeline, history: structuredClone(history), appliedCount: applied.length };
      let titleLayoutChanged = false;
      let layoutInspection = null;
      try {
      for (const operation of operations) {
        if (!operation || typeof operation !== "object" || Array.isArray(operation)) fail("An edit operation must be an object.");
        if (operation.type === "trim_start") {
          if (Object.keys(operation).some((key) => !["type", "sourceId", "seconds"].includes(key)) || typeof operation.sourceId !== "string" || !Number.isFinite(operation.seconds) || operation.seconds <= 0 || operation.seconds > 180) fail("The trim request is outside the supported range.");
          const index = currentIndex(timeline, operation.sourceId);
          const target = timeline[index];
          if (target.end - target.start - operation.seconds < 0.1) fail("That trim would leave the clip shorter than 0.1 seconds. The project is unchanged.");
          const outputStart = timeline.slice(0, index).reduce((sum, clip) => sum + clip.end - clip.start, 0);
          const next = removeOutputInterval(plan, outputStart, outputStart + operation.seconds, sourceCatalog);
          plan = validateConversationPlan(next, sourceCatalog);
          timeline = timelineFromPlan(plan, timeline);
          applied.push({ type: "trim_start", sourceId: operation.sourceId, seconds: operation.seconds, status: "applied" });
          continue;
        }
        if (operation.type === "move_before" || operation.type === "move_after") {
          const keys = operation.type === "move_before" ? ["type", "sourceId", "beforeSourceId"] : ["type", "sourceId", "afterSourceId"];
          if (Object.keys(operation).some((key) => !keys.includes(key)) || typeof operation.sourceId !== "string" || typeof operation[keys[2]] !== "string") fail("The move request is invalid.");
          const beforeOrder = timeline.map((clip) => clip.sourceId);
          const result = applyMove(plan, timeline, operation.sourceId, operation[keys[2]], operation.type === "move_before" ? "before" : "after", sourceCatalog);
          if (result.moved) {
            plan = result.plan;
            timeline = result.timeline;
            history.push({ type: "move", beforeOrder, afterOrder: timeline.map((clip) => clip.sourceId), at: new Date().toISOString() });
          }
          applied.push({ type: operation.type, sourceId: operation.sourceId, targetSourceId: operation[keys[2]], status: result.moved ? "applied" : "already_in_position", transitionRemovedCount: result.transitionRemovedCount || 0 });
          continue;
        }
        if (operation.type === "undo_last_move" && Object.keys(operation).length === 1) {
          const undone = undoLastMove(plan, timeline, history, sourceCatalog);
          plan = undone.plan;
          timeline = undone.timeline;
          history = undone.history;
          applied.push({ type: "undo_last_move", status: "applied" });
          continue;
        }
        if (operation.type === "add_text_layer") {
          const allowed = ["type", "text", "start", "end", "font", "size", "color", "weight", "position", "x", "y", "zIndex", "alignment", "offsetY", "lineHeight", "letterSpacing", "runs", "animation"];
          if (Object.keys(operation).some((key) => !allowed.includes(key))) fail("The title request contains unsupported fields.");
          if (operation.runs?.some((run) => run?.runId !== undefined)) fail("Text segment identities are assigned by the server when a layer is created.");
          const duration = timeline.reduce((sum, clip) => sum + clip.end - clip.start, 0);
          if (operation.end > duration || operation.end <= operation.start) fail("Title timing must fall inside the current edited composition.");
          const beforeTitles = plan.operations.filter((item) => item.type === "title").map((item) => structuredClone(item));
          const rawRuns = operation.runs || [{ text: operation.text }];
          const title = {
            ...operation, layerId: `title-${crypto.randomUUID()}`, type: "title", position: operation.position || "upper-third",
            size: operation.size ?? "medium", color: operation.color || "#FFFFFF", weight: operation.weight || "regular",
            alignment: operation.alignment || "center", offsetY: operation.offsetY ?? 0,
            zIndex: operation.zIndex ?? nextTitleLayerOrder(plan), runs: ensureRunIds(rawRuns)
          };
          const nextPlan = validateConversationPlan({ ...plan, operations: [...plan.operations, title] }, sourceCatalog);
          if (nextPlan.operations.filter((item) => item.type === "title").length > 20) fail("A project can contain at most 20 timed text layers.");
          history.push({ type: "typography", layerId: title.layerId, beforeTitles, afterTitles: nextPlan.operations.filter((item) => item.type === "title"), at: new Date().toISOString() });
          plan = nextPlan;
          titleLayoutChanged = true;
          applied.push({ type: "add_text_layer", layerId: title.layerId, text: title.text, start: title.start, end: title.end, status: "applied" });
          continue;
        }
        if (operation.type === "update_text_layer") {
          const setAllowed = ["start", "end", "font", "size", "color", "weight", "position", "x", "y", "zIndex", "alignment", "offsetY", "lineHeight", "letterSpacing", "runs", "animation"];
          if (Object.keys(operation).some((key) => !["type", "layerId", "set"].includes(key)) || typeof operation.layerId !== "string" || !operation.set || typeof operation.set !== "object" || Array.isArray(operation.set) || !Object.keys(operation.set).length || Object.keys(operation.set).some((key) => !setAllowed.includes(key))) fail("The title update is invalid.");
          const titleIndex = plan.operations.findIndex((item) => item.type === "title" && item.layerId === operation.layerId);
          if (titleIndex < 0) fail("That text layer is no longer in the current project.");
          const beforeTitles = plan.operations.filter((item) => item.type === "title").map((item) => structuredClone(item));
          const operations = [...plan.operations];
          operations[titleIndex] = {
            ...operations[titleIndex], ...operation.set,
            ...(operation.set.runs ? { runs: preserveRunIds(operation.set.runs, operations[titleIndex].runs) } : {})
          };
          const duration = timeline.reduce((sum, clip) => sum + clip.end - clip.start, 0);
          const updated = operations[titleIndex];
          if (updated.start < 0 || updated.end > duration || updated.end <= updated.start) fail("Updated title timing must fall inside the current edited composition.");
          plan = validateConversationPlan({ ...plan, operations }, sourceCatalog);
          history.push({ type: "typography", layerId: operation.layerId, beforeTitles, afterTitles: plan.operations.filter((item) => item.type === "title"), at: new Date().toISOString() });
          titleLayoutChanged = true;
          applied.push({ type: "update_text_layer", layerId: operation.layerId, text: updated.text, status: "applied" });
          continue;
        }
        if (operation.type === "update_text_run") {
          const allowed = ["type", "layerId", "runId", "set"];
          const setAllowed = ["font", "size", "color", "weight", "letterSpacing"];
          if (Object.keys(operation).some((key) => !allowed.includes(key)) || typeof operation.layerId !== "string" || typeof operation.runId !== "string"
            || !operation.set || typeof operation.set !== "object" || Array.isArray(operation.set) || !Object.keys(operation.set).length
            || Object.keys(operation.set).some((key) => !setAllowed.includes(key))) fail("The text run update is invalid.");
          const titleIndex = plan.operations.findIndex((item) => item.type === "title" && item.layerId === operation.layerId);
          if (titleIndex < 0) fail("That text layer is no longer in the current project.");
          const title = plan.operations[titleIndex];
          const runIndex = (title.runs || []).findIndex((run) => run.runId === operation.runId);
          if (runIndex < 0) fail("That text segment is no longer in the current layer.");
          const beforeTitles = plan.operations.filter((item) => item.type === "title").map((item) => structuredClone(item));
          const runs = title.runs.map((run, index) => index === runIndex ? { ...run, ...operation.set } : run);
          const operations = [...plan.operations];
          operations[titleIndex] = { ...title, runs };
          plan = validateConversationPlan({ ...plan, operations }, sourceCatalog);
          history.push({ type: "typography", layerId: operation.layerId, runId: operation.runId, beforeTitles, afterTitles: plan.operations.filter((item) => item.type === "title"), at: new Date().toISOString() });
          titleLayoutChanged = true;
          applied.push({ type: "update_text_run", layerId: operation.layerId, runId: operation.runId, text: title.text, status: "applied" });
          continue;
        }
        if (operation.type === "update_text_span") {
          const allowed = ["type", "layerId", "runId", "start", "end", "set"];
          const setAllowed = ["text", "font", "size", "color", "weight", "letterSpacing"];
          if (Object.keys(operation).some((key) => !allowed.includes(key)) || typeof operation.layerId !== "string" || typeof operation.runId !== "string"
            || !operation.set || typeof operation.set !== "object" || Array.isArray(operation.set) || !Object.keys(operation.set).length
            || Object.keys(operation.set).some((key) => !setAllowed.includes(key))) fail("The text span update is invalid.");
          const titleIndex = plan.operations.findIndex((item) => item.type === "title" && item.layerId === operation.layerId);
          if (titleIndex < 0) fail("That text layer is no longer in the current project.");
          const title = plan.operations[titleIndex];
          const runIndex = (title.runs || []).findIndex((run) => run.runId === operation.runId);
          if (runIndex < 0) fail("That text segment is no longer in the current layer.");
          const beforeTitles = plan.operations.filter((item) => item.type === "title").map((item) => structuredClone(item));
          const changed = replaceRunSpan(title, runIndex, operation);
          const operations = [...plan.operations];
          operations[titleIndex] = { ...title, ...changed };
          plan = validateConversationPlan({ ...plan, operations }, sourceCatalog);
          history.push({ type: "typography", layerId: operation.layerId, runId: operation.runId, beforeTitles, afterTitles: plan.operations.filter((item) => item.type === "title"), at: new Date().toISOString() });
          titleLayoutChanged = true;
          applied.push({ type: "update_text_span", layerId: operation.layerId, runId: operation.runId, start: operation.start, end: operation.end, text: changed.text, status: "applied" });
          continue;
        }
        if (operation.type === "undo_last_edit" && Object.keys(operation).length === 1) {
          const last = history.at(-1);
          if (!last) fail("There is no previous edit to undo.");
          if (last.type === "typography") {
            const restored = restoreTypography(plan, history);
            plan = validateConversationPlan(restored.plan, sourceCatalog);
            history = restored.history;
            titleLayoutChanged = true;
            applied.push({ type: "undo_last_edit", reverted: "typography", layerId: last.layerId, status: "applied" });
          } else if (last.type === "move") {
            const undone = undoLastMove(plan, timeline, history, sourceCatalog);
            plan = undone.plan;
            timeline = undone.timeline;
            history = undone.history;
            applied.push({ type: "undo_last_edit", reverted: "move", status: "applied" });
          } else fail("The latest project change cannot be safely undone.");
          continue;
        }
        fail(`The requested operation “${String(operation.type || "unknown").slice(0, 40)}” is not supported.`);
      }
      if (titleLayoutChanged) {
        const measured = validateChangedTitleLayouts(plan, sourceCatalog);
        const changedLayerIds = [...new Set(applied.slice(checkpoint.appliedCount)
          .filter((entry) => ["add_text_layer", "update_text_layer", "update_text_run", "update_text_span", "undo_last_edit"].includes(entry.type))
          .map((entry) => entry.layerId)
          .filter(Boolean))];
        layoutInspection = { ...measured, changedLayerIds };
      }
      const titleLayers = plan.operations.filter((item) => item.type === "title");
      const selectedChange = applied.findLast((item) => ["add_text_layer", "update_text_layer", "update_text_run", "update_text_span"].includes(item.type));
      const requestedSelection = selectedChange?.layerId || project.selectedTextLayerId;
      const selectedTextLayerId = titleLayers.some((item) => item.layerId === requestedSelection) ? requestedSelection : titleLayers[0]?.layerId || null;
      project = { ...project, plan, timeline, editHistory: history, selectedTextLayerId };
      return {
        applied: structuredClone(applied), project: structuredClone(project),
        ...(layoutInspection ? { layoutInspection: structuredClone(layoutInspection) } : {})
      };
      } catch (error) {
        project = checkpoint.project;
        plan = checkpoint.plan;
        timeline = checkpoint.timeline;
        history = checkpoint.history;
        applied.length = checkpoint.appliedCount;
        throw error;
      }
    }
  };
}

export function summarizeConversationalEditResult(applied, project) {
  if (!Array.isArray(applied) || !applied.length) fail("No edit was executed.");
  const labels = new Map(project.sources.map((source) => [source.sourceId, source.name]));
  return applied.map((operation) => {
    if (operation.type === "trim_start") return `Removed the first ${operation.seconds} seconds from ${labels.get(operation.sourceId)}.`;
    if (operation.type === "move_before") return operation.status === "already_in_position" ? `${labels.get(operation.sourceId)} is already before ${labels.get(operation.targetSourceId)}.` : `Moved ${labels.get(operation.sourceId)} before ${labels.get(operation.targetSourceId)}.`;
    if (operation.type === "move_after") return operation.status === "already_in_position" ? `${labels.get(operation.sourceId)} is already after ${labels.get(operation.targetSourceId)}.` : `Moved ${labels.get(operation.sourceId)} after ${labels.get(operation.targetSourceId)}.`;
    if (operation.type === "undo_last_move") return "Undid the last move and kept the current source trims.";
    if (operation.type === "add_text_layer") return `Added “${operation.text}” from ${operation.start.toFixed(2)}s to ${operation.end.toFixed(2)}s.`;
    if (operation.type === "update_text_layer") return `Updated the existing title “${operation.text}”.`;
    if (operation.type === "update_text_run") return `Updated only the selected segment in “${operation.text}”.`;
    if (operation.type === "update_text_span") return `Updated only the selected text span in “${operation.text}”.`;
    if (operation.type === "undo_last_edit") return operation.reverted === "typography" ? "Undid the last typography change. The title, footage, and other edits remain." : "Undid the last timeline move.";
    return "Applied a supported edit.";
  }).join(" ");
}

export function inspectConversationalTypographyLayout(project) {
  const sourceCatalog = project.sources.map((source) => ({ sourceId: source.sourceId, width: source.width, height: source.height }));
  return inspectTitleLayouts((project.plan.operations || []).filter((operation) => operation.type === "title"), titleOutputDimensions(project.plan, sourceCatalog));
}

export function conversationalAgentContext(project) {
  const sources = project.sources.map(({ sourceId, ordinal, name, duration, width, height, hasAudio }) => ({ sourceId, ordinal, filename: name, durationSeconds: duration, width, height, hasAudio }));
  const recentHistory = (Array.isArray(project.messages) ? project.messages : []).slice(-12).map(({ role, text }) => ({ role, text: String(text || "").slice(0, 1000) }));
  let typographyLayoutInspection = null;
  try {
    const measured = inspectConversationalTypographyLayout(project);
    typographyLayoutInspection = {
      output: measured.output,
      titles: measured.titles.map(({ layerId, lineCount, revealStageCount, fittedScale, safeFrameViolations }) => ({ layerId, lineCount, revealStageCount, fittedScale, safeFrameViolations })),
      overlaps: measured.overlaps,
      correctionRecommended: measured.correctionRecommended
    };
  } catch {
    // A malformed legacy title is rejected by the actual edit boundary; do
    // not make context construction itself hide the rest of a valid project.
  }
  return {
    projectId: project.id,
    revision: project.revision,
    sources,
    currentTimeline: project.timeline.map((clip, index) => ({ position: index + 1, clipId: clip.clipId, sourceId: clip.sourceId, sourceIn: clip.start, sourceOut: clip.end, durationSeconds: round(clip.end - clip.start), filename: project.sources.find((source) => source.sourceId === clip.sourceId)?.name })),
    currentPlan: project.plan,
    selectedTextLayerId: project.selectedTextLayerId || null,
    typographyFontCatalog: Object.values(FONT_CATALOG).map(({ id, family, weights, tags }) => ({ id, family, weights, tags })),
    typographyLayoutInspection,
    textSpanIndexing: "update_text_span uses zero-based, end-exclusive grapheme offsets within the exact current text of its run.",
    textLayers: (project.plan.operations || []).filter((operation) => operation.type === "title").map(({ layerId, text, start, end, font, size, color, weight, position, x, y, zIndex, alignment, offsetY, lineHeight, letterSpacing, animation, runs }) => ({
      layerId, text, start, end, font, size, color, weight, position, x, y, zIndex, alignment, offsetY, lineHeight, letterSpacing, animation,
      runs: (runs || []).map((run) => ({ ...run, graphemeCount: titleGraphemes(run.text).length }))
    })),
    editHistory: Array.isArray(project.editHistory) ? project.editHistory.slice(-20) : [],
    recentConversation: recentHistory
  };
}
