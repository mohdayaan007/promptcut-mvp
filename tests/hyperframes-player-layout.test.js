import assert from "node:assert/strict";
import test from "node:test";
import { canvasDimensionsFromCompositionHtml, reassertPlayerCanvasDimensions, withCompositionCanvasDimensions } from "../src/lib/hyperframes/player-layout.js";

async function loadComposer() {
  // HyperFrames intentionally publishes an ESM-only export. Loading it inside
  // the test avoids tsx's CommonJS transform while matching the editor's
  // browser-side dynamic import.
  return (await import("@hyperframes/core")).generateHyperframesHtml;
}

test("composition dimensions preserve the actual canvas aspect ratio", () => {
  assert.deepEqual(canvasDimensionsFromCompositionHtml('<main data-width="720" data-height="1280"></main>'), { width: 720, height: 1280 });
  assert.deepEqual(canvasDimensionsFromCompositionHtml('<html data-resolution="landscape"></html>'), { width: 1920, height: 1080 });
  assert.deepEqual(canvasDimensionsFromCompositionHtml('<html data-resolution="portrait"></html>'), { width: 1080, height: 1920 });
  assert.deepEqual(canvasDimensionsFromCompositionHtml('<html data-resolution="square"></html>'), { width: 1080, height: 1080 });
  assert.deepEqual(canvasDimensionsFromCompositionHtml("<main></main>"), { width: 1080, height: 1920 });
});

test("HyperFrames resolution metadata keeps the player canvas aligned with its generated composition", async () => {
  const generateHyperframesHtml = await loadComposer();
  for (const [resolution, expected] of Object.entries({
    landscape: { width: 1920, height: 1080 },
    portrait: { width: 1080, height: 1920 },
    square: { width: 1080, height: 1080 }
  })) {
    const html = generateHyperframesHtml([], 1, { resolution, includeStyles: true, includeScripts: false });
    assert.deepEqual(canvasDimensionsFromCompositionHtml(html), expected, `${resolution} composition`);
  }
});

test("srcdoc composition root exposes dimensions that HyperFrames Player probes", async () => {
  const generateHyperframesHtml = await loadComposer();
  const generated = generateHyperframesHtml([], 1, { resolution: "portrait", includeStyles: true, includeScripts: false });
  assert.match(generated, /<html data-composition-id=/);
  assert.doesNotMatch(generated, /<html[^>]+data-width=/);

  const enriched = withCompositionCanvasDimensions(generated, canvasDimensionsFromCompositionHtml(generated));
  assert.match(enriched, /<html[^>]+data-width="1080"[^>]+data-height="1920"/);
  assert.deepEqual(canvasDimensionsFromCompositionHtml(enriched), { width: 1080, height: 1920 });
  assert.equal(withCompositionCanvasDimensions(enriched, { width: 720, height: 1280 }).match(/data-width=/g)?.length, 1);
  assert.match(withCompositionCanvasDimensions(enriched, { width: 720, height: 1280 }), /data-width="720" data-height="1280"/);
  assert.throws(() => withCompositionCanvasDimensions("<body></body>", { width: 1080, height: 1920 }), /root is missing/);
  assert.throws(() => withCompositionCanvasDimensions(generated, { width: 9_000, height: 1_920 }), /dimensions are invalid/);
});

test("reasserting HyperFrames dimensions updates both player attributes and its intrinsic aspect ratio", () => {
  const attributes = new Map([["width", "1080"], ["height", "1920"]]);
  const player = {
    parentElement: { style: { setProperty(name, value) { this[name] = value; } } },
    style: {
      aspectRatio: "1080 / 1920",
      setProperty(name, value) { this[name] = value; }
    },
    removeAttribute(name) { attributes.delete(name); },
    setAttribute(name, value) { attributes.set(name, value); }
  };

  reassertPlayerCanvasDimensions(player, { width: 1920, height: 1080 });

  assert.equal(attributes.get("width"), "1920");
  assert.equal(attributes.get("height"), "1080");
  assert.equal(player.style.aspectRatio, "1920 / 1080");
  assert.equal(player.style["--hyperframes-canvas-ratio"], String(1920 / 1080));
  assert.equal(player.parentElement.style["--editor-aspect"], "1920 / 1080");
  assert.equal(player.parentElement.style["--editor-aspect-ratio"], String(1920 / 1080));
});

test("invalid player canvas dimensions are rejected", () => {
  const player = { setAttribute() {}, removeAttribute() {}, style: {} };
  assert.throws(() => reassertPlayerCanvasDimensions(player, { width: 0, height: 1920 }), /dimensions are invalid/);
  assert.doesNotThrow(() => reassertPlayerCanvasDimensions(null, { width: 0, height: 0 }));
});
