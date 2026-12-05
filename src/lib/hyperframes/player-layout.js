const MAX_CANVAS_DIMENSION = 8_192;
const CANVAS_DIMENSIONS_BY_RESOLUTION = Object.freeze({
  landscape: { width: 1920, height: 1080 },
  portrait: { width: 1080, height: 1920 },
  square: { width: 1080, height: 1080 }
});

function readDimension(html, name) {
  const match = String(html || "").match(new RegExp(`\\b${name}=["'](\\d+)["']`, "i"));
  const value = Number(match?.[1]);
  return Number.isInteger(value) && value > 0 && value <= MAX_CANVAS_DIMENSION ? value : null;
}

/**
 * Read only the trusted numeric canvas contract emitted by the server/Core.
 * This deliberately does not parse or execute composition markup.
 */
export function canvasDimensionsFromCompositionHtml(html, fallback = { width: 1080, height: 1920 }) {
  const width = readDimension(html, "data-width");
  const height = readDimension(html, "data-height");
  if (width && height) return { width, height };
  const resolution = String(html || "").match(/\bdata-resolution=["'](landscape|portrait|square)["']/i)?.[1]?.toLowerCase();
  if (resolution && CANVAS_DIMENSIONS_BY_RESOLUTION[resolution]) return CANVAS_DIMENSIONS_BY_RESOLUTION[resolution];
  return fallback;
}

/**
 * HyperFrames Player 0.9.39 can retain the previous iframe scale when its
 * srcdoc replaces a landscape document with a portrait composition. Removing
 * and restoring its documented dimensions forces its internal rescale after
 * the new document has loaded. The host remains responsively sized by CSS.
 */
export function reassertPlayerCanvasDimensions(player, { width, height }) {
  if (!player || typeof player.setAttribute !== "function" || typeof player.removeAttribute !== "function") return;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error("HyperFrames canvas dimensions are invalid.");
  player.removeAttribute("width");
  player.removeAttribute("height");
  player.setAttribute("width", String(width));
  player.setAttribute("height", String(height));
  if (player.style) {
    player.style.aspectRatio = `${width} / ${height}`;
    player.style.setProperty?.("--hyperframes-canvas-ratio", String(width / height));
  }
  const playerWrap = player.parentElement;
  if (playerWrap?.style) {
    playerWrap.style.setProperty?.("--editor-aspect", `${width} / ${height}`);
    playerWrap.style.setProperty?.("--editor-aspect-ratio", String(width / height));
  }
}
