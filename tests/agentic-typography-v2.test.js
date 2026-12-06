import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createConversationalProjectTools } from "../src/lib/editor-core/conversational-agent-tools.js";
import { validateConversationPlan } from "../src/lib/editor-core/conversation-state.js";
import { executeEditPlan } from "../src/lib/editor-core/edit-executor.js";
import { probeVideoFile } from "../src/lib/media/media-probe.js";
import { buildAssDocument } from "../src/lib/title-renderer.js";
import { createAgenticTitlePreview } from "../src/lib/typography/agentic-title-preview.js";
import { TitleLayoutError, titleLayoutPlan } from "../src/lib/typography/agentic-title-layout.js";
import { titleRevealStages } from "../src/lib/typography/agentic-title-model.js";

const run = promisify(execFile);

function makeProject(duration = 15) {
  const source = { sourceId: "source-1", clipId: "clip-1", ordinal: 1, name: "portrait-skincare.mp4", duration, width: 540, height: 960, hasAudio: true, size: 1 };
  const timeline = [{ clipId: source.clipId, sourceId: source.sourceId, start: 0, end: duration }];
  return {
    id: "project-agentic-typography-v2-export", revision: 1, sources: [source], timeline,
    plan: { version: "2", operations: [{ type: "sequence", clips: [{ sourceId: source.sourceId, start: 0, end: duration }] }] },
    messages: []
  };
}

function typographyOperations() {
  return [
    {
      type: "add_text_layer", text: "NIVEA", start: 3, end: 12, font: "instrumentSerif", size: 72, color: "#FFFFFF", weight: "regular",
      position: "top-center", zIndex: 3,
      animation: { entrance: { type: "fade", duration: 0.35 }, reveal: { by: "character", interval: 1 } },
      runs: [{ text: "NIVEA", font: "instrumentSerif", size: 72, color: "#FFFFFF", weight: "regular" }]
    },
    {
      type: "add_text_layer", text: "BODY LOTION", start: 5, end: 14, font: "dmSans", size: 50, color: "#FFFFFF", weight: "regular",
      x: 0.5, y: 0.86, alignment: "center", zIndex: 2, lineHeight: 1,
      animation: { entrance: { type: "scale", duration: 0.4 } },
      runs: [
        { text: "BODY ", font: "dmSans", size: 50, color: "#FFFFFF", weight: "regular" },
        { text: "LOTION", font: "cormorantGaramond", size: 68, color: "#64C98B", weight: "bold", letterSpacing: 1.2 }
      ]
    },
    {
      type: "add_text_layer", text: "RADIANCE\nRITUAL", start: 7, end: 14, font: "instrumentSerif", size: 132, color: "#F8F1E6", weight: "regular",
      x: 0.5, y: 0.5, alignment: "center", zIndex: 1, lineHeight: 0.9,
      animation: { entrance: { type: "slide", duration: 0.45, direction: "up", distance: 0.06 } },
      runs: [{ text: "RADIANCE\nRITUAL", font: "instrumentSerif", size: 132, color: "#F8F1E6", weight: "regular" }]
    }
  ];
}

async function createTypographyProject() {
  const tools = createConversationalProjectTools(makeProject());
  const created = await tools.apply_project_edits({ operations: typographyOperations() });
  const nivea = titlesOf(created.project).find((title) => title.text === "NIVEA");
  const styled = await tools.apply_project_edits({ operations: [{
    type: "update_text_span", layerId: nivea.layerId, runId: nivea.runs[0].runId, start: 0, end: 1,
    set: { font: "playfairDisplay", size: 92 }
  }] });
  const body = titlesOf(styled.project).find((title) => title.text === "BODY LOTION");
  const lotion = body.runs.find((run) => run.text === "LOTION");
  return (await tools.apply_project_edits({ operations: [{
    type: "update_text_span", layerId: body.layerId, runId: lotion.runId, start: 0, end: 6,
    set: { text: "MOISTURIZER" }
  }] })).project;
}

function titlesOf(project) {
  return project.plan.operations.filter((operation) => operation.type === "title");
}

