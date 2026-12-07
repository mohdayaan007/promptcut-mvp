import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";
import { createConversationalProjectTools } from "../src/lib/editor-core/conversational-agent-tools.js";
import { validateConversationPlan } from "../src/lib/editor-core/conversation-state.js";
import { executeEditPlan } from "../src/lib/editor-core/edit-executor.js";
import { probeVideoFile } from "../src/lib/media/media-probe.js";
import { buildAssDocument } from "../src/lib/title-renderer.js";
import { createAgenticTitlePreview } from "../src/lib/typography/agentic-title-preview.js";
import { injectBundledFontFaces } from "../src/lib/typography/font-preview.js";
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

test("shared bundled-font layout preserves whole words, explicit lines, rich runs, and Unicode safely", () => {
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

  const threeLine = {
    ...brand, layerId: "title-layout-three-lines-12345678", text: "YOUR SKIN\nDESERVES\nBETTER CARE", size: 82,
    runs: [
      { runId: "run-layout-three-a-12345678", text: "YOUR SKIN\n", font: "dmSans", size: 82, color: "#FFFFFF", weight: "regular" },
      { runId: "run-layout-three-b-12345678", text: "DESERVES\n", font: "bodoniModa", size: 96, color: "#F8F1E6", weight: "regular" },
      { runId: "run-layout-three-c-12345678", text: "BETTER CARE", font: "dmSans", size: 82, color: "#FFFFFF", weight: "regular" }
    ]
  };
  assert.deepEqual(titleLayoutPlan(threeLine, { width: 540, height: 960 }).lines.map((line) => line.fragments.map((fragment) => fragment.text).join("")), ["YOUR SKIN", "DESERVES", "BETTER CARE"], "three authored lines and their run styles are never recomposed");

  const automaticCopy = {
    ...brand, layerId: "title-layout-automatic-12345678", text: "YOUR SKIN DESERVES BETTER CARE EVERY DAY", size: 88,
    runs: [{ runId: "run-layout-automatic-12345678", text: "YOUR SKIN DESERVES BETTER CARE EVERY DAY", font: "dmSans", size: 88, color: "#FFFFFF", weight: "regular" }]
  };
  const automaticLines = titleLayoutPlan(automaticCopy, { width: 540, height: 960 }).lines.map((line) => line.fragments.map((fragment) => fragment.text).join(""));
  assert.ok(automaticLines.length > 1, "long unconstrained copy uses readable word lines instead of shrinking into one line");
  assert.equal(automaticLines.join(" ").replace(/\s+/g, " ").trim(), automaticCopy.text, "automatic wrapping preserves every word and its order");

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

function parityTitle() {
  return {
    type: "title", layerId: "title-parity-nivea-12345678", text: "NIVEA", start: 3, end: 7,
    font: "bodoniModa", size: "large", color: "#FFFFFF", weight: "regular", position: "top-center", zIndex: 3,
    animation: { reveal: { by: "character", interval: 1 } },
    runs: [{ runId: "run-parity-nivea-12345678", text: "NIVEA", font: "bodoniModa", size: "large", color: "#FFFFFF", weight: "regular" }]
  };
}

async function browserPreviewFrame(root, title, seconds, label, { width = 1080, height = 1920, inspectBounds = false } = {}) {
  const preview = createAgenticTitlePreview([title], { width, height });
  const stageIndex = titleRevealStages(title).findIndex((stage) => seconds >= stage.start && seconds < stage.end);
  assert.ok(stageIndex >= 0, `no preview stage is active at ${seconds}s`);
  const suffix = stageIndex ? `-reveal-${stageIndex}` : "";
  const element = preview.elements.find((candidate) => candidate.id === `${title.layerId}${suffix}`);
  assert.ok(element, `missing preview element for ${seconds}s`);
  const { generateHyperframesHtml } = await import("@hyperframes/core");
  let html = generateHyperframesHtml([{ ...element, startTime: 0, duration: 1 }], 1, {
    resolution: "portrait", includeStyles: true, includeScripts: false,
    styles: `html,body{margin:0!important;width:${width}px!important;height:${height}px!important;overflow:hidden!important;background:#808080!important;}#stage{width:${width}px!important;height:${height}px!important;}\n${preview.styles}`,
    keyframes: {}
  });
  // Serve the generated document and the exact app-owned font bytes from one
  // local origin, matching the browser preview's font loading contract.
  html = injectBundledFontFaces(html, preview.fontIds);
  const documentPath = path.join(root, `${label}-browser.html`);
  const imagePath = path.join(root, `${label}-browser.png`);
  await writeFile(documentPath, html, "utf8");
  if (process.env.TITLE_PARITY_EVIDENCE_DIRECTORY) {
    await mkdir(process.env.TITLE_PARITY_EVIDENCE_DIRECTORY, { recursive: true });
    await copyFile(documentPath, path.join(process.env.TITLE_PARITY_EVIDENCE_DIRECTORY, `${label}-browser.html`));
  }
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
    if (pathname === "/preview.html") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (pathname.startsWith("/fonts/")) {
      const filename = path.basename(decodeURIComponent(pathname));
      try {
        response.writeHead(200, { "content-type": "font/ttf", "cache-control": "no-store" });
        response.end(await readFile(path.join(process.cwd(), "public", "fonts", filename)));
      } catch { response.writeHead(404); response.end(); }
      return;
    }
    response.writeHead(404); response.end();
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const { port } = server.address();
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.goto(`http://127.0.0.1:${port}/preview.html`, { waitUntil: "load" });
    await page.evaluate(async () => { await document.fonts.ready; });
    await page.addStyleTag({ content: "#stage{background-color:#808080!important;}" });
    const bounds = inspectBounds ? await page.evaluate(({ width, height }) => {
      const stage = document.querySelector("#stage") || document.body;
      const stageRect = stage.getBoundingClientRect();
      const scaleX = width / stageRect.width;
      const scaleY = height / stageRect.height;
      const safe = { left: width * 0.07, right: width * 0.93, top: height * 0.07, bottom: height * 0.93, shadow: 14 };
      const lines = [...document.querySelectorAll('[data-name="title"]')].flatMap((element) => {
        const rectangles = [...element.querySelectorAll("span[data-hf-id]")]
          .filter((span) => getComputedStyle(span).visibility !== "hidden")
          .map((span) => span.getBoundingClientRect())
          .filter((rect) => rect.width > 0 && rect.height > 0);
        if (!rectangles.length) return [];
        const left = Math.min(...rectangles.map((rect) => (rect.left - stageRect.left) * scaleX));
        const right = Math.max(...rectangles.map((rect) => (rect.right - stageRect.left) * scaleX));
        const top = Math.min(...rectangles.map((rect) => (rect.top - stageRect.top) * scaleY));
        const bottom = Math.max(...rectangles.map((rect) => (rect.bottom - stageRect.top) * scaleY));
        return [{ left, right, top, bottom, outsideSafeFrame: left - safe.shadow < safe.left || right + safe.shadow > safe.right || top - safe.shadow < safe.top || bottom + safe.shadow > safe.bottom }];
      });
      return { lines, violations: lines.filter((line) => line.outsideSafeFrame), safe };
    }, { width, height }) : null;
    await page.screenshot({ path: imagePath });
    return inspectBounds ? { imagePath, bounds } : imagePath;
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function imageFrame(file, width, height) {
  const { stdout } = await run("ffmpeg", ["-v", "error", "-i", file, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], { encoding: "buffer", maxBuffer: width * height * 4 });
  return Buffer.from(stdout);
}

function titleAppearance(frame, { width, height }) {
  let filledPixels = 0;
  let shadowPixels = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < Math.floor(height * 0.3); y += 1) for (let x = 0; x < width; x += 1) {
    const offset = (y * width + x) * 3;
    const red = frame[offset];
    const green = frame[offset + 1];
    const blue = frame[offset + 2];
    if (red > 220 && green > 220 && blue > 220) {
      filledPixels += 1;
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
    if (red < 112 && green < 112 && blue < 112) shadowPixels += 1;
  }
  assert.ok(maxX >= minX && maxY >= minY, "expected a filled white title");
  return { filledPixels, shadowPixels, width: maxX - minX + 1, height: maxY - minY + 1, minX, minY, maxX, maxY };
}

function assertSimilarTitleAppearance(browserFrame, exportedFrame, dimensions, seconds) {
  const browser = titleAppearance(browserFrame, dimensions);
  const exported = titleAppearance(exportedFrame, dimensions);
  for (const key of ["filledPixels", "width", "height"]) {
    const ratio = exported[key] / browser[key];
    assert.ok(ratio > 0.5 && ratio < 1.45, `${seconds}s ${key} diverged between browser (${browser[key]}) and export (${exported[key]})`);
  }
  assert.ok(browser.shadowPixels > 25, `${seconds}s browser reference includes the shared shadow`);
  assert.ok(exported.shadowPixels > 25, `${seconds}s export includes the shared shadow`);
  const shadowRatio = exported.shadowPixels / browser.shadowPixels;
  assert.ok(shadowRatio > 0.5 && shadowRatio < 2, `${seconds}s shadow footprint diverged between browser (${browser.shadowPixels}) and export (${exported.shadowPixels})`);
  assert.ok(Math.abs((exported.minX + exported.maxX) - (browser.minX + browser.maxX)) < 24, `${seconds}s title center diverged between browser and export`);
  assert.ok(Math.abs(exported.minY - browser.minY) < 12, `${seconds}s title top diverged between browser and export`);
  return { browser, exported };
}

function colorBounds(frame, { width, height, predicate, label }) {
  let count = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const offset = (y * width + x) * 3;
    if (!predicate(frame[offset], frame[offset + 1], frame[offset + 2])) continue;
    count += 1;
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  assert.ok(count > 0, `expected ${label} pixels`);
  return { count, minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

function mixedBodyLotionTitle() {
  return {
    type: "title", layerId: "title-layout-body-lotion-12345678", text: "BODY LOTION", start: 1, end: 5,
    font: "dmSans", size: 58, color: "#FFFFFF", weight: "regular", position: "bottom-center", zIndex: 3, lineHeight: 1,
    runs: [
      { runId: "run-layout-body-12345678", text: "BODY ", font: "dmSans", size: 58, color: "#FFFFFF", weight: "regular" },
      { runId: "run-layout-lotion-12345678", text: "LOTION", font: "cormorantGaramond", size: 64, color: "#64C98B", weight: "bold", letterSpacing: 2 }
    ]
  };
}

test("rich ASS title runs reset scale and tracking in both font-transition directions", () => {
  const title = {
    type: "title", layerId: "title-rich-ass-state-12345678", text: "BODONI DM BODONI", start: 1, end: 5,
    font: "bodoniModa", size: 80, color: "#FFFFFF", weight: "regular", position: "center",
    runs: [
      { runId: "run-rich-ass-bodoni-a-12345678", text: "BODONI ", font: "bodoniModa", size: 80, color: "#FFFFFF", weight: "regular", letterSpacing: 1.5 },
      { runId: "run-rich-ass-dm-12345678", text: "DM ", font: "dmSans", size: 64, color: "#64C98B", weight: "bold" },
      { runId: "run-rich-ass-bodoni-b-12345678", text: "BODONI", font: "bodoniModa", size: 80, color: "#FFFFFF", weight: "regular" }
    ]
  };
  const ass = buildAssDocument([title], { width: 1080, height: 1920 });
  const bodoniTracked = /\\fnBodoni Moda\\fs80\\fscx140\\fscy150\\c&H00FFFFFF&\\b0\\fsp1\.5\}BODONI/.source;
  const dmReset = /\\fnDM Sans 9pt\\fs64\\fscx128\\fscy132\\c&H008BC964&\\b1\\fsp0\}DM/.source;
  const bodoniReset = /\\fnBodoni Moda\\fs80\\fscx140\\fscy150\\c&H00FFFFFF&\\b0\\fsp0\}BODONI/.source;
  assert.match(ass, new RegExp(bodoniTracked), "Bodoni's calibrated scale and explicit tracking are retained");
  assert.match(ass, new RegExp(dmReset), "Bodoni → DM Sans resets scale and tracking");
  assert.match(ass, new RegExp(bodoniReset), "DM Sans → Bodoni restores calibrated scale while resetting tracking");
  assert.equal((ass.match(new RegExp(bodoniTracked, "g")) || []).length, 1, "the foreground preserves the styled Bodoni word once");
  assert.match(ass, /\\fnBodoni Moda\\fs80\\fscx140\\fscy150\\b0\\fsp1\.5\}BODONI/, "the shadow uses the same Bodoni scale and tracking");
  assert.match(ass, /\\fnDM Sans 9pt\\fs64\\fscx128\\fscy132\\b1\\fsp0\}DM/, "the shadow resets DM Sans scale and tracking too");

  const animated = buildAssDocument([{ ...title, animation: { entrance: { type: "scale", duration: 0.4 } } }], { width: 1080, height: 1920 });
  assert.match(animated, /\\fnBodoni Moda\\fs80\\fscx118\\fscy126\\t\(0,400,\\fscx140\\fscy150\).*\\fsp1\.5/, "Bodoni's calibrated run keeps its scale entrance");
  assert.match(animated, /\\fnDM Sans 9pt\\fs64\\fscx108\\fscy111\\t\(0,400,\\fscx128\\fscy132\).*\\fsp0/, "a calibrated DM Sans run keeps its scale entrance after Bodoni");
});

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
  const bodyLayout = titleLayoutPlan(body, { width: 540, height: 960 });
  const lotionLine = bodyLayout.lines.find((line) => line.fragments.some((fragment) => fragment.letterSpacing === 1.2));
  assert.equal(preview.elements.length, 7, "five NIVEA snapshots plus BODY LOTION and the headline");
  assert.match(preview.styles, /top:125px!important/);
  assert.match(preview.styles, new RegExp(`top:${bodyLayout.boxTop}px!important`));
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
  assert.match(html, /RADIANCE<\/span><br><span[^>]*>RITUAL/, "HyperFrames preserves planner-authored lines through its supported inline rich-text contract");
  assert.doesNotMatch(html, /agentic-title-layout|agentic-title-line/, "the preview no longer relies on rich-text wrappers HyperFrames strips");

  const ass = buildAssDocument(titles, { width: 540, height: 960 });
  assert.match(ass, /Dialogue: 6,0:00:03\.00,0:00:04\.00/);
  assert.match(ass, /Dialogue: 7,0:00:07\.00,0:00:12\.00/);
  assert.match(ass, /\\an8\\pos\(270,125\)\\fad\(350,0\)/);
  assert.match(ass, /\\alpha&HFF&/);
  assert.match(ass, /\\1a&HFF&\\3a&HFF&\\4c&H000000&\\4a&H8C&\\bord1\\yshad2\\blur4/);
  assert.match(ass, /\\bord0\\shad0\\fn/);
  assert.match(ass, /\\fnPlayfair Display\\fs92\\fscx100\\fscy100\\c/, "fonts without a calibration explicitly restore their saved scale");
  assert.ok(lotionLine, "the styled word remains in a deterministic rich-text line");
  assert.match(ass, new RegExp(`\\\\an8\\\\pos\\(270,${bodyLayout.boxTop + lotionLine.offset - 8}\\).*\\\\fsp1\\.2`));
  assert.equal((ass.match(/\\move\(270,\d+,270,\d+,0,450\)\\fad\(450,0\)/g) || []).length, 4, "both editorial lines carry matching foreground and shadow entrances");
});

