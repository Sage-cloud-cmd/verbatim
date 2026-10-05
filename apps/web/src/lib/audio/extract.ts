// The sound of an MP4/MOV video as an .m4a, cut in the browser before uploading: the AAC packets are
// copied as they are (no re-encoding) and the picture is left behind. The file is read in small
// slices, so a 2 GB screen recording never sits in memory; only the sound (about 1 MB a minute) does.
// Loaded on demand because it pulls in mediabunny; `prepare.ts` decides when.

import {
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  Input,
  MP4,
  Mp4OutputFormat,
  Output,
  QTFF,
  StreamSource,
} from "mediabunny";

export type Sound =
  /** The sound alone, ready to upload in place of the video. */
  | { kind: "audio"; file: File }
  /** A video without a sound track: there is nothing to transcribe. */
  | { kind: "silent" }
  /** Not cut here (another container or codec, or not asked to): upload the file itself. */
  | { kind: "keep"; reason: string };

export type SoundOptions = {
  /** False only looks for a sound track. */
  extract: boolean;
  signal: AbortSignal;
  /** 0–100, called when the whole percent changes. */
  onProgress?: (percent: number) => void;
  /** A JPEG to embed as the cover; the server shows it as it would a frame of the video. */
  cover?: (durationSeconds: number) => Promise<Uint8Array | null>;
};

/** `课程录屏.MOV` → `课程录屏.m4a`. */
export function audioFileName(name: string): string {
  const base = name.replace(/\.[^.]*$/, "").trim();
  return `${base || "audio"}.m4a`;
}

function aborted(): DOMException {
  return new DOMException("已取消", "AbortError");
}

export async function readSound(file: File, options: SoundOptions): Promise<Sound> {
  const { signal } = options;
  const input = new Input({
    source: new StreamSource({
      getSize: () => file.size,
      read: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
      // Small reads around what is asked for: audio chunks sit between long runs of video.
      prefetchProfile: "fileSystem",
    }),
    formats: [MP4, QTFF],
  });
  try {
    if (!(await input.canRead())) return { kind: "keep", reason: "not MP4/MOV" };
    const track = await input.getPrimaryAudioTrack();
    if (!track) {
      const video = await input.getPrimaryVideoTrack();
      return video ? { kind: "silent" } : { kind: "keep", reason: "no tracks" };
    }
    const packets = new EncodedPacketSink(track);
    // A sound track with nothing in it is as silent as none at all.
    if (!(await packets.getFirstPacket({ metadataOnly: true }))) return { kind: "silent" };
    if (!options.extract) return { kind: "keep", reason: "not asked to extract" };

    const codec = await track.getCodec();
    const config = await track.getDecoderConfig();
    if (codec !== "aac" || !config) return { kind: "keep", reason: `audio codec ${codec}` };
    const start = await track.getFirstTimestamp();
    const duration = Math.max(0.001, (await track.computeDuration()) - start);
    if (signal.aborted) throw aborted();

    const cover = await options.cover?.(duration).catch(() => null);
    if (signal.aborted) throw aborted();

    const target = new BufferTarget();
    // Moov after the samples: written as they come, so the sound is held once, not twice.
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
    const sound = new EncodedAudioPacketSource("aac");
    output.addAudioTrack(sound);
    if (cover) {
      output.setMetadataTags({
        images: [{ data: cover, mimeType: "image/jpeg", kind: "coverFront" }],
      });
    }
    await output.start();
    try {
      let first = true;
      let reported = -1;
      for await (const packet of packets.packets()) {
        if (signal.aborted) throw aborted();
        await sound.add(packet, first ? { decoderConfig: config } : undefined);
        first = false;
        const percent = Math.min(99, Math.floor(((packet.timestamp - start) / duration) * 100));
        if (percent > reported) {
          reported = percent;
          options.onProgress?.(percent);
        }
      }
      if (first) return { kind: "silent" };
      await output.finalize();
    } catch (error) {
      await output.cancel().catch(() => {});
      throw error;
    }
    const buffer = target.buffer;
    if (!buffer) return { kind: "keep", reason: "nothing written" };
    options.onProgress?.(100);
    return {
      kind: "audio",
      file: new File([buffer], audioFileName(file.name), {
        type: "audio/mp4",
        lastModified: file.lastModified,
      }),
    };
  } finally {
    input.dispose();
  }
}
