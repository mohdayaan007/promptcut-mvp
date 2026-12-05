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

function withRootDimensionAttribute(openingTag, name, value) {
  const attribute = new RegExp(`\\s${name}\\s*=\\s*["'][^"']*["']`, "i");
  const normalized = ` ${name}="${value}"`;
  return attribute.test(openingTag)
    ? openingTag.replace(attribute, normalized)
    : openingTag.replace(/>$/, `${normalized}>`);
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
 * The HyperFrames Player probes composition dimensions from the document root
 * when loading srcdoc. Core's generated HTML currently exposes only
 * data-resolution, so add the already-validated canvas dimensions where the
 * player expects them before the iframe loads.
 */
export function withCompositionCanvasDimensions(html, { width, height }) {
  if (typeof html !== "string") throw new Error("HyperFrames composition HTML is invalid.");
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width > MAX_CANVAS_DIMENSION || height > MAX_CANVAS_DIMENSION) {
    throw new Error("HyperFrames canvas dimensions are invalid.");
  }
  if (!/<html\b[^>]*>/i.test(html)) throw new Error("HyperFrames composition root is missing.");
  return html.replace(/<html\b[^>]*>/i, (openingTag) => withRootDimensionAttribute(
    withRootDimensionAttribute(openingTag, "data-width", width),
    "data-height",
    height
  ));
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
