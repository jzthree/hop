import type { Terminal } from "@xterm/xterm";

// xterm's IntersectionObserver stops drawing offscreen but keeps parsing
// output. While paused it also defers resizing the canvas. If the viewport
// syncs against the old height, Chrome can mistake a resize for scrolling
// up and stop following new output. Finish that resize in the same turn.
export function pauseCoveredTerminal(term: Terminal) {
  const core = (term as unknown as {
    _core?: { _renderService?: { _pausedResizeTask?: { flush(): void } } };
  })._core;
  const pending = core?._renderService?._pausedResizeTask;
  // If xterm changes this private hook, keep drawing as before.
  if (!term.element || typeof pending?.flush !== "function") return;
  term.onResize(() => pending.flush());
  term.element.classList.add("pause-when-covered");
}
