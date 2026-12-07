"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AppHeader } from "@/components/cliponaut/AppHeader";
import { createGoogleSignInCoordinator, loadGoogleIdentityScript } from "@/lib/google-sign-in-client";
import { validateEditPlan } from "@/lib/editor-core/plan-validator";
import { browserVideoPreflightError } from "@/lib/client/media-preflight";
import { clearConversationalProjects, loadConversationalProject, removeConversationalProjectSources, saveConversationalProject, saveConversationalProjectWithMedia, saveNewConversationalProject } from "@/lib/client/conversational-project-store";
import { selectAdditionalVideoFiles, validateLocalVideoProject, videoFileIdentity } from "@/lib/client/video-selection";
import { canvasDimensionsFromCompositionHtml, reassertPlayerCanvasDimensions, withCompositionCanvasDimensions } from "@/lib/hyperframes/player-layout";
import { FONT_CATALOG } from "@/lib/title-config";
import { bundledFontFaceCss, CURATED_EDITOR_FONT_IDS, injectBundledFontFaces } from "@/lib/typography/font-preview";
import { createAgenticTitlePreview } from "@/lib/typography/agentic-title-preview";
import { normalizeConversationalProjectIdentity } from "@/lib/client/conversational-project-identity";
import { cancelJob, getJobStatus, isActiveJobStatus, recoverConversationalExport, uploadAndQueueJob } from "@/lib/client/direct-upload";
import { prepareConversationalExport } from "@/lib/client/conversational-export";

const MAX_SOURCES = 5;
const googleClientId = process.env.NEXT_PUBLIC_GOOGLE_OAUTH_CLIENT_ID;

function inspectVideo(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    const timeout = window.setTimeout(() => finish(new Error(`Could not read ${file.name}.`)), 20_000);
    const finish = (error, metadata) => {
      window.clearTimeout(timeout);
      URL.revokeObjectURL(url);
      video.onloadedmetadata = null;
      video.onerror = null;
      error ? reject(error) : resolve(metadata);
    };
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const metadata = { width: video.videoWidth, height: video.videoHeight, duration: video.duration };
      const error = browserVideoPreflightError(metadata);
      finish(error ? new Error(`${file.name}: ${error}.`) : null, { ...metadata, hasAudio: true });
    };
    video.onerror = () => finish(new Error(`${file.name} does not contain a readable video stream.`));
    video.src = url;
  });
}

