import { describe, expect, test } from "bun:test";
import {
  DIFF_APPEND_MAX_CHARS,
  DIFF_CUT_MARKER,
  PROGRESS_COLLAPSE_MAX_CHARS,
  appendEditDiff,
  addWriteLineCount,
  collapseBashProgress,
  collapseProgressLines,
  rewriteImageRead,
  rewriteToolResult,
  type ToolResultContentBlock,
  type ToolResultRewriteEvent,
} from "../src/tool-results";

const imageBlock = { type: "image", data: "AAAA", mimeType: "image/png" };

function editEvent(overrides: Partial<ToolResultRewriteEvent<ToolResultContentBlock>> = {}) {
  return {
    toolName: "edit",
    input: { path: "src/file.ts" },
    content: [{ type: "text", text: "Edited src/file.ts (1 hunk, +1 -1)" }],
    details: { diff: "--- a/src/file.ts\n+++ b/src/file.ts\n@@ -1 +1 @@\n-old\n+new" },
    isError: false,
    ...overrides,
  };
}

describe("appendEditDiff", () => {
  test("appends a diff at the cap unchanged and keeps existing blocks intact", () => {
    const diff = "x".repeat(DIFF_APPEND_MAX_CHARS);
    const summary = { type: "text", text: "Edited src/file.ts (1 hunk, +1 -1)" };
    const event = editEvent({ content: [summary], details: { diff } });
    const content = appendEditDiff(event);
    expect(content).toEqual([summary, { type: "text", text: diff }]);
    expect(content?.[0]).toBe(summary);
    expect(content?.[1]).toEqual({ type: "text", text: diff });
    expect(event.details).toEqual({ diff });
  });

  test("cuts a longer diff at the cap with a cut marker", () => {
    const diff = `${"a".repeat(DIFF_APPEND_MAX_CHARS)}TAIL`;
    const content = appendEditDiff(editEvent({ details: { diff } }));
    expect(content?.length).toBe(2);
    expect(content?.[1]).toEqual({
      type: "text",
      text: `${"a".repeat(DIFF_APPEND_MAX_CHARS)}\n${DIFF_CUT_MARKER}`,
    });
  });

  test("appends a multi-file joined diff whole", () => {
    const diff =
      "--- a/one.ts\n+++ b/one.ts\n@@ -1 +1 @@\n-a\n+b\n--- a/two.ts\n+++ b/two.ts\n@@ -1 +1 @@\n-c\n+d";
    const content = appendEditDiff(editEvent({ details: { diff } }));
    expect(content?.[1]).toEqual({ type: "text", text: diff });
  });

  test("leaves empty, missing, malformed and errored results untouched", () => {
    expect(appendEditDiff(editEvent({ details: { diff: "" } }))).toBeUndefined();
    expect(appendEditDiff(editEvent({ details: {} }))).toBeUndefined();
    expect(appendEditDiff(editEvent({ details: undefined }))).toBeUndefined();
    expect(appendEditDiff(editEvent({ details: { diff: 42 } }))).toBeUndefined();
    expect(appendEditDiff(editEvent({ isError: true }))).toBeUndefined();
  });

  test("leaves non-edit tools untouched, including ast_edit", () => {
    expect(appendEditDiff(editEvent({ toolName: "bash" }))).toBeUndefined();
    expect(appendEditDiff(editEvent({ toolName: "ast_edit" }))).toBeUndefined();
    expect(appendEditDiff(editEvent({ toolName: "write" }))).toBeUndefined();
    expect(rewriteToolResult(editEvent({ toolName: "ast_edit" }))).toBeUndefined();
  });
});

