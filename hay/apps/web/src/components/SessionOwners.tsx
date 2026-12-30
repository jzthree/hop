import type { OwnerFilter, Partner } from "../utils/partnerRoster";

export const SessionOwners = ({ partners, filter }: { partners: Partner[]; filter: OwnerFilter }) => {
  if (!partners.length) return null;
  const choices = [
    ["", "All", "Everyone's sessions"],
    ["mine:", "Mine", "Only the sessions on your own computers"],
    ["shared:", "Shared", "Sessions shared with you"],
    ...partners.map((p) => [p.name, p.name, `${p.name}'s sessions, and yours shared with them`])
  ];
  return (
    <div className="rail-hops" role="radiogroup" aria-label="Whose sessions">
      {choices.map(([value, label, title]) => (
        <button key={value} type="button" role="radio" aria-checked={filter.owner === value} className={filter.owner === value ? "on" : ""}
                onClick={() => filter.pick(value)} title={title}>{label}</button>
      ))}
    </div>
  );
};
