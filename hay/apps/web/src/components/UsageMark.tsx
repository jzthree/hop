import { markGrid, waterPath, type AccountMark, type Pie } from "../utils/usage";

// One account's mark (pellet's, inside hop): a circle that is full while
// the account has all its usage left and empties as it is used, the water's
// area the share left. Claude's two limits split it down the middle — amber
// on the left for its account-wide limits, orchid on the right for Fable's —
// each half holding its own share. A dashed rim: no usage known; muted: the
// last reading, or signed out.

const color = (agent: AccountMark["agent"], kind: Pie["kind"]) =>
  agent === "codex" ? "var(--use-codex)" : agent === "antigravity" ? "var(--use-agy)" : kind === "scoped" ? "var(--use-fable)" : "var(--use-claude)";

export const AccountPies = ({ mark, cx, cy, r }: { mark: AccountMark; cx: number; cy: number; r: number }) => {
  const muted = mark.state !== "ok";
  const overall = mark.pies.find((p) => p.kind === "overall") || null;
  const scoped = mark.pies.find((p) => p.kind === "scoped") || null;
  const rim = color(mark.agent, mark.pies[0]?.kind || "overall");
  const sw = Math.max(0.7, r / 6);
  const inner = Math.max(0.5, r - sw / 2);
  const left = (p: Pie) => 100 - Math.max(0, Math.min(100, p.percent));
  const water: { kind: Pie["kind"]; d: string }[] = overall && scoped
    ? [{ kind: "overall", d: waterPath(cx, cy, inner, left(overall), "left") }, { kind: "scoped", d: waterPath(cx, cy, inner, left(scoped), "right") }]
    : mark.pies[0] ? [{ kind: mark.pies[0].kind, d: waterPath(cx, cy, inner, left(mark.pies[0])) }] : [];
  return (
    <g opacity={muted ? 0.45 : 1}>
      <circle cx={cx} cy={cy} r={r} fill="var(--use-well)" />
      {water.map((w) => (w.d ? <path key={w.kind} d={w.d} fill={color(mark.agent, w.kind)} /> : null))}
      {overall && scoped && <line x1={cx} y1={cy - inner} x2={cx} y2={cy + inner} stroke="var(--use-well)" strokeWidth={Math.max(0.5, sw * 0.6)} />}
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={rim} strokeWidth={sw}
              strokeDasharray={mark.state === "unread" || mark.state === "out" ? `${r / 2.2} ${r / 3}` : undefined} />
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