describe("rewriteImageRead", () => {
  test("names the file and keeps the image block intact", () => {
    const text = { type: "text", text: "Read image file [image/png]" };
    const event = {
      toolName: "read",
      input: { path: "notes/shot.png" },
      content: [text, imageBlock],
      details: {},
      isError: false,
    };
    const content = rewriteImageRead(event);
    expect(content).toEqual([
      { type: "text", text: "Image notes/shot.png [image/png]" },
      imageBlock,
    ]);
    expect(content?.[1]).toBe(imageBlock);
    expect(content?.[0]).not.toBe(text);
  });

  test("preserves the displayed-as suffix and dimension note", () => {
    const note =
      "Read image file [image/png] (displayed as image/webp)\n" +
      "[Image: original 100x80, displayed at 50x40. Multiply coordinates by 2.00 to map to original image.]";
    const content = rewriteImageRead({
      toolName: "read",
      input: { path: "notes/full-shot.png" },
      content: [{ type: "text", text: note }, imageBlock],
      details: { contentType: "image/png" },
      isError: false,
    });
    expect(content?.[0]).toEqual({
      type: "text",
      text:
        "Image notes/full-shot.png [image/png] (displayed as image/webp)\n" +
        "[Image: original 100x80, displayed at 50x40. Multiply coordinates by 2.00 to map to original image.]",
    });
  });

  test("rewrites the SVG raster prefix", () => {
    const content = rewriteImageRead({
      toolName: "read",
      input: { path: "assets/icon.svg" },
      content: [{ type: "text", text: "Read SVG file [image/svg+xml]" }, imageBlock],
      details: {},
      isError: false,
    });
    expect(content?.[0]).toEqual({ type: "text", text: "Image assets/icon.svg [image/svg+xml]" });
  });

  test("leaves plain text reads and the Image metadata block untouched", () => {
    const plain = {
      toolName: "read",
      input: { path: "src/file.ts" },
      content: [{ type: "text", text: "const x = 1;" }],
      details: {},
      isError: false,
    };
    expect(rewriteImageRead(plain)).toBeUndefined();
    const metadata = {
      ...plain,
      content: [{ type: "text", text: "Image metadata:\n- MIME: image/png\n- Bytes: 10" }],
    };
    expect(rewriteImageRead(metadata)).toBeUndefined();
    expect(rewriteToolResult(metadata)).toBeUndefined();
  });

  test("leaves a read without a usable path untouched", () => {
    const event = {
      toolName: "read",
      input: {},
      content: [{ type: "text", text: "Read image file [image/png]" }, imageBlock],
      details: {},
      isError: false,
    };
    expect(rewriteImageRead(event)).toBeUndefined();
    expect(rewriteImageRead({ ...event, input: { path: "" } })).toBeUndefined();
    expect(rewriteImageRead({ ...event, input: { path: 7 } })).toBeUndefined();
  });
});

describe("rewriteToolResult", () => {
  test("dispatches edit and read and ignores other tools", () => {
    const editContent = rewriteToolResult(editEvent());
    expect(editContent?.[1]).toEqual({
      type: "text",
      text:
        "--- a/src/file.ts\n+++ b/src/file.ts\n@@ -1 +1 @@\n-old\n+new",
    });
    const readContent = rewriteToolResult({
      toolName: "read",
      input: { path: "a.png" },
      content: [{ type: "text", text: "Read image file [image/jpeg]" }, imageBlock],
      details: {},
      isError: false,
    });
    expect(readContent?.[0]).toEqual({ type: "text", text: "Image a.png [image/jpeg]" });
    expect(
      rewriteToolResult({ ...editEvent(), toolName: "bash", content: [{ type: "text", text: "out" }] }),
    ).toBeUndefined();
  });

  test("dispatches bash progress collapse and write line counts", () => {
    const frames = [
      " 10%|█     | 1/5",
      " 20%|██    | 2/5",
      " 30%|███   | 3/5",
    ].join("\n");
    const bashContent = rewriteToolResult({
      toolName: "bash",
      input: { command: "run" },
      content: [{ type: "text", text: frames }],
      details: {},
      isError: false,
    });
    expect(bashContent).toEqual([
      {
        type: "text",
        text: "[… 2 earlier progress lines collapsed]\n 30%|███   | 3/5",
      },
    ]);
    const writeContent = rewriteToolResult({
      toolName: "write",
      input: { path: "src/file.ts", content: "a\nb\n" },
      content: [{ type: "text", text: "Successfully wrote 4 bytes to src/file.ts" }],
      details: {},
      isError: false,
    });
    expect(writeContent).toEqual([
      { type: "text", text: "Successfully wrote 4 bytes to src/file.ts (2 lines)" },
    ]);
  });
});

