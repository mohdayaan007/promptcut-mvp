import test from "node:test";
import assert from "node:assert/strict";
import { applyConversationalEdit } from "../src/lib/editor-core/conversational-edit.js";

const sources = Array.from({ length: 5 }, (_, index) => ({
  sourceId: `source-${index + 1}`,
  ordinal: index + 1,
  name: `Video ${index + 1}.mp4`,
  duration: 12 + index,
  width: 1080,
  height: 1920,
  hasAudio: true
}));

function createProject() {
  const timeline = sources.map((source) => ({
    clipId: `clip-${source.ordinal}`,
    sourceId: source.sourceId,
    start: 0,
    end: source.duration
  }));
  return {
    sources,
    timeline,
    plan: { version: "2", operations: [{ type: "sequence", clips: timeline.map(({ sourceId, start, end }) => ({ sourceId, start, end })) }] }
  };
}

test("named source trim then named source reorder preserves in-point and stable IDs", () => {
  const project = createProject();
  const trimmed = applyConversationalEdit({ project, prompt: "Trim the first five seconds of Video 1", sourceCatalog: sources });
  assert.deepEqual(trimmed.timeline[0], { clipId: "clip-1", sourceId: "source-1", start: 5, end: 12 });
  assert.equal(trimmed.timeline.reduce((sum, clip) => sum + clip.end - clip.start, 0), 65);

  const afterTrim = { ...project, timeline: trimmed.timeline, plan: trimmed.plan };
  const reordered = applyConversationalEdit({ project: afterTrim, prompt: "Move Video 3 before Video 2", sourceCatalog: sources });
  assert.deepEqual(reordered.timeline.map((clip) => clip.sourceId), ["source-1", "source-3", "source-2", "source-4", "source-5"]);
  assert.equal(reordered.timeline[0].start, 5);
  assert.equal(reordered.timeline[0].end, 12);
  assert.deepEqual(reordered.timeline.map((clip) => clip.clipId), ["clip-1", "clip-3", "clip-2", "clip-4", "clip-5"]);
  assert.equal(reordered.timeline.reduce((sum, clip) => sum + clip.end - clip.start, 0), 65);
});

test("out-of-bounds named trims fail without changing the project", () => {
  const project = createProject();
  const before = structuredClone(project);
  assert.throws(() => applyConversationalEdit({ project, prompt: "Remove the first 12 seconds of Video 1.", sourceCatalog: sources }), /shorter than 0.1 seconds/);
  assert.deepEqual(project, before);
});

test("filenames resolve to their stable source after timeline reorder", () => {
  const project = createProject();
  const reordered = applyConversationalEdit({ project, prompt: "Move Video 3 before Video 2.", sourceCatalog: sources });
  const afterMove = { ...project, timeline: reordered.timeline, plan: reordered.plan };
  const trimmed = applyConversationalEdit({ project: afterMove, prompt: "Remove the first 5 seconds of Video 1.mp4.", sourceCatalog: sources });
  assert.equal(trimmed.timeline.find((clip) => clip.sourceId === "source-1").start, 5);
  assert.deepEqual(trimmed.timeline.map((clip) => clip.sourceId), ["source-1", "source-3", "source-2", "source-4", "source-5"]);
});
