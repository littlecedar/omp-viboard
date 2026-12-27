import { MAX_MESSAGE, proseOnly } from "./state";

/** Fraction of the message cap that counts as length pressure for the telegraphic check. */
export const PRESSURE_RATIO = 0.85;

const BUDGET_NUMBER = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?k)`;
const BUDGET_KEYWORD = String.raw`(?:characters|chars|cap|limit|budget)`;

/** Budget talk that satisfies the length gate without the message being near the cap. */
export const BUDGET_MENTION_RE = new RegExp(
  [
    String.raw`character budget`,
    String.raw`char budget`,
    String.raw`length cap`,
    String.raw`character limit`,
    String.raw`character count`,
    String.raw`${BUDGET_NUMBER}.{0,24}${BUDGET_KEYWORD}`,
    String.raw`${BUDGET_KEYWORD}.{0,24}${BUDGET_NUMBER}`,
  ].join("|"),
  "i",
);

const POINTER_EXTENSION =
  "(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|java|c|h|cpp|hpp|css|html|md|json|jsonl|sh|bash|zsh|yaml|yml|toml|sql|lock)";

/** Path-like tokens with a code extension, plus short lowercase `name:123` pointers. */
export const POINTER_RE = new RegExp(
  [
    String.raw`[A-Za-z0-9_./~-]+\.${POINTER_EXTENSION}(?::\d+(?:-\d+)?)?\b`,
    String.raw`\b[a-z][a-z0-9_]{0,24}:\d+\b`,
  ].join("|"),
);

const POINTER_GLOBAL_RE = new RegExp(POINTER_RE.source, "g");

/** Characters kept when quoting a telegraphic message in a note or receipt. */
export const TELEGRAPHIC_EXCERPT_MAX = 5_000;
/** One nudge per thread per this window. */
export const COOLDOWN_MS = 15 * 60_000;
/** One nudge per session at most. */
export const SESSION_CAP = 3;
/** One nudge per turn at most. */
export const TURN_CAP = 1;
export const VIBOARD_TELEGRAPHIC_NOTE_MARKER = "Vibe telegraphic note:";

const FRAGMENT_LABEL_RE = /^[^:\n]{1,32}:/;
const WORD_RE = /\s+/;
const ALPHA_TOKEN_RE = /[a-z]+/g;

/** Sixty common function words; telegraphic notes are thin in these. */
const FUNCTION_WORDS = new Set(
  (
    "the a an and or but if of to in on for with as at by from is are was were be do have this that it he she they we you i my your his her their our me him them us who what which when where why how not no so than then there here all any some"
  ).split(" "),
);

export interface TelegraphicSignals {
  fragments: boolean;
  packedChains: boolean;
  lowFunctionWords: boolean;
  packedLines: boolean;
}

export interface TelegraphicDetection {
  gated: boolean;
  suspected: boolean;
  proseChars: number;
  pointerCount: number;
  pointerDensity: number;
  signals: TelegraphicSignals;
  shapeScore: number;
  hash: string;
}

/**
 * FNV-1a 32-bit over the normalized body: trimmed, newlines unified, whitespace runs collapsed.
 * Deterministic across hosts; used to dedupe repeat nudges for identical text.
 */
export function bodyHash(text: string): string {
  const body = text.trim().replace(/\r\n/g, "\n").replace(/\s+/g, " ");
  const bytes = new TextEncoder().encode(body);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash = Math.imul(hash ^ byte, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function isFragment(line: string): boolean {
  if (line.length < 8) return false;
  if (FRAGMENT_LABEL_RE.test(line)) return true;
  const words = line.split(WORD_RE).filter(part => part !== "").length;
  return words <= 12 && !/[.!:]$/.test(line);
}

function lowFunctionWordShare(stripped: string): boolean {
  const tokens = stripped.toLowerCase().match(ALPHA_TOKEN_RE) ?? [];
  if (tokens.length < 200) return false;
  const functionWords = tokens.filter(token => FUNCTION_WORDS.has(token)).length;
  return functionWords / tokens.length < 0.24;
}

/**
 * Length-gated telegraphic detection. A budget mention only opens the gate; it never casts a
 * shape vote. Suspicion needs the pointer bar and at least two shape signals.
 */
export function detectTelegraphic(text: string, options?: { cap?: number }): TelegraphicDetection {
  const stripped = proseOnly(text);
  const proseChars = stripped.replace(/\s/g, "").length;

  const cap = options?.cap ?? MAX_MESSAGE;
  const nearCap = text.length >= cap * PRESSURE_RATIO;
  const gated = nearCap || (BUDGET_MENTION_RE.test(text) && proseChars >= 1200);

  // Drop fenced blocks for pointer scanning; strip backticks so inline-code paths count.
  const pointerText = text
    .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g)
    .filter((_, index) => index % 2 === 0)
    .join("\n")
    .replace(/`/g, "");
  const pointerCount = (pointerText.match(POINTER_GLOBAL_RE) ?? []).length;
  const pointerDensity = proseChars === 0 ? 0 : pointerCount / (proseChars / 1000);
  const pointerBar = pointerCount >= 6 && pointerDensity >= 2.5;

  const lines = stripped
    .split("\n")
    .map(line => line.trim())
    .filter(line => line !== "" && !line.startsWith("#"));
  const proseLines = lines.length;
  const fragmentLines = lines.filter(isFragment).length;
  const chainLines = lines.filter(line => {
    const arrows = line.match(/->|→|=>/g) ?? [];
    const semicolons = line.match(/;/g) ?? [];
    return arrows.length >= 2 || semicolons.length >= 2;
  }).length;
  const longLines = lines.filter(line => line.length >= 400).length;
  const fragmentShare = proseLines === 0 ? 0 : fragmentLines / proseLines;
  const chainShare = proseLines === 0 ? 0 : chainLines / proseLines;

  const signals: TelegraphicSignals = {
    fragments: fragmentLines >= 5 && fragmentShare >= 0.35,
    packedChains: chainLines >= 2 && chainShare >= 0.1,
    lowFunctionWords: lowFunctionWordShare(stripped),
    packedLines: longLines >= 2 || lines.some(line => line.length >= 700),
  };
  const shapeScore = Object.values(signals).filter(Boolean).length;

  return {
    gated,
    suspected: gated && pointerBar && shapeScore >= 2,
    proseChars,
    pointerCount,
    pointerDensity,
    signals,
    shapeScore,
    hash: bodyHash(text),
  };
}

