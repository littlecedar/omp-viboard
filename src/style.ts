import { getAgentDir, getProjectAgentDir } from "@oh-my-pi/pi-utils/dirs";

export type FrameFocus = "off" | "always" | "live";

export interface StyleSettings {
  brand: { from: string; capBoost: number };
  glow: { cells: number; enabled: boolean };
  /** Which frame edges carry the session accent; absent reads as `live`: the focused pane, plus Stream while it runs. */
  frame?: { focus: FrameFocus };
}

/** The default `frame.focus`: the focused pane's boundary, plus Stream's while its feed is active. */
export const DEFAULT_FRAME_FOCUS: FrameFocus = "live";

/** Built-in look: magenta brand gradient and six glow cells each side of a junction. */
export const DEFAULT_STYLE_SETTINGS: StyleSettings = {
  brand: { from: "#ff2fd6", capBoost: 0.35 },
  glow: { cells: 6, enabled: true },
  frame: { focus: DEFAULT_FRAME_FOCUS },
};

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const KEY_LINE = /^([\w.-]+):[ \t]*(.*)$/;

/** One `key: value` scalar: quoted string, boolean, number, else bare string; `undefined` for no value. */
function scalar(text: string): unknown {
  const value = text.trim();
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    const end = value.indexOf(quote, 1);
    return value.slice(1, end < 0 ? undefined : end);
  }
  const comment = value.search(/\s#/);
  const bare = (comment < 0 ? value : value.slice(0, comment)).trim();
  if (bare === "") return undefined;
  if (bare === "true") return true;
  if (bare === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(bare)) return Number(bare);
  return bare;
}

/** Tiny two-level YAML subset: `#` comments, one `section:` level, indented `key: value` scalars. */
export function parseStyleYaml(text: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let current: Record<string, unknown> = root;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const match = KEY_LINE.exec(trimmed);
    if (!match) continue;
    const key = match[1]!;
    const value = scalar(match[2]!);
    const indented = /^[ \t]/.test(line);
    if (value === undefined) {
      if (indented) continue;
      current = {};
      root[key] = current;
    } else if (indented) current[key] = value;
    else root[key] = value;
  }
  return root;
}

/** Validate a parsed YAML tree; bad types and unknown keys keep the defaults. */
export function styleFrom(raw: Record<string, unknown>): StyleSettings {
  const brand = (raw.brand ?? {}) as Record<string, unknown>;
  const glow = (raw.glow ?? {}) as Record<string, unknown>;
  const frame = (raw.frame ?? {}) as Record<string, unknown>;
  const capBoost = brand.capBoost;
  const cells = glow.cells;
  const focus = frame.focus;
  return {
    brand: {
      from: typeof brand.from === "string" && HEX_COLOR.test(brand.from.trim())
        ? brand.from.trim().toLowerCase()
        : DEFAULT_STYLE_SETTINGS.brand.from,
      capBoost:
        typeof capBoost === "number" && Number.isFinite(capBoost)
          ? Math.min(1, Math.max(0, capBoost))
          : DEFAULT_STYLE_SETTINGS.brand.capBoost,
    },
    glow: {
      cells:
        typeof cells === "number" && Number.isFinite(cells)
          ? Math.round(Math.min(12, Math.max(0, cells)))
          : DEFAULT_STYLE_SETTINGS.glow.cells,
      enabled: typeof glow.enabled === "boolean" ? glow.enabled : DEFAULT_STYLE_SETTINGS.glow.enabled,
    },
    frame: {
      focus:
        focus === "off" || focus === "always" || focus === "live"
          ? focus
          : DEFAULT_FRAME_FOCUS,
    },
  };
}

/** Project style file wins over user file; both live under `<config dir>/omp-viboard/style.yaml`. */
export function styleFilePaths(cwd: string): { project: string; user: string } {
  return {
    project: `${getProjectAgentDir(cwd)}/omp-viboard/style.yaml`,
    user: `${getAgentDir()}/omp-viboard/style.yaml`,
  };
}