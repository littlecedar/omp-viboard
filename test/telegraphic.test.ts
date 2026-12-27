import { describe, expect, test } from "bun:test";
import {
  BUDGET_MENTION_RE,
  COOLDOWN_MS,
  PRESSURE_RATIO,
  SESSION_CAP,
  TELEGRAPHIC_EXCERPT_MAX,
  TelegraphicGuard,
  VIBOARD_TELEGRAPHIC_NOTE_MARKER,
  bodyHash,
  detectTelegraphic,
  telegraphicExcerpt,
  telegraphicNote,
} from "../src/telegraphic";

const lines = (count: number, make: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => make(index)).join("\n");

describe("detectTelegraphic fixtures", () => {
  test("pinned positives are suspected", () => {
    const planOpening = lines(430, i => "Step " + i + ": src/part" + i + ".ts:" + (i + 1) + " -> src/next" + i + ".ts:" + (i + 2) + " -> lands");
    expect(detectTelegraphic(planOpening).suspected).toBe(true);

    const budgetPost = lines(431, i =>
      i === 0
        ? "Budget: keep this under the 16,000-character budget."
        : "Point " + i + ": src/a" + i + ".ts:" + i + " -> src/b" + i + ".ts:" + i + " -> trim",
    );
    expect(detectTelegraphic(budgetPost).suspected).toBe(true);

    const inlinePointers = lines(430, i => "Item " + i + ": `src/x" + i + ".ts:" + i + "` -> `src/y" + i + ".ts:" + i + "` -> done");
    expect(detectTelegraphic(inlinePointers).suspected).toBe(true);
  });

  test("pinned negatives are not suspected", () => {
    const triage = "The loader failed in src/loader.ts at line 42 because the config value was missing. I checked src/config.ts and src/main.ts and they look fine.";
    expect(detectTelegraphic(triage).suspected).toBe(false);

    const review = "- Refactored the parser in src/parse.ts to skip blank lines.\n- Fixed the error path in src/errors.ts so the tool exits cleanly.";
    expect(detectTelegraphic(review).suspected).toBe(false);

    const enumText = "1. Run the build with bun run build.\n2. Check the output folder.\n3. Commit the change.";
    expect(detectTelegraphic(enumText).suspected).toBe(false);

    const toolOutput = "bun test: 23 files, 1603 passed, 0 failed in 3.87s.";
    expect(detectTelegraphic(toolOutput).suspected).toBe(false);

    const clearPlan = "This plan adds a small validation helper to the extension so that form submissions are checked before they are saved. It touches one module and adds a few unit tests, and nothing else changes for the operator.";
    expect(detectTelegraphic(clearPlan).suspected).toBe(false);

    const fencedOnly = "Here is the patch overview for the change we discussed in the last meeting.\n```\nsrc/a.ts:1 -> src/b.ts:2 -> src/c.ts:3\nsrc/d.ts:4 -> src/e.ts:5 -> src/f.ts:6\n```\nThat is the whole summary of the work that needs to be done next.";
    const fenced = detectTelegraphic(fencedOnly);
    expect(fenced.pointerCount).toBe(0);
    expect(fenced.suspected).toBe(false);

    const budgetAside = "Keep replies under the 16,000-character budget so the proposal fits.";
    expect(BUDGET_MENTION_RE.test(budgetAside)).toBe(true);
    expect(detectTelegraphic(budgetAside).gated).toBe(false);
    expect(detectTelegraphic(budgetAside).suspected).toBe(false);
  });
});