test("validated text-span edits split one-run titles, replace wording, and undo without touching other layers", async () => {
  const tools = createConversationalProjectTools(makeProject());
  const created = await tools.apply_project_edits({ operations: [
    { type: "add_text_layer", text: "NIVEA", start: 3, end: 12, font: "instrumentSerif", size: 72, color: "#FFFFFF", weight: "regular", position: "top-center", runs: [{ text: "NIVEA", font: "instrumentSerif", size: 72, color: "#FFFFFF", weight: "regular" }] },
    { type: "add_text_layer", text: "Every street has", start: 4, end: 12, font: "dmSans", size: 44, color: "#FFFFFF", weight: "regular", position: "bottom-center", runs: [{ text: "Every street has", font: "dmSans", size: 44, color: "#FFFFFF", weight: "regular" }] },
    { type: "add_text_layer", text: "UNTOUCHED", start: 5, end: 12, font: "playfairDisplay", size: 42, color: "#F8F1E6", weight: "regular", position: "center", runs: [{ text: "UNTOUCHED", font: "playfairDisplay", size: 42, color: "#F8F1E6", weight: "regular" }] }
  ] });
  const initialTitles = titlesOf(created.project);
  const initialNivea = initialTitles.find((title) => title.text === "NIVEA");
  const originalNiveaRun = structuredClone(initialNivea.runs[0]);
  const phrase = initialTitles.find((title) => title.text === "Every street has");
  const untouched = initialTitles.find((title) => title.text === "UNTOUCHED");

  const styled = await tools.apply_project_edits({ operations: [{
    type: "update_text_span", layerId: initialNivea.layerId, runId: originalNiveaRun.runId, start: 0, end: 1,
    set: { size: 110, font: "playfairDisplay" }
  }] });
  const afterNiveaStyle = titlesOf(styled.project);
  const styledNivea = afterNiveaStyle.find((title) => title.layerId === initialNivea.layerId);
  assert.equal(styledNivea.text, "NIVEA");
  assert.equal(styledNivea.runs.length, 2);
  assert.deepEqual(styledNivea.runs[0], { ...originalNiveaRun, text: "N", size: 110, font: "playfairDisplay" }, "the selected character retains its stable identity");
  assert.deepEqual(styledNivea.runs[1], { ...originalNiveaRun, runId: styledNivea.runs[1].runId, text: "IVEA" }, "the untouched suffix keeps its exact style");
  assert.notEqual(styledNivea.runs[1].runId, originalNiveaRun.runId);

  const replaced = await tools.apply_project_edits({ operations: [{
    type: "update_text_span", layerId: phrase.layerId, runId: phrase.runs[0].runId, start: 0, end: 5,
    set: { text: "Each", color: "#64C98B" }
  }] });
  const afterReplacement = titlesOf(replaced.project);
  const changedPhrase = afterReplacement.find((title) => title.layerId === phrase.layerId);
  assert.equal(changedPhrase.text, "Each street has");
  assert.equal(changedPhrase.runs[0].runId, phrase.runs[0].runId);
  assert.equal(changedPhrase.runs[0].text, "Each");
  assert.equal(changedPhrase.runs[0].color, "#64C98B");
  assert.deepEqual(changedPhrase.runs[1], { ...phrase.runs[0], runId: changedPhrase.runs[1].runId, text: " street has" });
  assert.deepEqual(afterReplacement.find((title) => title.layerId === initialNivea.layerId), styledNivea, "a word replacement does not alter another title");
  assert.deepEqual(afterReplacement.find((title) => title.layerId === untouched.layerId), untouched, "unrelated text layers are byte-for-byte unchanged");

  const undoneWord = await tools.apply_project_edits({ operations: [{ type: "undo_last_edit" }] });
  assert.deepEqual(titlesOf(undoneWord.project), afterNiveaStyle, "undo restores the exact composition before the word replacement");
  const undoneCharacter = await tools.apply_project_edits({ operations: [{ type: "undo_last_edit" }] });
  assert.deepEqual(titlesOf(undoneCharacter.project), initialTitles, "a second undo restores the original one-run title");
});

