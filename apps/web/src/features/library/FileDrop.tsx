// Files dragged into the app from the computer. One set of listeners on the window serves every
// page (the app's layout installs them), so the browser never opens a dropped file in place of the
// app. The library takes a file at once: its composer receives it, and a layer over the whole page
// says so while the file is on its way, wherever the page is scrolled to. Any other page offers to
// take the file to the library; it goes up only once the person says so, and then straight away
// or not at all.
import { useSyncExternalStore } from "react";
import { Icon } from "../../components/Icon";

type Receive = (file: File) => void;

/** What takes a dropped file right now: the library's composer, while it is on screen. */
let receiver: Receive | null = null;
/**
 * A file dropped elsewhere that the person chose to upload, on its way to the library with them,
 * and until when the library may take it: the moment of going there, not some later visit.
 */
let handed: { file: File; until: number } | null = null;
/** How long a file handed over waits for the library to open. */
const HAND_OVER_MS = 10_000;
let dragging = false;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The file handed over, if it is still on its way; either way it is no longer held. */
function takeHanded(): File | null {
  const kept = handed;
  handed = null;
  return kept && Date.now() <= kept.until ? kept.file : null;
}

/**
 * While the library is shown, a file dropped anywhere goes to it, and so does one handed over on
 * the way here. Returns the release.
 */
export function receiveFiles(receive: Receive): () => void {
  receiver = receive;
  emit();
  const file = takeHanded();
  if (file) receive(file);
  return () => {
    if (receiver !== receive) return;
    receiver = null;
    emit();
  };
}

/**
 * The person chose to upload `file`, dropped on another page, and goes to the library: it takes
 * the file at once if it is on screen already, else as it opens. Not taken right away (the library
 * did not open), the file is let go: it never goes up by itself on a later visit.
 */
export function handOver(file: File): void {
  if (receiver) {
    handed = null;
    receiver(file);
    return;
  }
  handed = { file, until: Date.now() + HAND_OVER_MS };
}

/** Whether files are being dragged over the page. */
export const useFileDragging = () => useSyncExternalStore(subscribe, () => dragging);
/** Whether a file dropped now would be uploaded at once (the library is on screen). */
const useReceiving = () => useSyncExternalStore(subscribe, () => receiver !== null);

const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;

/**
 * Listens on the window for files dragged in. `elsewhere(file)`: one was dropped where nothing
 * takes it (any page but the library). Returns what removes the listeners.
 */
export function installFileDrops(elsewhere: (file: File) => void): () => void {
  // Entering and leaving fire for every element the pointer crosses: counted, the page knows when
  // the file has left the window altogether.
  let depth = 0;
  const set = (next: boolean) => {
    if (next === dragging) return;
    dragging = next;
    emit();
  };
  const enter = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    depth += 1;
    set(true);
  };
  const leave = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) set(false);
  };
  // Taking the drag over is what stops the browser from opening the file when it is let go.
  const over = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };
  const drop = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    depth = 0;
    set(false);
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    if (receiver) receiver(file);
    else elsewhere(file);
  };
  window.addEventListener("dragenter", enter);
  window.addEventListener("dragleave", leave);
  window.addEventListener("dragover", over);
  window.addEventListener("drop", drop);
  return () => {
    window.removeEventListener("dragenter", enter);
    window.removeEventListener("dragleave", leave);
    window.removeEventListener("dragover", over);
    window.removeEventListener("drop", drop);
    depth = 0;
    set(false);
  };
}

/** Over the whole page while files are dragged across it: what letting go will do. */
export function FileDropZone() {
  const shown = useFileDragging();
  const here = useReceiving();
  if (!shown) return null;
  return (
    <div className="drop-zone" aria-hidden="true">
      <div className="drop-zone-card">
        <Icon name="upload" />
        <b>{here ? "松开就上传" : "要到视频库上传"}</b>
        <span>
          {here ? "视频或音频文件，传完自动开始转录" : "松开后点「去上传」，文件会带过去"}
        </span>
      </div>
    </div>
  );
}
