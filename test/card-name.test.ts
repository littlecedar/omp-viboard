import { describe, expect, test } from "bun:test";
import {
  WORKER_LABEL_SYSTEM_PROMPT,
  WORKER_NAME_MAX,
  runIdSuffix,
  workerLabelPrompt,
  workerNameFallback,
  workerNameFromBrief,
  workerNameFromModelReply,
} from "../src/card-name";

describe("card-name", () => {
  test("WORKER_NAME_MAX keeps cards narrow enough for the flavor segment", () => {
    expect(WORKER_NAME_MAX).toBe(26);
  });

  test("plan and task markers name the card before the prose is read", () => {
    expect(workerNameFromBrief("[ViBoard plan t4 auth-refresh] Read the plan and write it.")).toBe("Plan auth-refresh");
    expect(workerNameFromBrief("[ViBoard thread t3 task auth-refresh] Audit the flow.")).toBe("task-auth-refresh");
    expect(workerNameFromBrief("[ViBoard plan t4 alpha-beta-gamma-delta] Draft it.")).toBe("Plan alpha-beta-gamma");
  });

  test("brief markers are stripped before the first meaningful line is chosen", () => {
    expect(workerNameFromBrief("[ViBoard thread t3] Audit the auth token refresh flow; report bugs.")).toBe(
      "Audit the auth token",
    );
    expect(workerNameFromBrief("[ViBoard thread t3] Fix the pane gap between threads and stream")).toBe(
      "Fix the pane gap between",
    );
  });

  test("headings, bullets, labels, fences, reminders and decoration are skipped", () => {
    expect(workerNameFromBrief("## Fix the pane gap")).toBe("Fix the pane gap");
    expect(workerNameFromBrief("- Audit auth flow.")).toBe("Audit auth flow");
    expect(workerNameFromBrief("Task: Audit auth flow.")).toBe("Audit auth flow");
    expect(workerNameFromBrief("```\nAudit auth flow\n```")).toBe("Audit auth flow");
    expect(workerNameFromBrief("<system-reminder>hidden</system-reminder>\nAudit auth flow")).toBe("Audit auth flow");
    expect(workerNameFromBrief("---\n***\nAudit auth flow")).toBe("Audit auth flow");
    expect(workerNameFromBrief("1. Draft auth refresh plan")).toBe("Draft auth refresh plan");
  });

  test("an unusable brief has no derived name", () => {
    expect(workerNameFromBrief("")).toBeUndefined();
    expect(workerNameFromBrief("   \n\n")).toBeUndefined();
    expect(workerNameFromBrief("[ViBoard thread t3]")).toBeUndefined();
    expect(workerNameFromBrief("---\n```\n- ")).toBeUndefined();
    expect(workerNameFromBrief("x".repeat(40))).toBe("x".repeat(26));
  });

  test("the fallback carries a stable, distinct 4-hex run suffix", () => {
    const first = workerNameFallback("task", "run-alpha");
    expect(first).toMatch(/^task-[0-9a-f]{4}$/);
    expect(first.length).toBeLessThanOrEqual(WORKER_NAME_MAX);
    expect(workerNameFallback("task", "run-alpha")).toBe(first);
    expect(workerNameFallback("task", "run-beta")).not.toBe(first);
    expect(workerNameFallback("", "run-alpha")).toMatch(/^worker-[0-9a-f]{4}$/);
    expect(workerNameFallback("a".repeat(40), "run-alpha")).toHaveLength(WORKER_NAME_MAX);
  });

  test("runIdSuffix is 4 lowercase hex characters", () => {
    for (const runId of ["", "run-alpha", "0-Explore", "a".repeat(200)]) {
      expect(runIdSuffix(runId)).toMatch(/^[0-9a-f]{4}$/);
    }
  });

  test("model replies normalize to one plain line of at most 4 words and 26 cells", () => {
    expect(workerNameFromModelReply('"Audit auth flow."')).toBe("Audit auth flow");
    expect(workerNameFromModelReply("\n\n**Draft auth refresh plan.**\nMore")).toBe("Draft auth refresh plan");
    expect(workerNameFromModelReply("- `Fix pane gap`")).toBe("Fix pane gap");
    expect(workerNameFromModelReply("Fix the pane gap between threads")).toBe("Fix the pane gap");
    expect(workerNameFromModelReply("Internationalization architecture overview")).toBe("Internationalization");
    expect(workerNameFromModelReply("a".repeat(40))).toBe("a".repeat(26));
  });

  test("model replies that are empty or still carry markers are rejected", () => {
    expect(workerNameFromModelReply("")).toBeUndefined();
    expect(workerNameFromModelReply("   \n  ")).toBeUndefined();
    expect(workerNameFromModelReply("[ViBoard thread t3] Audit auth flow")).toBeUndefined();
    expect(workerNameFromModelReply('""')).toBeUndefined();
  });

  test("the label prompt names the task, carries the system prompt, and caps the brief", () => {
    expect(WORKER_LABEL_SYSTEM_PROMPT).toContain("2–4");
    expect(WORKER_LABEL_SYSTEM_PROMPT).toContain("[ViBoard");
    const prompt = workerLabelPrompt("Audit the auth token");
    expect(prompt).toContain("Audit the auth token");
    const capped = workerLabelPrompt("x".repeat(5_000));
    expect(capped).not.toContain("x".repeat(2_001));
  });
});
