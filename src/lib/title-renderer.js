import path from "path";
import { writeFile } from "fs/promises";
import { FONT_CATALOG, assColor, titleFontDirectory, titleFontSize } from "@/lib/title-config";
import { titleEntrance, titleLayout, titleLineHeight, titleRevealedRuns, titleRevealStages, titleTextCase } from "@/lib/typography/agentic-title-model";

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

function positionForTitle(title, width, height) {
  const layout = titleLayout(title);
  const vertical = layout.vertical === "top" ? 7 : layout.vertical === "bottom" ? 1 : 4;
  const horizontal = layout.horizontal === "left" ? 0 : layout.horizontal === "right" ? 2 : 1;
  return { alignment: vertical + horizontal, x: Math.round(layout.x * width), y: Math.round(layout.y * height), layout };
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

function wrapHeroText(value, width, height) {
  const baseSize = height * 0.14;
  const maxCharacters = Math.max(8, Math.floor((width * 0.78) / (baseSize * 0.35)));
  return String(value).split(/\r?\n/).flatMap((line) => {
    const words = line.trim().split(/\s+/).filter(Boolean);
    if (!words.length) return [""];
    const lines = [];
    let current = "";
    for (const word of words) {
      const next = current ? `${current} ${word}` : word;
      if (current && next.length > maxCharacters) {
        lines.push(current);
        current = word;
      } else current = next;
    }
    if (current) lines.push(current);
    return lines;
  }).join("\n");
}

function titleRunSize(run, width, height, presentation, renderedText) {
  if (presentation !== "hero_display") return titleFontSize(run.size, height);
  const ideal = Math.round(height * 0.14);
  const longestLine = Math.max(...String(renderedText).split(/\r?\n/).map((line) => line.length), 1);
  const widthBound = Math.floor((width * 0.78) / (longestLine * 0.35));
  return Math.max(12, Math.min(ideal, widthBound));
}

function runOverrides(run, width, height, readability, presentation, renderedText) {
  const font = FONT_CATALOG[run.font];
  const family = font.familyByWeight?.[run.weight] || font.family;
  const tracking = Number.isFinite(run.letterSpacing) && run.letterSpacing ? `\\fsp${run.letterSpacing}` : "";
  // Every hidden fragment explicitly resets alpha when it becomes visible in
  // the next snapshot. This keeps preserved whitespace in the layout while
  // preventing preview-only reveal effects.
  const alpha = run.visible === false ? "\\alpha&HFF&" : "";
  return `{${safeReadabilityOverrides(readability)}\\fn${escapeAssFont(family)}\\fs${titleRunSize(run, width, height, presentation, renderedText)}\\c${assColor(run.color)}\\b${run.weight === "bold" ? 1 : 0}${tracking}${alpha}}`;
}

function renderedFragments(title, visibleUnits, width, height) {
  return titleRevealedRuns(title, visibleUnits).flatMap((run) => {
    const cased = titleTextCase(run.text, title.renderCaseStyle);
    const text = title.presentation === "hero_display" ? wrapHeroText(cased, width, height) : cased;
    return text ? [{ ...run, text }] : [];
  });
}

function splitFragmentsIntoLines(fragments) {
  const lines = [[]];
  for (const fragment of fragments) {
    const parts = String(fragment.text).split(/(\r?\n)/);
    for (const part of parts) {
      if (/^\r?\n$/.test(part)) lines.push([]);
      else if (part) lines.at(-1).push({ ...fragment, text: part });
    }
  }
  return lines;
}

function lineY(title, lineIndex, lineFragments, width, height, baseY, layout) {
  const lineCount = lineFragments.length;
  if (lineCount < 2) return baseY;
  // One title has one typographic rhythm: determine all line advances from
  // the largest run in the layer rather than allowing mixed-size lines to
  // overlap or drift apart.
  const largest = Math.max(...lineFragments.flat().map((run) => titleRunSize(run, width, height, title.presentation, run.text)), 12);
  const advance = Math.round(largest * titleLineHeight(title));
  if (layout.vertical === "top") return baseY + lineIndex * advance;
  if (layout.vertical === "bottom") return baseY - (lineCount - 1 - lineIndex) * advance;
  return baseY + Math.round((lineIndex - (lineCount - 1) / 2) * advance);
}

function entranceTags(title, stageIndex, x, y, height) {
  const entrance = stageIndex === 0 ? titleEntrance(title) : null;
  if (!entrance) return `\\pos(${x},${y})`;
  const duration = Math.round(entrance.duration * 1000);
  if (entrance.type === "fade") return `\\pos(${x},${y})\\fad(${duration},0)`;
  if (entrance.type === "scale") return `\\pos(${x},${y})\\fad(${duration},0)\\fscx84\\fscy84\\t(0,${duration},\\fscx100\\fscy100)`;
  const startY = Math.round(y + (entrance.direction === "up" ? 1 : -1) * entrance.distance * height);
  return `\\move(${x},${startY},${x},${y},0,${duration})\\fad(${duration},0)`;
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
    "Style: Default,Inter,48,&H00FFFFFF,&H00FFFFFF,&H80000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,20,20,20,1",
    "",
    "[Events]",
    "Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text"
  ];

  for (const [titleIndex, title] of titles.entries()) {
    const { alignment, x, y, layout } = positionForTitle(title, width, height);
    const layer = Number.isInteger(title.zIndex) ? title.zIndex : titleIndex;
    for (const [stageIndex, stage] of titleRevealStages(title).entries()) {
      const fragments = renderedFragments(title, stage.visibleUnits, width, height);
      const lineFragments = splitFragmentsIntoLines(fragments);
      for (const [lineIndex, fragmentsForLine] of lineFragments.entries()) {
        const yForLine = lineY(title, lineIndex, lineFragments, width, height, y, layout);
        const text = fragmentsForLine.map((run) => `${runOverrides(run, width, height, title.readability, title.presentation, run.text)}${escapeAssText(run.text)}`).join("");
        lines.push(`Dialogue: ${layer},${assTimestamp(stage.start)},${assTimestamp(stage.end)},Default,,0,0,0,,{\\an${alignment}${entranceTags(title, stageIndex, x, yForLine, height)}}${text}`);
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
