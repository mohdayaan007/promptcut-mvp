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
  return (await tools.apply_project_edits({ operations: typographyOperations() })).project;
}

function titlesOf(project) {
  return project.plan.operations.filter((operation) => operation.type === "title");
}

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
  const body = titles.find((title) => title.text === "BODY LOTION");
  const headline = titles.find((title) => title.text === "RADIANCE\nRITUAL");
  assert.deepEqual(titleRevealStages(nivea).map(({ start, end, visibleUnits }) => ({ start, end, visibleUnits })), [
    { start: 3, end: 4, visibleUnits: 1 }, { start: 4, end: 5, visibleUnits: 2 }, { start: 5, end: 6, visibleUnits: 3 },
    { start: 6, end: 7, visibleUnits: 4 }, { start: 7, end: 12, visibleUnits: 5 }
  ]);
  assert.equal(new Set(titles.map((title) => title.layerId)).size, 3);
  assert.ok(titles.every((title) => title.runs.every((run) => /^run-/.test(run.runId))));

  const preview = createAgenticTitlePreview(titles, { width: 540, height: 960 });
  assert.equal(preview.elements.length, 7, "five NIVEA snapshots plus BODY LOTION and the headline");
  assert.match(preview.styles, /top:13%!important/);
  assert.match(preview.styles, /top:86%!important/);
  assert.match(preview.elements.find((element) => element.id === body.layerId).content, /letter-spacing:1\.2px/);
  assert.match(preview.styles, /visibility:hidden!important/);
  assert.equal(preview.keyframes[nivea.layerId][0].properties.opacity, 0);
  assert.equal(preview.keyframes[body.layerId][0].properties.scale, 0.84);
  assert.ok(preview.keyframes[headline.layerId][0].properties.y > 0);
  assert.deepEqual(new Set(preview.fontIds), new Set(["instrumentSerif", "dmSans", "cormorantGaramond"]));

  const compose = (await import("@hyperframes/core")).generateHyperframesHtml;
  const html = compose(preview.elements, 15, { resolution: "portrait", includeStyles: true, includeScripts: false, styles: preview.styles, keyframes: preview.keyframes });
  assert.match(html, new RegExp(`id=\"${nivea.layerId}\"`));
  assert.match(html, /data-hf-id="run-title-/);

  const ass = buildAssDocument(titles, { width: 540, height: 960 });
  assert.match(ass, /Dialogue: 3,0:00:03\.00,0:00:04\.00/);
  assert.match(ass, /Dialogue: 3,0:00:07\.00,0:00:12\.00/);
  assert.match(ass, /\\an8\\pos\(270,125\)\\fad\(350,0\)/);
  assert.match(ass, /\\alpha&HFF&/);
  assert.match(ass, /\\an5\\pos\(270,826\).*\\fsp1\.2/);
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