test("Bodoni Moda browser preview and FFmpeg export retain filled glyphs, shadow, placement, and character reveal stages", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cliponaut-title-parity-"));
  const evidenceDirectory = process.env.TITLE_PARITY_EVIDENCE_DIRECTORY;
  try {
    const title = parityTitle();
    assert.match(buildAssDocument([title], { width: 1080, height: 1920 }), /\\fnBodoni Moda\\fs192\\fscx140\\fscy150/, "the exporter retains the selected bundled Bodoni Moda face and its calibrated renderer scale");
    const source = path.join(root, "portrait-reference.mp4");
    await run("ffmpeg", [
      "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x808080:s=1080x1920:r=30",
      "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000", "-t", "7", "-shortest",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source
    ]);
    const media = await probeVideoFile(source);
    const sourceCatalog = [{ sourceId: "source-1", index: 0, ordinal: 1, filename: "portrait-reference.mp4", duration: media.duration, width: media.width, height: media.height, hasAudio: media.hasAudio }];
    const plan = { version: "2", operations: [
      { type: "sequence", clips: [{ sourceId: "source-1", start: 0, end: 7 }] },
      title
    ] };
    const output = await executeEditPlan({ inputPaths: [source], media: [media], sourceCatalog, plan, tempDirectory: root });
    const dimensions = await outputDimensions(output);
    assert.deepEqual(dimensions, { width: 1080, height: 1920 });

    const evidence = {};
    for (const [label, seconds] of [["03-5", 3.5], ["04-0", 4], ["06-0", 6]]) {
      const browserImage = await browserPreviewFrame(root, title, seconds, label);
      const exportedImage = path.join(root, `${label}-export.png`);
      await run("ffmpeg", ["-v", "error", "-y", "-i", output, "-ss", String(seconds), "-frames:v", "1", exportedImage]);
      if (evidenceDirectory) {
        await mkdir(evidenceDirectory, { recursive: true });
        await copyFile(browserImage, path.join(evidenceDirectory, `${label}-browser.png`));
        await copyFile(exportedImage, path.join(evidenceDirectory, `${label}-export.png`));
      }
      evidence[label] = assertSimilarTitleAppearance(
        await imageFrame(browserImage, dimensions.width, dimensions.height),
        await imageFrame(exportedImage, dimensions.width, dimensions.height),
        dimensions,
        seconds
      );
    }
    assert.ok(evidence["04-0"].browser.filledPixels > evidence["03-5"].browser.filledPixels, "the browser reference reveals a second character at 4 seconds");
    assert.ok(evidence["06-0"].exported.filledPixels > evidence["04-0"].exported.filledPixels, "the exported title continues its character reveal at 6 seconds");
    if (evidenceDirectory) {
      await copyFile(output, path.join(evidenceDirectory, "nivea-parity.mp4"));
      await writeFile(path.join(evidenceDirectory, "metrics.json"), JSON.stringify({ dimensions, evidence }, null, 2));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("near-limit mixed BODY LOTION keeps actual Chromium and FFmpeg glyphs inside the portrait safe frame", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cliponaut-mixed-title-parity-"));
  const evidenceDirectory = process.env.TITLE_PARITY_EVIDENCE_DIRECTORY;
  try {
    const dimensions = { width: 540, height: 960 };
    const title = mixedBodyLotionTitle();
    const layout = titleLayoutPlan(title, dimensions);
    assert.deepEqual(layout.lines.map((line) => line.fragments.map((fragment) => fragment.text).join("")), ["BODY LOTION"], "the calibrated planner keeps this genuinely fitting mixed title on one intentional line");
    assert.ok(layout.lines[0].width < layout.availableWidth, "the mixed run has deterministic room for its shared shadow envelope");

    const source = path.join(root, "portrait-mixed-reference.mp4");
    await run("ffmpeg", [
      "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x808080:s=540x960:r=30",
      "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000", "-t", "5", "-shortest",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source
    ]);
    const media = await probeVideoFile(source);
    const sourceCatalog = [{ sourceId: "source-1", index: 0, ordinal: 1, filename: "portrait-mixed-reference.mp4", duration: media.duration, width: media.width, height: media.height, hasAudio: media.hasAudio }];
    const plan = { version: "2", operations: [{ type: "sequence", clips: [{ sourceId: "source-1", start: 0, end: 5 }] }, title] };
    const output = await executeEditPlan({ inputPaths: [source], media: [media], sourceCatalog, plan, tempDirectory: root });
    assert.deepEqual(await outputDimensions(output), dimensions);

    const browser = await browserPreviewFrame(root, title, 2, "mixed-body-lotion", { ...dimensions, inspectBounds: true });
    assert.equal(browser.bounds.violations.length, 0, `actual Chromium span bounds must remain safe: ${JSON.stringify(browser.bounds)}`);
    const exportedImage = path.join(root, "mixed-body-lotion-export.png");
    await run("ffmpeg", ["-v", "error", "-y", "-ss", "2", "-i", output, "-frames:v", "1", exportedImage]);
    const browserFrame = await imageFrame(browser.imagePath, dimensions.width, dimensions.height);
    const exportedFrame = await imageFrame(exportedImage, dimensions.width, dimensions.height);
    const foreground = (red, green, blue) => (red > 220 && green > 220 && blue > 220) || (green > 125 && green > red + 38 && green > blue + 18);
    const white = (red, green, blue) => red > 220 && green > 220 && blue > 220;
    const green = (red, greenValue, blue) => greenValue > 125 && greenValue > red + 38 && greenValue > blue + 18;
    const browserBounds = colorBounds(browserFrame, { ...dimensions, predicate: foreground, label: "browser mixed-title foreground" });
    const exportBounds = colorBounds(exportedFrame, { ...dimensions, predicate: foreground, label: "export mixed-title foreground" });
    const browserBody = colorBounds(browserFrame, { ...dimensions, predicate: white, label: "browser BODY foreground" });
    const exportBody = colorBounds(exportedFrame, { ...dimensions, predicate: white, label: "export BODY foreground" });
    const browserLotion = colorBounds(browserFrame, { ...dimensions, predicate: green, label: "browser LOTION foreground" });
    const exportLotion = colorBounds(exportedFrame, { ...dimensions, predicate: green, label: "export LOTION foreground" });
    const safeLeft = Math.ceil(dimensions.width * 0.07);
    const safeRight = Math.floor(dimensions.width * 0.93);
    assert.ok(browserBounds.minX >= safeLeft && browserBounds.maxX <= safeRight, `browser mixed title must fit ${safeLeft}..${safeRight}: ${JSON.stringify(browserBounds)}`);
    assert.ok(exportBounds.minX >= safeLeft && exportBounds.maxX <= safeRight, `export mixed title must fit ${safeLeft}..${safeRight}: ${JSON.stringify(exportBounds)}`);
    assert.ok(exportBounds.width / browserBounds.width > 0.62 && exportBounds.width / browserBounds.width < 1.42, "mixed title width remains visually comparable across preview and export");
    assert.ok(Math.abs((exportBounds.minX + exportBounds.maxX) - (browserBounds.minX + browserBounds.maxX)) < 48, "mixed title remains centered in preview and export");
    for (const [label, previewRun, exportRun] of [["BODY", browserBody, exportBody], ["LOTION", browserLotion, exportLotion]]) {
      assert.ok(exportRun.width / previewRun.width > 0.88 && exportRun.width / previewRun.width < 1.12, `${label} keeps its calibrated browser/export width`);
      assert.ok(exportRun.height / previewRun.height > 0.85 && exportRun.height / previewRun.height < 1.15, `${label} keeps its calibrated browser/export height`);
      assert.ok(Math.abs(exportRun.minY - previewRun.minY) < 12, `${label} keeps its calibrated browser/export top position`);
    }
    if (evidenceDirectory) {
      await mkdir(evidenceDirectory, { recursive: true });
      await copyFile(browser.imagePath, path.join(evidenceDirectory, "mixed-body-lotion-browser.png"));
      await copyFile(exportedImage, path.join(evidenceDirectory, "mixed-body-lotion-export.png"));
      await copyFile(output, path.join(evidenceDirectory, "mixed-body-lotion-parity.mp4"));
      await writeFile(path.join(evidenceDirectory, "mixed-body-lotion-metrics.json"), JSON.stringify({ layout, browser: browser.bounds, browserBounds, exportBounds, browserBody, exportBody, browserLotion, exportLotion }, null, 2));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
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
