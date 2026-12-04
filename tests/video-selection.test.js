import test from "node:test";
import assert from "node:assert/strict";
import { selectAdditionalVideoFiles, validateLocalVideoProject } from "../src/lib/client/video-selection.js";
import { MAX_REQUEST_VIDEO_BYTES, MAX_VIDEO_FILE_SIZE_BYTES } from "../src/lib/media/media-config.js";

function file(name, { size = 1024, lastModified = 100, type = "video/mp4" } = {}) {
  return { name, size, lastModified, type, webkitRelativePath: "" };
}

function selected(...files) {
  return files.map((video) => ({ file: video, metadata: { duration: 8 } }));
}

test("one video can be selected first and later selections preserve earlier videos", () => {
  const first = file("one.mp4");
  const second = file("two.mov", { type: "video/quicktime" });
  const third = file("three.mp4", { lastModified: 200 });

  const firstSelection = selectAdditionalVideoFiles([], [first]);
  assert.deepEqual(firstSelection.files, [first]);

  const laterSelection = selectAdditionalVideoFiles(selected(...firstSelection.files), [second, third]);
  assert.deepEqual(laterSelection.files, [second, third]);
});

test("five videos can be selected together and selections beyond the limit are skipped", () => {
  const batch = Array.from({ length: 6 }, (_, index) => file(`video-${index + 1}.mp4`, { lastModified: index }));
  const result = selectAdditionalVideoFiles([], batch);
  assert.deepEqual(result.files, batch.slice(0, 5));
  assert.equal(result.overflowCount, 1);
});

test("repeated file selections are deduplicated, including within one picker batch", () => {
  const original = file("clip.mov", { type: "" });
  const duplicate = file("clip.mov", { type: "video/quicktime" });
  const result = selectAdditionalVideoFiles(selected(original), [duplicate]);
  assert.deepEqual(result.files, []);
  assert.equal(result.duplicateCount, 1);

  const repeatedBatch = selectAdditionalVideoFiles([], [original, duplicate]);
  assert.deepEqual(repeatedBatch.files, [original]);
  assert.equal(repeatedBatch.duplicateCount, 1);
});

test("video extensions are accepted when the browser provides no MIME type", () => {
  const movie = file("camera.MOV", { type: "" });
  const result = selectAdditionalVideoFiles([], [movie]);
  assert.deepEqual(result.files, [movie]);
  assert.equal(result.unsupportedCount, 0);
});

test("non-video files are rejected", () => {
  const result = selectAdditionalVideoFiles([], [file("notes.txt", { type: "text/plain" })]);
  assert.deepEqual(result.files, []);
  assert.equal(result.unsupportedCount, 1);
});

test("non-video MIME types are rejected even when the filename has a video extension", () => {
  const result = selectAdditionalVideoFiles([], [file("fake.mp4", { type: "text/plain" })]);
  assert.deepEqual(result.files, []);
  assert.equal(result.unsupportedCount, 1);
});

test("per-video limit rejects oversized inputs without discarding valid selections", () => {
  const valid = file("valid.mp4");
  const tooLarge = file("large.mp4", { size: MAX_VIDEO_FILE_SIZE_BYTES + 1, lastModified: 102 });
  const result = selectAdditionalVideoFiles([], [valid, tooLarge]);
  assert.deepEqual(result.files, [valid]);
  assert.deepEqual(result.oversizedFiles, ["large.mp4"]);
  assert.equal(validateLocalVideoProject(selected(valid)), null);
});

test("aggregate project limit rejects only the incoming files that exceed the budget", () => {
  const existing = [file("one.mp4", { size: 200 * 1024 * 1024 }), file("two.mp4", { size: 200 * 1024 * 1024, lastModified: 101 })];
  const withinLimit = file("within.mp4", { size: 100 * 1024 * 1024, lastModified: 102 });
  const overLimit = file("over.mp4", { size: 100 * 1024 * 1024 + 1, lastModified: 103 });
  const result = selectAdditionalVideoFiles(selected(...existing), [withinLimit, overLimit]);
  assert.deepEqual(result.files, [withinLimit]);
  assert.deepEqual(result.projectSizeExceededFiles, ["over.mp4"]);
  assert.equal(result.totalBytes, MAX_REQUEST_VIDEO_BYTES);
  assert.match(validateLocalVideoProject(selected(...existing, withinLimit, overLimit)), /500 MB/);
});
