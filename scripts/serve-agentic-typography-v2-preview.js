import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { createConversationalProjectTools } from "../src/lib/editor-core/conversational-agent-tools.js";
import { injectBundledFontFaces } from "../src/lib/typography/font-preview.js";
import { createAgenticTitlePreview } from "../src/lib/typography/agentic-title-preview.js";

const root = process.cwd();
const port = Number(process.env.CLIPONAUT_TYPOGRAPHY_PREVIEW_PORT || 3334);
let generateHyperframesHtml;

function fixtureProject(duration = 15) {
  const source = { sourceId: "source-1", clipId: "clip-1", ordinal: 1, name: "portrait-skincare.mp4", duration, width: 540, height: 960, hasAudio: true, size: 1 };
  const timeline = [{ clipId: source.clipId, sourceId: source.sourceId, start: 0, end: duration }];
  return {
    id: "preview-agentic-typography-v2", revision: 1, sources: [source], timeline,
    plan: { version: "2", operations: [{ type: "sequence", clips: [{ sourceId: source.sourceId, start: 0, end: duration }] }] }, messages: []
  };
}

async function previewDocument(seconds, scenario = "v2") {
  const tools = createConversationalProjectTools(fixtureProject());
  if (scenario === "brand" || scenario === "reveal") {
    const end = scenario === "brand" ? 7 : 8;
    const created = await tools.apply_project_edits({ operations: [{
      type: "add_text_layer", text: "NIVEA", start: 3, end, font: "bodoniModa", size: "large", color: "#FFFFFF", weight: "regular", position: "top-center", zIndex: 3,
      ...(scenario === "reveal" ? { animation: { reveal: { by: "character", interval: 1 } } } : {}),
      runs: [{ text: "NIVEA", font: "bodoniModa", size: "large", color: "#FFFFFF", weight: "regular" }]
    }] });
    return compositionDocument(created.project.plan.operations.filter((operation) => operation.type === "title"), seconds);
  }
  const created = await tools.apply_project_edits({ operations: [
    {
      type: "add_text_layer", text: "NIVEA", start: 3, end: 12, font: "instrumentSerif", size: 72, color: "#FFFFFF", weight: "regular", position: "top-center", zIndex: 3,
      animation: { entrance: { type: "fade", duration: 0.35 }, reveal: { by: "character", interval: 1 } },
      runs: [{ text: "NIVEA", font: "instrumentSerif", size: 72, color: "#FFFFFF", weight: "regular" }]
    },
    {
      type: "add_text_layer", text: "BODY LOTION", start: 5, end: 14, font: "dmSans", size: 50, color: "#FFFFFF", weight: "regular", x: 0.5, y: 0.86, alignment: "center", zIndex: 2, lineHeight: 1,
      animation: { entrance: { type: "scale", duration: 0.4 } },
      runs: [
        { text: "BODY ", font: "dmSans", size: 50, color: "#FFFFFF", weight: "regular" },
        { text: "LOTION", font: "cormorantGaramond", size: 68, color: "#64C98B", weight: "bold", letterSpacing: 1.2 }
      ]
    },
    {
      type: "add_text_layer", text: "RADIANCE\nRITUAL", start: 7, end: 14, font: "instrumentSerif", size: 132, color: "#F8F1E6", weight: "regular", x: 0.5, y: 0.5, alignment: "center", zIndex: 1, lineHeight: 0.9,
      animation: { entrance: { type: "slide", duration: 0.45, direction: "up", distance: 0.06 } },
      runs: [{ text: "RADIANCE\nRITUAL", font: "instrumentSerif", size: 132, color: "#F8F1E6", weight: "regular" }]
    }
  ] });
  const nivea = created.project.plan.operations.find((operation) => operation.type === "title" && operation.text === "NIVEA");
  const styled = await tools.apply_project_edits({ operations: [{
    type: "update_text_span", layerId: nivea.layerId, runId: nivea.runs[0].runId, start: 0, end: 1,
    set: { font: "playfairDisplay", size: 92 }
  }] });
  const body = styled.project.plan.operations.find((operation) => operation.type === "title" && operation.text === "BODY LOTION");
  const lotion = body.runs.find((run) => run.text === "LOTION");
  const project = (await tools.apply_project_edits({ operations: [{
    type: "update_text_span", layerId: body.layerId, runId: lotion.runId, start: 0, end: 6,
    set: { text: "MOISTURIZER" }
  }] })).project;
  return compositionDocument(project.plan.operations.filter((operation) => operation.type === "title"), seconds);
}

