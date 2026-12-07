import { FONT_CATALOG, titleFontSize } from "@/lib/title-config";
import { titleEntrance, titleRevealStages } from "@/lib/typography/agentic-title-model";
import { TITLE_LAYOUT_LIMITS, titleLayoutPlan } from "@/lib/typography/agentic-title-layout";
import { DEFAULT_TITLE_SHADOW, defaultTitleCssShadow } from "@/lib/typography/title-appearance";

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
  // HyperFrames deliberately preserves only inline rich-text tags inside a
  // text element. Keep line composition in that supported contract: spans
  // retain per-run styling and stable render ids, while <br> carries each
  // planner-authored line break through its sanitization boundary.
  const html = layoutPlan.lines.map((line, lineIndex) => {
    const content = line.fragments.map((run) => {
      const font = FONT_CATALOG[run.font];
      if (!font) throw new Error("This title uses a font that is not available in the editor.");
      const family = font.familyByWeight?.[run.weight] || font.family;
      const runId = `run-${elementId}-${runIndex++}`;
      if (run.visible === false) hiddenSelectors.push(runId);
      const spacing = Number.isFinite(run.letterSpacing) ? `letter-spacing:${run.letterSpacing}px;` : "";
      return `<span data-hf-id="${runId}" style="font-family:'${escapeText(family)}';font-size:${run.size}px;color:${escapeText(run.color)};font-weight:${run.weight === "bold" ? 700 : 400};${spacing}">${escapeText(run.text)}</span>`;
    }).join("");
    return `${lineIndex ? "<br>" : ""}${content}`;
  }).join("");
  return { html, hiddenSelectors };
}

function titleStyle(id, layoutPlan, hiddenSelectors, zIndex) {
  const translateX = layoutPlan.layout.horizontal === "left" ? "0" : layoutPlan.layout.horizontal === "right" ? "-100%" : "-50%";
  const left = styleNumber(layoutPlan.layout.x * 100);
  const hidden = hiddenSelectors.map((selector) => `#${id}>div span[data-hf-id="${selector}"]{visibility:hidden!important}`).join("");
  // Keep HyperFrames' normal inline line box. That is the established
  // Chromium baseline that the ASS calibration already matches for a
  // single-line title; <br> above adds only author/planner-selected lines.
  return `#${id}{z-index:${zIndex}!important}#${id}>div{position:absolute!important;left:${left}%!important;top:${layoutPlan.boxTop}px!important;width:${layoutPlan.availableWidth}px!important;max-width:none!important;overflow:visible!important;overflow-wrap:normal!important;word-break:normal!important;text-align:${layoutPlan.layout.alignment}!important;transform:translateX(${translateX})!important;text-shadow:${defaultTitleCssShadow()}!important}${hidden}`;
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

/**
 * Inspect actual browser glyph boxes after the HyperFrames document has
 * loaded its bundled fonts. This intentionally measures span unions, not the
 * fixed-width line containers, so an overflow cannot hide behind CSS layout.
 * It is browser-only evidence; the synchronous bundled-font planner remains
 * the pre-save authority for server and export work.
 */
export function inspectAgenticTitlePreviewBounds(documentRoot, { width, height }) {
  const document = documentRoot?.nodeType === 9 ? documentRoot : documentRoot?.ownerDocument;
  const view = document?.defaultView;
  const composition = document?.querySelector?.("[data-composition-id]") || document?.body;
  if (!document || !view || !composition || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  const compositionRect = composition.getBoundingClientRect();
  if (compositionRect.width <= 0 || compositionRect.height <= 0) return null;
  const scaleX = width / compositionRect.width;
  const scaleY = height / compositionRect.height;
  const safeFrame = {
    left: width * TITLE_LAYOUT_LIMITS.safeInset, right: width * (1 - TITLE_LAYOUT_LIMITS.safeInset),
    top: height * TITLE_LAYOUT_LIMITS.safeInset, bottom: height * (1 - TITLE_LAYOUT_LIMITS.safeInset)
  };
  const shadowEnvelope = Math.ceil(Math.max(Math.abs(DEFAULT_TITLE_SHADOW.x), Math.abs(DEFAULT_TITLE_SHADOW.y)) + DEFAULT_TITLE_SHADOW.blur);
  const lines = [...document.querySelectorAll('[data-name="title"]')].flatMap((element) => {
    const spans = [...element.querySelectorAll("span[data-hf-id]")].filter((span) => {
      const style = view.getComputedStyle(span);
      return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
    });
    if (!spans.length) return [];
    const rectangles = spans.map((span) => span.getBoundingClientRect()).filter((rect) => rect.width > 0 && rect.height > 0);
    if (!rectangles.length) return [];
    const left = Math.min(...rectangles.map((rect) => (rect.left - compositionRect.left) * scaleX));
    const right = Math.max(...rectangles.map((rect) => (rect.right - compositionRect.left) * scaleX));
    const top = Math.min(...rectangles.map((rect) => (rect.top - compositionRect.top) * scaleY));
    const bottom = Math.max(...rectangles.map((rect) => (rect.bottom - compositionRect.top) * scaleY));
    const expanded = { left: left - shadowEnvelope, right: right + shadowEnvelope, top: top - shadowEnvelope, bottom: bottom + shadowEnvelope };
    return [{
      layerId: element.id || element.getAttribute("data-hf-id"), line: 1,
      left: Number(left.toFixed(2)), right: Number(right.toFixed(2)), top: Number(top.toFixed(2)), bottom: Number(bottom.toFixed(2)),
      outsideSafeFrame: expanded.left < safeFrame.left || expanded.right > safeFrame.right || expanded.top < safeFrame.top || expanded.bottom > safeFrame.bottom
    }];
  });
  return { output: { width, height, safeFrame, shadowEnvelope }, lines, safeFrameViolations: lines.filter((line) => line.outsideSafeFrame) };
}
