import { useEffect, useRef, useState } from "react";
import { useFrameHistory } from "../utils/frameHistory";
import { useFrameFind } from "./FrameFind";

// An app in the sidebar: a local web server shown through hop (`hop port`)
// that its person pinned (`hop pin`, lib/pinned-apps.js) — a wiki, a
// dashboard — read inside hop, beside the sessions. Its frame stays loaded
// once opened (App keeps the page mounted, hidden): coming back to it is
// where you left it, a draft and a scroll position included.

export type PinnedApp = { name: string; label: string; target: string; port?: number };

type Props = {
  app: PinnedApp;
  shown: boolean;
  placement: "page" | "sheet";
  onClose: () => void;
  onUnpin: () => void;
};

export const AppPage = ({ app, shown, placement, onClose, onUnpin }: Props) => {
  const sheet = placement === "sheet";
  const [reloadN, setReloadN] = useState(0);
  const [confirmUnpin, setConfirmUnpin] = useState(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const trail = useFrameHistory(frameRef);
  // ⌘F / Ctrl+F finds in the app's page (the Mac app has no find of its own).
  const find = useFrameFind(frameRef);
  // Shown: the keys go to the app. Hidden again: the question is forgotten.
  useEffect(() => {
    if (shown) frameRef.current?.focus({ preventScroll: true });
    else setConfirmUnpin(false);
  }, [shown, reloadN]);
  return (
    <div className={"place-page app-page" + (sheet ? " sheet" : "")} role={sheet ? "dialog" : "region"} aria-label={app.label} hidden={!shown}>
      <header className="place-head app-page-head">
        <span className="place-title">{app.label}</span>
        <span className="app-page-note">{app.port ? `a server on this computer, port ${app.port}` : "a server on this computer"}</span>
        <span className="place-spacer" />
        {confirmUnpin ? (
          <>
            <span className="app-page-note">Take {app.label} off the sidebar? It stays in Views.</span>
            <button type="button" className="views-act" onClick={onUnpin}>Take it off</button>
            <button type="button" className="views-act" onClick={() => setConfirmUnpin(false)}>Keep</button>
          </>
        ) : (
          <>
            <button type="button" className="views-act" title="Back in this app" aria-label={`Back in ${app.label}`} disabled={!trail.back} onClick={() => trail.go(-1)}>‹</button>
            <button type="button" className="views-act" title="Forward in this app" aria-label={`Forward in ${app.label}`} disabled={!trail.forward} onClick={() => trail.go(1)}>›</button>
            <button type="button" className="views-act" title="Load it again" aria-label={`Reload ${app.label}`} onClick={() => setReloadN((n) => n + 1)}>↻</button>
            <a className="views-act" href={app.target} target="_blank" rel="noreferrer" title="Open in its own tab" aria-label={`Open ${app.label} in its own tab`}>↗</a>
            <button type="button" className="views-act" title="Take it off the sidebar" onClick={() => setConfirmUnpin(true)}>Unpin</button>
          </>
        )}
        <button type="button" className="views-close" aria-label={`Close ${app.label}`} onClick={onClose}>×</button>
      </header>
      <div className="app-page-body">
      <iframe
        ref={frameRef}
        key={reloadN}
        className="app-page-frame"
        src={app.target}
        title={app.label}
        onLoad={() => { trail.onLoad(); find.onLoad(); }}
        // As Views frames a live server: its own scripts, forms and downloads.
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads allow-modals"
        allow="clipboard-read; clipboard-write"
      />
      {find.bar}
      </div>
    </div>
  );
};
