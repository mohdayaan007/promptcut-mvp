import { FONT_CATALOG, titleFontSize } from "@/lib/title-config";
import { titleGraphemes, titleLayout, titleLineHeight, titleRevealedRuns, titleTextCase } from "@/lib/typography/agentic-title-model";

// These values are deliberately conservative. They are shared by the browser
// and ASS paths so a title never relies on one renderer's arbitrary wrapping.
export const TITLE_LAYOUT_LIMITS = Object.freeze({
  safeInset: 0.07,
  minimumScale: 0.6,
  minimumWidth: 48,
  maximumWidth: 0.86
});

const FONT_WIDTH_MULTIPLIERS = Object.freeze({
  instrumentSerif: 0.96, bodoniModa: 0.92, playfairDisplay: 0.98, cormorantGaramond: 0.94,
  libreBaskerville: 1, dmSerifDisplay: 0.99, barlowCondensed: 0.75, bebasNeue: 0.76,
  oswald: 0.8, anton: 0.86, jetbrainsMono: 1.04, inter: 0.94, dmSans: 0.94,
  manrope: 0.95, spaceGrotesk: 0.96, archivo: 0.93, outfit: 0.94, sora: 0.96,
  plusJakartaSans: 0.95, poppins: 0.97, caveat: 0.92, dancingScript: 0.96
});

export class TitleLayoutError extends Error {
  constructor(message = "This title cannot fit inside the supported safe frame.") {
    super(message);
    this.name = "TitleLayoutError";
  }
}

