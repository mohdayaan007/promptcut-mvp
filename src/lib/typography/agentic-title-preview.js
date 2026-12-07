import { FONT_CATALOG, titleFontSize } from "@/lib/title-config";
import { titleEntrance, titleRevealStages } from "@/lib/typography/agentic-title-model";
import { titleLayoutPlan } from "@/lib/typography/agentic-title-layout";
import { defaultTitleCssShadow } from "@/lib/typography/title-appearance";

function escapeText(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

function styleNumber(value) {
  // Normalize generated CSS without relying on a variable-length lookbehind,
  // which is not consistently accepted by every build/parser target.
  return String(Number(Number(value).toFixed(4)));
}

function stageElementId(layerId, index) {
  return index ? `${layerId}-reveal-${index}` : layerId;
}

function titleRunsHtml(layoutPlan, elementId) {
  const hiddenSelectors = [];
  let runIndex = 0;
  const html = `<div class="agentic-title-layout">${layoutPlan.lines.map((line, lineIndex) => {
    const content = line.fragments.map((run) => {
      const font = FONT_CATALOG[run.font];
      if (!font) throw new Error("This title uses a font that is not available in the editor.");
      const family = font.familyByWeight?.[run.weight] || font.family;
      const runId = `run-${elementId}-${runIndex++}`;
      if (run.visible === false) hiddenSelectors.push(runId);
      const spacing = Number.isFinite(run.letterSpacing) ? `letter-spacing:${run.letterSpacing}px;` : "";
      return `<span data-hf-id="${runId}" style="font-family:'${escapeText(family)}';font-size:${run.size}px;color:${escapeText(run.color)};font-weight:${run.weight === "bold" ? 700 : 400};${spacing}">${escapeText(run.text)}</span>`;
    }).join("");
    return `<div class="agentic-title-line" data-title-line="${lineIndex}" style="top:${line.offset}px;height:${layoutPlan.lineHeight}px;line-height:${layoutPlan.lineHeight}px">${content}</div>`;
  }).join("")}</div>`;
  return { html, hiddenSelectors };
}

function titleStyle(id, layoutPlan, hiddenSelectors, zIndex) {
  const translateX = layoutPlan.layout.horizontal === "left" ? "0" : layoutPlan.layout.horizontal === "right" ? "-100%" : "-50%";
  const left = styleNumber(layoutPlan.layout.x * 100);
  const hidden = hiddenSelectors.map((selector) => `#${id}>div span[data-hf-id="${selector}"]{visibility:hidden!important}`).join("");
  return `#${id}{z-index:${zIndex}!important}#${id}>div{position:absolute!important;left:${left}%!important;top:${layoutPlan.boxTop}px!important;width:${layoutPlan.availableWidth}px!important;max-width:none!important;overflow:visible!important;overflow-wrap:normal!important;word-break:normal!important;text-align:${layoutPlan.layout.alignment}!important;transform:translateX(${translateX})!important;text-shadow:${defaultTitleCssShadow()}!important}#${id}>div .agentic-title-layout{position:relative!important;height:${layoutPlan.blockHeight}px!important;width:100%!important}#${id}>div .agentic-title-line{box-sizing:border-box!important;display:block!important;left:0!important;position:absolute!important;width:100%!important;white-space:pre!important;overflow:visible!important}${hidden}`;
}

function entranceKeyframes(title, height) {
  const entrance = titleEntrance(title);
  if (!entrance) return null;
  const end = { id: "entrance-end", time: entrance.duration, properties: { opacity: 1 } };
  if (entrance.type === "fade") return [
    { id: "entrance-start", time: 0, properties: { opacity: 0 } },
    end
  ];
  if (entrance.type === "scale") return [
    { id: "entrance-start", time: 0, properties: { opacity: 0, scale: 0.84 } },
    { ...end, properties: { opacity: 1, scale: 1 }, ease: "power2.out" }
  ];
  const distance = entrance.distance * height * (entrance.direction === "up" ? 1 : -1);
  return [
    { id: "entrance-start", time: 0, properties: { opacity: 0, y: distance } },
    { ...end, properties: { opacity: 1, y: 0 }, ease: "power2.out" }
  ];
}

/**
 * Convert validated title layers into a HyperFrames-only view of the shared
 * timeline contract. No prompt interpretation occurs in the browser.
 */
export function createAgenticTitlePreview(titles, { width, height }) {
  const elements = [];
  const styles = [];
  const keyframes = {};
  const fontIds = new Set();
  for (const [titleIndex, title] of titles.entries()) {
    const stages = titleRevealStages(title);
    const zIndex = 10 + (Number.isInteger(title.zIndex) ? title.zIndex : titleIndex);
    for (const [stageIndex, stage] of stages.entries()) {
      const id = stageElementId(title.layerId || `legacy-title-${titleIndex + 1}`, stageIndex);
      const layoutPlan = titleLayoutPlan(title, { width, height, visibleUnits: stage.visibleUnits });
      const rendered = titleRunsHtml(layoutPlan, id);
      const primary = FONT_CATALOG[title.font];
      if (!primary) throw new Error(`Font ${title.font} is not registered.`);
      elements.push({
        id, type: "text", name: "title", content: rendered.html,
        startTime: stage.start, duration: stage.end - stage.start, zIndex, x: 0, y: 0,
        fontFamily: primary.familyByWeight?.[title.weight] || primary.family,
        fontSize: titleFontSize(title.size, height), fontWeight: title.weight === "bold" ? 700 : 400,
        color: title.color, textShadow: true, textOutline: false
      });
      styles.push(titleStyle(id, layoutPlan, rendered.hiddenSelectors, zIndex));
      if (stageIndex === 0) {
        const animation = entranceKeyframes(title, height);
        if (animation) keyframes[id] = animation;
      }
      for (const run of title.runs || []) if (run.font) fontIds.add(run.font);
      if (title.font) fontIds.add(title.font);
    }
  }
  return { elements, styles: styles.join("\n"), keyframes, fontIds: [...fontIds], width, height };
}
