import { markGrid, wedgePath, type AccountMark, type Pie } from "../utils/usage";

// One account's pies (pellet's mark, inside hop): a colored rim, the used
// share as a wedge from 12 o'clock. Claude's two overlap — amber for its
// account-wide limits, orchid for Fable's — the smaller drawn on top and a
// little inset so equal shares still show both. A dashed rim: no usage
// known; muted: the last reading, or signed out.

const color = (agent: AccountMark["agent"], kind: Pie["kind"]) =>
  agent === "codex" ? "var(--use-codex)" : agent === "antigravity" ? "var(--use-agy)" : kind === "scoped" ? "var(--use-fable)" : "var(--use-claude)";

export const AccountPies = ({ mark, cx, cy, r }: { mark: AccountMark; cx: number; cy: number; r: number }) => {
  const muted = mark.state !== "ok";
  const pies = [...mark.pies].sort((a, b) => b.percent - a.percent);
  const rim = color(mark.agent, mark.pies[0]?.kind || "overall");
  const sw = Math.max(0.7, r / 6);
  return (
    <g opacity={muted ? 0.45 : 1}>
      <circle cx={cx} cy={cy} r={r} fill="var(--use-well)" stroke={rim} strokeWidth={sw}
              strokeDasharray={mark.state === "unread" || mark.state === "out" ? `${r / 2.2} ${r / 3}` : undefined} />
      {pies.map((p, i) => {
        const inset = i === 0 ? 0 : Math.max(0.6, r * 0.16);
        const d = wedgePath(cx, cy, r - inset, p.percent);
        return d ? <path key={p.kind} d={d} fill={color(mark.agent, p.kind)} stroke={i ? "var(--use-well)" : "none"} strokeWidth={i ? sw * 0.6 : 0} /> : null;
      })}
      {mark.state === "stale" && <line x1={cx - r * 0.7} y1={cy + r * 0.7} x2={cx + r * 0.7} y2={cy - r * 0.7} stroke="var(--ink-muted)" strokeWidth={sw} />}
    </g>
  );
};

/** One account, alone (the panel's rows). */
export const AccountPie = ({ mark, size = 26 }: { mark: AccountMark; size?: number }) => (
  <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" className="use-pie">
    <AccountPies mark={mark} cx={size / 2} cy={size / 2} r={size / 2 - 1.5} />
  </svg>
);

/** Every account at once, up to nine (the phone drawer's Usage row; hop for Mac draws its own in the menu bar). */
export const UsageMark = ({ marks, size = 20 }: { marks: AccountMark[]; size?: number }) => {
  const shown = marks.slice(0, 9);
  if (!shown.length) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="8" /><path d="M12 4v8l6 4" />
      </svg>
    );
  }
  const { cols, rows } = markGrid(shown.length);
  const cell = size / Math.max(cols, rows);
  const offX = (size - cols * cell) / 2, offY = (size - rows * cell) / 2;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" className="use-mark">
      {shown.map((m, i) => {
        const c = i % cols, row = Math.floor(i / cols);
        return <AccountPies key={m.dir} mark={m} cx={offX + cell * (c + 0.5)} cy={offY + cell * (row + 0.5)} r={cell / 2 - 0.6} />;
      })}
    </svg>
  );
};
