// hop's mark: the prompt sign as five dots in formation. The one in front
// takes the text colour; the others are agents. The app icon is the same
// drawing (macos/Resources/icon.svg).
export const HopMark = ({ size = 16 }: { size?: number }) => (
  <svg className="brand-mark" width={size} height={size} viewBox="14 5 77 90" aria-hidden="true">
    <circle cx="74" cy="50" r="13" fill="currentColor" />
    <circle cx="50.5" cy="29.5" r="11" fill="#a98bff" />
    <circle cx="50.5" cy="70.5" r="11" fill="#2fc4b2" />
    <circle cx="27" cy="16" r="9" fill="#ffb547" />
    <circle cx="27" cy="84" r="9" fill="#5b9bff" />
  </svg>
);
