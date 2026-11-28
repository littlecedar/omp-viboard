/** The board's Markdown seam forwards its text style to the host renderer. */
import { describe, expect, test } from "bun:test";
import { markdownRows } from "../src/tui/markdown";
import { fakeTheme } from "./helpers/tui";

const markedTheme = fakeTheme({ style: (tokens, text) => `<${tokens ?? ""}>${text}` });

describe("markdownRows", () => {
  test("draws prose with the requested text style", () => {
    expect(markdownRows("hello", 40, markedTheme, "thinkingText em").join("\n")).toContain("<thinkingText em>hello");
  });

  test("draws prose plain when no text style is given", () => {
    expect(markdownRows("hello", 40, markedTheme).join("\n")).not.toContain("thinkingText");
  });
});
