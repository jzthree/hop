import type { SessionBadge } from "../utils/switcherModel";

// The lines other programs put on a session (hop badge): a job monitor's
// "6 running · 2 queued", CI's "build red". One small chip each, coloured by
// its tone; a chip with a link opens it without opening the session.
export function SessionBadges({ badges, className }: { badges?: SessionBadge[]; className?: string }) {
  if (!badges || !badges.length) return null;
  return (
    <div className={`session-badges${className ? " " + className : ""}`}>
      {badges.map((b) => {
        const cls = `session-badge${b.tone ? " tone-" + b.tone : ""}`;
        const title = `${b.text} (${b.key})`;
        return b.link ? (
          <a key={b.key} className={cls} title={title} href={b.link} target="_blank" rel="noopener noreferrer"
             onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
            {b.text}
          </a>
        ) : (
          <span key={b.key} className={cls} title={title}>{b.text}</span>
        );
      })}
    </div>
  );
}

/** The badges as plain text, for a tooltip: one per line. */
export function badgesTitle(badges?: SessionBadge[]): string {
  return (badges || []).map((b) => b.text).join("\n");
}
