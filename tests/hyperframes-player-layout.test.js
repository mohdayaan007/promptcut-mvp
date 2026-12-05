import assert from "node:assert/strict";
import test from "node:test";
import { canvasDimensionsFromCompositionHtml, reassertPlayerCanvasDimensions } from "../src/lib/hyperframes/player-layout.js";

test("composition dimensions preserve the actual canvas aspect ratio", () => {
  assert.deepEqual(canvasDimensionsFromCompositionHtml('<main data-width="720" data-height="1280"></main>'), { width: 720, height: 1280 });
  assert.deepEqual(canvasDimensionsFromCompositionHtml("<main></main>"), { width: 1080, height: 1920 });
});

test("reasserting HyperFrames dimensions updates both player attributes and its intrinsic aspect ratio", () => {
  const attributes = new Map([["width", "1080"], ["height", "1920"]]);
  const player = {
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
});

test("invalid player canvas dimensions are rejected", () => {
  const player = { setAttribute() {}, removeAttribute() {}, style: {} };
  assert.throws(() => reassertPlayerCanvasDimensions(player, { width: 0, height: 1920 }), /dimensions are invalid/);
  assert.doesNotThrow(() => reassertPlayerCanvasDimensions(null, { width: 0, height: 0 }));
});
