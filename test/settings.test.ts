import { describe, expect, test } from "bun:test";
import { DEFAULT_KNOBS, PLUGIN_NAME, readKnobs } from "../src/settings";
import { PANE_PERCENT_MAX, PANE_PERCENT_MIN } from "../src/state";

const manifest = (await Bun.file(new URL("../package.json", import.meta.url)).json()) as {
  omp: { settings: Record<string, { default: unknown; type?: string; values?: string[]; enum?: string[] }> };
};

describe("settings", () => {
  test("defaults apply to an empty config", () => {
    expect(readKnobs({})).toEqual(DEFAULT_KNOBS);
    expect(PLUGIN_NAME).toBe("omp-viboard");
  });

  test("deadline defaults are a 30s nudge and a 5m turn", () => {
    expect(DEFAULT_KNOBS.initialReplyDeadlineSeconds).toBe(30);
    expect(DEFAULT_KNOBS.initialReplyDeadlineMode).toBe("nudge");
    expect(DEFAULT_KNOBS.successiveReplyDeadlineSeconds).toBe(300);
    expect(DEFAULT_KNOBS.hardUpdateDeadlineSeconds).toBe(600);
    expect(DEFAULT_KNOBS.successiveReplyDeadlineMode).toBe("turn");
  });

  test("manifest defaults match DEFAULT_KNOBS", () => {
    const defaults = Object.fromEntries(
      Object.entries(manifest.omp.settings).map(([key, value]) => [key, value.default]),
    );
    // The manifest names the debounce in seconds; the board keeps milliseconds internally.
    expect(defaults.draftSaveDelaySeconds).toBe(0.8);
    expect(defaults.draftSaveDelayMs).toBeUndefined();
    expect((defaults.draftSaveDelaySeconds as number) * 1_000).toBe(DEFAULT_KNOBS.draftSaveDelayMs);
    expect(defaults.promptNudgeGap).toBe(DEFAULT_KNOBS.promptNudgeGap);
    expect(defaults.sessionRenameSeconds).toBe(DEFAULT_KNOBS.sessionRenameSeconds);
    expect(defaults.ircMirrorIdleSeconds).toBe(DEFAULT_KNOBS.ircMirrorIdleSeconds);
    expect(defaults.workerCardModelName).toBe(DEFAULT_KNOBS.workerCardModelName);
    expect(DEFAULT_KNOBS.workerCardModelName).toBe(false);
    expect(manifest.omp.settings.workerCardModelName).toMatchObject({ type: "boolean", default: false });
    expect(defaults.closedThreadRetentionSeconds).toBe(DEFAULT_KNOBS.closedThreadRetentionSeconds);
    expect(defaults.closedThreadRetentionMax).toBe(DEFAULT_KNOBS.closedThreadRetentionMax);
    expect(defaults.threadMessageRetention).toBe(DEFAULT_KNOBS.threadMessageRetention);
    expect(defaults.todoCompletedRetentionSeconds).toBe(DEFAULT_KNOBS.todoCompletedRetentionSeconds);
    expect(manifest.omp.settings.todoCompletedRetentionSeconds).toMatchObject({
      type: "number",
      default: 600,
      min: 0,
      max: 31_536_000,
      step: 60,
    });
    expect(manifest.omp.settings.closedThreadRetentionSeconds).toMatchObject({
      type: "number",
      default: 900,
      min: 0,
      max: 31_536_000,
      step: 60,
    });
    expect(manifest.omp.settings.closedThreadRetentionMax).toMatchObject({
      type: "number",
      default: 100,
      min: 0,
      max: 10_000,
      step: 1,
    });
    expect(manifest.omp.settings.threadMessageRetention).toMatchObject({
      type: "number",
      default: 100,
      min: 0,
      max: 5_000,
      step: 50,
    });
    expect(defaults.initialReplyDeadlineSeconds).toBe(DEFAULT_KNOBS.initialReplyDeadlineSeconds);
    expect(defaults.successiveReplyDeadlineSeconds).toBe(DEFAULT_KNOBS.successiveReplyDeadlineSeconds);
    expect(defaults.hardUpdateDeadlineSeconds).toBe(DEFAULT_KNOBS.hardUpdateDeadlineSeconds);
    expect(defaults.initialReplyDeadlineMode).toBe(DEFAULT_KNOBS.initialReplyDeadlineMode);
    expect(defaults.threadSort).toBe("activity");
    expect(defaults.successiveReplyDeadlineMode).toBe(DEFAULT_KNOBS.successiveReplyDeadlineMode);
    expect(defaults.awaitNudge).toBe(DEFAULT_KNOBS.awaitNudge);
    expect(defaults.telegraphicNudge).toBe(DEFAULT_KNOBS.telegraphicNudge);
    expect(defaults.awaitJudgeThreshold).toBe(DEFAULT_KNOBS.awaitJudgeThreshold);
    expect(defaults.contextTool).toBe(DEFAULT_KNOBS.contextTool);
    expect(manifest.omp.settings.contextTool).toMatchObject({ type: "boolean", default: true });
    expect(defaults.planGateShellTools).toBe(DEFAULT_KNOBS.planGateShellTools);
    expect(DEFAULT_KNOBS.planGateShellTools).toBe(true);
    expect(manifest.omp.settings.planGateShellTools).toMatchObject({ type: "boolean", default: true });
    expect(defaults.compactPrompt).toBe(DEFAULT_KNOBS.compactPrompt);
    expect(manifest.omp.settings.compactPrompt).toMatchObject({
      type: "enum",
      values: ["auto", "on", "off"],
      default: "auto",
    });
    expect(defaults.leftColumnPercent).toBe(DEFAULT_KNOBS.leftColumnPercent);
    expect(defaults.threadsPercent).toBe(DEFAULT_KNOBS.threadsPercent);
    expect(defaults.conversationPercent).toBe(DEFAULT_KNOBS.conversationPercent);
    expect(defaults.threadSort).toBe(DEFAULT_KNOBS.threadSort);
    // The host's settings pane renders a select only for `type: "enum"` + `values`.
    const enums = manifest.omp.settings;
    expect(enums.threadSort).toMatchObject({ type: "enum", values: ["created", "activity"] });
    expect(enums.initialReplyDeadlineMode).toMatchObject({ type: "enum", values: ["nudge", "turn"] });
    expect(enums.successiveReplyDeadlineMode).toMatchObject({ type: "enum", values: ["nudge", "turn"] });
    expect(enums.compactPrompt).toMatchObject({ type: "enum", values: ["auto", "on", "off"] });
    for (const key of ["threadSort", "initialReplyDeadlineMode", "successiveReplyDeadlineMode", "compactPrompt"]) {
      expect(enums[key]!.enum).toBeUndefined();
      expect(enums[key]!.values).toContain(defaults[key] as string);
    }
  });

  test("pane percentages floor, accept numeric strings, and clamp", () => {
    expect(readKnobs({ leftColumnPercent: 10 }).leftColumnPercent).toBe(PANE_PERCENT_MIN);
    expect(readKnobs({ leftColumnPercent: PANE_PERCENT_MIN - 1 }).leftColumnPercent).toBe(PANE_PERCENT_MIN);
    expect(readKnobs({ leftColumnPercent: PANE_PERCENT_MAX + 1 }).leftColumnPercent).toBe(PANE_PERCENT_MAX);
    expect(readKnobs({ leftColumnPercent: 90 }).leftColumnPercent).toBe(PANE_PERCENT_MAX);
    expect(readKnobs({ threadsPercent: "45" }).threadsPercent).toBe(45);
    expect(readKnobs({ conversationPercent: 60.9 }).conversationPercent).toBe(60);
    for (const junk of [Number.NaN, "abc", null, undefined, true, {}]) {
      expect(readKnobs({ leftColumnPercent: junk }).leftColumnPercent).toBe(34);
      expect(readKnobs({ threadsPercent: junk }).threadsPercent).toBe(67);
      expect(readKnobs({ conversationPercent: junk }).conversationPercent).toBe(67);
    }
  });

  test("draftSaveDelaySeconds reads seconds and stores milliseconds", () => {
    expect(DEFAULT_KNOBS.draftSaveDelayMs).toBe(800);
    expect(readKnobs({}).draftSaveDelayMs).toBe(800);
    expect(readKnobs({ draftSaveDelaySeconds: 0.4 }).draftSaveDelayMs).toBe(400);
    expect(readKnobs({ draftSaveDelaySeconds: "1.5" }).draftSaveDelayMs).toBe(1_500);
    expect(readKnobs({ draftSaveDelaySeconds: 0 }).draftSaveDelayMs).toBe(0);
    expect(readKnobs({ draftSaveDelaySeconds: -1 }).draftSaveDelayMs).toBe(0);
    expect(readKnobs({ draftSaveDelaySeconds: 99 }).draftSaveDelayMs).toBe(10_000);
    for (const junk of [Number.NaN, "abc", null, undefined, true, {}]) {
      expect(readKnobs({ draftSaveDelaySeconds: junk }).draftSaveDelayMs).toBe(800);
    }
  });

  test("stored draftSaveDelayMs keeps its millisecond timing", () => {
    expect(readKnobs({ draftSaveDelayMs: 800 }).draftSaveDelayMs).toBe(800);
    expect(readKnobs({ draftSaveDelayMs: 1_250 }).draftSaveDelayMs).toBe(1_250);
    expect(readKnobs({ draftSaveDelayMs: 0 }).draftSaveDelayMs).toBe(0);
    // The seconds key wins when both are stored; a junk seconds value falls back to the stored ms.
    expect(readKnobs({ draftSaveDelaySeconds: 0.2, draftSaveDelayMs: 900 }).draftSaveDelayMs).toBe(200);
    expect(readKnobs({ draftSaveDelaySeconds: "abc", draftSaveDelayMs: 900 }).draftSaveDelayMs).toBe(900);
  });

  test("promptNudgeGap floors, accepts numeric strings, and clamps", () => {
    expect(readKnobs({ promptNudgeGap: 3 }).promptNudgeGap).toBe(3);
    expect(readKnobs({ promptNudgeGap: "2" }).promptNudgeGap).toBe(2);
    expect(readKnobs({ promptNudgeGap: 2.9 }).promptNudgeGap).toBe(2);
    expect(readKnobs({ promptNudgeGap: -1 }).promptNudgeGap).toBe(0);
    expect(readKnobs({ promptNudgeGap: 999 }).promptNudgeGap).toBe(50);
    for (const junk of [Number.NaN, "abc", null, undefined, [], {}]) {
      expect(readKnobs({ promptNudgeGap: junk }).promptNudgeGap).toBe(0);
    }
  });

  test("sessionRenameSeconds floors, accepts numeric strings, and clamps", () => {
    expect(DEFAULT_KNOBS.sessionRenameSeconds).toBe(300);
    expect(readKnobs({ sessionRenameSeconds: 90 }).sessionRenameSeconds).toBe(90);
    expect(readKnobs({ sessionRenameSeconds: "450" }).sessionRenameSeconds).toBe(450);
    expect(readKnobs({ sessionRenameSeconds: 12.9 }).sessionRenameSeconds).toBe(12);
    expect(readKnobs({ sessionRenameSeconds: -1 }).sessionRenameSeconds).toBe(0);
    expect(readKnobs({ sessionRenameSeconds: 0 }).sessionRenameSeconds).toBe(0);
    expect(readKnobs({ sessionRenameSeconds: 999_999 }).sessionRenameSeconds).toBe(86_400);
    for (const junk of [Number.NaN, "abc", null, undefined, [], {}]) {
      expect(readKnobs({ sessionRenameSeconds: junk }).sessionRenameSeconds).toBe(300);
    }
  });

  test("ircMirrorIdleSeconds floors, accepts numeric strings, and clamps", () => {
    expect(DEFAULT_KNOBS.ircMirrorIdleSeconds).toBe(300);
    expect(readKnobs({ ircMirrorIdleSeconds: 90 }).ircMirrorIdleSeconds).toBe(90);
    expect(readKnobs({ ircMirrorIdleSeconds: "45" }).ircMirrorIdleSeconds).toBe(45);
    expect(readKnobs({ ircMirrorIdleSeconds: 12.9 }).ircMirrorIdleSeconds).toBe(12);
    expect(readKnobs({ ircMirrorIdleSeconds: -1 }).ircMirrorIdleSeconds).toBe(0);
    expect(readKnobs({ ircMirrorIdleSeconds: 0 }).ircMirrorIdleSeconds).toBe(0);
    expect(readKnobs({ ircMirrorIdleSeconds: 999_999 }).ircMirrorIdleSeconds).toBe(86_400);
    for (const junk of [Number.NaN, "abc", null, undefined, [], {}]) {
      expect(readKnobs({ ircMirrorIdleSeconds: junk }).ircMirrorIdleSeconds).toBe(300);
    }
  });

test("the manifest no longer exposes single-deadline key", () => {
    expect(manifest.omp.settings.responseDeadlineMinutes).toBeUndefined();
    expect(manifest.omp.settings.successiveReplyDeadlineMinutes).toBeUndefined();
    expect(Object.keys(manifest.omp.settings)).toHaveLength(24);
  });

  test("initialReplyDeadlineSeconds floors, accepts numeric strings, and clamps", () => {
    expect(readKnobs({ initialReplyDeadlineSeconds: 45.9 }).initialReplyDeadlineSeconds).toBe(45);
    expect(readKnobs({ initialReplyDeadlineSeconds: "30" }).initialReplyDeadlineSeconds).toBe(30);
    expect(readKnobs({ initialReplyDeadlineSeconds: -5 }).initialReplyDeadlineSeconds).toBe(0);
    expect(readKnobs({ initialReplyDeadlineSeconds: 0 }).initialReplyDeadlineSeconds).toBe(0);
    expect(readKnobs({ initialReplyDeadlineSeconds: 99_999 }).initialReplyDeadlineSeconds).toBe(3600);
    for (const junk of [Number.NaN, "abc", null, undefined, true, {}]) {
      expect(readKnobs({ initialReplyDeadlineSeconds: junk }).initialReplyDeadlineSeconds).toBe(30);
    }
  });

  test("successiveReplyDeadlineSeconds floors, accepts numeric strings, and clamps", () => {
    expect(readKnobs({ successiveReplyDeadlineSeconds: 15.9 }).successiveReplyDeadlineSeconds).toBe(15);
    expect(readKnobs({ successiveReplyDeadlineSeconds: "30" }).successiveReplyDeadlineSeconds).toBe(30);
    expect(readKnobs({ successiveReplyDeadlineSeconds: -5 }).successiveReplyDeadlineSeconds).toBe(0);
    expect(readKnobs({ successiveReplyDeadlineSeconds: 0 }).successiveReplyDeadlineSeconds).toBe(0);
    expect(readKnobs({ successiveReplyDeadlineSeconds: 99_999 }).successiveReplyDeadlineSeconds).toBe(86_400);
    for (const junk of [Number.NaN, "abc", null, undefined, true, {}]) {
      expect(readKnobs({ successiveReplyDeadlineSeconds: junk }).successiveReplyDeadlineSeconds).toBe(300);
    }
  });

  test("hardUpdateDeadlineSeconds floors, accepts numeric strings, and clamps", () => {
    expect(readKnobs({ hardUpdateDeadlineSeconds: 45.9 }).hardUpdateDeadlineSeconds).toBe(45);
    expect(readKnobs({ hardUpdateDeadlineSeconds: "900" }).hardUpdateDeadlineSeconds).toBe(900);
    expect(readKnobs({ hardUpdateDeadlineSeconds: -5 }).hardUpdateDeadlineSeconds).toBe(0);
    expect(readKnobs({ hardUpdateDeadlineSeconds: 0 }).hardUpdateDeadlineSeconds).toBe(0);
    expect(readKnobs({ hardUpdateDeadlineSeconds: 999_999 }).hardUpdateDeadlineSeconds).toBe(86_400);
    for (const junk of [Number.NaN, "abc", null, undefined, true, {}]) {
      expect(readKnobs({ hardUpdateDeadlineSeconds: junk }).hardUpdateDeadlineSeconds).toBe(600);
    }
  });

  test("the minutes era keys still set the same effective seconds", () => {
    // The old successive key was minutes; ×60 keeps the timing an operator stored.
    expect(readKnobs({ successiveReplyDeadlineMinutes: 12 }).successiveReplyDeadlineSeconds).toBe(720);
    expect(readKnobs({ successiveReplyDeadlineMinutes: 0 }).successiveReplyDeadlineSeconds).toBe(0);
    expect(readKnobs({ successiveReplyDeadlineMinutes: 1440 }).successiveReplyDeadlineSeconds).toBe(86_400);
    // The seconds key wins when both are stored.
    expect(readKnobs({ successiveReplyDeadlineSeconds: 45, successiveReplyDeadlineMinutes: 12 }))
      .toMatchObject({ successiveReplyDeadlineSeconds: 45 });
    // A junk seconds value falls back to the stored minutes rather than to the default.
    expect(readKnobs({ successiveReplyDeadlineSeconds: "abc", successiveReplyDeadlineMinutes: 2 }).successiveReplyDeadlineSeconds).toBe(120);
  });

  test("stored responseDeadlineMinutes still sets the successive seconds", () => {
    expect(readKnobs({ responseDeadlineMinutes: 12 }).successiveReplyDeadlineSeconds).toBe(720);
    expect(readKnobs({ responseDeadlineMinutes: 12, successiveReplyDeadlineMinutes: 3 }).successiveReplyDeadlineSeconds).toBe(180);
    expect(readKnobs({ responseDeadlineMinutes: 12, successiveReplyDeadlineSeconds: 90 }).successiveReplyDeadlineSeconds).toBe(90);
    // The legacy key never moves the initial deadline.
    expect(readKnobs({ responseDeadlineMinutes: 12 }).initialReplyDeadlineSeconds).toBe(30);
  });

  test("threadSort accepts created or activity and falls back to the default", () => {
    expect(readKnobs({ threadSort: "activity" }).threadSort).toBe("activity");
    expect(readKnobs({ threadSort: "created" }).threadSort).toBe("created");
    for (const junk of ["newest", "", null, 1, true, {}]) {
      expect(readKnobs({ threadSort: junk }).threadSort).toBe(DEFAULT_KNOBS.threadSort);
    }
  });

  test("deadline modes accept nudge or turn, keep the default when absent, and fall back to nudge", () => {
    expect(readKnobs({ initialReplyDeadlineMode: "turn" }).initialReplyDeadlineMode).toBe("turn");
    expect(readKnobs({ successiveReplyDeadlineMode: "turn" }).successiveReplyDeadlineMode).toBe("turn");
    expect(readKnobs({ successiveReplyDeadlineMode: "nudge" }).successiveReplyDeadlineMode).toBe("nudge");
    expect(readKnobs({}).successiveReplyDeadlineMode).toBe("turn");
    for (const junk of ["NUDGE", "prompt", "", null, 1, true, {}]) {
      expect(readKnobs({ initialReplyDeadlineMode: junk }).initialReplyDeadlineMode).toBe("nudge");
      expect(readKnobs({ successiveReplyDeadlineMode: junk }).successiveReplyDeadlineMode).toBe("nudge");
    }
  });

  test("workerCardModelName defaults off and accepts booleans and boolean strings only", () => {
    expect(DEFAULT_KNOBS.workerCardModelName).toBe(false);
    expect(readKnobs({ workerCardModelName: true }).workerCardModelName).toBe(true);
    expect(readKnobs({ workerCardModelName: "true" }).workerCardModelName).toBe(true);
    expect(readKnobs({ workerCardModelName: "false" }).workerCardModelName).toBe(false);
    expect(readKnobs({ workerCardModelName: 1 }).workerCardModelName).toBe(false);
    expect(readKnobs({ workerCardModelName: "yes" }).workerCardModelName).toBe(false);
    expect(readKnobs({ workerCardModelName: null }).workerCardModelName).toBe(false);
  });

  test("awaitNudge accepts booleans and boolean strings only", () => {
    expect(readKnobs({ awaitNudge: false }).awaitNudge).toBe(false);
    expect(readKnobs({ awaitNudge: "false" }).awaitNudge).toBe(false);
    expect(readKnobs({ awaitNudge: "true" }).awaitNudge).toBe(true);
    expect(readKnobs({ awaitNudge: 0 }).awaitNudge).toBe(true);
    expect(readKnobs({ awaitNudge: "no" }).awaitNudge).toBe(true);
  });

  test("telegraphicNudge accepts booleans and boolean strings only", () => {
    expect(readKnobs({ telegraphicNudge: false }).telegraphicNudge).toBe(false);
    expect(readKnobs({ telegraphicNudge: "false" }).telegraphicNudge).toBe(false);
    expect(readKnobs({ telegraphicNudge: "true" }).telegraphicNudge).toBe(true);
    expect(readKnobs({ telegraphicNudge: 0 }).telegraphicNudge).toBe(true);
    expect(readKnobs({ telegraphicNudge: "no" }).telegraphicNudge).toBe(true);
  });

  test("planGateShellTools defaults on and accepts booleans and boolean strings only", () => {
    expect(readKnobs({}).planGateShellTools).toBe(true);
    expect(readKnobs({ planGateShellTools: false }).planGateShellTools).toBe(false);
    expect(readKnobs({ planGateShellTools: "false" }).planGateShellTools).toBe(false);
    expect(readKnobs({ planGateShellTools: "true" }).planGateShellTools).toBe(true);
    for (const junk of [0, "no", null, undefined, {}]) {
      expect(readKnobs({ planGateShellTools: junk }).planGateShellTools).toBe(true);
    }
  });

  test("awaitJudgeThreshold floors, accepts numeric strings, and clamps to 0-100", () => {
    expect(readKnobs({ awaitJudgeThreshold: 70 }).awaitJudgeThreshold).toBe(70);
    expect(readKnobs({ awaitJudgeThreshold: "85" }).awaitJudgeThreshold).toBe(85);
    expect(readKnobs({ awaitJudgeThreshold: 70.9 }).awaitJudgeThreshold).toBe(70);
    expect(readKnobs({ awaitJudgeThreshold: -5 }).awaitJudgeThreshold).toBe(0);
    expect(readKnobs({ awaitJudgeThreshold: 999 }).awaitJudgeThreshold).toBe(100);
    for (const junk of [Number.NaN, "abc", null, undefined, true, {}]) {
      expect(readKnobs({ awaitJudgeThreshold: junk }).awaitJudgeThreshold).toBe(70);
    }
  });

  test("compactPrompt defaults to auto and accepts only auto, on, or off", () => {
    expect(readKnobs({}).compactPrompt).toBe("auto");
    expect(readKnobs({ compactPrompt: "on" }).compactPrompt).toBe("on");
    expect(readKnobs({ compactPrompt: "off" }).compactPrompt).toBe("off");
    expect(readKnobs({ compactPrompt: "auto" }).compactPrompt).toBe("auto");
    for (const junk of ["ON", "enabled", "", null, undefined, 1, true, {}]) {
      expect(readKnobs({ compactPrompt: junk }).compactPrompt).toBe("auto");
    }
  });

  test("retention knobs default on and clamp to their manifest bounds", () => {
    expect(DEFAULT_KNOBS.closedThreadRetentionSeconds).toBe(900);
    expect(DEFAULT_KNOBS.closedThreadRetentionMax).toBe(100);
    expect(DEFAULT_KNOBS.threadMessageRetention).toBe(100);
    expect(DEFAULT_KNOBS.todoCompletedRetentionSeconds).toBe(600);
    expect(readKnobs({ closedThreadRetentionSeconds: 0 }).closedThreadRetentionSeconds).toBe(0);
    expect(readKnobs({ closedThreadRetentionSeconds: "120.9" }).closedThreadRetentionSeconds).toBe(120);
    expect(readKnobs({ closedThreadRetentionSeconds: -5 }).closedThreadRetentionSeconds).toBe(0);
    expect(readKnobs({ closedThreadRetentionSeconds: 99_999_999 }).closedThreadRetentionSeconds).toBe(31_536_000);
    expect(readKnobs({ closedThreadRetentionMax: 0 }).closedThreadRetentionMax).toBe(0);
    expect(readKnobs({ closedThreadRetentionMax: "7" }).closedThreadRetentionMax).toBe(7);
    expect(readKnobs({ closedThreadRetentionMax: -1 }).closedThreadRetentionMax).toBe(0);
    expect(readKnobs({ closedThreadRetentionMax: 99_999 }).closedThreadRetentionMax).toBe(10_000);
    expect(readKnobs({ threadMessageRetention: 0 }).threadMessageRetention).toBe(0);
    expect(readKnobs({ threadMessageRetention: "250.9" }).threadMessageRetention).toBe(250);
    expect(readKnobs({ threadMessageRetention: -1 }).threadMessageRetention).toBe(0);
    expect(readKnobs({ threadMessageRetention: 99_999 }).threadMessageRetention).toBe(5_000);
    expect(readKnobs({ todoCompletedRetentionSeconds: 0 }).todoCompletedRetentionSeconds).toBe(0);
    expect(readKnobs({ todoCompletedRetentionSeconds: "120.9" }).todoCompletedRetentionSeconds).toBe(120);
    expect(readKnobs({ todoCompletedRetentionSeconds: -5 }).todoCompletedRetentionSeconds).toBe(0);
    expect(readKnobs({ todoCompletedRetentionSeconds: 99_999_999 }).todoCompletedRetentionSeconds).toBe(31_536_000);
    for (const junk of [Number.NaN, "abc", null, undefined, true, {}]) {
      expect(readKnobs({ closedThreadRetentionSeconds: junk }).closedThreadRetentionSeconds).toBe(900);
      expect(readKnobs({ closedThreadRetentionMax: junk }).closedThreadRetentionMax).toBe(100);
      expect(readKnobs({ threadMessageRetention: junk }).threadMessageRetention).toBe(100);
      expect(readKnobs({ todoCompletedRetentionSeconds: junk }).todoCompletedRetentionSeconds).toBe(600);
    }
  });

  test("unknown keys are ignored", () => {
    expect(readKnobs({ nope: 1, draftSaveDelay: 5 })).toEqual(DEFAULT_KNOBS);
  });
});
