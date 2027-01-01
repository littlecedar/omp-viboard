/**
 * Pure model-visible rewrites for host `tool_result` events: append a successful edit's
 * unified diff to its result, name the file on an image read, collapse progress redraws in
 * bash results, and report line counts on write results.
 */

import { Buffer } from "node:buffer";

/** Longest unified diff appended to an edit result, in characters. */
export const DIFF_APPEND_MAX_CHARS = 3000;

/** Appended after the diff is cut at {@link DIFF_APPEND_MAX_CHARS}. */
export const DIFF_CUT_MARKER = "[… diff cut; read the file to see the rest]";

/** Bash text longer than this is left untouched (bounded CPU). */
export const PROGRESS_COLLAPSE_MAX_CHARS = 200_000;

/** Shortest adjacent progress-frame run that collapses. */
export const MIN_PROGRESS_RUN = 3;

/** Bar glyphs: block/fill characters plus ASCII bar characters. */
export const PROGRESS_BAR_CHARS = "█▉▊▋▌▍▎▏▓▒░■□●○◐◓◑◒#=*+-_";

/** Leading ASCII spinner glyphs; a run must use at least three of them. */
export const PROGRESS_ASCII_SPINNER_CHARS = "|/-\\";

/** The host's write success line: `Successfully wrote <bytes> bytes to <path>`. */
export const WRITE_RESULT_RE = /^Successfully wrote (\d+) bytes to (.+)$/;

/** An already annotated write path: ` (<N> line[s])`. */
export const WRITE_LINE_SUFFIX_RE = / \(\d+ lines?\)$/;

/** Text-block prefixes a read emits when it inlines an image (SVG is the `:img` raster prefix). */
const IMAGE_READ_PREFIXES = ["Read image file [", "Read SVG file ["] as const;

const SPINNER_PLACEHOLDER = "\u0001";
const BAR_PLACEHOLDER = "\u0002";
const NUMBER_PLACEHOLDER = "\u0003";

function charClassOf(chars: string): string {
  return chars.replace(/[\\\]\[\^\-]/g, char => `\\${char}`);
}

const BAR_RUN_RE = new RegExp(`[${charClassOf(PROGRESS_BAR_CHARS)}]+`, "g");
const LEADING_SPINNER_RE = new RegExp(
  `^(?:[\\u2800-\\u28FF]|[${charClassOf(PROGRESS_ASCII_SPINNER_CHARS)}](?=\\s))`,
);
const BRAILLE_SPINNER_RE = /^[\u2800-\u28FF]/;
const PERCENT_RE = /\d+(?:\.\d+)?\s*%/;
const FRACTION_RE = /(\d+)\s*\/\s*(\d+)/;
const RATE_RE = /\d+(?:\.\d+)?\s*(?:it\/s|s\/it|tok\/s|batch\/s|(?:KiB|MiB|GiB|KB|MB|GB|B)\/s)\b/;
const DIGITS_RE = /\d+(?:[.,:]\d+)*/g;
const LITERAL_STRIP_RE = /[\u0001\u0002\u0003\s]/g;

/** Minimal shape shared by tool-result content blocks this module inspects. */
export interface ToolResultContentBlock {
  type: string;
  text?: string;
}

/** The event fields the rewrites read, compatible with the host's `ToolResultEvent`. */
export interface ToolResultRewriteEvent<C extends ToolResultContentBlock = ToolResultContentBlock> {
  toolName: string;
  input: Record<string, unknown>;
  content: readonly C[];
  details: unknown;
  isError: boolean;
}

/** A new text block replacing or joining a tool result's blocks. */
export interface ToolResultTextBlock {
  type: "text";
  text: string;
}

/** A rewritten content array: original blocks untouched plus any replaced or appended text block. */
export type RewrittenToolResultContent<C extends ToolResultContentBlock> = Array<C | ToolResultTextBlock>;

interface ProgressFraction {
  numerator: number;
  denominator: number;
}

interface ProgressFrame {
  skeleton: string;
  percent?: number;
  fraction?: ProgressFraction;
  asciiSpinner?: string;
  strong: boolean;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function countLines(content: string): number {
  if (content.length === 0) return 0;
  const lines = content.split("\n").length;
  return content.endsWith("\n") ? lines - 1 : lines;
}

function collapseCarriageReturns(line: string): string {
  if (!line.includes("\r")) return line;
  const segments = line.split("\r");
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]!;
    if (segment.length > 0) return segment;
  }
  return "";
}

/**
 * Reports whether the line shows a progress bar: a run of at least three bar
 * glyphs that a percent, fraction or rate already marks as a line marker, or a
 * bar run bracketed by the same delimiter (`[...]` or `|...|`). Ignorable
 * characters (space, tab and bar glyphs) form regions between significant
 * characters, and every run inside one region shares that region's opening and
 * closing delimiter, so a single left-to-right pass tracks the delimiter that
 * opened each region instead of rescanning the line once per run.
 */
