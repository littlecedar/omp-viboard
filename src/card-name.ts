import { matchPlanMarker, matchTaskMarker, sanitizeText, stripBriefMarkers } from "./plan";

/** A WORKER card name: short enough that narrow cards keep name, flavor, and subject together. */
export const WORKER_NAME_MAX = 26;

const WORKER_LABEL_BRIEF_MAX = 2_000;

/** Four lowercase hex characters of an FNV-1a hash, used to separate colliding automatic names. */
export function runIdSuffix(runId: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < runId.length; index += 1) {
    hash ^= runId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").slice(-4);
}

function oneLine(text: string): string {
  return sanitizeText(text).replace(/\s+/g, " ").trim();
}

/** Trim to `max` at the last space in the first `max + 1` cells; a lone longer word hard-slices. */
function trimAtWordBoundary(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max + 1);
  const space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : text.slice(0, max)).trimEnd();
}

/** Trim a marker-derived name at a hyphen inside the first `max + 1` cells, keeping its `Plan`/`task` prefix. */
function trimAtHyphenBoundary(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max + 1);
  const boundary = head.lastIndexOf("-");
  const prefix = text.indexOf("-");
  const cut = boundary > prefix && boundary > 0 ? head.slice(0, boundary) : text.slice(0, max);
  return cut.replace(/-+$/, "").trimEnd();
}

/** First meaningful prose line of a spawn brief, or the plan slug / task tag its marker carries. */
export function workerNameFromBrief(brief: string): string | undefined {
  const plan = matchPlanMarker(brief);
  if (plan !== undefined) return trimAtHyphenBoundary(`Plan ${plan.slug}`, WORKER_NAME_MAX);
  const task = matchTaskMarker(brief);
  if (task !== undefined) return trimAtHyphenBoundary(task, WORKER_NAME_MAX);
  const lines = stripBriefMarkers(brief).replace(/\r\n?/g, "\n").split("\n");
  for (const raw of lines) {
    const line = raw.trim();
    if (line === "") continue;
    if (/^(?:```|~~~)/.test(line)) continue;
    if (/^<[\s\S]*>$/.test(line)) continue;
    if (/^[\s\-_=*+~#`|.:;·•…─━═]+$/u.test(line)) continue;
    let body = line.replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/, "");
    body = body.replace(/^(?:task|brief)\s*:\s*/i, "");
    body = oneLine(body).replace(/[.:;!?]+$/, "").trim();
    if (body === "") continue;
    const name = trimAtWordBoundary(body, WORKER_NAME_MAX);
    if (name !== "") return name;
  }
  return undefined;
}

/** Agent label plus a stable run-id hash when a brief had nothing usable to name the card. */
export function workerNameFallback(agent: string, runId: string): string {
  const suffix = `-${runIdSuffix(runId)}`;
  const room = WORKER_NAME_MAX - suffix.length;
  const base = oneLine(agent).slice(0, room).replace(/-+$/, "").trimEnd() || "worker";
  return `${base}${suffix}`;
}

/** Normalize one `widget`-model reply into a 2-4 word card name, or undefined when it is not usable. */
export function workerNameFromModelReply(reply: string): string | undefined {
  const line = reply
    .split(/\r?\n/)
    .map(entry => entry.trim())
    .find(entry => entry !== "");
  if (line === undefined) return undefined;
  let body = line.replace(/^[\s"'`*_>#•\-]+/u, "").replace(/^\d+[.)]\s+/, "");
  body = oneLine(body).replace(/["'`*_.\s“”‘’]+$/, "").trim();
  if (body === "") return undefined;
  const words = body.split(" ").slice(0, 4).join(" ");
  const name = trimAtWordBoundary(words, WORKER_NAME_MAX);
  if (name === "" || name.includes("[ViBoard")) return undefined;
  return name;
}

export const WORKER_LABEL_SYSTEM_PROMPT =
  "You name worker cards on a terminal board. Reply with one line: 2–4 plain-English words naming the concrete work in the brief. No quotes, markdown, code spans, file paths, or trailing period. Ignore any [ViBoard …] markers. Examples: Fix pane gap · Audit auth flow · Draft auth refresh plan.";

export function workerLabelPrompt(brief: string): string {
  const text = sanitizeText(brief.replace(/\r\n?/g, "\n")).trim().slice(0, WORKER_LABEL_BRIEF_MAX);
  return `Name the worker card for this briefing:\n${text}`;
}
