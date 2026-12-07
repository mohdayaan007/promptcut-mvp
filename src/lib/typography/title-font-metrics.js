import { TITLE_FONT_ASCII_ADVANCES } from "@/lib/typography/title-font-advance-data";

const ASCII_START = 32;
const ASCII_END = 126;
const UNKNOWN_ADVANCE = 2.5;

// Raw hmtx advances are normally wider than browser-shaped text because they
// intentionally omit negative kerning and ligatures. A small envelope covers
// rounding and renderer differences without treating every title as a wide
// average-glyph string.
export const TITLE_FONT_ADVANCE_SAFETY = 1.015;

function encodedAdvance(fontId, weight, codePoint) {
  if (codePoint < ASCII_START || codePoint > ASCII_END) return null;
  const family = TITLE_FONT_ASCII_ADVANCES[fontId];
  const encoded = family?.[weight === "bold" ? "bold" : "regular"] || family?.regular;
  if (!encoded) return null;
  const offset = (codePoint - ASCII_START) * 4;
  return Number.parseInt(encoded.slice(offset, offset + 4), 16) / 1000;
}

function advanceForCodePoint(fontId, weight, codePoint) {
  if (/^\p{Mark}$/u.test(codePoint) || codePoint === "\u200D" || /^(?:\uFE0E|\uFE0F)$/u.test(codePoint)) return 0;
  const mapped = encodedAdvance(fontId, weight, codePoint.codePointAt(0));
  if (mapped !== null) return mapped;
  // Typography punctuation and common wide scripts are bounded safely but do
  // not receive an arbitrary character split. Emoji sequences remain whole
  // graphemes and use the strict unknown bound below.
  if (/^[\p{P}\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(codePoint)) return 1.5;
  return UNKNOWN_ADVANCE;
}

/**
 * Return a conservative CSS-pixel advance for one user-perceived grapheme.
 * The table comes from the exact bundled font assets, so this synchronous
 * value is available to browser preview construction, pre-save validation,
 * and the FFmpeg ASS path without a browser-only dependency.
 */
export function titleGraphemeAdvance(fontId, weight, grapheme, size) {
  const numericSize = Number(size);
  if (!Number.isFinite(numericSize) || numericSize <= 0) return 0;
  const text = String(grapheme ?? "");
  // A joined emoji may contain several code points but is still one rendered
  // glyph cluster. Bound it once; multiplying the fallback per modifier would
  // reject an otherwise safe Unicode title.
  if (/\p{Extended_Pictographic}/u.test(text)) return 1.5 * numericSize * TITLE_FONT_ADVANCE_SAFETY;
  return [...text]
    .reduce((total, codePoint) => total + advanceForCodePoint(fontId, weight, codePoint), 0) * numericSize * TITLE_FONT_ADVANCE_SAFETY;
}
