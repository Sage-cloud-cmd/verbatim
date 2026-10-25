// Files dragged into the app from the computer. One set of listeners on the window serves every
// page (the app's layout installs them), so the browser never opens a dropped file in place of the
// app. Only a sound or video file is taken for uploading. The library takes it at once: its
// composer receives it, and a layer over the whole page says so while the file is on its way,
// wherever the page is scrolled to. Any other page offers to take the file to the library; it goes
// up only once the person says so, and then straight away or not at all. Any other file is not
// taken: the layer and a message say so, and on the extension's install guide that the install
// package goes onto the browser's extensions page.
import { useEffect, useSyncExternalStore } from "react";
import { contentTypeOf } from "../../api/upload";
import { Icon, type IconName } from "../../components/Icon";

type Receive = (file: File) => void;

/** What a file is to the page: something to upload, the extension's install package, or neither. */
type Kind = "media" | "zip" | "other";
/** Why a file let go was not taken: it is the install package, on its guide; or it is not media. */
export type Refusal = "install" | "not-media";

const ZIP_TYPES = new Set(["application/zip", "application/x-zip-compressed", "application/x-zip"]);

/** By its type; null when there is none to go by. */
function kindOfType(type: string): Kind | null {
  const t = type.toLowerCase();
  if (t.startsWith("audio/") || t.startsWith("video/")) return "media";
  if (ZIP_TYPES.has(t)) return "zip";
  return t === "" ? null : "other";
}

/** A file let go on the page: by its type, or by its name where the browser gives none (mkv). */
function kindOfFile(file: File): Kind {
  if (file.name.toLowerCase().endsWith(".zip")) return "zip";
  return kindOfType(contentTypeOf(file)) ?? "other";
}

/**
 * What is being dragged, before it is let go: the browser tells the type of a file, not its name.
 * Without a type it may well be media (an mkv, an opus): letting go tells.
 */
function kindOfDrag(event: DragEvent): Kind {
  const items = Array.from(event.dataTransfer?.items ?? []);
  const file = items.find((item) => item.kind === "file");
  return (file && kindOfType(file.type)) ?? "media";
}

/** What takes a dropped file right now: the library's composer, while it is on screen. */
let receiver: Receive | null = null;
/**
 * A file dropped elsewhere that the person chose to upload, on its way to the library with them,
 * and until when the library may take it: the moment of going there, not some later visit.
 */
let handed: { file: File; until: number } | null = null;
/** How long a file handed over waits for the library to open. */
const HAND_OVER_MS = 10_000;
/** What is being dragged over the page, if anything. */
let dragging: Kind | null = null;
/** How many install guides are on screen (an install package dropped there is told where it goes). */
let guides = 0;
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

/** Whether a file to upload is being dragged over the page. */
export const useFileDragging = () => useSyncExternalStore(subscribe, () => dragging === "media");
const useDragged = () => useSyncExternalStore(subscribe, () => dragging);
/** Whether a file dropped now would be uploaded at once (the library is on screen). */
const useReceiving = () => useSyncExternalStore(subscribe, () => receiver !== null);
const useGuiding = () => useSyncExternalStore(subscribe, () => guides > 0);

/** For the extension's install guide: while it is on screen, an install package dropped is told where it goes. */
export function useInstallGuideDrops(): void {
  useEffect(() => {
    guides += 1;
    emit();
    return () => {
      guides -= 1;
      emit();
    };
  }, []);
}

const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;

/**
 * Listens on the window for files dragged in. `elsewhere(file)`: a sound or video file was dropped
 * where nothing takes it (any page but the library). `refused(file, why)`: any other file was
 * dropped, and is not taken. Returns what removes the listeners.
 */
export function installFileDrops({
  elsewhere,
  refused,
}: {
  elsewhere: (file: File) => void;
  refused: (file: File, why: Refusal) => void;
}): () => void {
  // Entering and leaving fire for every element the pointer crosses: counted, the page knows when
  // the file has left the window altogether.
  let depth = 0;
  const set = (next: Kind | null) => {
    if (next === dragging) return;
    dragging = next;
    emit();
  };
  const enter = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    depth += 1;
    set(kindOfDrag(event));
  };
  const leave = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) set(null);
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
    set(null);
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    const kind = kindOfFile(file);
    if (kind !== "media") refused(file, kind === "zip" && guides > 0 ? "install" : "not-media");
    else if (receiver) receiver(file);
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
    set(null);
  };
}

/** What the layer says letting go will do: its sign, its heading and the line under it. */
function sayingOf(kind: Kind, receiving: boolean, guiding: boolean): [IconName, string, string] {
  if (kind === "media")
    return receiving
      ? ["upload", "松开就上传", "视频或音频文件，传完自动开始转录"]
      : ["upload", "要到视频库上传", "松开后点「去上传」，文件会带过去"];
  if (kind === "zip" && guiding)
    return ["extension", "安装包要拖到扩展管理页上", "在这个页面松开不会安装"];
  return ["block", "只能上传视频或音频", "这个文件松开也不会上传"];
}

/** Over the whole page while files are dragged across it: what letting go will do. */
export function FileDropZone() {
  const kind = useDragged();
  const here = useReceiving();
  const guiding = useGuiding();
  if (!kind) return null;
  const [sign, heading, line] = sayingOf(kind, here, guiding);
  return (
    <div className="drop-zone" aria-hidden="true">
      <div className="drop-zone-card">
        <Icon name={sign} />
        <b>{heading}</b>
        <span>{line}</span>
      </div>
    </div>
  );
}