function hasProgressBar(line: string, hasLineMarker: boolean): boolean {
  let runLength = 0;
  let regionHasRun = false;
  let previousDelimiter: string | undefined;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (PROGRESS_BAR_CHARS.includes(char)) {
      runLength += 1;
      continue;
    }
    const runEnded = runLength >= 3;
    runLength = 0;
    if (char === " " || char === "\t") {
      if (runEnded) {
        regionHasRun = true;
        if (hasLineMarker) return true;
      }
      continue;
    }
    // A significant character closes the region that just ended.
    if (runEnded) {
      regionHasRun = true;
      if (hasLineMarker) return true;
    }
    if (regionHasRun) {
      if (
        (previousDelimiter === "[" && char === "]") ||
        (previousDelimiter === "|" && char === "|")
      ) {
        return true;
      }
      regionHasRun = false;
    }
    previousDelimiter = char;
  }
  // A run still open at the end of the line has no closing delimiter.
  return runLength >= 3 && hasLineMarker;
}

function progressSkeleton(line: string): string | undefined {
  let skeleton = line.trim();
  skeleton = skeleton.replace(LEADING_SPINNER_RE, SPINNER_PLACEHOLDER);
  skeleton = skeleton.replace(BAR_RUN_RE, BAR_PLACEHOLDER);
  skeleton = skeleton.replace(/\s+/g, " ");
  skeleton = skeleton.replace(DIGITS_RE, NUMBER_PLACEHOLDER);
  if (skeleton.replace(LITERAL_STRIP_RE, "").length < 3) return undefined;
  return skeleton;
}

function progressFrame(line: string): ProgressFrame | undefined {
  const trimmed = line.trim();
  if (trimmed.length === 0) return undefined;
  const brailleSpinner = BRAILLE_SPINNER_RE.test(trimmed);
  const asciiSpinner =
    PROGRESS_ASCII_SPINNER_CHARS.includes(trimmed[0]!) && /\s/.test(trimmed[1] ?? "")
      ? trimmed[0]
      : undefined;
  const percentMatch = trimmed.match(PERCENT_RE);
  const fractionMatch = trimmed.match(FRACTION_RE);
  const percent = percentMatch === null ? undefined : Number.parseFloat(percentMatch[0]);
  const fraction: ProgressFraction | undefined =
    fractionMatch === null
      ? undefined
      : { numerator: Number(fractionMatch[1]), denominator: Number(fractionMatch[2]) };
  const rate = RATE_RE.test(trimmed);
  const bar = hasProgressBar(trimmed, percent !== undefined || fraction !== undefined || rate);
  const strong = brailleSpinner || bar || rate || (percent !== undefined && fraction !== undefined);
  if (!strong && asciiSpinner === undefined) return undefined;
  const skeleton = progressSkeleton(trimmed);
  if (skeleton === undefined) return undefined;
  return {
    skeleton,
    ...(percent === undefined ? {} : { percent }),
    ...(fraction === undefined ? {} : { fraction }),
    ...(asciiSpinner === undefined ? {} : { asciiSpinner }),
    strong,
  };
}

function monotonicRun(frames: readonly ProgressFrame[]): boolean {
  if (frames.every(frame => frame.percent !== undefined)) {
    for (let index = 1; index < frames.length; index += 1) {
      if (frames[index]!.percent! < frames[index - 1]!.percent!) return false;
    }
  }
  const fractions = frames.map(frame => frame.fraction);
  if (fractions.every((fraction): fraction is ProgressFraction => fraction !== undefined)) {
    const denominators = new Set(fractions.map(fraction => fraction.denominator));
    if (denominators.size === 1) {
      for (let index = 1; index < fractions.length; index += 1) {
        if (fractions[index]!.numerator < fractions[index - 1]!.numerator) return false;
      }
    }
  }
  return true;
}

function spinnerRunValid(frames: readonly ProgressFrame[]): boolean {
  const needsAsciiGlyphs = frames.some(frame => !frame.strong && frame.asciiSpinner !== undefined);
  if (!needsAsciiGlyphs) return true;
  const glyphs = new Set(
    frames
      .map(frame => frame.asciiSpinner)
      .filter((glyph): glyph is string => glyph !== undefined),
  );
  return glyphs.size >= 3;
}

/**
 * Collapses adjacent progress redraw frames into a marker line plus the last frame.
 * Leaves ordinary output, notices and anything over {@link PROGRESS_COLLAPSE_MAX_CHARS} alone.
 */