describe("collapseProgressLines", () => {
  test("collapses a tqdm run to a marker plus the last frame, keeping surroundings", () => {
    const input = [
      "starting",
      " 10%|█         | 1/10 [00:00<00:00,  1.20it/s]",
      " 20%|██        | 2/10 [00:00<00:00,  1.30it/s]",
      " 30%|███       | 3/10 [00:00<00:00,  1.40it/s]",
      "done",
      "",
    ].join("\n");
    expect(collapseProgressLines(input)).toBe(
      [
        "starting",
        "[… 2 earlier progress lines collapsed]",
        " 30%|███       | 3/10 [00:00<00:00,  1.40it/s]",
        "done",
        "",
      ].join("\n"),
    );
  });

  test("collapses a git Receiving objects run", () => {
    const input = [
      "Receiving objects:  10% (100/1000), 1.20 MiB | 1.50 MiB/s",
      "Receiving objects:  42% (420/1000), 2.20 MiB | 2.50 MiB/s",
      "Receiving objects:  99% (990/1000), 3.20 MiB | 3.50 MiB/s",
    ].join("\n");
    expect(collapseProgressLines(input)).toBe(
      [
        "[… 2 earlier progress lines collapsed]",
        "Receiving objects:  99% (990/1000), 3.20 MiB | 3.50 MiB/s",
      ].join("\n"),
    );
  });

  test("collapses braille and ASCII spinner runs", () => {
    const braille = ["⠋ Loading index", "⠙ Loading index", "⠹ Loading index"].join("\n");
    expect(collapseProgressLines(braille)).toBe(
      ["[… 2 earlier progress lines collapsed]", "⠹ Loading index"].join("\n"),
    );
    const ascii = ["- Working", "/ Working", "| Working", "\\ Working"].join("\n");
    expect(collapseProgressLines(ascii)).toBe(
      ["[… 3 earlier progress lines collapsed]", "\\ Working"].join("\n"),
    );
    expect(
      collapseProgressLines(["- Working", "/ Working", "- Working"].join("\n")),
    ).toBe(["- Working", "/ Working", "- Working"].join("\n"));
  });

  test("leaves a percent-reset run untouched", () => {
    const input = [
      " 10%|█        | 1.20it/s",
      " 20%|██       | 1.30it/s",
      " 15%|█▌       | 1.40it/s",
    ].join("\n");
    expect(collapseProgressLines(input)).toBe(input);
  });

  test("leaves bare percents, test rows and unrelated text untouched", () => {
    for (const input of [
      ["10%", "20%", "30%"].join("\n"),
      ["ok 1 - test alpha", "ok 2 - test beta", "ok 3 - test gamma"].join("\n"),
      ["plain line one", "plain line two", "plain line three"].join("\n"),
    ]) {
      expect(collapseProgressLines(input)).toBe(input);
    }
  });

  test("does not collapse identical frames or runs shorter than the minimum", () => {
    const frame = " 50%|█████     | 5/10 [00:00<00:00, 1.00it/s]";
    expect(collapseProgressLines([frame, frame, frame].join("\n"))).toBe(
      [frame, frame, frame].join("\n"),
    );
    const two = [
      " 10%|█         | 1/10 [00:00<00:00, 1.20it/s]",
      " 20%|██        | 2/10 [00:00<00:00, 1.30it/s]",
    ].join("\n");
    expect(collapseProgressLines(two)).toBe(two);
  });

  test("does not collapse non-adjacent frames or different skeletons", () => {
    const spaced = [
      " 10%|█         | 1/10 [00:00<00:00, 1.20it/s]",
      " 20%|██        | 2/10 [00:00<00:00, 1.30it/s]",
      "notice between frames",
      " 30%|███       | 3/10 [00:00<00:00, 1.40it/s]",
      " 40%|████      | 4/10 [00:00<00:00, 1.50it/s]",
    ].join("\n");
    expect(collapseProgressLines(spaced)).toBe(spaced);
    const different = [
      " 10%|███| step a",
      " 20%|███| step b",
      " 30%|███| step c",
    ].join("\n");
    expect(collapseProgressLines(different)).toBe(different);
  });

  test("keeps notices verbatim and lets them break runs", () => {
    const input = [
      " 10%|█     | 1/5",
      " 20%|██    | 2/5",
      " 30%|███   | 3/5",
      "[raw output: local://1.log:raw]",
      "Showing 10 of 10 lines",
      "[exit code 1]",
      " 40%|████  | 4/5",
      " 50%|█████ | 5/5",
    ].join("\n");
    expect(collapseProgressLines(input)).toBe(
      [
        "[… 2 earlier progress lines collapsed]",
        " 30%|███   | 3/5",
        "[raw output: local://1.log:raw]",
        "Showing 10 of 10 lines",
        "[exit code 1]",
        " 40%|████  | 4/5",
        " 50%|█████ | 5/5",
      ].join("\n"),
    );
  });

  test("collapses embedded carriage returns per line", () => {
    expect(collapseProgressLines("a\rb")).toBe("b");
    expect(collapseProgressLines("a\rb\nnext")).toBe("b\nnext");
    expect(collapseProgressLines("a\r")).toBe("a");
  });

  test("returns over-cap text unchanged", () => {
    const line = " 10%|█         | 1/10 [00:00<00:00,  1.20it/s]\n";
    const overCap = line.repeat(Math.ceil((PROGRESS_COLLAPSE_MAX_CHARS + 1) / line.length));
    expect(overCap.length).toBeGreaterThan(PROGRESS_COLLAPSE_MAX_CHARS);
    expect(collapseProgressLines(overCap)).toBe(overCap);
  });

  test("returns a crafted space-separated bar-run line unchanged at the cap", () => {
    const crafted = Array(49_999).fill("###").join(" ");
    expect(crafted.length).toBeLessThanOrEqual(PROGRESS_COLLAPSE_MAX_CHARS);
    expect(collapseProgressLines(crafted)).toBe(crafted);
  });

  test("collapses delimited bar runs and leaves undelimited ones untouched", () => {
    const bracketed = ["[###] 1 ok", "[###] 2 ok", "[###] 3 ok"].join("\n");
    expect(collapseProgressLines(bracketed)).toBe(
      ["[… 2 earlier progress lines collapsed]", "[###] 3 ok"].join("\n"),
    );
    const piped = ["|###| 1 ok", "|###| 2 ok", "|###| 3 ok"].join("\n");
    expect(collapseProgressLines(piped)).toBe(
      ["[… 2 earlier progress lines collapsed]", "|###| 3 ok"].join("\n"),
    );
    const undelimited = ["### 1 ok", "### 2 ok", "### 3 ok"].join("\n");
    expect(collapseProgressLines(undelimited)).toBe(undelimited);
  });

  test("is idempotent", () => {
    const input = [
      " 10%|█     | 1/5",
      " 20%|██    | 2/5",
      " 30%|███   | 3/5",
    ].join("\n");
    const once = collapseProgressLines(input);
    expect(once).not.toBe(input);
    expect(collapseProgressLines(once)).toBe(once);
  });
});

