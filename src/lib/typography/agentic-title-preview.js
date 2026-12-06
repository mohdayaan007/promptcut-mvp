import { FONT_CATALOG, titleFontSize } from "@/lib/title-config";
import { titleEntrance, titleLayout, titleLineHeight, titleRevealedRuns, titleRevealStages, titleTextCase } from "@/lib/typography/agentic-title-model";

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

function titleRunsHtml(title, visibleUnits, elementId, height) {
  const fragments = titleRevealedRuns(title, visibleUnits);
  const hiddenSelectors = [];
  const html = fragments.map((run, index) => {
    const font = FONT_CATALOG[run.font || title.font];
    if (!font) throw new Error("This title uses a font that is not available in the editor.");
    const family = font.familyByWeight?.[run.weight] || font.family;
    const runId = `run-${elementId}-${index}`;
    if (run.visible === false) hiddenSelectors.push(runId);
    const size = titleFontSize(run.size ?? title.size ?? "medium", height);
    const spacing = Number.isFinite(run.letterSpacing) ? `letter-spacing:${run.letterSpacing}px;` : "";
    return `<span data-hf-id="${runId}" style="font-family:'${escapeText(family)}';font-size:${size}px;color:${escapeText(run.color || title.color || "#FFFFFF")};font-weight:${run.weight === "bold" ? 700 : 400};${spacing}">${escapeText(titleTextCase(run.text, title.renderCaseStyle))}</span>`;
  }).join("");
  return { html, hiddenSelectors };
}

function titleStyle(id, title, layout, hiddenSelectors, zIndex) {
  const translateX = layout.horizontal === "left" ? "0" : layout.horizontal === "right" ? "-100%" : "-50%";
  const translateY = layout.vertical === "top" ? "0" : layout.vertical === "bottom" ? "-100%" : "-50%";
  const top = styleNumber(layout.y * 100);
  const left = styleNumber(layout.x * 100);
  const lineHeight = styleNumber(titleLineHeight(title));
  const hidden = hiddenSelectors.map((selector) => `#${id}>div span[data-hf-id="${selector}"]{visibility:hidden!important}`).join("");
  return `#${id}{z-index:${zIndex}!important}#${id}>div{position:absolute!important;left:${left}%!important;top:${top}%!important;width:auto!important;max-width:86%!important;overflow-wrap:anywhere!important;text-align:${layout.alignment}!important;line-height:${lineHeight}!important;white-space:pre-line!important;transform:translate(${translateX},${translateY})!important;text-shadow:0 2px 12px rgba(0,0,0,.62)!important}${hidden}`;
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
    const layout = titleLayout(title);
    const stages = titleRevealStages(title);
    const zIndex = 10 + (Number.isInteger(title.zIndex) ? title.zIndex : titleIndex);
    for (const [stageIndex, stage] of stages.entries()) {
      const id = stageElementId(title.layerId || `legacy-title-${titleIndex + 1}`, stageIndex);
      const rendered = titleRunsHtml(title, stage.visibleUnits, id, height);
      const primary = FONT_CATALOG[title.font];
      if (!primary) throw new Error(`Font ${title.font} is not registered.`);
      elements.push({
        id, type: "text", name: "title", content: rendered.html,
        startTime: stage.start, duration: stage.end - stage.start, zIndex, x: 0, y: 0,
        fontFamily: primary.familyByWeight?.[title.weight] || primary.family,
        fontSize: titleFontSize(title.size, height), fontWeight: title.weight === "bold" ? 700 : 400,
        color: title.color, textShadow: true, textOutline: false
      });
      styles.push(titleStyle(id, title, layout, rendered.hiddenSelectors, zIndex));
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
