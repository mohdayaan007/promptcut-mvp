import { FONT_CATALOG, titleFontSize } from "@/lib/title-config";
import { titleGraphemes, titleLayout, titleLineHeight, titleRevealStages, titleRevealedRuns, titleTextCase } from "@/lib/typography/agentic-title-model";
import { titleGraphemeAdvance } from "@/lib/typography/title-font-metrics";

// These values are deliberately conservative. They are shared by the browser
// and ASS paths so a title never relies on one renderer's arbitrary wrapping.
export const TITLE_LAYOUT_LIMITS = Object.freeze({
  safeInset: 0.07,
  // Below this, a one-word fallback is not a publishable correction. The
  // agent can choose a different hierarchy or the request is rejected before
  // it can enter project history.
  minimumScale: 0.72,
  minimumWidth: 48,
  maximumWidth: 0.86,
  // The default CSS shadow reaches beyond a glyph's DOM/text advance. Reserve
  // this neutral envelope in both horizontal and vertical fit checks.
  shadowEnvelope: 14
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
  const glyphWidth = graphemes.reduce((total, grapheme) => total + titleGraphemeAdvance(fragment.font, fragment.weight, grapheme, fragment.size), 0);
  // A negative CSS tracking value can only make the actual run narrower. Do
  // not use it to make a pre-save safety guarantee depend on renderer quirks.
  return glyphWidth + Math.max(0, graphemes.length - 1) * Math.max(0, fragment.letterSpacing);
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
  const availableWidth = horizontalBounds(layout, width) - TITLE_LAYOUT_LIMITS.shadowEnvelope * 2;
  if (!Number.isFinite(availableWidth) || availableWidth < TITLE_LAYOUT_LIMITS.minimumWidth) {
    throw new TitleLayoutError("This title placement does not leave a supported safe text area.");
  }
  const explicitLines = tokensForRuns(title, visibleUnits, height, scale);
  const hasAuthoredLineBreaks = explicitLines.length > 1;
  // A creator-authored break is a composition constraint, not a suggestion.
  // Fit that line as a whole (or reject it at the readable floor) rather than
  // silently introduce a fourth line. Copy without authored breaks still gets
  // professional word-boundary wrapping below.
  const tokenLines = hasAuthoredLineBreaks
    ? explicitLines.map((line) => {
      const trimmed = trimTrailingSpaces([...line]);
      const width = trimmed.reduce((total, token) => total + tokenWidth(token), 0);
      return width <= availableWidth + 0.01 ? trimmed : null;
    })
    : wrapExplicitLine(explicitLines[0], availableWidth) || [];
  if (!tokenLines.length || tokenLines.some((line) => !line)) return null;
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
  if (top - TITLE_LAYOUT_LIMITS.shadowEnvelope < inset - 0.01 || top + blockHeight + TITLE_LAYOUT_LIMITS.shadowEnvelope > height - inset + 0.01) return null;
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

function lineBounds(layoutPlan, line, width) {
  const anchorX = layoutPlan.layout.x * width;
  const left = layoutPlan.layout.horizontal === "left"
    ? anchorX
    : layoutPlan.layout.horizontal === "right"
      ? anchorX - line.width
      : anchorX - line.width / 2;
  const top = layoutPlan.boxTop + line.offset;
  return {
    left: rounded(left), right: rounded(left + line.width), top: rounded(top), bottom: rounded(top + layoutPlan.lineHeight),
    width: line.width, height: layoutPlan.lineHeight
  };
}

function rectanglesOverlap(left, right) {
  return left.left < right.right && left.right > right.left && left.top < right.bottom && left.bottom > right.top;
}

function titleBounds(title, dimensions) {
  // Reveal snapshots include hidden fragments in the shared layout model, so
  // the full plan is also the stable geometry for every reveal stage.
  const plan = titleLayoutPlan(title, dimensions);
  return { plan, bounds: plan.lines.map((line) => lineBounds(plan, line, dimensions.width)) };
}

/**
 * Compact deterministic typography findings for the existing project agent.
 * The font-advance envelope is deliberately conservative and is validated by
 * Chromium/FFmpeg regression frames; it is safe to run before a browser has
 * received a candidate, unlike DOM-only measurement.
 */
export function inspectTitleLayouts(titles = [], { width, height } = {}) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new TitleLayoutError("Title layout inspection requires valid output dimensions.");
  }
  const safeFrame = {
    left: Math.round(width * TITLE_LAYOUT_LIMITS.safeInset), right: Math.round(width * (1 - TITLE_LAYOUT_LIMITS.safeInset)),
    top: Math.round(height * TITLE_LAYOUT_LIMITS.safeInset), bottom: Math.round(height * (1 - TITLE_LAYOUT_LIMITS.safeInset))
  };
  const inspected = titles.map((title) => {
    const { plan, bounds } = titleBounds(title, { width, height });
    const violations = bounds.flatMap((bound, index) => {
      const expanded = {
        left: bound.left - TITLE_LAYOUT_LIMITS.shadowEnvelope, right: bound.right + TITLE_LAYOUT_LIMITS.shadowEnvelope,
        top: bound.top - TITLE_LAYOUT_LIMITS.shadowEnvelope, bottom: bound.bottom + TITLE_LAYOUT_LIMITS.shadowEnvelope
      };
      return expanded.left < safeFrame.left || expanded.right > safeFrame.right || expanded.top < safeFrame.top || expanded.bottom > safeFrame.bottom
        ? [index + 1] : [];
    });
    return {
      layerId: title.layerId || null,
      lineCount: plan.lines.length,
      revealStageCount: titleRevealStages(title).length,
      fittedScale: plan.scale,
      bounds,
      safeFrameViolations: violations
    };
  });
  const overlaps = [];
  for (let leftIndex = 0; leftIndex < titles.length; leftIndex += 1) for (let rightIndex = leftIndex + 1; rightIndex < titles.length; rightIndex += 1) {
    const leftTitle = titles[leftIndex];
    const rightTitle = titles[rightIndex];
    if (leftTitle.end <= rightTitle.start || rightTitle.end <= leftTitle.start) continue;
    const left = inspected[leftIndex];
    const right = inspected[rightIndex];
    if (left.bounds.some((leftBound) => right.bounds.some((rightBound) => rectanglesOverlap(leftBound, rightBound)))) {
      overlaps.push({ layerIds: [left.layerId, right.layerId].filter(Boolean) });
    }
  }
  const safeFrameViolations = inspected.flatMap((entry) => entry.safeFrameViolations.map((line) => ({ layerId: entry.layerId, line })));
  return {
    output: { width, height, safeFrame, shadowEnvelope: TITLE_LAYOUT_LIMITS.shadowEnvelope },
    titles: inspected,
    overlaps,
    safeFrameViolations,
    valid: safeFrameViolations.length === 0,
    // Overlap is deliberately reported rather than automatically rejected:
    // the project-scoped agent has the creator's instruction and can decide
    // whether it is an intentional title stack or needs one targeted revision.
    correctionRecommended: overlaps.length > 0
  };
}