function rounded(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function fontMultiplier(fontId) {
  return FONT_WIDTH_MULTIPLIERS[fontId] || 1;
}

function graphemeAdvance(grapheme) {
  if (/^\s$/u.test(grapheme)) return 0.3;
  if (/^[\p{Extended_Pictographic}\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(grapheme)) return 1;
  if (/^[A-ZÀ-Þ]$/u.test(grapheme)) return 0.68;
  if (/^[a-zà-ÿ]$/u.test(grapheme)) return 0.53;
  if (/^[0-9]$/u.test(grapheme)) return 0.58;
  if (/^[.,;:!?()\[\]{}'"“”‘’\-–—]$/u.test(grapheme)) return 0.34;
  return 0.68;
}

function sameStyle(left, right) {
  return left.font === right.font && left.weight === right.weight && left.size === right.size
    && left.color === right.color && left.letterSpacing === right.letterSpacing && left.visible === right.visible;
}

function appendFragment(target, fragment, text) {
  if (!text) return;
  const previous = target.at(-1);
  if (previous && sameStyle(previous, fragment)) previous.text += text;
  else target.push({ ...fragment, text });
}

function styleForFragment(title, fragment, height, scale) {
  const font = fragment.font || title.font;
  if (!FONT_CATALOG[font]) throw new TitleLayoutError("This title uses a font that is not available in the editor.");
  const requestedSize = title.presentation === "hero_display"
    ? Math.round(height * 0.14)
    : titleFontSize(fragment.size ?? title.size ?? "medium", height);
  const size = Math.max(12, Math.round(requestedSize * scale));
  // Fitting reduces effective type size, never a creator's explicit tracking.
  // That keeps intentional per-word character while retaining a deterministic
  // escape hatch for narrow frames.
  const tracking = Number.isFinite(fragment.letterSpacing) ? fragment.letterSpacing : 0;
  return {
    ...fragment,
    font,
    size,
    color: fragment.color || title.color || "#FFFFFF",
    weight: fragment.weight || title.weight || "regular",
    letterSpacing: tracking
  };
}

function fragmentWidth(fragment) {
  const graphemes = titleGraphemes(fragment.text);
  const glyphWidth = graphemes.reduce((total, grapheme) => total + graphemeAdvance(grapheme), 0)
    * fragment.size * fontMultiplier(fragment.font);
  return glyphWidth + Math.max(0, graphemes.length - 1) * fragment.letterSpacing;
}

function tokenWidth(token) {
  return token.fragments.reduce((total, fragment) => total + fragmentWidth(fragment), 0);
}

function tokensForRuns(title, visibleUnits, height, scale) {
  const lines = [[]];
  let active = null;
  const flush = () => { active = null; };
  for (const revealed of titleRevealedRuns(title, visibleUnits)) {
    const fragment = styleForFragment(title, revealed, height, scale);
    const text = titleTextCase(fragment.text, title.renderCaseStyle);
    const graphemes = titleGraphemes(text);
    for (let index = 0; index < graphemes.length; index += 1) {
      const grapheme = graphemes[index];
      // Intl.Segmenter preserves CRLF as one grapheme cluster, while some
      // older callers provide separate CR and LF units. Both forms are an
      // authored hard line break, never a printable word fragment.
      if (grapheme === "\r" && graphemes[index + 1] === "\n") continue;
      if (grapheme === "\r\n" || grapheme === "\n" || grapheme === "\r") {
        flush();
        lines.push([]);
        continue;
      }
      const kind = /^\s$/u.test(grapheme) ? "space" : "word";
      if (!active || active.kind !== kind) {
        active = { kind, fragments: [] };
        lines.at(-1).push(active);
      }
      appendFragment(active.fragments, fragment, grapheme);
    }
  }
  return lines;
}

function trimTrailingSpaces(tokens) {
  while (tokens.at(-1)?.kind === "space") tokens.pop();
  return tokens;
}

function wrapExplicitLine(tokens, availableWidth) {
  const lines = [];
  let current = [];
  let currentWidth = 0;
  let pendingSpaces = [];
  for (const token of tokens) {
    if (token.kind === "space") {
      if (current.length) pendingSpaces.push(token);
      continue;
    }
    const wordWidth = tokenWidth(token);
    if (wordWidth > availableWidth + 0.01) return null;
    const spacesWidth = pendingSpaces.reduce((total, space) => total + tokenWidth(space), 0);
    if (current.length && currentWidth + spacesWidth + wordWidth > availableWidth + 0.01) {
      lines.push(trimTrailingSpaces(current));
      current = [token];
      currentWidth = wordWidth;
    } else {
      if (current.length) {
        current.push(...pendingSpaces);
        currentWidth += spacesWidth;
      }
      current.push(token);
      currentWidth += wordWidth;
    }
    pendingSpaces = [];
  }
  if (current.length || !lines.length) lines.push(trimTrailingSpaces(current));
  return lines;
}

function horizontalBounds(layout, width) {
  const inset = width * TITLE_LAYOUT_LIMITS.safeInset;
  const x = layout.x * width;
  const toLeft = x - inset;
  const toRight = width - inset - x;
  const extent = layout.horizontal === "left" ? toRight : layout.horizontal === "right" ? toLeft : Math.min(toLeft, toRight) * 2;
  return Math.floor(Math.min(width * TITLE_LAYOUT_LIMITS.maximumWidth, extent));
}

function candidateLayout(title, dimensions, visibleUnits, scale) {
  const { width, height } = dimensions;
  const layout = titleLayout(title);
  const availableWidth = horizontalBounds(layout, width);
  if (!Number.isFinite(availableWidth) || availableWidth < TITLE_LAYOUT_LIMITS.minimumWidth) {
    throw new TitleLayoutError("This title placement does not leave a supported safe text area.");
  }
  const explicitLines = tokensForRuns(title, visibleUnits, height, scale);
  const tokenLines = explicitLines.flatMap((line) => wrapExplicitLine(line, availableWidth) || []);
  if (!tokenLines.length || explicitLines.some((line) => !wrapExplicitLine(line, availableWidth))) return null;
  const lines = tokenLines.map((tokens) => {
    const fragments = [];
    for (const token of tokens) for (const fragment of token.fragments) appendFragment(fragments, fragment, fragment.text);
    return { fragments, width: rounded(tokens.reduce((total, token) => total + tokenWidth(token), 0)) };
  });
  const largestSize = Math.max(12, ...lines.flatMap((line) => line.fragments.map((fragment) => fragment.size)));
  const lineHeight = Math.max(12, Math.round(largestSize * titleLineHeight(title)));
  const blockHeight = lineHeight * lines.length;
  const y = layout.y * height;
  const top = layout.vertical === "top" ? y : layout.vertical === "bottom" ? y - blockHeight : y - blockHeight / 2;
  const inset = height * TITLE_LAYOUT_LIMITS.safeInset;
  if (top < inset - 0.01 || top + blockHeight > height - inset + 0.01) return null;
  return {
    layout,
    availableWidth,
    scale: rounded(scale, 3),
    lineHeight,
    boxTop: Math.round(top),
    blockHeight,
    lines: lines.map((line, index) => ({ ...line, offset: index * lineHeight }))
  };
}

/**
 * Build a deterministic layout plan used by both HyperFrames and libass.
 * It never changes persisted text/runs: fitting is render-only and all run
 * fragments retain their original styles and visibility state.
 */
export function titleLayoutPlan(title = {}, { width, height, visibleUnits = null } = {}) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new TitleLayoutError("Title layout requires valid output dimensions.");
  }
  for (let step = 0; step <= 40; step += 1) {
    const scale = 1 - step * 0.01;
    if (scale < TITLE_LAYOUT_LIMITS.minimumScale - Number.EPSILON) break;
    const candidate = candidateLayout(title, { width, height }, visibleUnits, scale);
    if (candidate) return candidate;
  }
  throw new TitleLayoutError();
}
