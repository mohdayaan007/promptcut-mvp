import { createEditPlan, validateOutputTimestampRange } from "@/lib/editor-core/edit-plan";
import { validateEditPlan } from "@/lib/editor-core/plan-validator";

const STYLE_TYPES = new Set(["color_grade", "style_profile", "visual_adjustment", "reference_style_treatment"]);
const REPLACE_ON_FOLLOW_UP_TYPES = new Set(["crop", "fade", "speed", "captions"]);

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function fullSequence(sourceCatalog) {
  return sourceCatalog.map((source) => ({ sourceId: source.sourceId, start: 0, end: source.duration }));
}

function sliceSequence(clips, start, end = Infinity) {
  let offset = 0;
  return clips.flatMap((clip) => {
    const duration = clip.end - clip.start;
    const from = Math.max(0, start - offset);
    const to = Math.min(duration, end - offset);
    offset += duration;
    return to > from ? [{ ...clip, start: clip.start + from, end: clip.start + to }] : [];
  });
}

function removeOutputRange(clips, start, end) {
  let offset = 0;
  return clips.flatMap((clip) => {
    const duration = clip.end - clip.start;
    const from = Math.max(0, Math.min(duration, start - offset));
    const to = Math.max(0, Math.min(duration, end - offset));
    offset += duration;
    if (to <= 0 || from >= duration) return [clip];
    const retained = [];
    if (from > 0) retained.push({ ...clip, end: clip.start + from });
    if (to < duration) retained.push({ ...clip, start: clip.start + to });
    return retained;
  });
}

function outputDuration(clips) {
  return clips.reduce((total, clip) => total + clip.end - clip.start, 0);
}

function outputPieces(clips) {
  let outputStart = 0;
  return clips.map((clip) => {
    const outputEnd = outputStart + clip.end - clip.start;
    const piece = { ...clip, outputStart, outputEnd };
    outputStart = outputEnd;
    return piece;
  });
}

function splitOutputRange(clips, start, end) {
  return sliceSequence(clips, start, end).filter((clip) => clip.end > clip.start);
}

function remapOutputTime(segments, start, end, label) {
  const segment = segments.find((candidate) => start >= candidate.oldStart - 0.001 && end <= candidate.oldEnd + 0.001);
  if (!segment) throw new Error(`That reorder would split ${label}. Make the move boundaries align with the existing ${label}.`);
  // The validator correctly rejects real narration overlap. Normalize only
  // sub-microsecond binary-float residue at a moved boundary so adjacent
  // segments do not become a fake overlap after addition.
  return Math.round((segment.newStart + Math.max(0, start - segment.oldStart)) * 1_000_000) / 1_000_000;
}

function remapNarrationForReorder(plan, segments) {
  return plan.operations.map((operation) => {
    if (operation?.type !== "narration") return operation;
    const clips = operation.clips.map((clip) => {
      const duration = clip.end - clip.start;
      return { ...clip, outputStart: remapOutputTime(segments, clip.outputStart, clip.outputStart + duration, "a narration segment") };
    }).sort((left, right) => left.outputStart - right.outputStart || left.start - right.start);
    for (let index = 1; index < clips.length; index += 1) {
      const priorEnd = clips[index - 1].outputStart + clips[index - 1].end - clips[index - 1].start;
      // Preserve a contiguous boundary exactly as the validator sees it. This
      // changes neither selected audio nor perceptible timing; it only avoids
      // a binary representation of 7.3 being microscopically less than a
      // prior computed 7.3 end.
      if (clips[index].outputStart < priorEnd && priorEnd - clips[index].outputStart < 0.000001) clips[index].outputStart = priorEnd;
    }
    return {
      ...operation,
      clips
    };
  });
}

function remapTransitionsForReorder(operations, oldPieces, newPieces) {
  const oldBoundaries = oldPieces.slice(0, -1).map((piece) => piece.outputEnd);
  const newBoundaries = newPieces.slice(0, -1).map((piece) => piece.outputEnd);
  const next = [];
  for (const operation of operations) {
    if (operation?.type !== "hyperframes_transition") { next.push(operation); continue; }
    const oldBoundary = oldBoundaries[operation.afterClip - 1];
    if (!Number.isFinite(oldBoundary)) throw new Error("The current edit has an invalid transition");
    // A transition belongs to a cut, not simply a timestamp. Retain it only
    // when the same source-local pieces remain adjacent in the same order.
    const candidate = newPieces.findIndex((piece, index) => index < newPieces.length - 1 &&
      piece.sourceId === oldPieces[operation.afterClip - 1].sourceId &&
      Math.abs(piece.start - oldPieces[operation.afterClip - 1].start) < 0.001 &&
      Math.abs(piece.end - oldPieces[operation.afterClip - 1].end) < 0.001 &&
      newPieces[index + 1].sourceId === oldPieces[operation.afterClip].sourceId &&
      Math.abs(newPieces[index + 1].start - oldPieces[operation.afterClip].start) < 0.001 &&
      Math.abs(newPieces[index + 1].end - oldPieces[operation.afterClip].end) < 0.001);
    if (candidate >= 0) next.push({ ...operation, afterClip: candidate + 1 });
  }
  return { operations: next, removedCount: operations.filter((operation) => operation?.type === "hyperframes_transition").length - next.filter((operation) => operation?.type === "hyperframes_transition").length, oldBoundaries, newBoundaries };
}