describe("detectTelegraphic units", () => {
  test("gate boundaries at the default cap and the plan cap", () => {
    expect(PRESSURE_RATIO).toBe(0.85);
    expect(detectTelegraphic("a".repeat(16_999)).gated).toBe(false);
    expect(detectTelegraphic("a".repeat(17_000)).gated).toBe(true);
    expect(detectTelegraphic("a".repeat(13_599), { cap: 16_000 }).gated).toBe(false);
    expect(detectTelegraphic("a".repeat(13_600), { cap: 16_000 }).gated).toBe(true);
  });

  test("a budget mention needs at least 1,200 stripped prose characters", () => {
    const short = "Keep this under the 16,000-character budget.";
    expect(BUDGET_MENTION_RE.test(short)).toBe(true);
    expect(detectTelegraphic(short).gated).toBe(false);
    const long = "Keep this under the 16,000-character budget. " + "alpha ".repeat(300);
    expect(detectTelegraphic(long).gated).toBe(true);
  });

  test("fenced code contributes no pointers or shape signals", () => {
    const text = "Intro line here that is normal.\n```\nsrc/a.ts:1 -> src/b.ts:2 -> src/c.ts:3\n```\nEnd.";
    const detected = detectTelegraphic(text);
    expect(detected.pointerCount).toBe(0);
    expect(detected.signals.packedChains).toBe(false);
  });

  test("inline-code pointers still count", () => {
    const text = "See `src/a.ts:10`, `src/b.ts:20`, and `src/c.ts:30` for details.";
    expect(detectTelegraphic(text).pointerCount).toBe(3);
  });

  test("suspected needs the gate, the pointer bar and two shape signals", () => {
    const proseWithPointers = lines(400, i =>
      "The system reads src/file" + i + ".ts and then it writes the result for the operator when they ask about the change in the current session.",
    );
    const detected = detectTelegraphic(proseWithPointers);
    expect(detected.gated).toBe(true);
    expect(detected.pointerCount).toBeGreaterThanOrEqual(6);
    expect(detected.pointerDensity).toBeGreaterThanOrEqual(2.5);
    expect(detected.shapeScore).toBe(0);
    expect(detected.suspected).toBe(false);
  });

  test("shape signals trip at their thresholds", () => {
    const mixed = [
      "Alpha: one",
      "Beta: two",
      "Gamma: three",
      "Delta: four",
      "Epsilon: five",
      "This is a normal sentence that ends with a period.",
      "Another normal sentence that also ends with a period.",
      "A third normal sentence that ends with a period.",
      "A fourth normal sentence that ends with a period.",
      "A fifth normal sentence that ends with a period.",
    ].join("\n");
    expect(detectTelegraphic(mixed).signals.fragments).toBe(true);

    const chains = [
      "a -> b -> c",
      "d -> e -> f",
      "plain sentence here.",
      "another plain sentence.",
      "third plain sentence.",
      "fourth plain sentence.",
      "fifth plain sentence.",
      "sixth plain sentence.",
      "seventh plain sentence.",
      "eighth plain sentence.",
    ].join("\n");
    expect(detectTelegraphic(chains).signals.packedChains).toBe(true);

    expect(detectTelegraphic("x".repeat(700)).signals.packedLines).toBe(true);
  });

  test("hash is the body hash", () => {
    const text = "Step 0: a -> b -> c";
    expect(detectTelegraphic(text).hash).toBe(bodyHash(text));
  });
});

describe("TelegraphicGuard", () => {
  test("dedupe, cooldown, session cap, turn latch, forget and reset", () => {
    const guard = new TelegraphicGuard();
    expect(guard.allows("t1", "h1", 0)).toBe(true);
    guard.commit("t1", "h1", 1_000);
    expect(guard.allows("t1", "h1", 2_000)).toBe(false);
    expect(guard.allows("t2", "h2", 2_000)).toBe(false);
    guard.beginTurn();
    expect(guard.allows("t1", "h2", 2_000)).toBe(false);
    expect(guard.allows("t2", "h2", 2_000)).toBe(true);
    expect(guard.allows("t1", "h2", 1_000 + COOLDOWN_MS)).toBe(true);
    guard.forgetThread("t1");
    expect(guard.allows("t1", "h2", 2_000)).toBe(true);

    const session = new TelegraphicGuard();
    for (let i = 0; i < SESSION_CAP; i += 1) {
      session.beginTurn();
      expect(session.allows("t" + i, "h" + i, i * 10)).toBe(true);
      session.commit("t" + i, "h" + i, i * 10);
    }
    session.beginTurn();
    expect(session.allows("t9", "h9", 10_000)).toBe(false);
    session.reset();
    expect(session.allows("t9", "h9", 10_000)).toBe(true);
  });
});

describe("bodyHash and note helpers", () => {
  test("bodyHash is a deterministic 8-hex digest over normalized whitespace", () => {
    expect(bodyHash("hello   world")).toBe(bodyHash("hello world"));
    expect(bodyHash("hello world")).toMatch(/^[0-9a-f]{8}$/);
    expect(bodyHash("hello world")).not.toBe(bodyHash("hello worlds"));
  });

  test("excerpt caps at TELEGRAPHIC_EXCERPT_MAX", () => {
    expect(TELEGRAPHIC_EXCERPT_MAX).toBe(5_000);
    expect(telegraphicExcerpt("x".repeat(6_000)).length).toBe(5_000);
  });

  test("note carries the marker, wording and a sanitized thread id", () => {
    const note = telegraphicNote("t1");
    expect(note).toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
    expect(note).toContain("thread t1 was posted unchanged");
    expect(note).toContain("open a topic thread with viboard_open");
    expect(telegraphicNote("t1\x1b[31m")).toBe(note);
    expect(telegraphicNote("t1\x07")).toBe(note);
  });
});
