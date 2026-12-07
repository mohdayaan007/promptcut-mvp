import path from "path";
import { writeFile } from "fs/promises";
import { FONT_CATALOG, assColor, titleFontDirectory } from "@/lib/title-config";
import { titleEntrance, titleRevealStages } from "@/lib/typography/agentic-title-model";
import { titleLayoutPlan } from "@/lib/typography/agentic-title-layout";
import { defaultTitleAssForegroundOverrides, defaultTitleAssShadowOverrides } from "@/lib/typography/title-appearance";

function escapeAssText(value = "") {
  // Never permit ASS override blocks or line-level control syntax from user text.
  return String(value)
    .replace(/\\/g, "＼")
    .replace(/[{}]/g, (character) => character === "{" ? "｛" : "｝")
    .replace(/\r?\n/g, "\\N");
}

function escapeAssFont(value = "") {
  return String(value).replace(/[\\{}]/g, "");
}

function assTimestamp(seconds) {
  const totalCentiseconds = Math.max(0, Math.round(seconds * 100));
  const centiseconds = totalCentiseconds % 100;
  const totalSeconds = Math.floor(totalCentiseconds / 100);
  const secondsPart = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  return `${Math.floor(totalMinutes / 60)}:${String(totalMinutes % 60).padStart(2, "0")}:${String(secondsPart).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}`;
}

function safeReadabilityOverrides(readability) {
  if (!readability || typeof readability !== "object") return "";
  const outline = Number(readability.outline);
  const shadow = Number(readability.shadow);
  if (!Number.isFinite(outline) || !Number.isFinite(shadow) || outline < 0 || outline > 2 || shadow < 0 || shadow > 1) return "";
  const outlineColor = readability.outlineColor && assColor(readability.outlineColor);
  const outlineAlpha = Number(readability.outlineAlpha);
  const outlineColorOverride = outlineColor && Number.isFinite(outlineAlpha) && outlineAlpha >= 0 && outlineAlpha <= 255
    ? `\\3c&H${Math.round(outlineAlpha).toString(16).padStart(2, "0").toUpperCase()}${outlineColor.slice(4)}`
    : "\\3c&H55000000&";
  // Server-owned values only. This remains intentionally understated rather
  // than introducing a title-card or a heavy universal shadow.
  return `\\bord${outline}\\shad${shadow}${outlineColorOverride}`;
}

function assFontScaleOverrides(font, entrance) {
  const x = Number(font.assScale?.x);
  const y = Number(font.assScale?.y);
  const scaleX = Number.isFinite(x) && x > 0 ? Math.round(x) : 100;
  const scaleY = Number.isFinite(y) && y > 0 ? Math.round(y) : 100;
  // ASS overrides persist across rich-text runs, so uncalibrated fonts must
  // explicitly restore the standard scale after a calibrated face.
  if (entrance?.type === "scale") {
    const duration = Math.round(entrance.duration * 1000);
    return `\\fscx${Math.round(scaleX * 0.84)}\\fscy${Math.round(scaleY * 0.84)}\\t(0,${duration},\\fscx${scaleX}\\fscy${scaleY})`;
  }
  return `\\fscx${scaleX}\\fscy${scaleY}`;
}

function assTrackingOverride(run) {
  const tracking = Number(run.letterSpacing);
  // Like scale, \fsp is stateful. Reset it when the next run has no tracking.
  return `\\fsp${Number.isFinite(tracking) ? tracking : 0}`;
}

function runOverrides(run, readability, entrance) {
  const font = FONT_CATALOG[run.font];
  const family = font.familyByWeight?.[run.weight] || font.family;
  const scale = assFontScaleOverrides(font, entrance);
  const tracking = assTrackingOverride(run);
  // Every hidden fragment explicitly resets alpha when it becomes visible in
  // the next snapshot. This keeps preserved whitespace in the layout while
  // preventing preview-only reveal effects.
  const alpha = run.visible === false ? "\\alpha&HFF&" : "";
  return `{${defaultTitleAssForegroundOverrides()}${safeReadabilityOverrides(readability)}\\fn${escapeAssFont(family)}\\fs${run.size}${scale}\\c${assColor(run.color)}\\b${run.weight === "bold" ? 1 : 0}${tracking}${alpha}}`;
}