test("text-span boundaries operate on Unicode graphemes and reject unsafe ranges atomically", async () => {
  const tools = createConversationalProjectTools(makeProject());
  const created = await tools.apply_project_edits({ operations: [{
    type: "add_text_layer", text: "A👍🏽B", start: 2, end: 8, font: "dmSans", size: 48, color: "#FFFFFF", weight: "regular", position: "center",
    runs: [{ text: "A👍🏽B", font: "dmSans", size: 48, color: "#FFFFFF", weight: "regular" }]
  }] });
  const title = titlesOf(created.project)[0];
  const changed = await tools.apply_project_edits({ operations: [{
    type: "update_text_span", layerId: title.layerId, runId: title.runs[0].runId, start: 1, end: 2,
    set: { color: "#64C98B" }
  }] });
  const runs = titlesOf(changed.project)[0].runs;
  assert.deepEqual(runs.map((run) => run.text), ["A", "👍🏽", "B"]);
  assert.equal(runs[1].runId, title.runs[0].runId);
  assert.equal(runs[1].color, "#64C98B");
  await assert.rejects(() => tools.apply_project_edits({ operations: [{
    type: "update_text_span", layerId: title.layerId, runId: title.runs[0].runId, start: 1, end: 3, set: { size: 60 }
  }] }), /grapheme boundaries/);
  assert.deepEqual(titlesOf(changed.project)[0].runs, runs, "a rejected boundary cannot partially mutate the project");
});

test("repeated words remain unambiguous through their authoritative run and grapheme range", async () => {
  const tools = createConversationalProjectTools(makeProject());
  const created = await tools.apply_project_edits({ operations: [{
    type: "add_text_layer", text: "go go", start: 2, end: 8, font: "dmSans", size: 48, color: "#FFFFFF", weight: "regular", position: "center",
    runs: [{ text: "go go", font: "dmSans", size: 48, color: "#FFFFFF", weight: "regular" }]
  }] });
  const title = titlesOf(created.project)[0];
  const changed = await tools.apply_project_edits({ operations: [{
    type: "update_text_span", layerId: title.layerId, runId: title.runs[0].runId, start: 3, end: 5,
    set: { text: "run", color: "#64C98B" }
  }] });
  const revised = titlesOf(changed.project)[0];
  assert.equal(revised.text, "go run");
  assert.deepEqual(revised.runs.map((run) => run.text), ["go ", "run"]);
  assert.equal(revised.runs[1].runId, title.runs[0].runId, "the requested second occurrence, not a text match, keeps the targeted ID");
});

