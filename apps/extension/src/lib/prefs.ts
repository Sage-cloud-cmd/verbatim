// Display preferences for the in-page launcher and panel. They live in `storage.local` beside the
// settings, under their own keys; content scripts cannot read storage, so the background reads and
// writes them. Whatever is stored is checked on the way in and out: a bad value means the default.

/** Where the panel sits: its distance in pixels from the viewport's right and top edges. */
export type PanelPosition = { right: number; top: number };

export type Prefs = {
  /** The small button on video pages that opens the panel. */
  launcher: boolean;
  /** Where the panel was last dragged to; null for the default spot. */
  panelPosition: PanelPosition | null;
};

export const DEFAULT_PREFS: Prefs = { launcher: true, panelPosition: null };

export const PREF_KEYS = ["launcher", "panelPosition"] as const;

const MAX_OFFSET = 20_000;

function offset(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_OFFSET
    ? Math.round(value)
    : null;
}

/** A position worth keeping, `null` for "the default spot", or undefined for anything else. */
function position(value: unknown): PanelPosition | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const right = offset((value as { right?: unknown }).right);
  const top = offset((value as { top?: unknown }).top);
  return right === null || top === null ? undefined : { right, top };
}

/** The fields of `value` that are valid preferences; everything else is dropped. */
export function prefsPatch(value: unknown): Partial<Prefs> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const patch: Partial<Prefs> = {};
  if (typeof raw.launcher === "boolean") patch.launcher = raw.launcher;
  const place = position(raw.panelPosition);
  if (place !== undefined) patch.panelPosition = place;
  return patch;
}

/** Preferences from what storage holds, with the default for anything missing or malformed. */
export function prefsFrom(stored: unknown): Prefs {
  return { ...DEFAULT_PREFS, ...prefsPatch(stored) };
}
