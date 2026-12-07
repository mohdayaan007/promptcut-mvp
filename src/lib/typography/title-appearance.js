// The browser preview is the creator-facing reference for default title
// readability. Keep this intentionally small and renderer-neutral: the ASS
// exporter consumes the same values rather than inheriting libass defaults.
export const DEFAULT_TITLE_SHADOW = Object.freeze({
  x: 0,
  y: 2,
  blur: 12,
  // libass's blur radius is substantially broader than the browser CSS
  // radius for the same number; this calibrated export value matches it.
  assBlur: 4,
  assOpacity: 0.45,
  opacity: 0.62
});

export function defaultTitleCssShadow() {
  const { x, y, blur, opacity } = DEFAULT_TITLE_SHADOW;
  return `${x}px ${y}px ${blur}px rgba(0,0,0,${opacity})`;
}

function assAlpha(opacity) {
  return Math.round((1 - opacity) * 255).toString(16).padStart(2, "0").toUpperCase();
}

// libass cannot inherit a browser CSS text-shadow. The shadow is therefore
// painted in a separate, blurred dialogue below the filled foreground.
export function defaultTitleAssShadowOverrides() {
  const { x, y, assBlur, assOpacity } = DEFAULT_TITLE_SHADOW;
  const xShadow = x ? `\\xshad${x}` : "";
  // libass only produces a shadow from a non-zero border mask. The border is
  // fully transparent in this shadow-only dialogue, so it never becomes a
  // visible outline around the subsequently painted foreground glyph.
  return `\\1a&HFF&\\3a&HFF&\\4c&H000000&\\4a&H${assAlpha(assOpacity)}&\\bord1${xShadow}\\yshad${y}\\blur${assBlur}`;
}

// Never inherit an outline or shadow from an ASS style. This is important for
// existing saved titles which do not explicitly request either treatment.
export function defaultTitleAssForegroundOverrides() {
  return "\\bord0\\shad0";
}