/**
 * Moves two explicit, non-overlapping output intervals to the front of an
 * existing V2 sequence. Source-local ranges are retained verbatim; only the
 * assembled order and narration output offsets change. Captions are derived
 * later from immutable transcript evidence and therefore follow this updated
 * plan rather than retaining stale output timestamps.
 */
export function reorderOutputRanges(plan, { start, end, nextStart, nextEnd }, sourceCatalog) {
  const { next, clips } = visibleSequence(plan, sourceCatalog);
  const total = outputDuration(clips);
  for (const [rangeStart, rangeEnd] of [[start, end], [nextStart, nextEnd]]) {
    try { validateOutputTimestampRange({ start: rangeStart, end: rangeEnd, duration: total }); }
    catch (error) { throw new Error(error.message.replace("uploaded video", "current edit")); }
  }
  if (!(end <= nextStart || nextEnd <= start)) throw new Error("The two moved ranges overlap. Please use two separate, non-overlapping sections.");

  const selections = [{ start, end }, { start: nextStart, end: nextEnd }];
  const orderedSelections = [...selections].sort((left, right) => left.start - right.start);
  const remaining = [];
  let cursor = 0;
  for (const selection of orderedSelections) {
    remaining.push(...splitOutputRange(clips, cursor, selection.start));
    cursor = selection.end;
  }
  remaining.push(...splitOutputRange(clips, cursor, total));
  const reordered = [
    ...splitOutputRange(clips, start, end),
    ...splitOutputRange(clips, nextStart, nextEnd),
    ...remaining
  ];
  if (!reordered.length || Math.abs(outputDuration(reordered) - total) > 0.001) throw new Error("That reorder could not preserve the current edit timeline");

  const oldPieces = outputPieces(clips);
  const oldSegments = [
    { oldStart: start, oldEnd: end, newStart: 0 },
    { oldStart: nextStart, oldEnd: nextEnd, newStart: end - start }
  ];
  let newCursor = (end - start) + (nextEnd - nextStart);
  for (const part of [{ start: 0, end: orderedSelections[0].start }, ...orderedSelections.map((selection, index) => ({ start: selection.end, end: orderedSelections[index + 1]?.start ?? total }))]) {
    if (part.end <= part.start) continue;
    oldSegments.push({ oldStart: part.start, oldEnd: part.end, newStart: newCursor });
    newCursor += part.end - part.start;
  }
  const withNarration = remapNarrationForReorder(next, oldSegments);
  const newPieces = outputPieces(reordered);
  const transitions = remapTransitionsForReorder(withNarration, oldPieces, newPieces);
  const sequence = { type: "sequence", clips: reordered };
  return {
    plan: { ...next, version: "2", operations: [sequence, ...transitions.operations.filter((operation) => !["sequence", "trim", "merge"].includes(operation?.type))] },
    transitionRemovedCount: transitions.removedCount
  };
}

/** Reorder whole current timeline clips while retaining source-local ranges and remapping time-bound operations. */
export function moveSequenceClip(plan, fromIndex, toIndex, sourceCatalog) {
  const { next, clips } = visibleSequence(plan, sourceCatalog);
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex) || fromIndex < 0 || toIndex < 0 || fromIndex >= clips.length || toIndex >= clips.length) {
    throw new Error("That clip position is outside the current timeline.");
  }
  if (fromIndex === toIndex) return { plan: next, transitionRemovedCount: 0 };
  const reordered = [...clips];
  const [moving] = reordered.splice(fromIndex, 1);
  reordered.splice(toIndex, 0, moving);
  const oldPieces = outputPieces(clips);
  let newCursor = 0;
  const newPieces = reordered.map((clip) => {
    const piece = { ...clip, outputStart: newCursor, outputEnd: newCursor + clip.end - clip.start };
    newCursor = piece.outputEnd;
    return piece;
  });
  const segments = oldPieces.map((oldPiece) => {
    const replacement = newPieces.find((piece) => piece.sourceId === oldPiece.sourceId && Math.abs(piece.start - oldPiece.start) < 0.001 && Math.abs(piece.end - oldPiece.end) < 0.001);
    if (!replacement) throw new Error("The clip move could not preserve the current source ranges.");
    return { oldStart: oldPiece.outputStart, oldEnd: oldPiece.outputEnd, newStart: replacement.outputStart };
  });
  const withNarration = remapNarrationForReorder(next, segments);
  const transitions = remapTransitionsForReorder(withNarration, oldPieces, newPieces);
  return {
    plan: { ...next, version: "2", operations: [{ type: "sequence", clips: reordered }, ...transitions.operations.filter((operation) => !["sequence", "trim", "merge"].includes(operation?.type))] },
    transitionRemovedCount: transitions.removedCount
  };
}

