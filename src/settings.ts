import { getPluginSettings } from "@oh-my-pi/pi-coding-agent/extensibility/plugins/loader";

export const PLUGIN_NAME = "omp-viboard";

export interface ViboardKnobs {
  draftSaveDelayMs: number;
  promptNudgeGap: number;
  mouse: boolean;
}

export const DEFAULT_KNOBS: ViboardKnobs = { draftSaveDelayMs: 800, promptNudgeGap: 0, mouse: true };

/** Raw merged plugin settings (global + project overrides). */
export function loadRawSettings(cwd: string): Promise<Record<string, unknown>> {
  return getPluginSettings(PLUGIN_NAME, cwd);
}

function numeric(value: unknown): number | undefined {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function readKnobs(raw: Record<string, unknown>): ViboardKnobs {
  const knobs = { ...DEFAULT_KNOBS };
  const delay = numeric(raw.draftSaveDelayMs);
  if (delay !== undefined) knobs.draftSaveDelayMs = Math.max(0, Math.min(10_000, Math.floor(delay)));
  const gap = numeric(raw.promptNudgeGap);
  if (gap !== undefined) knobs.promptNudgeGap = Math.max(0, Math.min(50, Math.floor(gap)));
  if (typeof raw.mouse === "boolean") knobs.mouse = raw.mouse;
  else if (raw.mouse === "true" || raw.mouse === "false") knobs.mouse = raw.mouse === "true";
  return knobs;
}
