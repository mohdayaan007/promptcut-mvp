import { MAX_REQUEST_VIDEO_BYTES, MAX_VIDEO_COUNT, MAX_VIDEO_FILE_SIZE_BYTES } from "@/lib/media/media-config";

const VIDEO_EXTENSIONS = new Set(["3gp", "avi", "m4v", "mkv", "mov", "mp4", "mpeg", "mpg", "ts", "webm"]);

export function videoFileIdentity(file) {
  return `${file.webkitRelativePath || file.name}\u0000${file.size}\u0000${file.lastModified}`;
}

export function isVideoFileCandidate(file) {
  const mimeType = String(file.type || "").trim().toLowerCase();
  if (mimeType) return mimeType.startsWith("video/");
  const extension = String(file.name || "").split(".").pop()?.toLowerCase();
  return VIDEO_EXTENSIONS.has(extension);
}

export function selectAdditionalVideoFiles(existingVideos, incomingFiles, maxCount = MAX_VIDEO_COUNT) {
  const known = new Set(existingVideos.map(({ file }) => videoFileIdentity(file)));
  const unique = [];
  const oversizedFiles = [];
  const projectSizeExceededFiles = [];
  const overflowFiles = [];
  let duplicateCount = 0;
  let unsupportedCount = 0;
  let projectBytes = existingVideos.reduce((total, { file }) => total + (Number.isSafeInteger(file?.size) ? file.size : 0), 0);
  let sourceCount = existingVideos.length;

  for (const file of incomingFiles) {
    if (!isVideoFileCandidate(file)) {
      unsupportedCount += 1;
      continue;
    }
    const identity = videoFileIdentity(file);
    if (known.has(identity)) {
      duplicateCount += 1;
      continue;
    }
    known.add(identity);
    if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > MAX_VIDEO_FILE_SIZE_BYTES) {
      oversizedFiles.push(file.name || "Selected video");
      continue;
    }
    if (sourceCount >= maxCount) {
      overflowFiles.push(file.name || "Selected video");
      continue;
    }
    if (projectBytes + file.size > MAX_REQUEST_VIDEO_BYTES) {
      projectSizeExceededFiles.push(file.name || "Selected video");
      continue;
    }
    unique.push(file);
    sourceCount += 1;
    projectBytes += file.size;
  }

  return {
    files: unique,
    duplicateCount,
    unsupportedCount,
    overflowCount: overflowFiles.length,
    oversizedFiles,
    projectSizeExceededFiles,
    overflowFiles,
    totalBytes: projectBytes
  };
}

export function validateLocalVideoProject(videos, maxCount = MAX_VIDEO_COUNT) {
  if (!Array.isArray(videos) || videos.length < 1 || videos.length > maxCount) return "Select between one and five source videos.";
  let totalBytes = 0;
  for (const { file } of videos) {
    if (!isVideoFileCandidate(file)) return `${file?.name || "A selected file"} is not a supported video.`;
    if (!Number.isSafeInteger(file?.size) || file.size <= 0 || file.size > MAX_VIDEO_FILE_SIZE_BYTES) {
      return `${file?.name || "A selected video"} must be 250 MB or smaller.`;
    }
    totalBytes += file.size;
  }
  if (totalBytes > MAX_REQUEST_VIDEO_BYTES) return "The combined project videos must be 500 MB or smaller.";
  return null;
}
