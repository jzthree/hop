// When did the CONTENT of a terminal last change?
//
// lastActivityAt says when the program last wrote a byte, and a full-screen
// agent writes while it sits idle: Codex puts its cursor back once a minute
// (43 bytes, no text), and every agent redraws the same screen on a focus
// change or a resize. Sessions untouched for a day read "now" and sorted
// first. Here a change is a change of what the screen SAYS: spinners, clocks
// and counters of a full-screen app do not count, a redraw of the same words
// does not count, nor does going back to a screen shown a moment ago.

export type ScreenText = { text: string; fullScreen: boolean };
type ReadScreen = (callback: (screen: ScreenText | null) => void) => void;

// Output comes in bursts; the screen is read once per burst at most this often.
export const CONTENT_SETTLE_MS = 2_000;
// After a resize the app lays the same words out again for this long.
export const RESIZE_QUIET_MS = 4_000;
const REMEMBERED_SCREENS = 6;

// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)|\x1b[P_^X][\s\S]*?(?:\x1b\\|$)|\x1b\[[0-?]*[ -/]*(?:[@-~]|$)|\x1b[ -/]*[0-~]?|[\x00-\x1f\x7f]/g;

/** Whether a chunk of output puts any text on the screen at all. */
export const printsText = (data: string): boolean => /\S/.test(data.replace(ESCAPES, ""));

/** What a screen says, without what moves by itself. */
export const screenWords = ({ text, fullScreen }: ScreenText): string => (
  fullScreen
    ? text.replace(/[^\p{L}\n]+/gu, "")
    : text.replace(/[\u2800-\u28ff\s]+/gu, "")
);

export class ContentChange {
  /** ms of the last change seen; 0 = none seen since this host took the room. */
  changedAt: number;
  private seen: string[] = [];
  private lastTextAt = 0;
  private passedOver = 0;
  private quietUntil = 0;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  /** `readScreen` answers null when there is no screen model: then any text counts. */
  constructor(private readScreen: ReadScreen, private now: () => number, startedAt = 0) {
    this.changedAt = startedAt;
  }

  /** The screen as it is now is nothing new (a room taken over from the last host). */
  baseline() {
    this.quietUntil = this.now() + RESIZE_QUIET_MS;
    this.schedule();
  }

  resized() {
    this.quietUntil = this.now() + RESIZE_QUIET_MS;
    this.schedule();
  }

  output(data: string) {
    if (!printsText(data)) return;
    this.lastTextAt = this.now();
    this.schedule();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule() {
    if (this.timer || this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.look();
    }, CONTENT_SETTLE_MS);
    this.timer.unref?.();
  }

  private look() {
    const at = this.lastTextAt;
    const quiet = this.now() < this.quietUntil;
    this.readScreen((screen) => {
      if (this.stopped) return;
      if (!screen) {
        // Text of a relayout is passed over for good: there is no screen to know it by later.
        if (quiet) this.passedOver = at;
        else if (at > this.changedAt && at > this.passedOver) this.changedAt = at;
        return;
      }
      const words = screenWords(screen);
      const known = this.seen.indexOf(words);
      if (known >= 0) this.seen.splice(known, 1);
      else if (!quiet && at > this.changedAt) this.changedAt = at;
      this.seen.push(words);
      if (this.seen.length > REMEMBERED_SCREENS) this.seen.shift();
      // The last read of a quiet spell must see the finished layout.
      if (quiet) this.schedule();
    });
  }
}