function shadowRunOverrides(run, entrance) {
  const font = FONT_CATALOG[run.font];
  const family = font.familyByWeight?.[run.weight] || font.family;
  const scale = assFontScaleOverrides(font, entrance);
  const tracking = assTrackingOverride(run);
  const alpha = run.visible === false ? "\\alpha&HFF&" : "";
  return `{${defaultTitleAssShadowOverrides()}\\fn${escapeAssFont(family)}\\fs${run.size}${scale}\\b${run.weight === "bold" ? 1 : 0}${tracking}${alpha}}`;
}

function entranceTags(title, stageIndex, x, y, height) {
  const entrance = stageIndex === 0 ? titleEntrance(title) : null;
  if (!entrance) return `\\pos(${x},${y})`;
  const duration = Math.round(entrance.duration * 1000);
  if (entrance.type === "fade") return `\\pos(${x},${y})\\fad(${duration},0)`;
  if (entrance.type === "scale") return `\\pos(${x},${y})\\fad(${duration},0)`;
  const startY = Math.round(y + (entrance.direction === "up" ? 1 : -1) * entrance.distance * height);
  return `\\move(${x},${startY},${x},${y},0,${duration})\\fad(${duration},0)`;
}

function assLineVerticalOffset(line) {
  // A run-level export scale can change libass's baseline placement. Use the
  // most conservative calibrated adjustment for the line so independently
  // styled words remain together instead of drifting vertically.
  return Math.min(0, ...line.fragments.map((run) => Number(FONT_CATALOG[run.font]?.assVerticalOffset) || 0));
}

export function buildAssDocument(titles, { width, height }) {
  const lines = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding",
    "Style: Default,Inter,48,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,20,20,20,1",
    "",
    "[Events]",
    "Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text"
  ];

  for (const [titleIndex, title] of titles.entries()) {
    const layer = Number.isInteger(title.zIndex) ? title.zIndex : titleIndex;
    for (const [stageIndex, stage] of titleRevealStages(title).entries()) {
      const entrance = stageIndex === 0 ? titleEntrance(title) : null;
      const layoutPlan = titleLayoutPlan(title, { width, height, visibleUnits: stage.visibleUnits });
      const x = Math.round(layoutPlan.layout.x * width);
      for (const line of layoutPlan.lines) {
        const y = layoutPlan.boxTop + line.offset + assLineVerticalOffset(line);
        const shadowText = line.fragments.map((run) => `${shadowRunOverrides(run, entrance)}${escapeAssText(run.text)}`).join("");
        const text = line.fragments.map((run) => `${runOverrides(run, title.readability, entrance)}${escapeAssText(run.text)}`).join("");
        const placement = `{\\an${layoutPlan.layout.horizontal === "left" ? 7 : layoutPlan.layout.horizontal === "right" ? 9 : 8}${entranceTags(title, stageIndex, x, y, height)}}`;
        // A second dialogue keeps the soft shadow below the actual glyphs,
        // matching CSS text-shadow without turning the title into an outline.
        lines.push(`Dialogue: ${layer * 2},${assTimestamp(stage.start)},${assTimestamp(stage.end)},Default,,0,0,0,,${placement}${shadowText}`);
        lines.push(`Dialogue: ${layer * 2 + 1},${assTimestamp(stage.start)},${assTimestamp(stage.end)},Default,,0,0,0,,${placement}${text}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

function escapeFilterPath(value) {
  return value.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

export async function writeTitleAssFile(titles, { width, height, tempDirectory }) {
  const assPath = path.join(tempDirectory, "title-layers.ass");
  await writeFile(assPath, buildAssDocument(titles, { width, height }), "utf8");
  return assPath;
}

export function buildAssFilter(assPath) {
  const fontsDirectory = path.join(process.cwd(), titleFontDirectory());
  return `ass=filename='${escapeFilterPath(assPath)}':fontsdir='${escapeFilterPath(fontsDirectory)}'`;
}
