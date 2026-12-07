import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { validateConversationalExportRequest } from "../src/app/api/uploads/route.js";
import { prepareConversationalExport } from "../src/lib/client/conversational-export.js";
import { executeEditPlan } from "../src/lib/editor-core/edit-executor.js";
import { probeVideoFile } from "../src/lib/media/media-probe.js";

const run = promisify(execFile);

function savedProject() {
  const sources = ["rose", "mint", "blue", "gold"].map((name, index) => ({
    sourceId: `browser-${name}`, clipId: `clip-${name}`, ordinal: index + 1, name: `${name}.mp4`,
    duration: 3, width: 320, height: 568, hasAudio: true
  }));
  const timeline = [sources[3], sources[1], sources[0], sources[2]].map((source) => ({ clipId: source.clipId, sourceId: source.sourceId, start: 0, end: 3 }));
  return {
    id: "browser-only-project", serverIdentity: { projectId: "server-project-export", token: "server-signed-export" }, revision: 3,
    sources, timeline,
    plan: {
      version: "2",
      operations: [
        { type: "sequence", clips: timeline.map(({ sourceId, start, end }) => ({ sourceId, start, end })) },
        {
          type: "title", layerId: "title-export-nivea-12345678", text: "NIVEA", start: 3, end: 8,
          font: "bodoniModa", size: "large", color: "#FFFFFF", weight: "regular", position: "top-center", zIndex: 3,
          animation: { reveal: { by: "character", interval: 1 } },
          runs: [{ runId: "run-export-nivea-12345678", text: "NIVEA", font: "bodoniModa", size: "large", color: "#FFFFFF", weight: "regular" }]
        },
        {
          type: "title", layerId: "title-export-body-12345678", text: "BODY LOTION", start: 5, end: 10,
          font: "dmSans", size: 42, color: "#FFFFFF", weight: "regular", position: "bottom-center", zIndex: 2,
          runs: [
            { runId: "run-export-body-12345678", text: "BODY ", font: "dmSans", size: 42, color: "#FFFFFF", weight: "regular" },
            { runId: "run-export-lotion-12345678", text: "LOTION", font: "cormorantGaramond", size: 56, color: "#64C98B", weight: "bold" }
          ]
        }
      ]
    }
  };
}

function filesFor(project) {
  return project.sources.map((source) => ({ name: source.name, type: "video/mp4", size: 100 }));
}

test("conversational export maps browser identities to private upload sources without changing the saved project", () => {
  const project = savedProject();
  const before = structuredClone(project);
  const prepared = prepareConversationalExport(project);
  assert.deepEqual(project, before, "preparing an export never mutates the IndexedDB project");
  assert.deepEqual(prepared.plan.operations[0].clips.map((clip) => clip.sourceId), ["source-4", "source-2", "source-1", "source-3"]);
  assert.deepEqual(prepared.sourceCatalog.map((source) => source.sourceId), ["source-1", "source-2", "source-3", "source-4"]);
  const accepted = validateConversationalExportRequest(prepared, filesFor(project), "subscriber-a", (token, subscriberId) => token === "server-signed-export" && subscriberId === "subscriber-a" ? { projectId: "server-project-export" } : null);
  assert.deepEqual(accepted.operations[0].clips.map((clip) => clip.sourceId), ["source-4", "source-2", "source-1", "source-3"]);
  assert.throws(() => validateConversationalExportRequest({ ...prepared, projectIdentity: { ...prepared.projectIdentity, projectId: "other-project" } }, filesFor(project), "subscriber-a", () => ({ projectId: "server-project-export" })), /not available/);
  assert.throws(() => validateConversationalExportRequest({ ...prepared, sourceCatalog: prepared.sourceCatalog.slice(1) }, filesFor(project), "subscriber-a", () => ({ projectId: "server-project-export" })), /metadata is invalid/);
});

async function rawFrame(file, seconds, width, height) {
  const { stdout } = await run("ffmpeg", ["-v", "error", "-ss", String(seconds), "-i", file, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], { encoding: "buffer", maxBuffer: width * height * 4 });
  return Buffer.from(stdout);
}

function colorAtCenter(frame, width, height) {
  const offset = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 3;
  return [frame[offset], frame[offset + 1], frame[offset + 2]];
}

function topBrightPixels(frame, width, height) {
  let count = 0;
  for (let y = 0; y < Math.floor(height * 0.3); y += 1) for (let x = 0; x < width; x += 1) {
    const offset = (y * width + x) * 3;
    if (frame[offset] > 170 && frame[offset + 1] > 170 && frame[offset + 2] > 170) count += 1;
  }
  return count;
}

