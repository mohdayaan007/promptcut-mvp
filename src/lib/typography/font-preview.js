import { FONT_CATALOG } from "@/lib/title-config";

export const CURATED_EDITOR_FONT_IDS = Object.freeze([
  "cormorantGaramond", "bodoniModa", "playfairDisplay", "dmSerifDisplay", "spaceGrotesk",
  "dmSans", "manrope", "outfit", "bebasNeue", "libreBaskerville"
]);

function cssFamily(value) { return String(value).replace(/[\\'";]/g, ""); }
function cssAsset(value) { return String(value).split("/").map(encodeURIComponent).join("/"); }

/** The browser editor and export producer use the same app-owned font files. */
export function bundledFontFaceCss(fontIds, { preview = false } = {}) {
  const selected = [...new Set(fontIds)].map((id) => FONT_CATALOG[id]).filter(Boolean);
  return selected.flatMap((font) => {
    if (font.variable) {
      const file = font.files.regular;
      const source = preview ? `/${cssAsset(file.replace(/^public\//, ""))}` : `assets/fonts/${cssAsset(file.split("/").at(-1))}`;
      return [`@font-face{font-family:'${cssFamily(font.family)}';src:url('${source}') format('truetype');font-style:normal;font-weight:100 900;font-display:block;}`];
    }
    return Object.entries(font.files).map(([weight, file]) => {
      const family = font.familyByWeight?.[weight] || font.family;
      const source = preview ? `/${cssAsset(file.replace(/^public\//, ""))}` : `assets/fonts/${cssAsset(file.split("/").at(-1))}`;
      return `@font-face{font-family:'${cssFamily(family)}';src:url('${source}') format('truetype');font-style:normal;font-weight:${weight === "bold" ? 700 : 400};font-display:block;}`;
    });
  }).join("\n");
}

export function injectBundledFontFaces(html, fontIds) {
  const css = bundledFontFaceCss(fontIds, { preview: true });
  if (!css) return html;
  const localFaces = `<style id="cliponaut-bundled-fonts">${css}</style>`;
  const withoutRemoteGoogleFonts = html.replace(/\s*<link data-hf-fonts="true"[^>]*>\s*/g, "\n");
  if (!withoutRemoteGoogleFonts.includes("</head>")) throw new Error("HyperFrames preview did not emit a document head.");
  return withoutRemoteGoogleFonts.replace("</head>", `${localFaces}</head>`);
}
