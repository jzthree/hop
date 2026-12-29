export type SessionMode = "terminal" | "chat";

export const SessionModeSwitch = ({ mode, onChange }: {
  mode: SessionMode | null;
  onChange: (mode: SessionMode) => void;
}) => (
  <div className="session-mode" role="group" aria-label="Session mode">
    {(["terminal", "chat"] as const).map((value) => {
      const label = value === "terminal" ? "Terminal" : "Chat";
      return (
        <button key={value} type="button" aria-label={label} aria-pressed={mode === value}
                title={label} onClick={() => onChange(value)}>
          <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor"
               strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {value === "terminal" ? <path d="m3.5 4.5 5 5-5 5 M10 15h6.5" /> :
              <path d="M6 3h8a3.5 3.5 0 0 1 3.5 3.5v5A3.5 3.5 0 0 1 14 15H9l-5 3v-3.7a3.5 3.5 0 0 1-1.5-2.8v-5A3.5 3.5 0 0 1 6 3Z" />}
          </svg>
          <span>{label}</span>
        </button>
      );
    })}
  </div>
);