async function compositionDocument(titles, seconds) {
  const titlePreview = createAgenticTitlePreview(titles, { width: 1080, height: 1920 });
  const snapshotStyles = titlePreview.elements.map((element) => `#${element.id}{visibility:hidden!important}`).concat(titlePreview.elements
    .filter((element) => element.startTime <= seconds && seconds < element.startTime + element.duration)
    .map((element) => `#${element.id}{visibility:visible!important;opacity:1!important}`)
  ).join("\n");
  const document = generateHyperframesHtml(titlePreview.elements, 15, {
    resolution: "portrait", includeStyles: true, includeScripts: false,
    styles: `${titlePreview.styles}\n${snapshotStyles}\nhtml,body{margin:0;background:#05070a;overflow:hidden}body{display:flex;align-items:flex-start!important;justify-content:center}#stage{background:radial-gradient(circle at 50% 22%,#384650 0%,#17232d 42%,#090d13 100%)!important;transform:scale(.39);transform-origin:top center}`,
    keyframes: titlePreview.keyframes
  });
  // Font files are local to the preview harness. `swap` avoids Chrome hiding
  // otherwise-ready text while it resolves those local faces for a screenshot.
  const withLocalFonts = injectBundledFontFaces(document, titlePreview.fontIds)
    .replaceAll("font-display:block", "font-display:swap");
  return withLocalFonts.replace("</body>", `<script>document.documentElement.dataset.previewTime=${JSON.stringify(Number(seconds).toFixed(2))};</script></body>`);
}

function contentType(file) {
  if (file.endsWith(".mp4")) return "video/mp4";
  if (file.endsWith(".ttf")) return "font/ttf";
  return "text/html; charset=utf-8";
}

async function serveFile(request, response, file) {
  const info = await stat(file);
  const range = request.headers.range;
  if (!range) {
    response.writeHead(200, { "content-type": contentType(file), "content-length": info.size, "accept-ranges": "bytes" });
    response.end(await readFile(file));
    return;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = Math.min(Number(match?.[1] || 0), info.size - 1);
  const end = Math.min(match?.[2] ? Number(match[2]) : info.size - 1, info.size - 1);
  const bytes = await readFile(file);
  response.writeHead(206, { "content-type": contentType(file), "content-range": `bytes ${start}-${end}/${info.size}`, "content-length": end - start + 1, "accept-ranges": "bytes" });
  response.end(bytes.subarray(start, end + 1));
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
    if (url.pathname === "/preview") {
      const seconds = Math.max(0, Math.min(14.9, Number(url.searchParams.get("t") || 8)));
      const requestedScenario = url.searchParams.get("scenario");
      const scenario = ["v2", "brand", "reveal"].includes(requestedScenario) ? requestedScenario : "v2";
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end(await previewDocument(seconds, scenario));
      return;
    }
    if (url.pathname === "/demo.mp4") return serveFile(request, response, path.join(root, "public", "demo.mp4"));
    if (url.pathname.startsWith("/fonts/") && /^[A-Za-z0-9._-]+\.ttf$/.test(url.pathname.slice("/fonts/".length))) {
      return serveFile(request, response, path.join(root, "public", url.pathname));
    }
    response.writeHead(404).end("Not found");
  } catch (error) {
    response.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end(`Preview error: ${error.message}`);
  }
});

async function start() {
  // HyperFrames publishes ESM-only browser helpers; the editor also loads the
  // same composer dynamically, so this harness follows that integration path.
  ({ generateHyperframesHtml } = await import("@hyperframes/core"));
  server.listen(port, "127.0.0.1", () => console.log(`Agentic Typography V2 preview: http://127.0.0.1:${port}/preview?t=8`));
}

start().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
