const POSITION_COORDINATES = Object.freeze({
  "top-left": { x: 0.1, y: 0.13, horizontal: "left", vertical: "top" },
  "top-center": { x: 0.5, y: 0.13, horizontal: "center", vertical: "top" },
  "top-right": { x: 0.9, y: 0.13, horizontal: "right", vertical: "top" },
  "upper-third": { x: 0.5, y: 0.22, horizontal: "center", vertical: "top" },
  "center-left": { x: 0.1, y: 0.5, horizontal: "left", vertical: "center" },
  center: { x: 0.5, y: 0.5, horizontal: "center", vertical: "center" },
  "center-right": { x: 0.9, y: 0.5, horizontal: "right", vertical: "center" },
  "bottom-left": { x: 0.1, y: 0.84, horizontal: "left", vertical: "bottom" },
  "bottom-center": { x: 0.5, y: 0.84, horizontal: "center", vertical: "bottom" },
  "bottom-right": { x: 0.9, y: 0.84, horizontal: "right", vertical: "bottom" }
});

export const AGENTIC_TITLE_ENTRANCE_TYPES = Object.freeze(["fade", "slide", "scale"]);
export const AGENTIC_TITLE_SLIDE_DIRECTIONS = Object.freeze(["up", "down"]);
export const AGENTIC_TITLE_REVEAL_UNITS = Object.freeze(["character", "word"]);

/**
 * Text editing and reveal timing share grapheme boundaries. A grapheme is the
 * smallest user-perceived character, so an emoji with a modifier or a joined
 * Unicode sequence cannot be split into an invalid visual fragment.
 */
export function titleGraphemes(value) {
  const text = String(value ?? "");
  if (typeof Intl?.Segmenter === "function") {
    return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(({ segment }) => segment);
  }
  // Node and supported browsers have Segmenter. Keep a code-point fallback
  // for older runtimes rather than ever using UTF-16 code-unit offsets.
  return Array.from(text);
}

export function titleLayout(title = {}) {
  const preset = POSITION_COORDINATES[title.position] || POSITION_COORDINATES.center;
  const hasX = Number.isFinite(title.x);
  const hasY = Number.isFinite(title.y);
  const alignment = title.alignment || (hasX ? "center" : preset.horizontal);
  return {
    x: hasX ? title.x : preset.x,
    y: (hasY ? title.y : preset.y) + (Number.isFinite(title.offsetY) ? title.offsetY : 0),
    // Treat alignment as the shared anchor for both renderers. For named
    // positions its default preserves the old left/center/right placement;
    // an explicit alignment now has identical browser and ASS semantics.
    horizontal: alignment,
    vertical: hasY ? "center" : preset.vertical,
    alignment
  };
}

export function titleTextCase(value, caseStyle) {
  const text = String(value ?? "");
  if (caseStyle === "uppercase") return text.toUpperCase();
  if (caseStyle === "lowercase") return text.toLowerCase();
  if (caseStyle === "title_case") return text.toLowerCase().replace(/(^|[\s\-–—])([^\s\-–—])/g, (_, prefix, character) => `${prefix}${character.toUpperCase()}`);
  return text;
}

export function titleRevealUnitEnds(text, by) {
  const characters = titleGraphemes(text);
  if (by === "character") return characters.map((_, index) => index + 1);
  const ends = [];
  let index = 0;
  while (index < characters.length) {
    let end = index;
    while (end < characters.length && /\s/u.test(characters[end])) end += 1;
    while (end < characters.length && !/\s/u.test(characters[end])) end += 1;
    if (end <= index) break;
    ends.push(end);
    index = end;
  }
  return ends;
}

export function titleRevealUnitCount(title = {}) {
  const reveal = title.animation?.reveal;
  if (!reveal) return 0;
  return titleRevealUnitEnds(title.text, reveal.by).length;
}

/**
 * A reveal is modeled as deterministic visual snapshots. Both the browser
 * composition and libass renderer use the same snapshot windows, so an effect
 * cannot accidentally exist only in the preview.
 */
export function titleRevealStages(title = {}) {
  const reveal = title.animation?.reveal;
  if (!reveal) return [{ start: title.start, end: title.end, visibleUnits: null }];
  const count = titleRevealUnitCount(title);
  const delay = reveal.delay ?? 0;
  return Array.from({ length: count }, (_, index) => {
    const start = title.start + delay + index * reveal.interval;
    const next = title.start + delay + (index + 1) * reveal.interval;
    // The completed word remains visible for the rest of its layer duration;
    // otherwise the final character would disappear one interval later.
    return { start, end: index === count - 1 ? title.end : Math.min(next, title.end), visibleUnits: index + 1 };
  }).filter((stage) => stage.end > stage.start);
}

/** Split registered rich runs into visible and hidden fragments for a stage. */
export function titleRevealedRuns(title = {}, visibleUnits = null) {
  const runs = Array.isArray(title.runs) && title.runs.length ? title.runs : [{ text: title.text }];
  if (visibleUnits === null) return runs.map((run) => ({ ...run, visible: true }));
  const ends = titleRevealUnitEnds(title.text, title.animation?.reveal?.by);
  const visibleCharacters = ends[Math.max(0, visibleUnits - 1)] ?? 0;
  let offset = 0;
  return runs.flatMap((run) => {
    const characters = titleGraphemes(run.text);
    const visibleLength = Math.max(0, Math.min(characters.length, visibleCharacters - offset));
    offset += characters.length;
    const fragments = [];
    if (visibleLength) fragments.push({ ...run, text: characters.slice(0, visibleLength).join(""), visible: true });
    if (visibleLength < characters.length) fragments.push({ ...run, text: characters.slice(visibleLength).join(""), visible: false });
    return fragments;
  });
}

export function titleEntrance(title = {}) {
  return title.animation?.entrance || null;
}

export function titleLineHeight(title = {}) {
  return Number.isFinite(title.lineHeight) ? title.lineHeight : 1.1;
}