function visibleSequence(plan, sourceCatalog) {
  const next = clone(plan || { version: sourceCatalog.length > 1 ? "2" : "1", operations: [] });
  let sequence = next.operations.find((operation) => operation.type === "sequence");
  if (!sequence) sequence = { type: "sequence", clips: fullSequence(sourceCatalog) };
  const priorTrim = next.operations.find((operation) => operation.type === "trim");
  return { next, clips: priorTrim ? sliceSequence(sequence.clips, priorTrim.start, priorTrim.end) : sequence.clips };
}

/** Removes a time interval from a source-relative sequence without ever using an export as input. */
export function trimOutputStart(plan, seconds, sourceCatalog) {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("The trim duration must be positive");
  const next = clone(plan || { version: sourceCatalog.length > 1 ? "2" : "1", operations: [] });
  let sequence = next.operations.find((operation) => operation.type === "sequence");
  if (!sequence) { sequence = { type: "sequence", clips: fullSequence(sourceCatalog) }; next.version = "2"; next.operations.unshift(sequence); }
  // A legacy global trim acts on the assembled sequence. Canonicalize its
  // visible window before applying the new delta; keeping it would trim twice.
  const priorTrim = next.operations.find((operation) => operation.type === "trim");
  const visibleClips = priorTrim ? sliceSequence(sequence.clips, priorTrim.start, priorTrim.end) : sequence.clips;
  const clips = sliceSequence(visibleClips, seconds);
  if (!clips.length) throw new Error("That trim would remove the entire video");
  sequence.clips = clips;
  next.operations = next.operations.filter((operation) => !["trim", "merge"].includes(operation.type));
  return next;
}

export function removeOutputInterval(plan, start, end, sourceCatalog) {
  const { next, clips } = visibleSequence(plan, sourceCatalog);
  const total = clips.reduce((sum, clip) => sum + clip.end - clip.start, 0);
  try { validateOutputTimestampRange({ start, end, duration: total }); }
  catch (error) { throw new Error(error.message.replace("uploaded video", "current edit")); }
  const retained = removeOutputRange(clips, start, end);
  if (!retained.length) throw new Error("That range would remove the entire video");
  next.version = "2";
  const sequence = { type: "sequence", clips: retained };
  next.operations = [sequence, ...next.operations.filter((operation) => !["sequence", "trim", "merge"].includes(operation.type))];
  return next;
}

function resetStyle(plan) {
  return { ...clone(plan), operations: plan.operations.filter((operation) => !STYLE_TYPES.has(operation.type)) };
}

function numberOfSeconds(value) {
  const words = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  return words[value] || Number(value);
}

function mergeSupportedFollowUp(priorPlan, operations) {
  const next = clone(priorPlan);
  for (const operation of operations) {
    if (operation.type === "trim" || operation.type === "sequence" || operation.type === "merge") {
      throw new Error("Use “trim the first N seconds” for a follow-up trim. Other timeline changes need fresh media understanding.");
    }
    if (STYLE_TYPES.has(operation.type)) next.operations = next.operations.filter((item) => !STYLE_TYPES.has(item.type));
    if (REPLACE_ON_FOLLOW_UP_TYPES.has(operation.type)) next.operations = next.operations.filter((item) => item.type !== operation.type);
    next.operations.push(operation);
  }
  return next;
}

/**
 * Applies only deliberately unambiguous conversational deltas locally. More
 * expressive turns remain on the existing Gemini planner path for the first
 * turn; this guarantees style replacement and output-relative trims.
 */
