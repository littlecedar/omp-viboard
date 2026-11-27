/**
 * The board's host mount: one fullscreen `canvas` node of its own role, so the
 * terminal paints the board's rows and delivers keys, pastes and pointer
 * reports. A plain rows object would be keyboard-only: the host's canvas
 * adapter paints no hit regions and its input listener forwards no mouse.
 */
import { jsx, isUiNode, type KeyEvent, type PasteEvent, type UiNode } from "@oh-my-pi/pi-tui";
import type { MouseEvent } from "@oh-my-pi/pi-tui/driver/contract";
import { defineRolePainter } from "@oh-my-pi/pi-tui/term/paint";
import { defineRoleWidget } from "@oh-my-pi/pi-tui/term/widgets";

/** Role of the board's canvas: the host keeps its own canvas painter and widget. */
const BOARD_ROLE = "viboard";

/** The board's pointer sink, carried in the canvas node's terminal facts. */
type MouseSink = (event: MouseEvent, row: number, col: number) => void;

/** What a board canvas carries; `term` is a terminal-only fact, outside the wire props. */
interface BoardCanvasProps {
  paint: (width: number) => readonly string[];
  term?: { mouse?: MouseSink };
}

/** A board canvas's props: the painter and widget only ever see nodes this module built. */
function boardProps(node: UiNode): BoardCanvasProps {
  return node.props() as BoardCanvasProps;
}

defineRolePainter("canvas", BOARD_ROLE, (node, cx) => {
  const rows = boardProps(node).paint(cx.width);
  // One hit over the whole board: every report inside it reaches the board's widget.
  return { rows, hits: [{ row: 0, col: 0, width: cx.width, height: rows.length, node, item: BOARD_ROLE }] };
});

defineRoleWidget("canvas", BOARD_ROLE, {
  mouse(node, mouse, at) {
    const sink = boardProps(node).term?.mouse;
    if (!sink) return false;
    sink(mouse, at.row, at.col);
    return true;
  },
});

export interface BoardNodeOptions {
  /** The board's rows at a width. */
  paint: (width: number) => readonly string[];
  /** A key the board's focused widget did not take; true keeps it from the host. */
  key: (key: KeyEvent) => boolean;
  paste: (paste: PasteEvent) => boolean;
  mouse: MouseSink;
}

/** The board's node: keys, pastes and pointer reports for the rows its paint draws. */
export function boardNode(options: BoardNodeOptions): UiNode {
  const node = jsx("canvas", {
    role: BOARD_ROLE,
    paint: options.paint,
    term: { mouse: options.mouse },
    onKey: options.key,
    onPaste: options.paste,
  });
  if (!isUiNode(node)) throw new TypeError("ViBoard: the board factory did not build a node");
  return node;
}