describe("collapseBashProgress", () => {
  function bashEvent(
    text: string,
    overrides: Partial<ToolResultRewriteEvent<ToolResultContentBlock>> = {},
  ) {
    return {
      toolName: "bash",
      input: { command: "run" },
      content: [{ type: "text", text }],
      details: {},
      isError: false,
      ...overrides,
    };
  }

  test("rewrites bash text blocks and preserves non-text blocks by reference", () => {
    const plain = { type: "text", text: "out" };
    const progress = {
      type: "text",
      text: [" 10%|█     | 1/5", " 20%|██    | 2/5", " 30%|███   | 3/5"].join("\n"),
    };
    const event = bashEvent("", { content: [plain, progress, imageBlock] });
    const content = collapseBashProgress(event);
    expect(content?.[0]).toBe(plain);
    expect(content?.[1]).toEqual({
      type: "text",
      text: "[… 2 earlier progress lines collapsed]\n 30%|███   | 3/5",
    });
    expect(content?.[2]).toBe(imageBlock);
  });

  test("returns undefined for unchanged bash results and other tools", () => {
    expect(collapseBashProgress(bashEvent("out"))).toBeUndefined();
    expect(collapseBashProgress(bashEvent("out", { toolName: "write" }))).toBeUndefined();
    const frames = [" 10%|█     | 1/5", " 20%|██    | 2/5", " 30%|███   | 3/5"].join("\n");
    const first = collapseBashProgress(bashEvent(frames));
    expect(first).not.toBeUndefined();
    const firstBlock = first?.[0];
    if (firstBlock === undefined || typeof firstBlock.text !== "string") {
      throw new Error("expected the rewritten progress text block");
    }
    expect(collapseBashProgress(bashEvent(firstBlock.text))).toBeUndefined();
  });

  test("collapses errored bash runs while keeping the exit notice", () => {
    const event = bashEvent(
      [
        " 10%|█     | 1/5",
        " 20%|██    | 2/5",
        " 30%|███   | 3/5",
        "[exit code 1]",
      ].join("\n"),
      { isError: true },
    );
    const content = collapseBashProgress(event);
    expect(content).toEqual([
      {
        type: "text",
        text: ["[… 2 earlier progress lines collapsed]", " 30%|███   | 3/5", "[exit code 1]"].join(
          "\n",
        ),
      },
    ]);
  });
});