function readableBytes(value) {
  if (value < 1024 * 1024) return `${Math.ceil(value / 1024)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function durationLabel(seconds) {
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  return minutes ? `${minutes}:${String(whole % 60).padStart(2, "0")}` : `${whole}s`;
}

function resetPlayer(player) {
  if (!player) return;
  player.setAttribute("srcdoc", "<!doctype html><html><body></body></html>");
  player.removeAttribute("srcdoc");
}

async function requestServerProjectIdentity() {
  const response = await fetch("/api/conversational-editor/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" }
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || "Sign in with Google to edit this project.");
    error.status = response.status;
    throw error;
  }
  if (!result.identity?.projectId || !result.identity?.token) throw new Error("Cliponaut could not verify this project identity.");
  return result.identity;
}

function createInitialProject(videos, serverIdentity) {
  const id = crypto.randomUUID();
  const sources = videos.map(({ file, metadata }, index) => ({
    sourceId: `source-${index + 1}`,
    clipId: `clip-${index + 1}`,
    ordinal: index + 1,
    mediaKey: `${id}:source-${index + 1}`,
    name: file.name,
    type: file.type || "video/mp4",
    size: file.size,
    lastModified: file.lastModified,
    duration: metadata.duration,
    width: metadata.width,
    height: metadata.height,
    hasAudio: metadata.hasAudio
  }));
  const timeline = sources.map((source) => ({ clipId: source.clipId, sourceId: source.sourceId, start: 0, end: source.duration }));
  const sourceCatalog = sources.map((source, index) => ({ ...source, index }));
  const plan = validateEditPlan({ version: "2", operations: [{ type: "sequence", clips: timeline.map(({ sourceId, start, end }) => ({ sourceId, start, end })) }] }, { sourceCatalog });
  const now = new Date().toISOString();
  return { version: 1, id, serverIdentity, revision: 1, createdAt: now, updatedAt: now, sources, timeline, plan,
    messages: [{ id: crypto.randomUUID(), role: "assistant", text: "Your videos are ready. Name a video and tell me what you want to change." }] };
}

function projectSourceCatalog(project) {
  return project.sources.map((source, index) => ({
    sourceId: source.sourceId, index, ordinal: source.ordinal, filename: source.name, name: source.name,
    duration: source.duration, width: source.width, height: source.height, hasAudio: source.hasAudio
  }));
}

function projectStatusMessage(message) {
  return { id: crypto.randomUUID(), role: "assistant", text: message };
}

function reorderProjectTimeline(project, order) {
  if (!Array.isArray(order) || order.length !== project.timeline.length || new Set(order).size !== order.length) throw new Error("The timeline move is invalid; the saved project is unchanged.");
  const timelineBySource = new Map(project.timeline.map((clip) => [clip.sourceId, clip]));
  const sequenceIndex = project.plan.operations.findIndex((operation) => operation.type === "sequence");
  if (sequenceIndex < 0) throw new Error("The current edit plan has no reorderable sequence.");
  const sequenceBySource = new Map(project.plan.operations[sequenceIndex].clips.map((clip) => [clip.sourceId, clip]));
  if (order.some((sourceId) => !timelineBySource.has(sourceId) || !sequenceBySource.has(sourceId))) throw new Error("The clip could not be matched to its stable source identity.");
  const timeline = order.map((sourceId) => timelineBySource.get(sourceId));
  const operations = project.plan.operations.map((operation, index) => index === sequenceIndex ? { ...operation, clips: order.map((sourceId) => sequenceBySource.get(sourceId)) } : operation);
  const plan = validateEditPlan({ ...project.plan, version: "2", operations }, { sourceCatalog: projectSourceCatalog(project) });
  return { ...project, timeline, plan };
}

export function ConversationalEditor() {
  const [project, setProject] = useState(null);
  const [selectedVideos, setSelectedVideos] = useState([]);
  const [composer, setComposer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [previewTime, setPreviewTime] = useState(0);
  const [previewDuration, setPreviewDuration] = useState(0);
  const [previewPaused, setPreviewPaused] = useState(true);
  const [previewFullscreen, setPreviewFullscreen] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [signInRequired, setSignInRequired] = useState(false);
  const [signInState, setSignInState] = useState({ phase: "idle", error: "" });
  const [instruction, setInstruction] = useState("");
  const [selectedTitleLayerId, setSelectedTitleLayerId] = useState(null);
  const [exportState, setExportState] = useState({ phase: "idle", uploadedBytes: 0, totalBytes: 0, downloadUrl: "", error: "" });
  const playerRef = useRef(null);
  const previewCardRef = useRef(null);
  const fileInputRef = useRef(null);
  const draggedClipRef = useRef(null);
  const seekWasPlayingRef = useRef(null);
  const currentProjectRef = useRef(project);
  const moveTimelineClipRef = useRef(null);
  const signInButtonRef = useRef(null);
  const signInCoordinatorRef = useRef(null);
  const startEditingRef = useRef(null);
  const exportInFlightRef = useRef(false);
  const recoveredExportKeyRef = useRef(null);
  currentProjectRef.current = project;
  const files = useMemo(() => selectedVideos.map(({ file }) => file), [selectedVideos]);
  const urls = useMemo(() => files.map((file) => URL.createObjectURL(file)), [files]);
  const urlBySource = useMemo(() => new Map(project?.sources.map((source, index) => [source.sourceId, urls[index]]) || []), [project?.sources, urls]);

  async function persistActiveExport(session, revision) {
    const current = currentProjectRef.current;
    if (!current) return;
    const next = { ...current, activeExport: { version: 1, revision, session: { id: session.id, accessToken: session.accessToken } } };
    await saveConversationalProject(next);
    setProject(next);
  }

  async function clearActiveExport(sessionId) {
    const current = currentProjectRef.current;
    if (!current || current.activeExport?.session?.id !== sessionId) return;
    const { activeExport: _activeExport, ...next } = current;
    await saveConversationalProject(next);
    setProject(next);
  }

  async function monitorExportJob(session, revision, initialJob = null, recovered = false) {
    try {
      let job = initialJob || await getJobStatus(session);
      // Multipart uploads cannot safely continue after a refresh. Cancel this
      // authenticated, still-uploading session before allowing a retry, which
      // also releases its attached reservation instead of consuming another.
      if (recovered && job.status === "uploading") {
        await cancelJob(session);
        await clearActiveExport(session.id);
        setExportState((current) => ({ ...current, phase: "error", error: "The previous upload was interrupted before completion. Retry export to upload this saved revision again." }));
        return;
      }
      while (isActiveJobStatus(job.status)) {
        setExportState((current) => ({ ...current, phase: job.status }));
        await new Promise((resolve) => window.setTimeout(resolve, 1_500));
        job = await getJobStatus(session);
      }
      await clearActiveExport(session.id);
      if (job.status !== "completed" || !job.downloadUrl) throw new Error(job.error || "The MP4 export did not complete.");
      setExportState((current) => ({ ...current, phase: "completed", downloadUrl: job.downloadUrl, error: "" }));
      setStatus(`MP4 export for revision ${revision} is ready to download.`);
    } catch (exportError) {
      const message = exportError?.message || "The MP4 export could not be completed. Your saved edit is unchanged.";
      setExportState((current) => ({ ...current, phase: "error", downloadUrl: "", error: message }));
    }
  }

  useEffect(() => () => urls.forEach((url) => URL.revokeObjectURL(url)), [urls]);

  useEffect(() => {
    let active = true;
    // The package root also exports Node-side render tooling. The generator
    // subpath is the browser-safe composer used by this client preview.
    Promise.all([import("@hyperframes/core/generators"), import("@hyperframes/player")])
      .then(([core]) => { if (active) setComposer(() => core.generateHyperframesHtml); })
      .catch(() => { if (active) setError("The local HyperFrames preview could not be loaded."); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!project?.serverIdentity?.projectId || !project?.serverIdentity?.token || !Number.isInteger(project.revision)) return;
    const recoveryKey = `${project.serverIdentity.projectId}:${project.revision}`;
    if (recoveredExportKeyRef.current === recoveryKey) return;
    recoveredExportKeyRef.current = recoveryKey;
    Promise.resolve().then(async () => {
      const saved = currentProjectRef.current;
      const storedSession = saved?.activeExport?.revision === saved?.revision ? saved.activeExport.session : null;
      try {
        const recovered = storedSession ? { ...storedSession, existing: true } : await recoverConversationalExport({ projectIdentity: project.serverIdentity, revision: project.revision });
        if (!recovered?.existing || !recovered.id || !recovered.accessToken) return;
        const session = { id: recovered.id, accessToken: recovered.accessToken };
        if (!storedSession) await persistActiveExport(session, project.revision);
        setBusy(true);
        await monitorExportJob(session, project.revision, recovered.status ? recovered : null, true);
      } catch {
        // A transient recovery read never starts a replacement export. A later
        // explicit retry is protected by the server-side active-export key.
      } finally { setBusy(false); }
    });
  // Recovery is keyed to the durable project revision; including the local
  // monitor helper would rerun recovery after every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id, project?.revision]);

  useEffect(() => {
    let active = true;
    loadConversationalProject()
      .then((saved) => {
        if (!active || !saved) return;
        const restoredFiles = saved.mediaRecords.map((record) => new File([record.blob], record.name, { type: record.type, lastModified: record.lastModified }));
        const sourceCatalog = projectSourceCatalog(saved.project);
        const validatedPlan = validateEditPlan(saved.project.plan, { sourceCatalog });
        if (active) {
          setProject({ ...saved.project, plan: validatedPlan });
          setSelectedTitleLayerId(saved.project.selectedTextLayerId || validatedPlan.operations.find((operation) => operation.type === "title")?.layerId || null);
          setSelectedVideos(restoredFiles.map((file, index) => ({ file, metadata: {
            duration: saved.project.sources[index].duration,
            width: saved.project.sources[index].width,
            height: saved.project.sources[index].height,
            hasAudio: saved.project.sources[index].hasAudio
          } })));
          setStatus("Saved project restored from this browser.");
        }
      })
      .catch((loadError) => { if (active) setError(loadError.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const player = playerRef.current;
    if (!composer || !player || !project || !project.timeline.length || project.sources.some((source) => !urlBySource.get(source.sourceId))) return;
    try {
      const catalog = projectSourceCatalog(project);
      const checked = validateEditPlan(project.plan, { sourceCatalog: catalog });
      const sequence = checked.operations.find((operation) => operation.type === "sequence");
      let cursor = 0;
      const elements = sequence.clips.map((clip, index) => {
        const source = project.sources.find((candidate) => candidate.sourceId === clip.sourceId);
        const duration = clip.end - clip.start;
        const timelineClip = project.timeline[index];
        const element = {
          id: timelineClip.clipId,
          type: "video",
          name: clip.sourceId,
          src: urlBySource.get(clip.sourceId),
          startTime: cursor,
          duration,
          mediaStartTime: clip.start,
          sourceDuration: clip.end,
          zIndex: 0,
          x: 0,
          y: 0,
          scale: 1,
          opacity: 1,
          hasAudio: source.hasAudio
        };
        cursor += duration;
        return element;
      });
      const titles = checked.operations.filter((operation) => operation.type === "title");
      // The sequence, not immutable upload order, defines the export's base
      // canvas. Keep the browser's typography coordinate system on that same
      // first timeline source so a reorder cannot turn a portrait preview
      // into a landscape export (or the reverse).
      const firstSource = project.sources.find((source) => source.sourceId === sequence.clips[0]?.sourceId) || project.sources[0];
      const aspect = firstSource.width / firstSource.height;
      const resolution = aspect > 1.15 ? "landscape" : aspect < 0.87 ? "portrait" : "square";
      const canvas = resolution === "landscape" ? { width: 1920, height: 1080 } : resolution === "square" ? { width: 1080, height: 1080 } : { width: 1080, height: 1920 };
      const titlePreview = createAgenticTitlePreview(titles, canvas);
      elements.push(...titlePreview.elements);
      const generatedHtml = injectBundledFontFaces(composer(elements, cursor, {
        compositionId: `conversation-${project.id}-${project.revision}`, resolution, includeStyles: true, includeScripts: true,
        styles: titlePreview.styles, keyframes: titlePreview.keyframes
      }), titlePreview.fontIds);
      const dimensions = canvasDimensionsFromCompositionHtml(generatedHtml);
      const html = withCompositionCanvasDimensions(generatedHtml, dimensions);
      reassertPlayerCanvasDimensions(player, dimensions);
      player.removeAttribute("controls");
      setSelectedTitleLayerId((current) => project.selectedTextLayerId && titles.some((title) => title.layerId === project.selectedTextLayerId)
        ? project.selectedTextLayerId
        : current && titles.some((title) => title.layerId === current) ? current : titles[0]?.layerId || null);
      player.setAttribute("srcdoc", html);
    } catch (previewError) {
      window.setTimeout(() => setError(`Preview could not be updated: ${previewError.message}`), 0);
    }
  }, [composer, project, urlBySource]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return undefined;
    const sync = () => {
      setPreviewTime(Number.isFinite(player.currentTime) ? player.currentTime : 0);
      setPreviewDuration(Number.isFinite(player.duration) ? player.duration : 0);
      setPreviewPaused(player.paused !== false);
    };
    const events = ["ready", "durationchange", "timeupdate", "play", "pause", "ended", "seeked"];
    events.forEach((name) => player.addEventListener(name, sync));
    sync();
    return () => events.forEach((name) => player.removeEventListener(name, sync));
  }, [project?.id]);

  useEffect(() => {
    const syncFullscreenState = () => {
      const activeElement = document.fullscreenElement || document.webkitFullscreenElement || null;
      setPreviewFullscreen(activeElement === previewCardRef.current);
    };
    document.addEventListener("fullscreenchange", syncFullscreenState);
    document.addEventListener("webkitfullscreenchange", syncFullscreenState);
    syncFullscreenState();
    return () => {
      document.removeEventListener("fullscreenchange", syncFullscreenState);
      document.removeEventListener("webkitfullscreenchange", syncFullscreenState);
    };
  }, []);

  const uploadFiles = async (event) => {
    const selected = [...(event.target.files || [])];
    event.target.value = "";
    setError("");
    if (!selected.length) {
      return;
    }

    const selection = selectAdditionalVideoFiles(selectedVideos, selected, MAX_SOURCES);
    if (!selection.files.length) {
      const limits = [
        ...selection.oversizedFiles.map((name) => `${name} must be 250 MB or smaller and was not added.`),
        ...selection.projectSizeExceededFiles.map((name) => `${name} would take this project above 500 MB and was not added.`),
        ...selection.overflowFiles.map((name) => `${name} was not added because projects can contain at most five videos.`),
        ...(selection.unsupportedCount ? [`${selection.unsupportedCount} file${selection.unsupportedCount === 1 ? " was" : "s were"} not a supported video and was not added.`] : [])
      ];
      if (limits.length) setError(limits.join(" "));
      else if (selection.overflowCount) setError("You can select up to five videos. Remove a video before adding another.");
      else if (selection.duplicateCount) setStatus("Those videos are already selected.");
      return;
    }

    setBusy(true);
    setStatus("Checking selected videos…");
    try {
      const results = await Promise.allSettled(selection.files.map(inspectVideo));
      const metadataByIdentity = new Map();
      const rejected = [];
      results.forEach((result, index) => {
        const file = selection.files[index];
        if (result.status === "fulfilled") metadataByIdentity.set(videoFileIdentity(file), result.value);
        else rejected.push(result.reason?.message || `${file.name} could not be read as a video.`);
      });
      const notices = [];
      if (selection.duplicateCount) notices.push(`${selection.duplicateCount} duplicate ${selection.duplicateCount === 1 ? "video was" : "videos were"} skipped`);
      if (selection.overflowCount) notices.push(`${selection.overflowCount} over the five-video limit ${selection.overflowCount === 1 ? "was" : "were"} not added`);
      if (selection.unsupportedCount) notices.push(`${selection.unsupportedCount} unsupported ${selection.unsupportedCount === 1 ? "file was" : "files were"} skipped`);
      if (rejected.length) notices.push(`${rejected.length} unreadable ${rejected.length === 1 ? "video was" : "videos were"} removed`);
      const accepted = selection.files.filter((file) => metadataByIdentity.has(videoFileIdentity(file))).map((file) => ({ file, metadata: metadataByIdentity.get(videoFileIdentity(file)) }));
      if (project && accepted.length) {
        const availableOrdinals = new Set(project.sources.map((source) => source.ordinal));
        let nextOrdinal = 1;
        const addedSources = accepted.map(({ file, metadata }) => {
          while (availableOrdinals.has(nextOrdinal)) nextOrdinal += 1;
          const ordinal = nextOrdinal;
          availableOrdinals.add(ordinal);
          nextOrdinal += 1;
          const sourceId = `source-${crypto.randomUUID()}`;
          return { sourceId, clipId: `clip-${crypto.randomUUID()}`, ordinal, mediaKey: `${project.id}:${sourceId}`, name: file.name, type: file.type || "video/mp4", size: file.size, lastModified: file.lastModified, duration: metadata.duration, width: metadata.width, height: metadata.height, hasAudio: metadata.hasAudio };
        });
        const timeline = [...project.timeline, ...addedSources.map((source) => ({ clipId: source.clipId, sourceId: source.sourceId, start: 0, end: source.duration }))];
        const sources = [...project.sources, ...addedSources];
        const sourceCatalog = projectSourceCatalog({ ...project, sources });
        const plan = validateEditPlan({ version: "2", operations: [{ type: "sequence", clips: timeline.map(({ sourceId, start, end }) => ({ sourceId, start, end })) }] }, { sourceCatalog });
        const nextProject = { ...project, sources, timeline, plan, revision: project.revision + 1, updatedAt: new Date().toISOString(), editHistory: project.editHistory || [] };
        const mediaRecords = accepted.map(({ file }, index) => ({ key: addedSources[index].mediaKey, name: file.name, type: file.type || "video/mp4", lastModified: file.lastModified, blob: file.slice(0, file.size, file.type || "video/mp4") }));
        await saveConversationalProjectWithMedia(nextProject, mediaRecords);
        setSelectedVideos((current) => [...current, ...accepted]);
        setProject(nextProject);
        resetPlayer(playerRef.current);
      } else if (!project) {
        setSelectedVideos((current) => [...current, ...accepted]);
      }
      setStatus(notices.length ? notices.join("; ") + "." : `${selection.files.length} ${selection.files.length === 1 ? "video is" : "videos are"} ready to edit.`);
      const selectionErrors = [
        ...selection.oversizedFiles.map((name) => `${name} must be 250 MB or smaller and was not added.`),
        ...selection.projectSizeExceededFiles.map((name) => `${name} would take this project above 500 MB and was not added.`),
        ...selection.overflowFiles.map((name) => `${name} was not added because projects can contain at most five videos.`),
        ...rejected,
        ...(selection.unsupportedCount ? [`${selection.unsupportedCount} unsupported file${selection.unsupportedCount === 1 ? " was" : "s were"} not added.`] : [])
      ];
      if (selectionErrors.length) setError(selectionErrors.join(" "));
    } finally {
      setBusy(false);
    }
  };

  const removeSelectedVideo = (identity) => {
    setSelectedVideos((current) => current.filter((item) => videoFileIdentity(item.file) !== identity));
    setError("");
    setStatus("Video removed from selection.");
  };

  const removeProjectSource = async (sourceId) => {
    if (!project || project.sources.length <= 1 || busy) return;
    setBusy(true);
    setError("");
    try {
      const source = project.sources.find((item) => item.sourceId === sourceId);
      const sources = project.sources.filter((item) => item.sourceId !== sourceId);
      const timeline = project.timeline.filter((clip) => clip.sourceId !== sourceId);
      const sourceCatalog = projectSourceCatalog({ ...project, sources });
      const plan = validateEditPlan({ version: "2", operations: [{ type: "sequence", clips: timeline.map(({ sourceId: id, start, end }) => ({ sourceId: id, start, end })) }] }, { sourceCatalog });
      const nextProject = { ...project, sources, timeline, plan, revision: project.revision + 1, updatedAt: new Date().toISOString(), editHistory: (project.editHistory || []).filter((entry) => !entry.beforeOrder?.includes(sourceId) && !entry.afterOrder?.includes(sourceId)) };
      await removeConversationalProjectSources(nextProject, [sourceId]);
      setSelectedVideos((current) => current.filter(({ file }) => !(file.name === source.name && file.size === source.size && file.lastModified === source.lastModified)));
      setProject(nextProject);
      resetPlayer(playerRef.current);
      setStatus(`${source.name} removed. Remaining trims and clips were preserved.`);
    } catch (removeError) { setError(removeError.message || "Could not remove this source video."); }
    finally { setBusy(false); }
  };

  const applyProjectOperations = async (operations, confirmation) => {
    let nextProject = project;
    let history = [...(project.editHistory || [])];
    for (const operation of operations) {
      if (operation.type === "undo_last_move") {
        const moveIndex = history.findLastIndex((entry) => entry.type === "move");
        if (moveIndex < 0) throw new Error("There is no previous move to undo. The project is unchanged.");
        const move = history[moveIndex];
        if (move.beforeOrder.length !== nextProject.timeline.length || move.beforeOrder.some((id) => !nextProject.timeline.some((clip) => clip.sourceId === id))) throw new Error("The previous move cannot be safely undone after these source changes.");
        nextProject = reorderProjectTimeline(nextProject, move.beforeOrder);
        history.splice(moveIndex, 1);
        continue;
      }
      if (operation.type !== "move_before" && operation.type !== "move_after") throw new Error("This manual edit is not supported.");
      const movingId = operation.sourceId;
      const targetId = operation.type === "move_before" ? operation.beforeSourceId : operation.afterSourceId;
      if (movingId === targetId) throw new Error("A clip cannot be moved relative to itself.");
      const beforeOrder = nextProject.timeline.map((clip) => clip.sourceId);
      const from = beforeOrder.indexOf(movingId);
      const target = beforeOrder.indexOf(targetId);
      if (from < 0 || target < 0) throw new Error("A clip is no longer on the current timeline.");
      const afterOrder = [...beforeOrder];
      afterOrder.splice(from, 1);
      const insertAt = afterOrder.indexOf(targetId) + (operation.type === "move_after" ? 1 : 0);
      afterOrder.splice(insertAt, 0, movingId);
      if (afterOrder.some((id, index) => id !== beforeOrder[index])) {
        nextProject = reorderProjectTimeline(nextProject, afterOrder);
        history.push({ type: "move", beforeOrder, afterOrder, at: new Date().toISOString() });
      }
    }
    const nextProjectWithRevision = { ...nextProject, editHistory: history.slice(-30), revision: project.revision + 1, updatedAt: new Date().toISOString(), messages: [...project.messages, projectStatusMessage(confirmation)] };
    await saveConversationalProject(nextProjectWithRevision);
    resetPlayer(playerRef.current);
    setProject(nextProjectWithRevision);
    setStatus(`Edit saved as revision ${nextProjectWithRevision.revision}.`);
  };

  const changeSelectedTitleFont = async (layerId, font) => {
    if (!project || !layerId || !FONT_CATALOG[font] || busy) return;
    const titleIndex = project.plan.operations.findIndex((operation) => operation.type === "title" && operation.layerId === layerId);
    if (titleIndex < 0) return;
    const beforeTitles = project.plan.operations.filter((operation) => operation.type === "title").map((operation) => structuredClone(operation));
    const operations = [...project.plan.operations];
    const title = operations[titleIndex];
    // This control changes the layer's primary typeface without flattening a
    // deliberate word/character pairing. Runs that matched the old layer font
    // remain the primary treatment; independently styled runs stay untouched.
    operations[titleIndex] = {
      ...title,
      font,
      runs: (title.runs || [{ text: title.text }]).map((run) => ({ ...run, font: run.font === title.font ? font : run.font }))
    };
    try {
      const plan = validateEditPlan({ ...project.plan, operations }, { sourceCatalog: projectSourceCatalog(project) });
      const editHistory = [...(project.editHistory || []), { type: "typography", layerId, beforeTitles, afterTitles: plan.operations.filter((operation) => operation.type === "title"), at: new Date().toISOString() }].slice(-30);
      const updated = { ...project, plan, editHistory, selectedTextLayerId: layerId, revision: project.revision + 1, updatedAt: new Date().toISOString() };
      await saveConversationalProject(updated);
      setProject(updated);
      setStatus(`Changed the selected title to ${FONT_CATALOG[font].family}.`);
      resetPlayer(playerRef.current);
    } catch (fontError) { setError(fontError.message || "The font change could not be saved."); }
  };

  const moveTimelineClip = async (sourceId, targetSourceId, direction) => {
    if (!project || sourceId === targetSourceId || busy) return;
    const sourceName = project.sources.find((source) => source.sourceId === sourceId)?.name;
    const targetName = project.sources.find((source) => source.sourceId === targetSourceId)?.name;
    const operation = direction === "before" ? { type: "move_before", sourceId, beforeSourceId: targetSourceId } : { type: "move_after", sourceId, afterSourceId: targetSourceId };
    setBusy(true);
    setError("");
    try { await applyProjectOperations([operation], `Moved ${sourceName} ${direction} ${targetName} in the timeline.`); }
    catch (moveError) { setError(moveError.message || "The clip could not be moved. The saved timeline is unchanged."); }
    finally { setBusy(false); }
  };

  const seekPreview = (value, wasPlaying = null) => {
    const player = playerRef.current;
    if (!player) return;
    const resume = wasPlaying === null ? player.paused === false : wasPlaying;
    player.seek(Number(value));
    if (resume) window.requestAnimationFrame(() => { if (playerRef.current === player) player.play(); });
  };
  moveTimelineClipRef.current = moveTimelineClip;

  useEffect(() => {
    const finishPointerReorder = (event) => {
      const sourceId = draggedClipRef.current;
      if (!sourceId) return;
      draggedClipRef.current = null;
      const targetId = document.elementFromPoint(event.clientX, event.clientY)?.closest(".conversational-timeline li")?.dataset.sourceId;
      const currentProject = currentProjectRef.current;
      if (!targetId || targetId === sourceId || !currentProject) return;
      const sourceIndex = currentProject.timeline.findIndex((clip) => clip.sourceId === sourceId);
      const targetIndex = currentProject.timeline.findIndex((clip) => clip.sourceId === targetId);
      moveTimelineClipRef.current?.(sourceId, targetId, sourceIndex < targetIndex ? "after" : "before");
    };
    const cancelPointerReorder = () => { draggedClipRef.current = null; };
    window.addEventListener("pointerup", finishPointerReorder, true);
    window.addEventListener("pointercancel", cancelPointerReorder, true);
    return () => {
      window.removeEventListener("pointerup", finishPointerReorder, true);
      window.removeEventListener("pointercancel", cancelPointerReorder, true);
    };
  }, []);

  const undoLastChange = async () => {
    if (!project || busy) return;
    setBusy(true);
    setError("");
    try {
      const history = [...(project.editHistory || [])];
      const last = history.at(-1);
      if (!last) throw new Error("There is no previous change to undo.");
      let nextProject;
      if (last.type === "typography") {
        if (!Array.isArray(last.beforeTitles)) throw new Error("The previous typography change cannot be safely undone.");
        const operations = project.plan.operations.filter((operation) => operation.type !== "title").concat(structuredClone(last.beforeTitles));
        const plan = validateEditPlan({ ...project.plan, operations }, { sourceCatalog: projectSourceCatalog(project) });
        history.pop();
        nextProject = { ...project, plan, editHistory: history, revision: project.revision + 1, updatedAt: new Date().toISOString(), messages: [...project.messages, projectStatusMessage("Undid the last typography change. Footage and other edits remain.")] };
      } else if (last.type === "move") {
        if (last.beforeOrder.length !== project.timeline.length || last.beforeOrder.some((id) => !project.timeline.some((clip) => clip.sourceId === id))) throw new Error("The previous move cannot be safely undone after these source changes.");
        nextProject = reorderProjectTimeline(project, last.beforeOrder);
        history.pop();
        nextProject = { ...nextProject, editHistory: history, revision: project.revision + 1, updatedAt: new Date().toISOString(), messages: [...project.messages, projectStatusMessage("Undid the last timeline move.")] };
      } else throw new Error("The latest project change cannot be safely undone.");
      await saveConversationalProject(nextProject);
      setProject(nextProject);
      resetPlayer(playerRef.current);
      setStatus(`Restored revision ${nextProject.revision}.`);
    }
    catch (undoError) { setError(undoError.message || "There is no move to undo."); }
    finally { setBusy(false); }
  };

  const startEditing = async (knownIdentity = null) => {
    if (!selectedVideos.length || busy || selectedVideos.some(({ metadata }) => !metadata)) return;
    setBusy(true);
    setError("");
    try {
      const limitError = validateLocalVideoProject(selectedVideos, MAX_SOURCES);
      if (limitError) throw new Error(limitError);
      const totalBytes = selectedVideos.reduce((sum, { file }) => sum + file.size, 0);
      const estimate = await navigator.storage?.estimate?.();
      if (estimate?.quota && estimate.quota - estimate.usage < totalBytes) {
        throw new Error("This browser does not have enough local storage for the selected source videos.");
      }
      const serverIdentity = normalizeConversationalProjectIdentity(
        knownIdentity === null ? await requestServerProjectIdentity() : knownIdentity
      );
      const nextProject = createInitialProject(selectedVideos, serverIdentity);
      const mediaRecords = selectedVideos.map(({ file }, index) => ({
        key: nextProject.sources[index].mediaKey,
        name: file.name,
        type: file.type || "video/mp4",
        lastModified: file.lastModified,
        blob: file.slice(0, file.size, file.type || "video/mp4")
      }));
      setStatus("Saving project and original videos in this browser…");
      await saveNewConversationalProject(nextProject, mediaRecords);
      setProject(nextProject);
      setStatus(`${selectedVideos.length} ${selectedVideos.length === 1 ? "source video and project are" : "source videos and project are"} saved.`);
    } catch (startError) {
      setStatus("");
      setError(startError.message || "Could not save the selected videos.");
      if (startError.status === 401) setSignInRequired(true);
    } finally {
      setBusy(false);
    }
  };
  startEditingRef.current = startEditing;

  useEffect(() => {
    if (!signInRequired || !googleClientId) return undefined;
    let cancelled = false;
    const coordinator = createGoogleSignInCoordinator({
      fetchImpl: fetch,
      loadScript: () => loadGoogleIdentityScript(),
      render: (google) => {
        if (!signInButtonRef.current || cancelled) return;
        signInButtonRef.current.replaceChildren();
        google.accounts.id.renderButton(signInButtonRef.current, { theme: "outline", size: "large", width: 280, text: "continue_with" });
      },
      onState: (next) => { if (!cancelled) setSignInState(next); },
      onCredential: async ({ credential, nonce }) => {
        const response = await fetch("/api/auth/google", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ credential, nonce }) });
        if (!response.ok) throw new Error("Google sign-in failed");
        const identity = await requestServerProjectIdentity();
        setSignInRequired(false);
        setSignInState({ phase: "idle", error: "" });
        await startEditingRef.current?.(identity);
      }
    });
    signInCoordinatorRef.current = coordinator;
    coordinator.start();
    return () => { cancelled = true; };
  }, [signInRequired]);

  const retryEditorSignIn = () => {
    setSignInState({ phase: "idle", error: "" });
    signInButtonRef.current?.replaceChildren();
    signInCoordinatorRef.current?.retry();
  };

  const submitInstruction = async (event) => {
    event.preventDefault();
    if (!project || !instruction.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      let activeProject = project;
      if (!activeProject.serverIdentity?.projectId || !activeProject.serverIdentity?.token) {
        activeProject = { ...activeProject, serverIdentity: await requestServerProjectIdentity() };
        await saveConversationalProject(activeProject);
        setProject(activeProject);
      }
      const response = await fetch("/api/conversational-editor/edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: { ...activeProject, selectedTextLayerId: selectedTitleLayerId }, prompt: instruction.trim() })
      });
      const edit = await response.json();
      if (!response.ok) throw new Error(edit.error || "This instruction could not be applied.");
      const userMessage = { id: crypto.randomUUID(), role: "user", text: instruction.trim() };
      const assistantMessage = projectStatusMessage(edit.confirmation);
      if (edit.edited === false) {
        const nextProject = {
          ...activeProject,
          updatedAt: new Date().toISOString(),
          messages: [...activeProject.messages, userMessage, assistantMessage]
        };
        await saveConversationalProject(nextProject);
        setProject(nextProject);
        setInstruction("");
        setStatus("No edit applied. The project is unchanged.");
        return;
      }
      const nextProject = {
        ...(edit.project || activeProject),
        revision: activeProject.revision + 1,
        updatedAt: new Date().toISOString(),
        messages: [...activeProject.messages, userMessage, assistantMessage]
      };
      // Do not show success until both edit and conversation are durably stored.
      await saveConversationalProject(nextProject);
      resetPlayer(playerRef.current);
      setProject(nextProject);
      setInstruction("");
      setStatus(`${edit.mode === "claude_agent" ? "Agent edit" : "Edit"} saved as revision ${nextProject.revision}.`);
    } catch (editError) {
      setError(editError.message || "This instruction could not be applied. The saved project is unchanged.");
    } finally { setBusy(false); }
  };

  const startNewProject = async () => {
    if (!window.confirm("Start a new project? The current project will be cleared from the editor. Your original video files will remain in this browser.")) return;
    setBusy(true);
    try {
      await clearConversationalProjects();
      resetPlayer(playerRef.current);
      setProject(null);
          setSelectedVideos([]);
      setStatus("");
      setError("");
    } catch (clearError) { setError(clearError.message); }
    finally { setBusy(false); }
  };

  const togglePreviewFullscreen = async () => {
    const preview = previewCardRef.current;
    if (!preview) return;
    const activeElement = document.fullscreenElement || document.webkitFullscreenElement || null;
    try {
      if (activeElement === preview) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (!exit) throw new Error("Fullscreen exit is unavailable.");
        await exit.call(document);
        return;
      }
      const request = preview.requestFullscreen || preview.webkitRequestFullscreen;
      if (!request) throw new Error("Fullscreen is unavailable in this browser window.");
      await request.call(preview);
    } catch {
      setError("Fullscreen is unavailable in this browser window.");
    }
  };

  const exportProjectMp4 = async () => {
    if (!project || busy || exportInFlightRef.current || exportState.phase === "preparing" || isActiveJobStatus(exportState.phase)) return;
    exportInFlightRef.current = true;
    // Hold the editor at this saved revision until the job reaches a terminal
    // state, so the downloadable artifact can never be presented as a newer
    // revision than the deterministic plan uploaded for it.
    setBusy(true);
    setError("");
    setExportState({ phase: "preparing", uploadedBytes: 0, totalBytes: files.reduce((total, file) => total + file.size, 0), downloadUrl: "", error: "" });
    let session;
    try {
      const active = project.activeExport?.revision === project.revision ? project.activeExport.session : null;
      if (active?.id && active.accessToken) {
        await monitorExportJob(active, project.revision, null, true);
        return;
      }
      const conversationalExport = prepareConversationalExport(project);
      const queued = await uploadAndQueueJob({
        videos: files,
        conversationalExport,
        // This is a worker label only. The job already carries a validated,
        // deterministic plan, so it never invokes an AI planner.
        prompt: "Export saved conversational project.",
        exportQuality: "standard",
        onSession: async (nextSession) => {
          session = nextSession;
          await persistActiveExport(nextSession, project.revision);
          setExportState((current) => ({ ...current, phase: "uploading" }));
        },
        onProgress: ({ uploadedBytes, totalBytes }) => setExportState((current) => ({ ...current, phase: "uploading", uploadedBytes, totalBytes }))
      });
      if (!session) throw new Error("The export upload session was not created.");
      await monitorExportJob(session, project.revision, queued, queued.existing === true);
    } catch (exportError) {
      const message = exportError?.message || "The MP4 export could not be completed. Your saved edit is unchanged.";
      setExportState((current) => ({ ...current, phase: "error", downloadUrl: "", error: message }));
    } finally {
      exportInFlightRef.current = false;
      setBusy(false);
    }
  };

  const totalDuration = project?.timeline.reduce((sum, clip) => sum + clip.end - clip.start, 0) || 0;

  return (
    <main className="cliponaut-shell conversational-editor-shell">
      <AppHeader />
      <section className="conversational-editor" aria-label="Conversational video editor">
        <style>{bundledFontFaceCss(CURATED_EDITOR_FONT_IDS, { preview: true })}</style>
        <input ref={fileInputRef} className="cliponaut-visually-hidden" type="file" accept="video/*,.mp4,.mov,.m4v,.webm,.avi,.mkv,.3gp,.mpeg,.mpg,.ts" multiple onChange={uploadFiles} disabled={busy} />
        <div className="conversational-editor-heading">
          <div>
            <p className="cliponaut-panel-kicker">Cliponaut · Video editor</p>
            <h1>{project ? "Edit your project" : "Start editing your videos"}</h1>
          </div>
          {project ? <button type="button" className="conversational-secondary-button conversational-new-project-button" onClick={startNewProject} disabled={busy}>＋ New project</button> : null}
        </div>

        {loading ? <div className="conversational-card" role="status">Checking for a saved project…</div> : null}
        {!loading && !project ? <section className="conversational-upload-card" aria-label="Upload source videos">
          <div className="conversational-upload-icon" aria-hidden="true">＋</div>
          <h2>Start with your videos</h2>
          <p>Choose one or more videos, then add more if you like. You can select up to five; originals stay in this browser.</p>
          <button type="button" className="conversational-primary-button" onClick={() => fileInputRef.current?.click()} disabled={busy}>{selectedVideos.length ? "Add videos" : "Choose videos"}</button>
          {selectedVideos.length ? <>
            <ol className="conversational-selected-video-list" aria-label="Selected videos">
              {selectedVideos.map(({ file, metadata }, index) => <li key={videoFileIdentity(file)}>
                <span className="conversational-clip-number">{index + 1}</span>
                <span className="conversational-selected-video-name">{file.name}</span>
                <span className="conversational-muted">{metadata ? durationLabel(metadata.duration) : "Checking…"}</span>
                <button type="button" className="conversational-remove-video" onClick={() => removeSelectedVideo(videoFileIdentity(file))} disabled={busy} aria-label={`Remove ${file.name}`}>Remove</button>
              </li>)}
            </ol>
            <p className="conversational-muted">{selectedVideos.length} of {MAX_SOURCES} videos selected</p>
          </> : null}
          <button type="button" className="conversational-primary-button" onClick={() => startEditing()} disabled={busy || !selectedVideos.length || selectedVideos.some(({ metadata }) => !metadata)}>Start editing</button>
          {signInRequired ? <section className="conversational-sign-in" aria-label="Sign in to Cliponaut">
            <h2>Sign in to save your project</h2>
            <p>Your selected videos are still held in this page. Sign in here and Cliponaut will continue without asking you to choose them again.</p>
            {googleClientId ? <>
              {signInState.phase === "loading" ? <p role="status">Preparing secure sign-in…</p> : null}
              <div ref={signInButtonRef} />
              {signInState.error ? <p role="alert">{signInState.error} <button type="button" onClick={retryEditorSignIn}>Retry</button></p> : null}
            </> : <><p role="alert">Google sign-in is not configured in this environment. Your footage is still selected; after signing in, return to /editor and reselect it.</p><a className="conversational-primary-button" href="/account?returnTo=%2Feditor">Open account</a></>}
          </section> : null}
          {status ? <p role="status" className="conversational-status">{status}</p> : null}
        </section> : null}

        {project ? <div className="conversational-editor-grid">
          <section className="conversational-card conversational-conversation-card" aria-label="Editing conversation">
            <div className="conversational-card-heading">
              <div><p className="cliponaut-panel-kicker">Your edit</p><h2>Conversation</h2></div>
              <button type="button" className="conversational-undo-button" onClick={undoLastChange} disabled={busy || !(project.editHistory || []).length}>Undo last change</button>
            </div>
            <div className="conversational-messages" aria-live="polite">
              {project.messages.map((message) => <article key={message.id} className={`conversational-message is-${message.role}`}><span>{message.role === "user" ? "You" : "Cliponaut"}</span><p>{message.text}</p></article>)}
            </div>
            {status ? <p role="status" className="conversational-status">{status}</p> : null}
            {error ? <p role="alert" className="conversational-error">{error}</p> : null}
            <form className="conversational-composer" onSubmit={submitInstruction}>
              <label className="cliponaut-visually-hidden" htmlFor="conversation-instruction">Editing instruction</label>
              <textarea id="conversation-instruction" value={instruction} onChange={(event) => setInstruction(event.target.value)} placeholder={'Try “Remove the first 5 seconds of Video 1”'} rows={3} disabled={busy} />
              <button type="submit" className="conversational-primary-button" disabled={busy || !instruction.trim()}>{busy ? "Saving…" : "Apply edit"}</button>
            </form>
            <p className="conversational-footnote">Your original video files stay in this browser.</p>
          </section>

          <div className="conversational-media-column">
            <section className="conversational-card" aria-label="Source library">
              <div className="conversational-card-heading"><div><p className="cliponaut-panel-kicker">Project media</p><h2>Source library</h2></div><span className="conversational-muted">{project.sources.length} of {MAX_SOURCES}</span></div>
              <button type="button" className="conversational-add-source-button" onClick={() => fileInputRef.current?.click()} disabled={busy || project.sources.length >= MAX_SOURCES}>＋ Add videos</button>
              <ol className="conversational-source-list">
                {project.sources.map((source) => <li key={source.sourceId} data-source-id={source.sourceId}>
                  <video
                    className="conversational-source-video"
                    src={urlBySource.get(source.sourceId)}
                    controls
                    playsInline
                    preload="metadata"
                    aria-label={`Original ${source.ordinal}: ${source.name}`}
                  />
                  <div className="conversational-clip-copy">
                    <strong>{source.ordinal}. {source.name}</strong>
                    <span>{source.sourceId} · {durationLabel(source.duration)} · {readableBytes(source.size)}</span>
                  </div>
                  <button type="button" className="conversational-source-remove" onClick={() => removeProjectSource(source.sourceId)} disabled={busy || project.sources.length <= 1} aria-label={`Remove ${source.name} from project`} title={project.sources.length <= 1 ? "Keep at least one source video" : `Remove ${source.name}`}>×</button>
                </li>)}
              </ol>
            </section>
            <section className="conversational-card" aria-label="Visual timeline">
              <div className="conversational-card-heading"><div><p className="cliponaut-panel-kicker">Revision {project.revision}</p><h2>Timeline</h2></div><span className="conversational-muted">{project.timeline.length} clips</span></div>
              <ol className="conversational-timeline" aria-label="Edited composition clips">
                {project.timeline.map((clip, index) => {
                  const source = project.sources.find((candidate) => candidate.sourceId === clip.sourceId);
                  return <li key={clip.clipId} data-clip-id={clip.clipId} data-source-id={clip.sourceId}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => { event.preventDefault(); const dragged = draggedClipRef.current; draggedClipRef.current = null; if (!dragged || dragged === clip.sourceId) return; const from = project.timeline.findIndex((item) => item.sourceId === dragged); const to = index; moveTimelineClip(dragged, clip.sourceId, from < to ? "after" : "before"); }}>
                    <button type="button" className="conversational-drag-handle" aria-label={`Reorder ${source.name}; use arrow keys to move`} title="Drag to reorder. Use arrow keys to move."
                      onPointerDown={(event) => { if (busy) return; event.preventDefault(); draggedClipRef.current = clip.sourceId; }}
                      onKeyDown={(event) => { if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return; event.preventDefault(); const target = project.timeline[index + (event.key === "ArrowUp" ? -1 : 1)]; if (target) moveTimelineClip(clip.sourceId, target.sourceId, event.key === "ArrowUp" ? "before" : "after"); }}
                      disabled={busy}>
                      <span aria-hidden="true">⠿</span>
                    </button>
                    <span className="conversational-clip-number">{index + 1}</span>
                    <div className="conversational-clip-copy"><strong>{source.name}</strong><span>{source.sourceId} · source {clip.start.toFixed(1)}–{clip.end.toFixed(1)}s</span></div>
                    <span className="conversational-clip-duration">{durationLabel(clip.end - clip.start)}</span>
                  </li>;
                })}
              </ol>
              <div className="conversational-title-layers" aria-label="Timed text layers">
                <div className="conversational-card-heading"><div><p className="cliponaut-panel-kicker">Typography</p><h3>Text layers</h3></div><span className="conversational-muted">{project.plan.operations.filter((operation) => operation.type === "title").length}</span></div>
                {project.plan.operations.filter((operation) => operation.type === "title").map((title) => <div key={title.layerId} className={`conversational-title-layer${selectedTitleLayerId === title.layerId ? " is-selected" : ""}`}>
                  <button type="button" className="conversational-title-layer-select" onClick={() => setSelectedTitleLayerId(title.layerId)} aria-pressed={selectedTitleLayerId === title.layerId}>
                    <strong>{title.text}</strong><span>{title.start.toFixed(2)}–{title.end.toFixed(2)}s · {FONT_CATALOG[title.font]?.family || title.font}</span>
                  </button>
                  <select aria-label={`Font for ${title.text}`} value={title.font} disabled={busy} onFocus={() => setSelectedTitleLayerId(title.layerId)} onChange={(event) => changeSelectedTitleFont(title.layerId, event.target.value)}>
                    {CURATED_EDITOR_FONT_IDS.map((fontId) => <option key={fontId} value={fontId}>{FONT_CATALOG[fontId].family}</option>)}
                  </select>
                </div>)}
              </div>
            </section>
          </div>

          <section ref={previewCardRef} className="conversational-card conversational-preview-card" aria-label="Updated project preview">
            <div className="conversational-card-heading">
              <div><p className="cliponaut-panel-kicker">Live project</p><h2>Preview</h2></div>
              <div className="conversational-preview-meta">
                <span className="conversational-duration">{durationLabel(totalDuration)}</span>
                <button type="button" className="conversational-fullscreen-button" onClick={togglePreviewFullscreen} aria-label={previewFullscreen ? "Exit fullscreen preview" : "Enter fullscreen preview"} aria-pressed={previewFullscreen} title={previewFullscreen ? "Exit fullscreen" : "Enter fullscreen"}>
                  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                    {previewFullscreen
                      ? <path d="M8 3v5H3m13-5v5h5M3 16h5v5m13-5h-5v5" />
                      : <path d="M3 8V3h5m8 0h5v5M21 16v5h-5M8 21H3v-5" />}
                  </svg>
                </button>
              </div>
            </div>
              <div className="conversational-player-wrap" style={{ "--editor-aspect": `${project.sources[0].width} / ${project.sources[0].height}`, "--editor-aspect-ratio": String(project.sources[0].width / project.sources[0].height) }}>
              <hyperframes-player ref={playerRef} width="1080" height="1920" aria-label="Playable edited video preview" />
            </div>
              <div className="conversational-playback-controls" aria-label="Preview playback controls">
                <button type="button" className="conversational-play-button" aria-label={previewPaused ? "Play preview" : "Pause preview"} onClick={() => { const player = playerRef.current; if (!player) return; if (player.paused) player.play(); else player.pause(); }}>{previewPaused ? "▶" : "Ⅱ"}</button>
                <input aria-label="Seek through edited composition" type="range" min="0" max={Math.max(previewDuration || totalDuration, 0.1)} step="0.05" value={Math.min(previewTime, previewDuration || totalDuration)} onChange={(event) => { const value = Number(event.target.value); setPreviewTime(value); if (seekWasPlayingRef.current === null) seekPreview(value); else playerRef.current?.seek(value); }} onPointerDown={() => { const player = playerRef.current; seekWasPlayingRef.current = player?.paused === false; if (seekWasPlayingRef.current) player.pause(); }} onPointerUp={(event) => { const resume = seekWasPlayingRef.current; seekWasPlayingRef.current = null; seekPreview(event.currentTarget.value, resume); }} onPointerCancel={() => { const resume = seekWasPlayingRef.current; seekWasPlayingRef.current = null; if (resume) playerRef.current?.play(); }} />
                <span className="conversational-playback-time">{durationLabel(previewTime)} / {durationLabel(previewDuration || totalDuration)}</span>
              </div>
            <div className="conversational-export" aria-live="polite">
              <button type="button" className="conversational-primary-button" onClick={exportProjectMp4} disabled={busy || !files.length || exportState.phase === "preparing" || isActiveJobStatus(exportState.phase)}>
                {exportState.phase === "preparing" ? "Preparing export…" : exportState.phase === "uploading" ? "Uploading originals…" : exportState.phase === "queued" ? "Export queued…" : exportState.phase === "analyzing" ? "Preparing video…" : exportState.phase === "rendering" ? "Rendering MP4…" : exportState.phase === "error" ? "Retry export" : "Export MP4"}
              </button>
              {exportState.phase === "uploading" && exportState.totalBytes ? <span className="conversational-muted">{readableBytes(exportState.uploadedBytes)} of {readableBytes(exportState.totalBytes)}</span> : null}
              {exportState.downloadUrl ? <a className="conversational-secondary-button" href={exportState.downloadUrl}>Download MP4</a> : null}
              {exportState.error ? <p role="alert" className="conversational-error">{exportState.error} Your saved revision is unchanged.</p> : null}
            </div>
            <p className="conversational-footnote">Use the preview controls to play, pause and seek. Current composition · revision {project.revision}.</p>
          </section>
        </div> : null}

        {!project && error ? <p role="alert" className="conversational-error">{error}</p> : null}
      </section>
    </main>
  );
}