export function applyConversationTurn({ priorPlan, prompt, sourceCatalog }) {
  const text = String(prompt || "").trim();
  if (!text) throw new Error("Enter an editing instruction");
  const normalized = text.toLowerCase();
  // These fast paths accept a complete instruction, never a matching fragment
  // of a compound/negated/source-scoped request that would silently lose intent.
  const simple = normalized.replace(/[.!]+$/g, "").replace(/^(?:now|also|please)\s+/, "");
  const rangedEdit = simple.match(/^(keep\s+only|remove|cut\s+out|trim)\s+(?:from\s+)?(\d+):(\d+)\s*(?:to|until|through)\s*(\d+):(\d+)$/);
  if (rangedEdit) {
    if (priorPlan.operations.some((operation) => operation.type === "speed")) throw new Error("Trimming after a speed change is not supported yet. Remove the speed change or make the trim first.");
    const start = Number(rangedEdit[2]) * 60 + Number(rangedEdit[3]);
    const end = Number(rangedEdit[4]) * 60 + Number(rangedEdit[5]);
    const command = rangedEdit[1];
    const currentDuration = visibleSequence(priorPlan, sourceCatalog).clips.reduce((total, clip) => total + clip.end - clip.start, 0);
    try { validateOutputTimestampRange({ start, end, duration: currentDuration }); }
    catch (error) { throw new Error(error.message.replace("uploaded video", "current edit")); }
    const plan = command === "keep only"
      ? (() => { const { next, clips } = visibleSequence(priorPlan, sourceCatalog); const selected = sliceSequence(clips, start, end); if (!selected.length) throw new Error("That timestamp range does not contain footage"); next.version = "2"; next.operations = [{ type: "sequence", clips: selected }, ...next.operations.filter((operation) => !["sequence", "trim", "merge"].includes(operation.type))]; return next; })()
      : removeOutputInterval(priorPlan, start, end, sourceCatalog);
    return { plan, confirmation: command === "keep only" ? `Kept only ${rangedEdit[2]}:${rangedEdit[3]} to ${rangedEdit[4]}:${rangedEdit[5]} from the current edit.` : `Removed ${rangedEdit[2]}:${rangedEdit[3]} to ${rangedEdit[4]}:${rangedEdit[5]} from the current edit.` };
  }
  if (/\b(?:bring|change|turn)\s+(?:it\s+)?back\s+to\s+normal\b|\bremove\s+(?:the\s+)?(?:style|filter)\b/.test(normalized)) {
    if (!/^(?:(?:bring|change|turn)\s+(?:it\s+)?back\s+to\s+normal|remove\s+(?:the\s+)?(?:style|filter))$/.test(simple)) throw new Error("Please request one supported change at a time. Your current edit is unchanged.");
    return { plan: resetStyle(priorPlan), confirmation: "Restored the original color treatment while keeping your earlier edits." };
  }
  const firstTrim = normalized.match(/(?:trim|remove|cut)\s+(?:the\s+)?first\s+(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\s+seconds?/);
  if (firstTrim) {
    if (!/^(?:trim|remove|cut)\s+(?:the\s+)?first\s+(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\s+seconds?(?:\s+too)?$/.test(simple)) throw new Error("Please request one supported change at a time. Your current edit is unchanged.");
    if (priorPlan.operations.some((operation) => operation.type === "speed")) {
      throw new Error("Trimming after a speed change is not supported yet. Remove the speed change or make the trim first.");
    }
    const spelled = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    const seconds = spelled[firstTrim[1]] || Number(firstTrim[1]);
    const plan = trimOutputStart(priorPlan, seconds, sourceCatalog);
    return { plan, confirmation: `Trimmed the first ${seconds} seconds from the current edit.` };
  }
  const style = /\bblack\s*(?:and|&)\s*white\b|\bgrayscale\b/.test(normalized)
    ? { type: "color_grade", style: "bw" }
    : /\bcinematic\b/.test(normalized) ? { type: "color_grade", style: "cinematic" }
      : null;
  if (style) {
    if (!/^(?:(?:add|apply)\s+(?:a\s+|the\s+)?|make\s+(?:it|this(?:\s+video)?|the\s+video|my\s+(?:video|footage))\s+|replace\s+(?:that|it|the\s+(?:look|style|filter))\s+with\s+(?:the\s+)?)?(?:black\s*(?:and|&)\s*white|grayscale|cinematic)(?:\s+(?:style|look|filter))?(?:\s+instead)?$/.test(simple)) throw new Error("Please request one supported style change at a time. Your current edit is unchanged.");
    const plan = resetStyle(priorPlan);
    plan.operations.push(style);
    return { plan, confirmation: style.style === "bw" ? "Applied black and white." : "Replaced the previous look with the cinematic style." };
  }
  if (/\b(?:remove|delete|turn off)\s+(?:the\s+)?(?:captions?|subtitles?|title|text)\b/.test(normalized)) {
    throw new Error("Removing captions or titles in a follow-up is not supported yet. Your current edit is unchanged.");
  }
  // This deterministic fallback is intentionally limited. It preserves prior
  // state for simple known commands; unsupported ambiguity is rejected safely.
  const generated = createEditPlan({ prompt: text, hasMultipleVideos: sourceCatalog.length > 1, sourceCatalog });
  if (!generated.operations?.length) throw new Error("I couldn’t safely apply that change to the current edit.");
  return { plan: mergeSupportedFollowUp(priorPlan, generated.operations), confirmation: "Applied that change to the current edit." };
}

export function validateConversationPlan(plan, sourceCatalog) {
  return validateEditPlan(plan, { sourceCatalog });
}