test("shared font-aware layout preserves whole words, intentional lines, rich runs, and Unicode safely", () => {
  const brand = {
    type: "title", layerId: "title-layout-brand-12345678", text: "NIVEA", start: 3, end: 7,
    font: "bodoniModa", size: "large", color: "#FFFFFF", weight: "regular", position: "top-center",
    runs: [{ runId: "run-layout-brand-12345678", text: "NIVEA", font: "bodoniModa", size: "large", color: "#FFFFFF", weight: "regular" }]
  };
  const brandLayout = titleLayoutPlan(brand, { width: 1080, height: 1920 });
  assert.equal(brandLayout.lines.length, 1);
  assert.equal(brandLayout.lines[0].fragments.map((fragment) => fragment.text).join(""), "NIVEA");
  assert.equal(brandLayout.scale, 1, "a normal one-word brand name must not be broken or unnecessarily shrunk");

  const editorial = {
    ...brand, layerId: "title-layout-editorial-12345678", text: "RADIANCE\nRITUAL", size: 132,
    runs: [{ runId: "run-layout-editorial-12345678", text: "RADIANCE\nRITUAL", font: "instrumentSerif", size: 132, color: "#F8F1E6", weight: "regular" }]
  };
  const editorialLayout = titleLayoutPlan(editorial, { width: 540, height: 960 });
  assert.deepEqual(editorialLayout.lines.map((line) => line.fragments.map((fragment) => fragment.text).join("")), ["RADIANCE", "RITUAL"], "explicit line breaks remain authoritative");

  const mixedCopy = {
    ...brand, layerId: "title-layout-mixed-12345678", text: "BODY LOTION FOR EVERY DAY", size: 72,
    runs: [
      { runId: "run-layout-mixed-a-12345678", text: "BODY ", font: "dmSans", size: 72, color: "#FFFFFF", weight: "regular" },
      { runId: "run-layout-mixed-b-12345678", text: "LOTION", font: "cormorantGaramond", size: 86, color: "#64C98B", weight: "bold", letterSpacing: 1.2 },
      { runId: "run-layout-mixed-c-12345678", text: " FOR EVERY DAY", font: "dmSans", size: 72, color: "#FFFFFF", weight: "regular" }
    ]
  };
  const mixedLayout = titleLayoutPlan(mixedCopy, { width: 540, height: 960 });
  const visibleLines = mixedLayout.lines.map((line) => line.fragments.map((fragment) => fragment.text).join(""));
  assert.ok(visibleLines.length > 1, "natural long copy wraps at a word boundary");
  assert.ok(mixedLayout.lines.flatMap((line) => line.fragments).some((fragment) => fragment.text === "LOTION"), "a styled word is never split by fitting");
  assert.ok(mixedLayout.lines.flatMap((line) => line.fragments).some((fragment) => fragment.font === "cormorantGaramond" && fragment.color === "#64C98B"));

  const unicode = { ...brand, layerId: "title-layout-unicode-12345678", text: "A👍🏽B", size: 120, runs: [{ runId: "run-layout-unicode-12345678", text: "A👍🏽B", font: "bodoniModa", size: 120, color: "#FFFFFF", weight: "regular" }] };
  assert.equal(titleLayoutPlan(unicode, { width: 540, height: 960 }).lines[0].fragments.map((fragment) => fragment.text).join(""), "A👍🏽B");

  const impossible = { ...brand, layerId: "title-layout-impossible-12345678", text: "SUPERCALIFRAGILISTICEXPIALIDOCIOUS", size: 200, runs: [{ runId: "run-layout-impossible-12345678", text: "SUPERCALIFRAGILISTICEXPIALIDOCIOUS", font: "bodoniModa", size: 200, color: "#FFFFFF", weight: "regular" }] };
  assert.throws(() => titleLayoutPlan(impossible, { width: 540, height: 960 }), TitleLayoutError);
});

test("conversational title tools reject unrenderable spans before saving while preserving fitted title history", async () => {
  const tools = createConversationalProjectTools(makeProject());
  const accepted = await tools.apply_project_edits({ operations: [
    {
      type: "add_text_layer", text: "NIVEA", start: 3, end: 8, font: "bodoniModa", size: "large", color: "#FFFFFF", weight: "regular", position: "top-center",
      animation: { reveal: { by: "character", interval: 1 } },
      runs: [{ text: "NIVEA", font: "bodoniModa", size: "large", color: "#FFFFFF", weight: "regular" }]
    },
    {
      type: "add_text_layer", text: "RADIANCE\r\nRITUAL", start: 4, end: 8, font: "instrumentSerif", size: 88, color: "#F8F1E6", weight: "regular", position: "center",
      runs: [{ text: "RADIANCE\r\nRITUAL", font: "instrumentSerif", size: 88, color: "#F8F1E6", weight: "regular" }]
    }
  ] });
  const acceptedTitles = titlesOf(accepted.project);
  const nivea = acceptedTitles.find((title) => title.text === "NIVEA");
  const crlf = acceptedTitles.find((title) => title.text === "RADIANCE\r\nRITUAL");
  assert.ok(nivea);
  assert.ok(crlf, "an authored CRLF break remains a valid title layout");
  assert.deepEqual(titleLayoutPlan(crlf, { width: 540, height: 960 }).lines.map((line) => line.fragments.map((fragment) => fragment.text).join("")), ["RADIANCE", "RITUAL"]);

  await assert.rejects(() => tools.apply_project_edits({ operations: [{
    type: "update_text_span", layerId: crlf.layerId, runId: crlf.runs[0].runId, start: 0, end: 15,
    set: { text: "SUPERCALIFRAGILISTICEXPIALIDOCIOUS", size: 200 }
  }] }), /cannot fit in this project's output frame\. The project is unchanged/);

  const undone = await tools.apply_project_edits({ operations: [{ type: "undo_last_edit" }] });
  const remainingTitles = titlesOf(undone.project);
  assert.deepEqual(remainingTitles, [nivea], "the rejected revision never enters the project or undo history");
});

async function outputDimensions(file) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", file]);
  const stream = JSON.parse(stdout).streams?.[0];
  return { width: Number(stream.width), height: Number(stream.height) };
}

