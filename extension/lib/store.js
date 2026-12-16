function notifyRunsChanged() {
  try {
    chrome.runtime.sendMessage({ type: "CP_RUNS_CHANGED" }).catch(() => {});
  } catch {}
}
let dbPromise;
function db() {
  return (dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("chatprobe", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("runs", { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}
export async function saveRun(run) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction("runs", "readwrite");
    tx.objectStore("runs").put(structuredClone(run));
    tx.oncomplete = () => {
      if (!["running", "paused"].includes(run.status)) notifyRunsChanged();
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}
export async function loadRuns() {
  const d = await db();
  return new Promise((resolve, reject) => {
    const request = d.transaction("runs").objectStore("runs").getAll();
    request.onsuccess = () =>
      resolve(
        request.result.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      );
    request.onerror = () => reject(request.error);
  });
}
export async function removeRun(id) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction("runs", "readwrite");
    tx.objectStore("runs").delete(id);
    tx.oncomplete = () => {
      notifyRunsChanged();
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}
