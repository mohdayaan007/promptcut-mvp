import { removeOutputInterval, reorderOutputRanges, validateConversationPlan } from "./conversation-state.js";

const NUMBER_WORDS = Object.freeze({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 });

function fail(message) { throw new Error(message); }
function normalizedName(value) { return String(value || "").trim().replace(/[.!?]+$/, "").replace(/^['"]|['"]$/g, "").trim().toLowerCase().replace(/\s+/g, " "); }
function sequenceOf(plan) { return plan.operations.find((operation) => operation.type === "sequence"); }
function timelineDuration(clip) { return clip.end - clip.start; }

function resolveReference(reference, sources, timeline) {
  const value = normalizedName(reference);
  const sourceOrdinal = value.match(/^(?:video\s*(\d+)|source[-\s]?(\d+))$/i);
  if (sourceOrdinal) {
    const ordinal = Number(sourceOrdinal[1] || sourceOrdinal[2]);
    const source = sources.find((candidate) => candidate.ordinal === ordinal || candidate.sourceId === `source-${ordinal}`);
    if (!source) fail(`I couldn't find ${reference} in this project.`);
    return { kind: "source", source };
  }
  const positionalClip = value.match(/^(?:(\d+)(?:st|nd|rd|th)\s+clip|clip\s*(\d+))$/i);
  if (positionalClip) {
    const index = Number(positionalClip[1] || positionalClip[2]) - 1;
    const clip = timeline[index];
    if (!clip) fail(`There is no ${reference} in the current timeline.`);
    return { kind: "clip", clip, index };
  }
  const matches = sources.filter((source) => {
    const name = normalizedName(source.name);
    const stem = name.replace(/\.[^.]+$/, "");
    return value === name || value === stem;
  });
  if (matches.length > 1) fail(`More than one uploaded video matches “${reference}”. Use its Video number or full filename.`);
  if (!matches.length) fail(`I couldn't match “${reference}” to an uploaded video.`);
  return { kind: "source", source: matches[0] };
}

function resolveTimelineIndex(reference, sources, timeline) {
  const resolved = resolveReference(reference, sources, timeline);
  if (resolved.kind === "clip") return resolved.index;
  const matches = timeline.map((clip, index) => clip.sourceId === resolved.source.sourceId ? index : -1).filter((index) => index >= 0);
  if (matches.length !== 1) fail(matches.length ? `“${reference}” appears more than once in the timeline. Use a clip position.` : `“${reference}” is not currently on the timeline.`);
  return matches[0];
}

function projectTimelineFromPlan(plan, priorTimeline) {
  const clipIdBySource = new Map(priorTimeline.map((clip) => [clip.sourceId, clip.clipId]));
  return sequenceOf(plan).clips.map((clip) => {
    const clipId = clipIdBySource.get(clip.sourceId);
    if (!clipId) fail(`A timeline clip lost its stable identity for ${clip.sourceId}.`);
    return { clipId, sourceId: clip.sourceId, start: clip.start, end: clip.end };
  });
}

/** Map the narrow conversational slice onto Cliponaut's existing validated V2 sequence operations. */
export function applyConversationalEdit({ project, prompt, sourceCatalog }) {
  const text = String(prompt || "").trim();
  if (!text) fail("Enter an editing instruction.");
  const clips = project.timeline;

  const trimMatch = text.match(/^(?:remove|trim|cut)\s+(?:the\s+)?first\s+(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:seconds?|secs?)\s+(?:of|from)\s+(.+?)[.!?]*$/i);
  if (trimMatch) {
    const seconds = NUMBER_WORDS[trimMatch[1].toLowerCase()] || Number(trimMatch[1]);
    const targetIndex = resolveTimelineIndex(trimMatch[2], project.sources, clips);
    const target = clips[targetIndex];
    if (!Number.isFinite(seconds) || seconds <= 0 || timelineDuration(target) - seconds < 0.1) {
      fail("That trim would leave the named clip shorter than 0.1 seconds. The project is unchanged.");
    }
    let outputStart = 0;
    for (let index = 0; index < targetIndex; index += 1) outputStart += timelineDuration(clips[index]);
    const plan = removeOutputInterval(project.plan, outputStart, outputStart + seconds, sourceCatalog);
    const validated = validateConversationPlan(plan, sourceCatalog);
    const timeline = projectTimelineFromPlan(validated, clips);
    return {
      plan: validated,
      timeline,
      confirmation: `Removed the first ${seconds} seconds from ${project.sources.find((source) => source.sourceId === target.sourceId).name}. The same source remains on the timeline, and the other clips are unchanged.`
    };
  }

  const moveMatch = text.match(/^(?:move|put|place)\s+(?:the\s+)?(.+?)\s+before\s+(?:the\s+)?(.+?)[.!?]*$/i);
  if (moveMatch) {
    const movingIndex = resolveTimelineIndex(moveMatch[1], project.sources, clips);
    const referenceIndex = resolveTimelineIndex(moveMatch[2], project.sources, clips);
    if (movingIndex === referenceIndex) fail("A clip cannot be moved before itself. The project is unchanged.");
    if (movingIndex < referenceIndex) {
      return { plan: project.plan, timeline: clips, confirmation: `${moveMatch[1]} is already before ${moveMatch[2]} in the current timeline.` };
    }

    let referenceStart = 0;
    for (let index = 0; index < referenceIndex; index += 1) referenceStart += timelineDuration(clips[index]);
    let movingStart = 0;
    for (let index = 0; index < movingIndex; index += 1) movingStart += timelineDuration(clips[index]);
    const movingEnd = movingStart + timelineDuration(clips[movingIndex]);
    const ranges = referenceIndex === 0
      ? { start: movingStart, end: movingEnd, nextStart: 0, nextEnd: timelineDuration(clips[0]) }
      : { start: 0, end: referenceStart, nextStart: movingStart, nextEnd: movingEnd };
    const result = reorderOutputRanges(project.plan, ranges, sourceCatalog);
    const validated = validateConversationPlan(result.plan, sourceCatalog);
    return {
      plan: validated,
      timeline: projectTimelineFromPlan(validated, clips),
      confirmation: `Moved ${project.sources.find((source) => source.sourceId === clips[movingIndex].sourceId).name} before ${project.sources.find((source) => source.sourceId === clips[referenceIndex].sourceId).name}. The source videos were not changed.`
    };
  }

  fail("Try “Remove the first 5 seconds of Video 1” or “Move Video 3 before Video 2”. The project is unchanged.");
}