test("four-source conversational plan renders a playable MP4 with reordered footage, audio, and fitted typography", { timeout: 90_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cliponaut-conversational-export-"));
  const evidenceDirectory = process.env.CONVERSATIONAL_EXPORT_EVIDENCE_DIRECTORY;
  try {
    const project = savedProject();
    const prepared = prepareConversationalExport(project);
    const colors = ["B94F68", "3D9970", "3A6EA5", "C8A951"];
    const inputs = [];
    for (const [index, color] of colors.entries()) {
      const input = path.join(root, project.sources[index].name);
      await run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=0x${color}:s=320x568:r=30`, "-f", "lavfi", "-i", `sine=frequency=${220 + index * 110}:sample_rate=48000`, "-t", "3", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", input]);
      inputs.push(input);
    }
    const media = await Promise.all(inputs.map(probeVideoFile));
    const catalog = prepared.sourceCatalog.map((source, index) => ({ ...source, duration: media[index].duration, width: media[index].width, height: media[index].height, hasAudio: media[index].hasAudio }));
    const output = await executeEditPlan({ inputPaths: inputs, media, sourceCatalog: catalog, plan: prepared.plan, tempDirectory: root });
    const rendered = await probeVideoFile(output);
    assert.equal(rendered.width, 320);
    assert.equal(rendered.height, 568);
    assert.ok(rendered.hasAudio, "the genuine export retains its synchronized AAC audio stream");
    assert.ok(Math.abs(rendered.duration - 12) < 0.2, `expected 12 seconds, received ${rendered.duration}`);

    const frame1 = await rawFrame(output, 1, rendered.width, rendered.height);
    const frame4 = await rawFrame(output, 4, rendered.width, rendered.height);
    const frame7 = await rawFrame(output, 7, rendered.width, rendered.height);
    const frame10 = await rawFrame(output, 10, rendered.width, rendered.height);
    const colorsByTimestamp = [colorAtCenter(frame1, rendered.width, rendered.height), colorAtCenter(frame4, rendered.width, rendered.height), colorAtCenter(frame7, rendered.width, rendered.height), colorAtCenter(frame10, rendered.width, rendered.height)];
    assert.ok(colorsByTimestamp[0][0] > colorsByTimestamp[0][2], "first rendered clip is the reordered gold source");
    assert.ok(colorsByTimestamp[1][1] > colorsByTimestamp[1][0], "second rendered clip is the mint source");
    assert.ok(colorsByTimestamp[2][0] > colorsByTimestamp[2][1], "third rendered clip is the rose source");
    assert.ok(colorsByTimestamp[3][2] > colorsByTimestamp[3][0], "fourth rendered clip is the blue source");
    const firstCharacter = topBrightPixels(await rawFrame(output, 3.7, rendered.width, rendered.height), rendered.width, rendered.height);
    const completeWord = topBrightPixels(await rawFrame(output, 7.7, rendered.width, rendered.height), rendered.width, rendered.height);
    assert.ok(firstCharacter > 20, "the first character reveal is visible in the MP4");
    assert.ok(completeWord > firstCharacter * 2, "the fitted Bodoni Moda word remains visible as the reveal completes");

    if (evidenceDirectory) {
      await mkdir(evidenceDirectory, { recursive: true });
      await copyFile(output, path.join(evidenceDirectory, "conversational-export.mp4"));
      for (const [label, seconds] of Object.entries({ "01-reordered-gold": 1, "03-nivea-first-character": 3.7, "07-nivea-complete": 7.7, "10-reordered-blue": 10 })) {
        await run("ffmpeg", ["-v", "error", "-y", "-ss", String(seconds), "-i", output, "-frames:v", "1", path.join(evidenceDirectory, `${label}.png`)]);
      }
      await writeFile(path.join(evidenceDirectory, "metrics.json"), JSON.stringify({ duration: rendered.duration, dimensions: { width: rendered.width, height: rendered.height }, firstCharacter, completeWord, colorsByTimestamp }, null, 2));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a realistic two-minute conversational composition remains a standard MP4 export, not a product duration limit", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cliponaut-conversational-export-long-"));
  try {
    const project = savedProject();
    project.sources.forEach((source) => { source.duration = 6; source.width = 160; source.height = 284; });
    const repeated = Array.from({ length: 5 }, () => project.sources).flat().map((source) => ({ sourceId: source.sourceId, start: 0, end: 6 }));
    project.timeline = repeated.map((clip, index) => ({ clipId: `long-${index}`, ...clip }));
    project.plan.operations[0] = { type: "sequence", clips: repeated };
    const prepared = prepareConversationalExport(project);
    const inputs = [];
    for (const [index, source] of project.sources.entries()) {
      const input = path.join(root, source.name);
      await run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=0x${["B94F68", "3D9970", "3A6EA5", "C8A951"][index]}:s=160x284:r=30`, "-f", "lavfi", "-i", `sine=frequency=${220 + index * 110}:sample_rate=48000`, "-t", "6", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", input]);
      inputs.push(input);
    }
    const media = await Promise.all(inputs.map(probeVideoFile));
    const catalog = prepared.sourceCatalog.map((source, index) => ({ ...source, duration: media[index].duration, width: media[index].width, height: media[index].height, hasAudio: media[index].hasAudio }));
    const output = await executeEditPlan({ inputPaths: inputs, media, sourceCatalog: catalog, plan: prepared.plan, tempDirectory: root });
    const rendered = await probeVideoFile(output);
    assert.ok(Math.abs(rendered.duration - 120) < 0.5, `expected a two-minute export, received ${rendered.duration}`);
    assert.ok(rendered.hasAudio, "long compositions retain audio through sequence assembly");
  } finally { await rm(root, { recursive: true, force: true }); }
});