async function rawFrame(file, seconds, { width, height }) {
  const { stdout } = await run("ffmpeg", ["-v", "error", "-i", file, "-ss", String(seconds), "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], { encoding: "buffer", maxBuffer: width * height * 4 });
  return Buffer.from(stdout);
}

function countPixels(frame, { width, height, top, bottom, predicate }) {
  let count = 0;
  const start = Math.max(0, Math.floor(top * height));
  const end = Math.min(height, Math.ceil(bottom * height));
  for (let y = start; y < end; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3;
      if (predicate(frame[offset], frame[offset + 1], frame[offset + 2])) count += 1;
    }
  }
  return count;
}

async function saveEvidenceFrames(output, evidenceDirectory, samples) {
  for (const [name, seconds] of Object.entries(samples)) {
    await run("ffmpeg", ["-v", "error", "-y", "-ss", String(seconds), "-i", output, "-frames:v", "1", path.join(evidenceDirectory, `${name}.png`)]);
  }
}

test("V2 title data produces matching HyperFrames stages and ASS stages", async () => {
  const project = await createTypographyProject();
  const titles = titlesOf(project);
  const nivea = titles.find((title) => title.text === "NIVEA");
  const body = titles.find((title) => title.text === "BODY MOISTURIZER");
  const headline = titles.find((title) => title.text === "RADIANCE\nRITUAL");
  assert.deepEqual(titleRevealStages(nivea).map(({ start, end, visibleUnits }) => ({ start, end, visibleUnits })), [
    { start: 3, end: 4, visibleUnits: 1 }, { start: 4, end: 5, visibleUnits: 2 }, { start: 5, end: 6, visibleUnits: 3 },
    { start: 6, end: 7, visibleUnits: 4 }, { start: 7, end: 12, visibleUnits: 5 }
  ]);
  assert.equal(new Set(titles.map((title) => title.layerId)).size, 3);
  assert.ok(titles.every((title) => title.runs.every((run) => /^run-/.test(run.runId))));

  const preview = createAgenticTitlePreview(titles, { width: 540, height: 960 });
  assert.equal(preview.elements.length, 7, "five NIVEA snapshots plus BODY LOTION and the headline");
  assert.match(preview.styles, /top:125px!important/);
  assert.match(preview.styles, /top:762px!important/);
  assert.match(preview.styles, /overflow-wrap:normal!important/);
  assert.doesNotMatch(preview.styles, /overflow-wrap:anywhere/);
  assert.match(preview.elements.find((element) => element.id === body.layerId).content, /letter-spacing:1\.2px/);
  assert.match(preview.styles, /visibility:hidden!important/);
  assert.equal(preview.keyframes[nivea.layerId][0].properties.opacity, 0);
  assert.equal(preview.keyframes[body.layerId][0].properties.scale, 0.84);
  assert.ok(preview.keyframes[headline.layerId][0].properties.y > 0);
  assert.deepEqual(new Set(preview.fontIds), new Set(["instrumentSerif", "playfairDisplay", "dmSans", "cormorantGaramond"]));

  const compose = (await import("@hyperframes/core")).generateHyperframesHtml;
  const html = compose(preview.elements, 15, { resolution: "portrait", includeStyles: true, includeScripts: false, styles: preview.styles, keyframes: preview.keyframes });
  assert.match(html, new RegExp(`id=\"${nivea.layerId}\"`));
  assert.match(html, /data-hf-id="run-title-/);

  const ass = buildAssDocument(titles, { width: 540, height: 960 });
  assert.match(ass, /Dialogue: 3,0:00:03\.00,0:00:04\.00/);
  assert.match(ass, /Dialogue: 3,0:00:07\.00,0:00:12\.00/);
  assert.match(ass, /\\an8\\pos\(270,125\)\\fad\(350,0\)/);
  assert.match(ass, /\\alpha&HFF&/);
  assert.match(ass, /\\an8\\pos\(270,826\).*\\fsp1\.2/);
  assert.equal((ass.match(/\\move\(270,\d+,270,\d+,0,450\)\\fad\(450,0\)/g) || []).length, 2, "both editorial lines share the reusable slide entrance");
});

test("validated conversational V2 titles render through the real FFmpeg export path", { timeout: 90_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cliponaut-agentic-typography-v2-"));
  const evidenceDirectory = process.env.AGENTIC_TYPOGRAPHY_EVIDENCE_DIRECTORY;
  try {
    const source = path.join(root, "portrait-skincare.mp4");
    await run("ffmpeg", [
      "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x10151E:s=540x960:r=30",
      "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000", "-t", "15", "-shortest",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source
    ]);
    const media = await probeVideoFile(source);
    const project = await createTypographyProject();
    const sourceCatalog = [{ sourceId: "source-1", index: 0, ordinal: 1, filename: "portrait-skincare.mp4", duration: media.duration, width: media.width, height: media.height, hasAudio: media.hasAudio }];
    const plan = validateConversationPlan(project.plan, sourceCatalog);
    const output = await executeEditPlan({ inputPaths: [source], media: [media], sourceCatalog, plan, tempDirectory: root });
    const rendered = await probeVideoFile(output);
    assert.ok(rendered.hasAudio, "typography export retains audio");
    assert.ok(Math.abs(rendered.duration - 15) < 0.15, `expected 15s export, got ${rendered.duration}`);
    const dimensions = await outputDimensions(output);
    const ass = await readFile(path.join(root, "title-layers.ass"), "utf8");
    assert.match(ass, /\\fnInstrument Serif/);
    assert.match(ass, /\\fnDM Sans 9pt/);
    assert.match(ass, /\\fnCormorant Garamond Light/);

    const bright = (red, green, blue) => red > 145 && green > 145 && blue > 145;
    const green = (red, greenValue, blue) => greenValue > 95 && greenValue > red + 25 && greenValue > blue + 10;
    const before = await rawFrame(output, 2.5, dimensions);
    const niveaFirst = await rawFrame(output, 3.7, dimensions);
    const niveaComplete = await rawFrame(output, 7.6, dimensions);
    const bodyLotion = await rawFrame(output, 6.0, dimensions);
    const headline = await rawFrame(output, 8.0, dimensions);
    const after = await rawFrame(output, 14.5, dimensions);
    const metrics = {
      topBefore: countPixels(before, { ...dimensions, top: 0, bottom: 0.3, predicate: bright }),
      topFirstCharacter: countPixels(niveaFirst, { ...dimensions, top: 0, bottom: 0.3, predicate: bright }),
      topCompleteWord: countPixels(niveaComplete, { ...dimensions, top: 0, bottom: 0.3, predicate: bright }),
      bottomGreen: countPixels(bodyLotion, { ...dimensions, top: 0.7, bottom: 1, predicate: green }),
      editorialCenter: countPixels(headline, { ...dimensions, top: 0.28, bottom: 0.72, predicate: bright }),
      afterTitles: countPixels(after, { ...dimensions, top: 0, bottom: 1, predicate: bright })
    };
    assert.ok(metrics.topBefore < 20, JSON.stringify(metrics));
    assert.ok(metrics.topFirstCharacter > 80, JSON.stringify(metrics));
    assert.ok(metrics.topCompleteWord > metrics.topFirstCharacter * 2, JSON.stringify(metrics));
    assert.ok(metrics.bottomGreen > 100, JSON.stringify(metrics));
    assert.ok(metrics.editorialCenter > 1_000, JSON.stringify(metrics));
    assert.ok(metrics.afterTitles < 50, JSON.stringify(metrics));

    if (evidenceDirectory) {
      await mkdir(evidenceDirectory, { recursive: true });
      await copyFile(output, path.join(evidenceDirectory, "agentic-typography-v2.mp4"));
      await copyFile(path.join(root, "title-layers.ass"), path.join(evidenceDirectory, "agentic-typography-v2.ass"));
      await saveEvidenceFrames(output, evidenceDirectory, { "02-before": 2.5, "03-nivea-first-character": 3.7, "06-body-lotion": 6, "08-editorial-headline": 8, "14-after-titles": 14.5 });
      await writeFile(path.join(evidenceDirectory, "agentic-typography-v2-metrics.json"), JSON.stringify({ dimensions, metrics }, null, 2));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
