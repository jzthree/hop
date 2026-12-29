import { memo, useSyncExternalStore } from "react";
import { relativeTime, shortRelativeTime } from "../utils/switcherModel";

// One clock for all visible timestamps. Only labels whose text changes redraw.
const listeners = new Set<() => void>();
let timer: number;
const tick = () => listeners.forEach((notify) => notify());
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  if (listeners.size === 1) {
    timer = window.setInterval(tick, 10_000);
    document.addEventListener("visibilitychange", tick);
  }
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    }
  };
};

type Props = {
  session: { lastActivityAt?: number; turnAt?: number };
  className?: string;
  compact?: boolean;
};

export const SessionActivity = memo(function SessionActivity({ session, className, compact }: Props) {
  // A parked session can retain its last completed turn after its PTY is gone.
  const at = session.lastActivityAt || session.turnAt || 0;
  const format = compact ? shortRelativeTime : relativeTime;
  const label = useSyncExternalStore(subscribe, () => format(at, Date.now()));
  const date = new Date(at);
  if (!(at > 0) || !Number.isFinite(date.getTime())) return null;
  const source = session.lastActivityAt ? "Last terminal activity" : "Last completed turn";
  const title = `${source} · ${date.toLocaleString()}`;
  return <time className={className} dateTime={date.toISOString()} title={title} aria-label={title}>{label}</time>;
});