export function collapseProgressLines(text: string): string {
  if (text.length > PROGRESS_COLLAPSE_MAX_CHARS) return text;
  let carriageChanged = false;
  const lines = text.split("\n").map(line => {
    const collapsed = collapseCarriageReturns(line);
    if (collapsed !== line) carriageChanged = true;
    return collapsed;
  });
  const output: string[] = [];
  let collapsedRun = false;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const frame = progressFrame(line);
    if (frame === undefined) {
      output.push(line);
      index += 1;
      continue;
    }
    const frames: ProgressFrame[] = [frame];
    let end = index + 1;
    while (end < lines.length) {
      const next = progressFrame(lines[end]!);
      if (next === undefined || next.skeleton !== frame.skeleton) break;
      frames.push(next);
      end += 1;
    }
    const run = lines.slice(index, end);
    const qualifies =
      run.length >= MIN_PROGRESS_RUN &&
      new Set(run).size >= 2 &&
      monotonicRun(frames) &&
      spinnerRunValid(frames);
    if (qualifies) {
      output.push(`[… ${run.length - 1} earlier progress lines collapsed]`, run[run.length - 1]!);
      collapsedRun = true;
    } else {
      output.push(...run);
    }
    index = end;
  }
  if (!carriageChanged && !collapsedRun) return text;
  return output.join("\n");
}

function mapTextBlocks<C extends ToolResultContentBlock>(
  event: ToolResultRewriteEvent<C>,
  transform: (text: string) => string,
): RewrittenToolResultContent<C> | undefined {
  let content: RewrittenToolResultContent<C> | undefined;
  for (const [index, block] of event.content.entries()) {
    if (block.type !== "text" || typeof block.text !== "string") continue;
    const text = transform(block.text);
    if (text === block.text) continue;
    content ??= [...event.content];
    content[index] = { type: "text", text };
  }
  return content;
}

/** Collapses progress redraw runs in bash text blocks. Undefined when untouched. */
export function collapseBashProgress<C extends ToolResultContentBlock>(
  event: ToolResultRewriteEvent<C>,
): RewrittenToolResultContent<C> | undefined {
  if (event.toolName !== "bash") return undefined;
  return mapTextBlocks(event, collapseProgressLines);
}

/** Appends the written line count to a successful write message when the bytes match. Undefined when untouched. */
export function addWriteLineCount<C extends ToolResultContentBlock>(
  event: ToolResultRewriteEvent<C>,
): RewrittenToolResultContent<C> | undefined {
  if (event.toolName !== "write" || event.isError) return undefined;
  const content = event.input.content;
  if (typeof content !== "string") return undefined;
  const bytes = Buffer.byteLength(content, "utf8");
  const lines = countLines(content);
  const suffix = `(${lines} ${lines === 1 ? "line" : "lines"})`;
  let mismatch = false;
  const rewritten = mapTextBlocks(event, text => {
    const textLines = text.split("\n");
    let changed = false;
    const next = textLines.map(line => {
      const match = WRITE_RESULT_RE.exec(line);
      if (match === null) return line;
      const path = match[2]!;
      if (WRITE_LINE_SUFFIX_RE.test(path)) return line;
      if (Number(match[1]) !== bytes) {
        mismatch = true;
        return line;
      }
      changed = true;
      return `Successfully wrote ${match[1]} bytes to ${path} ${suffix}`;
    });
    return changed ? next.join("\n") : text;
  });
  return mismatch ? undefined : rewritten;
}

/** Appends `details.diff` to a successful edit result, capped with a cut marker. Undefined when untouched. */
export function appendEditDiff<C extends ToolResultContentBlock>(
  event: ToolResultRewriteEvent<C>,
): RewrittenToolResultContent<C> | undefined {
  if (event.toolName !== "edit" || event.isError) return undefined;
  const diff = recordOf(event.details)?.diff;
  if (typeof diff !== "string" || diff.length === 0) return undefined;
  const text =
    diff.length > DIFF_APPEND_MAX_CHARS
      ? `${diff.slice(0, DIFF_APPEND_MAX_CHARS)}\n${DIFF_CUT_MARKER}`
      : diff;
  return [...event.content, { type: "text", text }];
}

/** Names the file on a read result that inlined an image. Undefined when untouched. */
export function rewriteImageRead<C extends ToolResultContentBlock>(
  event: ToolResultRewriteEvent<C>,
): RewrittenToolResultContent<C> | undefined {
  if (event.toolName !== "read") return undefined;
  const path = event.input.path;
  if (typeof path !== "string" || path.length === 0) return undefined;
  return mapTextBlocks(event, text => {
    const prefix = IMAGE_READ_PREFIXES.find(candidate => text.startsWith(candidate));
    return prefix === undefined ? text : `Image ${path} [${text.slice(prefix.length)}`;
  });
}

/** Runs the applicable tool-result rewrite; undefined when nothing changes. */
export function rewriteToolResult<C extends ToolResultContentBlock>(
  event: ToolResultRewriteEvent<C>,
): RewrittenToolResultContent<C> | undefined {
  if (event.toolName === "edit") return appendEditDiff(event);
  if (event.toolName === "read") return rewriteImageRead(event);
  if (event.toolName === "bash") return collapseBashProgress(event);
  if (event.toolName === "write") return addWriteLineCount(event);
  return undefined;
}
