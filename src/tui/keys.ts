/** Input decoding: raw terminal bytes to keys, pastes and pointer reports. */
import type { MouseEvent } from "@oh-my-pi/pi-tui/driver/contract";

export { decodeInput } from "@oh-my-pi/pi-tui/driver/input/decoder";
export type { MouseEvent };

/** A pointer report in board cells: what the board's drag, click and wheel paths read. */
export interface BoardMouseEvent {
  row: number;
  col: number;
  leftClick: boolean;
  release: boolean;
  leftRelease: boolean;
  wheel: number | null;
  motion: boolean;
}

export function toBoardMouse(event: MouseEvent): BoardMouseEvent {
  return {
    row: event.row,
    col: event.col,
    leftClick: event.button === "left" && event.action === "press",
    release: event.action === "release",
    leftRelease: event.button === "left" && event.action === "release",
    wheel: event.button === "wheel-up" ? -1 : event.button === "wheel-down" ? 1 : null,
    motion: event.action === "move" || event.action === "drag",
  };
}
