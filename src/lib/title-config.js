const FONT_DIRECTORY = "public/fonts";

export const FONT_CATALOG = {
  inter: {
    id: "inter",
    family: "Inter",
    aliases: ["inter"],
    weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/Inter-Variable.ttf`, bold: `${FONT_DIRECTORY}/Inter-Bold.ttf` },
    tags: ["clean", "minimal", "sans-serif", "documentary", "technical"]
  },
  instrumentSerif: {
    id: "instrumentSerif",
    family: "Instrument Serif",
    aliases: ["instrument serif", "instrumentserif"],
    weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/InstrumentSerif-Regular.ttf`, bold: `${FONT_DIRECTORY}/InstrumentSerif-Regular.ttf` },
    tags: ["serif", "editorial", "elegant", "classy", "luxury", "cinematic", "display", "retro", "vintage"]
  },
  bodoniModa: {
    id: "bodoniModa", family: "Bodoni Moda", aliases: ["bodoni moda", "bodonimoda"], weights: ["regular", "bold"], variable: true,
    // libass exposes this variable face at a materially smaller cap height
    // than Chromium does for the same CSS pixel size. These calibrated values
    // preserve the saved browser size rather than changing creator data.
    assScale: { x: 140, y: 150 },
    files: { regular: `${FONT_DIRECTORY}/BodoniModa-Variable.ttf`, bold: `${FONT_DIRECTORY}/BodoniModa-Variable.ttf` },
    tags: ["serif", "editorial", "elegant", "luxury", "fashion", "display"]
  },
  jetbrainsMono: {
    id: "jetbrainsMono",
    family: "JetBrains Mono",
    aliases: ["jetbrains mono", "jetbrainsmono"],
    weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/JetBrainsMono-Regular.ttf`, bold: `${FONT_DIRECTORY}/JetBrainsMono-Bold.ttf` },
    tags: ["mono", "technical", "gaming", "futuristic", "bold", "fun", "playful"]
  },
  barlowCondensed: {
    id: "barlowCondensed",
    family: "Barlow Condensed",
    // libass/fontconfig resolves this bundled font by family, not filename.
    // The ExtraBold face exposes a distinct family name, so select it
    // explicitly for the server-owned bold display treatment.
    familyByWeight: { regular: "Barlow Condensed", bold: "Barlow Condensed ExtraBold" },
    aliases: ["barlow condensed", "barlowcondensed", "condensed display"],
    // Barlow Condensed is bundled under the SIL Open Font License 1.1; see
    // licenses/BarlowCondensed-OFL.txt. The heavy file is deliberate for
    // the small, server-owned B2B condensed-display capability.
    weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/BarlowCondensed-Regular.ttf`, bold: `${FONT_DIRECTORY}/BarlowCondensed-ExtraBold.ttf` },
    tags: ["sans-serif", "condensed", "display", "bold", "headline", "title"]
  },
  dmSans: {
    id: "dmSans",
    family: "DM Sans",
    familyByWeight: { regular: "DM Sans 9pt", bold: "DM Sans 9pt" },
    // libass renders this bundled variable face smaller than Chromium at the
    // same saved CSS size. These measured scales keep mixed title runs on the
    // creator-approved browser hierarchy without changing project data.
    assScale: { x: 128, y: 132 },
    assVerticalOffset: -8,
    aliases: ["dm sans", "dmsans"],
    // Variable font from the official google/fonts OFL source. Both supported
    // weights resolve from this one bundled, server-owned file.
    weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/DMSans-Variable.ttf`, bold: `${FONT_DIRECTORY}/DMSans-Variable.ttf` },
    tags: ["sans-serif", "modern", "friendly", "product", "social"]
  },
  playfairDisplay: {
    id: "playfairDisplay",
    family: "Playfair Display",
    aliases: ["playfair display", "playfairdisplay"],
    weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/PlayfairDisplay-Variable.ttf`, bold: `${FONT_DIRECTORY}/PlayfairDisplay-Variable.ttf` },
    tags: ["serif", "display", "fashion", "high-fashion", "editorial"]
  },
  manrope: {
    id: "manrope",
    family: "Manrope",
    familyByWeight: { regular: "Manrope ExtraLight", bold: "Manrope ExtraLight" },
    aliases: ["manrope"],
    weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/Manrope-Variable.ttf`, bold: `${FONT_DIRECTORY}/Manrope-Variable.ttf` },
    tags: ["sans-serif", "modern", "geometric", "product", "minimal"]
  },
  spaceGrotesk: {
    id: "spaceGrotesk",
    family: "Space Grotesk",
    familyByWeight: { regular: "Space Grotesk Light", bold: "Space Grotesk Light" },
    aliases: ["space grotesk", "spacegrotesk"],
    weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/SpaceGrotesk-Variable.ttf`, bold: `${FONT_DIRECTORY}/SpaceGrotesk-Variable.ttf` },
    tags: ["sans-serif", "geometric", "technical", "modern", "bold"]
  },
  archivo: {
    id: "archivo", family: "Archivo", aliases: ["archivo"], weights: ["regular", "bold"],
    familyByWeight: { regular: "Archivo SemiBold", bold: "Archivo SemiBold" },
    files: { regular: `${FONT_DIRECTORY}/Archivo-Variable.ttf`, bold: `${FONT_DIRECTORY}/Archivo-Variable.ttf` },
    tags: ["sans-serif", "modern", "editorial", "clean", "product"]
  },
  bebasNeue: {
    id: "bebasNeue", family: "Bebas Neue", aliases: ["bebas neue", "bebasneue"], weights: ["regular"],
    files: { regular: `${FONT_DIRECTORY}/BebasNeue-Regular.ttf` },
    tags: ["display", "condensed", "headline", "energetic", "social"]
  },
  cormorantGaramond: {
    id: "cormorantGaramond", family: "Cormorant Garamond", aliases: ["cormorant garamond", "cormorantgaramond"], weights: ["regular", "bold"],
    // The bundled variable file advertises its renderable Fontconfig family
    // as “Cormorant Garamond Light”. Keep the creator-facing label above,
    // while asking libass for the family it can actually resolve.
    familyByWeight: { regular: "Cormorant Garamond Light", bold: "Cormorant Garamond Light" },
    // The exact bundled face has the same cross-renderer size drift as DM
    // Sans. Keep its green mixed-run treatment aligned with Chromium.
    assScale: { x: 138, y: 131 },
    assVerticalOffset: -8,
    files: { regular: `${FONT_DIRECTORY}/CormorantGaramond-Variable.ttf`, bold: `${FONT_DIRECTORY}/CormorantGaramond-Variable.ttf` },
    tags: ["serif", "luxury", "editorial", "elegant", "fashion"]
  },
  libreBaskerville: {
    id: "libreBaskerville", family: "Libre Baskerville", aliases: ["libre baskerville", "librebaskerville"], weights: ["regular", "bold"], variable: true,
    files: { regular: `${FONT_DIRECTORY}/LibreBaskerville-Variable.ttf`, bold: `${FONT_DIRECTORY}/LibreBaskerville-Variable.ttf` },
    tags: ["serif", "editorial", "classic", "readable", "elegant"]
  },
  dmSerifDisplay: {
    id: "dmSerifDisplay", family: "DM Serif Display", aliases: ["dm serif display", "dmserifdisplay"], weights: ["regular"],
    files: { regular: `${FONT_DIRECTORY}/DMSerifDisplay-Regular.ttf` },
    tags: ["serif", "display", "editorial", "elegant", "premium"]
  },
  outfit: {
    id: "outfit", family: "Outfit", aliases: ["outfit"], weights: ["regular", "bold"],
    familyByWeight: { regular: "Outfit Thin", bold: "Outfit Thin" },
    files: { regular: `${FONT_DIRECTORY}/Outfit-Variable.ttf`, bold: `${FONT_DIRECTORY}/Outfit-Variable.ttf` },
    tags: ["sans-serif", "modern", "geometric", "social", "minimal"]
  },
  sora: {
    id: "sora", family: "Sora", aliases: ["sora"], weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/Sora-Variable.ttf`, bold: `${FONT_DIRECTORY}/Sora-Variable.ttf` },
    tags: ["sans-serif", "geometric", "technical", "premium", "modern"]
  },
  plusJakartaSans: {
    id: "plusJakartaSans", family: "Plus Jakarta Sans", aliases: ["plus jakarta sans", "plusjakartasans"], weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/PlusJakartaSans-Variable.ttf`, bold: `${FONT_DIRECTORY}/PlusJakartaSans-Variable.ttf` },
    tags: ["sans-serif", "modern", "clean", "premium", "product"]
  },
  poppins: {
    id: "poppins", family: "Poppins", aliases: ["poppins"], weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/Poppins-Regular.ttf`, bold: `${FONT_DIRECTORY}/Poppins-Bold.ttf` },
    tags: ["sans-serif", "geometric", "social", "playful", "bold"]
  },
  caveat: {
    id: "caveat", family: "Caveat", aliases: ["caveat"], weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/Caveat-Variable.ttf`, bold: `${FONT_DIRECTORY}/Caveat-Variable.ttf` },
    tags: ["handwritten", "expressive", "playful", "casual", "social"]
  },
  dancingScript: {
    id: "dancingScript", family: "Dancing Script", aliases: ["dancing script", "dancingscript"], weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/DancingScript-Variable.ttf`, bold: `${FONT_DIRECTORY}/DancingScript-Variable.ttf` },
    tags: ["script", "handwritten", "expressive", "elegant", "lifestyle"]
  },
  anton: {
    id: "anton", family: "Anton", aliases: ["anton"], weights: ["regular"],
    files: { regular: `${FONT_DIRECTORY}/Anton-Regular.ttf` },
    tags: ["display", "bold", "headline", "energetic", "social"]
  },
  oswald: {
    id: "oswald", family: "Oswald", aliases: ["oswald"], weights: ["regular", "bold"],
    files: { regular: `${FONT_DIRECTORY}/Oswald-Variable.ttf`, bold: `${FONT_DIRECTORY}/Oswald-Variable.ttf` },
    tags: ["sans-serif", "condensed", "headline", "modern", "social"]
  }
};

// Legacy exports are retained for existing planner and title-operation callers.
export const FONT_MAP = Object.fromEntries(Object.entries(FONT_CATALOG).map(([id, font]) => [id, font.files]));

export const TITLE_SIZE_PRESETS = { small: 0.045, medium: 0.07, large: 0.1 };
export const SIZE_MAP = Object.fromEntries(Object.entries(TITLE_SIZE_PRESETS).map(([name, ratio]) => [name, `h*${ratio}`]));

export const POSITION_MAP = {
  top: "top-center",
  center: "center",
  bottom: "bottom-center",
  "top-left": "top-left",
  "top-center": "top-center",
  "top-right": "top-right",
  "upper-third": "upper-third",
  "center-left": "center-left",
  "center-right": "center-right",
  "bottom-left": "bottom-left",
  "bottom-center": "bottom-center",
  "bottom-right": "bottom-right"
};

export const COLOR_MAP = {
  white: "#FFFFFF", black: "#000000", yellow: "#F6D365", red: "#E94B4B", blue: "#4A90E2",
  green: "#4CAF50", orange: "#F28C28", purple: "#8E6CEF", pink: "#EC6AA8"
};

export const TITLE_DEFAULTS = { position: "center", size: "medium", color: "white", weight: "regular", font: "inter" };
export const CAPTION_DEFAULTS = { position: "bottom-center", size: "medium", color: "white", weight: "regular", font: "inter" };
export const TITLE_SIZE_LIMITS = { min: 12, max: 200 };

function normalizedFontName(value = "") {
  return String(value).trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function resolveFontId(value) {
  const normalized = normalizedFontName(value);
  return Object.values(FONT_CATALOG).find((font) => [font.id, font.family, ...font.aliases]
    .some((alias) => normalizedFontName(alias) === normalized))?.id || null;
}

export function resolveSemanticFontIntent(intent) {
  const words = normalizedFontName(intent).split(" ").filter(Boolean);
  if (!words.length) return null;
  // Preserve the reviewed catalog order on semantic ties. Adding a new face
  // must not silently replace an established recommendation just because its
  // identifier sorts earlier alphabetically.
  const ranked = Object.values(FONT_CATALOG).map((font, priority) => ({
    id: font.id,
    priority,
    score: words.reduce((score, word) => score + (font.tags.includes(word) ? 1 : 0), 0)
  })).filter((candidate) => candidate.score > 0).sort((left, right) => right.score - left.score || left.priority - right.priority);
  return ranked[0]?.id || null;
}

export function normalizeTitleColor(value) {
  const named = COLOR_MAP[String(value || "").trim().toLowerCase()];
  if (named) return named;
  const hex = String(value || "").trim();
  return /^#[0-9a-f]{6}$/i.test(hex) ? hex.toUpperCase() : null;
}

export function normalizeTitlePosition(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return POSITION_MAP[normalized] ? POSITION_MAP[normalized] : null;
}

export function normalizeTitleWeight(value) {
  return value === "bold" ? "bold" : value === "regular" ? "regular" : null;
}

export function normalizeTitleSize(value) {
  if (Object.hasOwn(TITLE_SIZE_PRESETS, value)) return value;
  return typeof value === "number" && Number.isFinite(value) && value >= TITLE_SIZE_LIMITS.min && value <= TITLE_SIZE_LIMITS.max ? value : null;
}

export function titleFontSize(value, height) {
  return typeof value === "number" ? value : Math.round(height * TITLE_SIZE_PRESETS[value]);
}

export function assColor(hex) {
  const value = normalizeTitleColor(hex);
  if (!value) return null;
  return `&H00${value.slice(5, 7)}${value.slice(3, 5)}${value.slice(1, 3)}&`;
}

export function titleFontDirectory() { return FONT_DIRECTORY; }