/** Per-session dedupe, per-thread cooldown, and per-turn once-only state for the nudge. */
export class TelegraphicGuard {
  private readonly hashes = new Set<string>();
  private readonly threadAt = new Map<string, number>();
  private sessionCount = 0;
  private nudgedThisTurn = false;

  beginTurn(): void {
    this.nudgedThisTurn = false;
  }

  allows(threadId: string, hash: string, now: number): boolean {
    if (this.hashes.has(hash) || this.sessionCount >= SESSION_CAP || this.nudgedThisTurn) return false;
    const last = this.threadAt.get(threadId);
    return last === undefined || now - last >= COOLDOWN_MS;
  }

  commit(threadId: string, hash: string, now: number): void {
    this.hashes.add(hash);
    this.threadAt.set(threadId, now);
    this.sessionCount += 1;
    this.nudgedThisTurn = true;
  }

  forgetThread(threadId: string): void {
    this.threadAt.delete(threadId);
  }

  reset(): void {
    this.hashes.clear();
    this.threadAt.clear();
    this.sessionCount = 0;
    this.nudgedThisTurn = false;
  }
}

/** First chunk of a telegraphic message, for quoting without hauling the whole body into a note. */
export function telegraphicExcerpt(text: string): string {
  return text.slice(0, TELEGRAPHIC_EXCERPT_MAX);
}

/** One-shot note sent when a posted message reads as compressed notes near the length cap. */
export function telegraphicNote(threadId: string): string {
  const id = threadId.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,
    "",
  );
  return `<system-reminder>\n${VIBOARD_TELEGRAPHIC_NOTE_MARKER} your last message on thread ${id} was posted unchanged, but it reads as compressed notes near the length cap and the operator may not be able to follow it. If they need to understand or discuss it, open a topic thread with viboard_open and explain the same points in plain prose for a non-expert. If the text is fine as it stands (for example an error triage or code review list), ignore this note.\n</system-reminder>`;
}