describe("addWriteLineCount", () => {
  function writeEvent(
    content: unknown,
    text: string,
    overrides: Partial<ToolResultRewriteEvent<ToolResultContentBlock>> = {},
  ) {
    return {
      toolName: "write",
      input: { path: "src/file.ts", content },
      content: [{ type: "text", text }],
      details: { resolvedPath: "/tmp/src/file.ts" },
      isError: false,
      ...overrides,
    };
  }

  test("appends line counts for two-line, one-line and empty content", () => {
    expect(
      addWriteLineCount(writeEvent("one\ntwo\n", "Successfully wrote 8 bytes to src/file.ts")),
    ).toEqual([{ type: "text", text: "Successfully wrote 8 bytes to src/file.ts (2 lines)" }]);
    expect(
      addWriteLineCount(writeEvent("one", "Successfully wrote 3 bytes to src/file.ts")),
    ).toEqual([{ type: "text", text: "Successfully wrote 3 bytes to src/file.ts (1 line)" }]);
    expect(
      addWriteLineCount(writeEvent("", "Successfully wrote 0 bytes to src/file.ts")),
    ).toEqual([{ type: "text", text: "Successfully wrote 0 bytes to src/file.ts (0 lines)" }]);
    expect(
      addWriteLineCount(writeEvent("a\r\nb\r\n", "Successfully wrote 6 bytes to src/file.ts")),
    ).toEqual([{ type: "text", text: "Successfully wrote 6 bytes to src/file.ts (2 lines)" }]);
  });

  test("preserves snapshot headers, notes and untouched blocks", () => {
    const image = imageBlock;
    const plain = { type: "text", text: "unrelated block" };
    const event = writeEvent("one\ntwo\n", "", {
      content: [
        plain,
        {
          type: "text",
          text: [
            "Snapshot of src/file.ts saved to .snapshots/file.ts",
            "Successfully wrote 8 bytes to src/file.ts",
            "note: checked",
          ].join("\n"),
        },
        image,
      ],
    });
    const content = addWriteLineCount(event);
    expect(content?.[0]).toBe(plain);
    expect(content?.[1]).toEqual({
      type: "text",
      text: [
        "Snapshot of src/file.ts saved to .snapshots/file.ts",
        "Successfully wrote 8 bytes to src/file.ts (2 lines)",
        "note: checked",
      ].join("\n"),
    });
    expect(content?.[2]).toBe(image);
  });

  test("leaves mismatched bytes, errored writes and unusable input untouched", () => {
    expect(
      addWriteLineCount(writeEvent("one\ntwo\n", "Successfully wrote 9 bytes to src/file.ts")),
    ).toBeUndefined();
    expect(
      addWriteLineCount(
        writeEvent("one\ntwo\n", "Successfully wrote 8 bytes to src/file.ts", { isError: true }),
      ),
    ).toBeUndefined();
    expect(
      addWriteLineCount(writeEvent(42, "Successfully wrote 8 bytes to src/file.ts")),
    ).toBeUndefined();
    expect(
      addWriteLineCount(writeEvent(undefined, "Successfully wrote 8 bytes to src/file.ts")),
    ).toBeUndefined();
    expect(
      addWriteLineCount(
        writeEvent("one\ntwo\n", "Successfully wrote 8 bytes to src/file.ts", { toolName: "bash" }),
      ),
    ).toBeUndefined();
    expect(
      addWriteLineCount(
        writeEvent("one\ntwo\n", "Successfully wrote 8 bytes to src/file.ts", { toolName: "edit" }),
      ),
    ).toBeUndefined();
  });

  test("skips already-annotated messages and non-write blocks", () => {
    expect(
      addWriteLineCount(
        writeEvent("one\ntwo\n", "Successfully wrote 8 bytes to src/file.ts (2 lines)"),
      ),
    ).toBeUndefined();
    expect(
      addWriteLineCount(writeEvent("one\ntwo\n", "Successfully wrote 8 bytes to src/file.ts", {
        content: [imageBlock],
      })),
    ).toBeUndefined();
    expect(
      addWriteLineCount(writeEvent("one\ntwo\n", "Successfully wrote 8 bytes to src/file.ts", {
        content: [{ type: "text", text: "no write message here" }],
      })),
    ).toBeUndefined();
  });
});
