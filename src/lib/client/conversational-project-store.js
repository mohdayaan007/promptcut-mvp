const DATABASE_NAME = "cliponaut-conversational-editor";
const DATABASE_VERSION = 1;

function openDatabase() {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("Persistent browser storage is unavailable in this browser."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("projects")) database.createObjectStore("projects", { keyPath: "id" });
      if (!database.objectStoreNames.contains("media")) database.createObjectStore("media", { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Unable to open persistent project storage."));
  });
}

function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Project storage request failed."));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = transaction.onerror = () => reject(transaction.error || new Error("Project changes could not be saved."));
  });
}

export async function saveNewConversationalProject(project, mediaRecords) {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(["projects", "media"], "readwrite");
    transaction.objectStore("projects").clear();
    const media = transaction.objectStore("media");
    transaction.objectStore("projects").put(project);
    for (const record of mediaRecords) media.put(record);
    await transactionDone(transaction);
  } finally { database.close(); }
}

export async function saveConversationalProject(project) {
  const database = await openDatabase();
  try {
    const transaction = database.transaction("projects", "readwrite");
    transaction.objectStore("projects").put(project);
    await transactionDone(transaction);
  } finally { database.close(); }
}

export async function saveConversationalProjectWithMedia(project, mediaRecords) {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(["projects", "media"], "readwrite");
    transaction.objectStore("projects").put(project);
    const media = transaction.objectStore("media");
    for (const record of mediaRecords) media.put(record);
    await transactionDone(transaction);
  } finally { database.close(); }
}

export async function removeConversationalProjectSources(project, sourceIds) {
  const removed = new Set(sourceIds);
  const keys = project.sources.filter((source) => removed.has(source.sourceId)).map((source) => source.mediaKey);
  const database = await openDatabase();
  try {
    const transaction = database.transaction(["projects", "media"], "readwrite");
    transaction.objectStore("projects").put(project);
    const media = transaction.objectStore("media");
    for (const key of keys) media.delete(key);
    await transactionDone(transaction);
  } finally { database.close(); }
}

export async function loadConversationalProject() {
  const database = await openDatabase();
  try {
    const projectsTransaction = database.transaction("projects", "readonly");
    const projects = await requestValue(projectsTransaction.objectStore("projects").getAll());
    if (!projects.length) return null;
    const project = projects.sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)))[0];
    const mediaTransaction = database.transaction("media", "readonly");
    const mediaStore = mediaTransaction.objectStore("media");
    const records = await Promise.all(project.sources.map((source) => requestValue(mediaStore.get(source.mediaKey))));
    if (records.some((record) => !record?.blob)) throw new Error("This saved project is missing one or more local source videos. Select the originals again to restore it.");
    return { project, mediaRecords: records };
  } finally { database.close(); }
}

export async function clearConversationalProjects() {
  const database = await openDatabase();
  try {
    // Starting a new project clears the active project only. Original source blobs
    // are retained so a reset can never silently delete a creator's media.
    const transaction = database.transaction("projects", "readwrite");
    transaction.objectStore("projects").clear();
    await transactionDone(transaction);
  } finally { database.close(); }
}
