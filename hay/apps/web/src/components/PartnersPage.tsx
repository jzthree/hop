import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { AutoGrowTextarea } from "./AutoGrowTextarea";

// Unified Connected Hops workspace:
//  - Your own machines (This machine + linked machines via lib/machines.js):
//    full terminal & chat access, session list, quick messaging, and add/link controls.
//  - Partner hops (lib/partners.js):
//    clearly labeled as a collaborator's hop (sealed boundary), showing sessions they
//    shared with you, inline messaging, share/unshare toggles, pause/remove, and invite/accept.
// Both use the same single-row compact layout: sessions sit on one clean row and
// expand an inline composer only when messaging, then fold back to one row once sent.

export type PartnerSharedLocal = {
  internalName: string;
  name: string;
  about: string;
};

export type PartnerInfo = {
  name: string;
  url: string | null;
  paired: boolean;
  sealed?: boolean;
  paused: boolean;
  safety: string | null;
  createdAt?: number;
  pairedAt?: number | null;
  shared: PartnerSharedLocal[];
};

export type PartnerRemoteSession = {
  name: string;
  about?: string;
  agent?: string | null;
  running: boolean;
  presence: "free" | "busy" | "offline";
};

export type LinkedMachine = {
  name: string;
  connected: boolean;
  since?: number | null;
  sessions?: number | null;
};

export type OutboundMachineLink = {
  url: string;
  as: string | null;
};

export type LocalSessionLite = {
  name: string;
  displayName?: string;
  internalName?: string;
  agent?: string | null;
  agentPhase?: "working" | "done" | null;
  active?: boolean;
  live?: boolean;
  type?: string;
  machine?: string;
  tagline?: string;
  cwd?: string;
};

export type NodeSelection =
  | { kind: "self" }
  | { kind: "machine"; name: string }
  | { kind: "partner"; name: string };

type Props = {
  placement: "page" | "sheet";
  sessions: LocalSessionLite[];
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenSession?: (key: string) => void;
  onChanged?: () => void;
  initialSelected?: NodeSelection | null;
  /** Tests: inject initial data without network fetches. */
  initialPartners?: PartnerInfo[];
  initialRemote?: Record<string, PartnerRemoteSession[]>;
  initialMachines?: LinkedMachine[];
  initialLink?: OutboundMachineLink | null;
};

const AGENT_LABEL: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity"
};

const stripMachineSuffix = (label: string, machine?: string) => {
  if (!machine) return label;
  const suffix = ` (${machine})`;
  return label.endsWith(suffix) ? label.slice(0, -suffix.length) : label;
};

const postJson = async (url: string, body: unknown) => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(data.error || `Request failed (${res.status})`));
  return data;
};

const defaultSelection = (
  initial: NodeSelection | null | undefined,
  partners: PartnerInfo[],
  machines: LinkedMachine[]
): NodeSelection => {
  if (initial) return initial;
  if (partners.length > 0) return { kind: "partner", name: partners[0].name };
  if (machines.length > 0) return { kind: "machine", name: machines[0].name };
  return { kind: "self" };
};

export const PartnersPage = ({
  placement,
  sessions,
  onClose,
  onOpenSettings,
  onOpenSession,
  onChanged,
  initialSelected,
  initialPartners,
  initialRemote,
  initialMachines,
  initialLink
}: Props) => {
  const [partners, setPartners] = useState<PartnerInfo[]>(initialPartners ?? []);
  const [machines, setMachines] = useState<LinkedMachine[]>(initialMachines ?? []);
  const [link, setLink] = useState<OutboundMachineLink | null>(initialLink ?? null);
  const [loading, setLoading] = useState(!initialPartners && !initialMachines);
  const [selected, setSelected] = useState<NodeSelection>(() =>
    defaultSelection(initialSelected, initialPartners ?? [], initialMachines ?? [])
  );
  const [remoteByPartner, setRemoteByPartner] = useState<Record<string, PartnerRemoteSession[]>>(initialRemote ?? {});
  const [remoteErr, setRemoteErr] = useState<Record<string, string>>({});
  const [remoteLoading, setRemoteLoading] = useState<Record<string, boolean>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [openComposer, setOpenComposer] = useState<string | null>(null);
  const [sharePickerOpen, setSharePickerOpen] = useState(false);
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Header action drawers: add/link your own machine OR invite/accept a partner hop.
  const [drawer, setDrawer] = useState<null | "machine-add" | "machine-join" | "partner-invite" | "partner-accept">(null);
  const [newMachineName, setNewMachineName] = useState("");
  const [machineCommand, setMachineCommand] = useState<string | null>(null);
  const [joinText, setJoinText] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [acceptCode, setAcceptCode] = useState("");
  const [acceptName, setAcceptName] = useState("");

  // Per-machine new session form & partner share controls
  const [newSessName, setNewSessName] = useState("");
  const [creatingSess, setCreatingSess] = useState(false);
  const [shareBusy, setShareBusy] = useState<string | null>(null);
  const [shareAbout, setShareAbout] = useState("");

  useEffect(() => {
    if (initialSelected) setSelected(initialSelected);
  }, [initialSelected]);

  const loadAll = useCallback(async () => {
    try {
      const [pr, mr] = await Promise.all([
        fetch("/api/partners", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch("/api/machines", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      ]);
      const nextPartners: PartnerInfo[] = pr && Array.isArray(pr.partners) ? pr.partners : [];
      const nextMachines: LinkedMachine[] = mr && Array.isArray(mr.machines) ? mr.machines : [];
      if (pr && Array.isArray(pr.partners)) setPartners(nextPartners);
      if (mr && Array.isArray(mr.machines)) {
        setMachines(nextMachines);
        setLink(mr.link || null);
      }
      setSelected((prev) => {
        if (prev.kind === "partner" && nextPartners.some((p) => p.name === prev.name)) return prev;
        if (prev.kind === "machine" && nextMachines.some((m) => m.name === prev.name)) return prev;
        if (prev.kind === "self") {
          if (!initialSelected && nextPartners.length > 0) return { kind: "partner", name: nextPartners[0].name };
          if (!initialSelected && nextMachines.length > 0) return { kind: "machine", name: nextMachines[0].name };
          return prev;
        }
        return defaultSelection(null, nextPartners, nextMachines);
      });
    } finally {
      setLoading(false);
    }
  }, [initialSelected]);

  const loadRemoteSessions = useCallback(async (partnerName: string) => {
    setRemoteLoading((prev) => ({ ...prev, [partnerName]: true }));
    setRemoteErr((prev) => { const n = { ...prev }; delete n[partnerName]; return n; });
    try {
      const res = await fetch(`/api/partners/sessions?partner=${encodeURIComponent(partnerName)}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({})) as { sessions?: PartnerRemoteSession[]; error?: string };
      if (!res.ok) throw new Error(data.error || `Could not reach ${partnerName}`);
      setRemoteByPartner((prev) => ({ ...prev, [partnerName]: Array.isArray(data.sessions) ? data.sessions : [] }));
    } catch (e) {
      setRemoteErr((prev) => ({ ...prev, [partnerName]: (e as Error).message }));
    } finally {
      setRemoteLoading((prev) => ({ ...prev, [partnerName]: false }));
    }
  }, []);

  useEffect(() => {
    if (initialPartners || initialMachines) return;
    void loadAll();
  }, [loadAll, initialPartners, initialMachines]);

  const activePartner = useMemo(
    () => (selected.kind === "partner" ? partners.find((p) => p.name === selected.name) ?? null : null),
    [partners, selected]
  );

  const activeMachine = useMemo(
    () => (selected.kind === "machine" ? machines.find((m) => m.name === selected.name) ?? null : null),
    [machines, selected]
  );

  useEffect(() => {
    if (!activePartner || !activePartner.paired || activePartner.paused) return;
    if (initialRemote && initialRemote[activePartner.name]) return;
    void loadRemoteSessions(activePartner.name);
  }, [activePartner?.name, activePartner?.paired, activePartner?.paused, loadRemoteSessions, initialRemote]);

  const localSessions = useMemo(
    () => sessions.filter((s) => s.type !== "port" && !s.machine && s.live !== false && s.active !== false),
    [sessions]
  );

  const machineSessionsMap = useMemo(() => {
    const m = new Map<string, LocalSessionLite[]>();
    for (const s of sessions) {
      if (s.type === "port" || !s.machine) continue;
      const arr = m.get(s.machine) || [];
      arr.push(s);
      m.set(s.machine, arr);
    }
    return m;
  }, [sessions]);

  const sendMessage = async (targetKey: string, label: string, partnerName?: string) => {
    const text = (drafts[targetKey] || "").trim();
    if (!text || sendingTo) return;
    setSendingTo(targetKey);
    setError(null);
    setNotice(null);
    try {
      const r = await postJson("/api/sessions/send", { name: targetKey, text });
      setDrafts((prev) => ({ ...prev, [targetKey]: "" }));
      setOpenComposer((cur) => (cur === targetKey ? null : cur));
      setNotice(
        r.status === "queued"
          ? `Queued for ${label} (delivers when its turn ends).`
          : r.waiting && partnerName
            ? `Sent to ${label} — waiting for ${partnerName} to approve your first message.`
            : `Sent to ${label}.`
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSendingTo(null);
    }
  };

  // --- Own machine actions ---
  const submitAddMachine = async (e: FormEvent) => {
    e.preventDefault();
    const clean = newMachineName.trim().toLowerCase();
    if (!clean) return;
    setError(null);
    setNotice(null);
    try {
      const r = await postJson("/api/machines/add", { name: clean });
      if (typeof r.command === "string") setMachineCommand(r.command);
      setNewMachineName("");
      await loadAll();
      setSelected({ kind: "machine", name: clean });
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const submitJoinMachine = async (e: FormEvent) => {
    e.preventDefault();
    const m = joinText.trim().match(/(https?:\/\/\S+)\s+(hopm_\S+)/);
    if (!m) {
      setError("Paste the full command your other hop printed: hop machine join https://… hopm_…");
      return;
    }
    setError(null);
    setNotice(null);
    try {
      await postJson("/api/machines/join", { url: m[1], token: m[2] });
      setJoinText("");
      setDrawer(null);
      setNotice("Linking this machine…");
      await loadAll();
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const leaveOutboundLink = async () => {
    if (!link || !window.confirm(`Stop linking this machine to ${link.url}?`)) return;
    setError(null);
    try {
      await postJson("/api/machines/leave", {});
      await loadAll();
      setNotice(`Stopped linking to ${link.url}.`);
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const removeMachine = async (m: LinkedMachine) => {
    if (!window.confirm(`Remove your machine "${m.name}"? Its link is cut and its token stops working; its own hop and sessions stay untouched.`)) return;
    setError(null);
    try {
      await postJson("/api/machines/remove", { name: m.name });
      await loadAll();
      setNotice(`Removed ${m.name}.`);
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const createMachineSession = async (e: FormEvent, machineName: string) => {
    e.preventDefault();
    const clean = newSessName.trim();
    if (!clean || creatingSess) return;
    setCreatingSess(true);
    setError(null);
    setNotice(null);
    try {
      const made = await postJson("/api/machines/sessions", { machine: machineName, name: clean });
      setNewSessName("");
      onChanged?.();
      setNotice(`Started ${clean} on ${machineName}.`);
      const openKey = typeof made.internalName === "string" ? made.internalName : typeof made.name === "string" ? made.name : null;
      if (openKey && onOpenSession) onOpenSession(openKey);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCreatingSess(false);
    }
  };

  // --- Partner hop actions ---
  const toggleShare = async (partnerName: string, internalName: string, on: boolean) => {
    setShareBusy(internalName);
    setError(null);
    setNotice(null);
    try {
      await postJson("/api/partners/share", {
        session: internalName,
        partner: partnerName,
        on,
        ...(on && shareAbout.trim() ? { about: shareAbout.trim() } : {})
      });
      await loadAll();
      onChanged?.();
      setNotice(on ? `Shared with ${partnerName}.` : `Unshared from ${partnerName}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setShareBusy(null);
    }
  };

  const shareAllActive = async (partnerName: string, on: boolean) => {
    setShareBusy("__all__");
    setError(null);
    setNotice(null);
    try {
      const r = await postJson("/api/partners/share", { all: true, partner: partnerName, on });
      await loadAll();
      onChanged?.();
      setNotice(on ? `Shared ${r.count ?? ""} active sessions with ${partnerName}.` : `Unshared all sessions from ${partnerName}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setShareBusy(null);
    }
  };

  const togglePause = async (p: PartnerInfo) => {
    setError(null);
    setNotice(null);
    try {
      await postJson("/api/partners/pause", { name: p.name, paused: !p.paused });
      await loadAll();
      onChanged?.();
      setNotice(p.paused ? `Resumed ${p.name}.` : `Paused ${p.name}.`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const removePartner = async (p: PartnerInfo) => {
    if (!window.confirm(`Remove partner "${p.name}"? Their messages will be refused and all shares with them cleared.`)) return;
    setError(null);
    try {
      await postJson("/api/partners/remove", { name: p.name });
      await loadAll();
      onChanged?.();
      setNotice(`Removed ${p.name}.`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const submitInvite = async (e: FormEvent) => {
    e.preventDefault();
    const clean = inviteName.trim().toLowerCase();
    if (!clean) return;
    setError(null);
    setNotice(null);
    try {
      const r = await postJson("/api/partners/invite", { name: clean });
      if (typeof r.code === "string") setInviteCode(r.code);
      await loadAll();
      onChanged?.();
      setSelected({ kind: "partner", name: clean });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const submitAccept = async (e: FormEvent) => {
    e.preventDefault();
    if (!acceptCode.trim()) return;
    setError(null);
    setNotice(null);
    try {
      const r = await postJson("/api/partners/accept", {
        code: acceptCode.trim(),
        ...(acceptName.trim() ? { name: acceptName.trim().toLowerCase() } : {})
      });
      setAcceptCode("");
      setAcceptName("");
      setDrawer(null);
      await loadAll();
      onChanged?.();
      if (typeof r.name === "string") setSelected({ kind: "partner", name: r.name });
      setNotice(`Paired with ${r.name || "partner"}.`);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const copyText = (text: string, what: string) => {
    navigator.clipboard?.writeText(text).then(() => setNotice(`Copied ${what}.`), () => {});
  };

  const renderOwnSessionRow = (s: LocalSessionLite, machineName?: string) => {
    const key = s.internalName || s.name;
    const rawLabel = s.displayName || s.name;
    const label = stripMachineSuffix(rawLabel, machineName);
    const status = s.agentPhase === "working" ? "working" : s.active === false ? "idle" : "active";
    const dot = s.agentPhase === "working" ? "pr-busy" : s.active === false ? "" : "pr-free";
    const composerOpen = openComposer === key;
    const subtitle = s.tagline || s.cwd;

    return (
      <div key={key} className={"partners-remote-card own-card" + (composerOpen ? " expanded" : "")}>
        <div className="partners-remote-top">
          <span className={`partners-dot ${dot}`} />
          <strong className="partners-session-name">{label}</strong>
          <span className={"partners-owner-pill " + (machineName ? "own" : "self")}>
            {machineName ? `Your machine · ${machineName}` : "This machine"}
          </span>
          {s.agent && <span className="partners-agent-pill">{AGENT_LABEL[s.agent] || s.agent}</span>}
          {subtitle && <span className="partners-inline-about" title={subtitle}>{subtitle}</span>}
          <span className="partners-presence">{status}</span>
          <button
            type="button"
            className={"partners-btn compact" + (composerOpen ? " active" : "")}
            aria-expanded={composerOpen}
            onClick={() => setOpenComposer(composerOpen ? null : key)}
          >
            Message
          </button>
          {onOpenSession && (
            <button type="button" className="partners-btn compact" onClick={() => onOpenSession(key)}>
              Open
            </button>
          )}
        </div>
        {composerOpen && (
          <div className="partners-send-row">
            <AutoGrowTextarea
              autoFocus
              maxHeight={140}
              value={drafts[key] || ""}
              onChange={(e) => setDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === "Escape") { e.preventDefault(); setOpenComposer(null); return; }
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  if (window.matchMedia?.("(pointer: coarse)").matches && !e.metaKey && !e.ctrlKey) return;
                  e.preventDefault();
                  void sendMessage(key, label);
                }
              }}
              placeholder={`Message ${label}…`}
              disabled={sendingTo === key}
            />
            <button
              type="button"
              className="partners-btn primary"
              disabled={!(drafts[key] || "").trim() || sendingTo === key}
              onClick={() => void sendMessage(key, label)}
            >
              {sendingTo === key ? "…" : "Send"}
            </button>
          </div>
        )}
      </div>
    );
  };

  const machineDrawerOpen = drawer === "machine-add" || drawer === "machine-join";
  const partnerDrawerOpen = drawer === "partner-invite" || drawer === "partner-accept";

  return (
    <div className={"place-page partners-page" + (placement === "sheet" ? " sheet" : "")} role="region" aria-label="Machines and partners">
      <header className="partners-head">
        <div className="partners-head-left">
          <span className="partners-title">Machines &amp; Partners</span>
          <span className="partners-sub">Your linked machines &amp; collaborators’ partner hops</span>
        </div>
        <div className="partners-head-right">
          <button
            type="button"
            className={"partners-btn" + (machineDrawerOpen ? " active" : "")}
            onClick={() => { setMachineCommand(null); setDrawer(machineDrawerOpen ? null : "machine-add"); }}
          >
            + Machine
          </button>
          <button
            type="button"
            className={"partners-btn" + (partnerDrawerOpen ? " active" : "")}
            onClick={() => { setInviteCode(null); setDrawer(partnerDrawerOpen ? null : "partner-invite"); }}
          >
            + Partner
          </button>
          <button type="button" className="views-close" aria-label="Close" onClick={onClose}>×</button>
        </div>
      </header>

      {error && <div className="partners-banner err" role="alert">{error}</div>}
      {notice && <div className="partners-banner ok" role="status">{notice}</div>}

      {machineDrawerOpen && (
        <div className="partners-pair-box">
          <div className="partners-mode-tabs" role="tablist" aria-label="Machine linking">
            <button type="button" role="tab" aria-selected={drawer === "machine-add"}
                    className={drawer === "machine-add" ? "on" : ""}
                    onClick={() => setDrawer("machine-add")}>
              Add your machine
            </button>
            <button type="button" role="tab" aria-selected={drawer === "machine-join"}
                    className={drawer === "machine-join" ? "on" : ""}
                    onClick={() => setDrawer("machine-join")}>
              Link this machine to another hop
            </button>
          </div>
          {drawer === "machine-add" ? (
            <form onSubmit={submitAddMachine} className="partners-drawer-form">
              <p>Link another computer you own (like a workstation or lab PC) so its sessions appear alongside yours with full terminal &amp; chat access.</p>
              <div className="partners-pair-row">
                <input
                  value={newMachineName}
                  maxLength={31}
                  onChange={(e) => setNewMachineName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                  placeholder="machine name (e.g. office-pc)"
                  aria-label="Machine name"
                />
                <button type="submit" className="partners-btn primary" disabled={!newMachineName.trim()}>
                  Generate join command
                </button>
              </div>
              {machineCommand && (
                <div className="partners-code-box">
                  <code>{machineCommand}</code>
                  <button type="button" className="partners-btn" onClick={() => copyText(machineCommand, "join command")}>Copy</button>
                </div>
              )}
            </form>
          ) : (
            <form onSubmit={submitJoinMachine} className="partners-drawer-form">
              <p>Paste the <code>hop machine join …</code> command generated on your main hop.</p>
              <div className="partners-pair-row">
                <input
                  value={joinText}
                  onChange={(e) => setJoinText(e.target.value)}
                  placeholder="hop machine join https://… hopm_…"
                  aria-label="Join command"
                />
                <button type="submit" className="partners-btn primary" disabled={!joinText.trim()}>Link</button>
              </div>
            </form>
          )}
        </div>
      )}

      {partnerDrawerOpen && (
        <div className="partners-pair-box">
          <div className="partners-mode-tabs" role="tablist" aria-label="Partner pairing">
            <button type="button" role="tab" aria-selected={drawer === "partner-invite"}
                    className={drawer === "partner-invite" ? "on" : ""}
                    onClick={() => setDrawer("partner-invite")}>
              Create invite code
            </button>
            <button type="button" role="tab" aria-selected={drawer === "partner-accept"}
                    className={drawer === "partner-accept" ? "on" : ""}
                    onClick={() => setDrawer("partner-accept")}>
              Accept invite code
            </button>
          </div>
          {drawer === "partner-invite" ? (
            <form onSubmit={submitInvite} className="partners-drawer-form">
              <p>Create a one-time code for another person’s hop. Sealed boundary: they can message only the sessions you explicitly share.</p>
              <div className="partners-pair-row">
                <input
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder="partner name"
                  aria-label="Partner name"
                />
                <button type="submit" className="partners-btn primary" disabled={!inviteName.trim()}>Generate code</button>
              </div>
              {inviteCode && (
                <div className="partners-code-box">
                  <code>{inviteCode}</code>
                  <button type="button" className="partners-btn" onClick={() => copyText(inviteCode, "invite code")}>Copy</button>
                </div>
              )}
            </form>
          ) : (
            <form onSubmit={submitAccept} className="partners-drawer-form">
              <p>Paste the one-time <code>hopi_…</code> code from your collaborator.</p>
              <div className="partners-pair-row">
                <input value={acceptCode} onChange={(e) => setAcceptCode(e.target.value)}
                       placeholder="hopi_…" aria-label="Invite code" />
                <input value={acceptName} onChange={(e) => setAcceptName(e.target.value)}
                       placeholder="nickname (optional)" aria-label="Partner nickname" />
                <button type="submit" className="partners-btn primary" disabled={!acceptCode.trim()}>Pair</button>
              </div>
            </form>
          )}
        </div>
      )}

      <div className="partners-body">
        <aside className="partners-rail">
          <div className="partners-sec-label">
            Your machines ({1 + machines.length})
          </div>
          <button
            type="button"
            className={"partners-rail-row own" + (selected.kind === "self" ? " on" : "")}
            onClick={() => setSelected({ kind: "self" })}
          >
            <span className="partners-dot on" />
            <span className="partners-rail-name">This machine</span>
            <span className="partners-owner-pill self compact">Yours</span>
            <span className="partners-rail-meta">{localSessions.length}</span>
          </button>
          {machines.map((m) => {
            const count = machineSessionsMap.get(m.name)?.length ?? m.sessions ?? 0;
            return (
              <button
                key={m.name}
                type="button"
                className={"partners-rail-row own" + (selected.kind === "machine" && selected.name === m.name ? " on" : "")}
                onClick={() => setSelected({ kind: "machine", name: m.name })}
              >
                <span className={"partners-dot" + (m.connected ? " on" : "")} />
                <span className="partners-rail-name">{m.name}</span>
                <span className="partners-owner-pill own compact">Yours</span>
                <span className="partners-rail-meta">
                  {m.connected ? `${count}` : "offline"}
                </span>
              </button>
            );
          })}

          <div className="partners-sec-label" style={{ marginTop: 18 }}>
            Partner hops ({partners.length})
          </div>
          {loading ? (
            <p className="partners-muted">Loading…</p>
          ) : partners.length === 0 ? (
            <p className="partners-muted">No partner hops paired yet. Use <strong>+ Partner</strong> to invite or pair with a collaborator’s hop.</p>
          ) : (
            partners.map((p) => (
              <button
                key={p.name}
                type="button"
                className={"partners-rail-row partner" + (selected.kind === "partner" && selected.name === p.name ? " on" : "")}
                onClick={() => { setSelected({ kind: "partner", name: p.name }); setSharePickerOpen(false); }}
              >
                <span className={"partners-dot" + (p.paused ? " paused" : p.paired ? " on" : "")} />
                <span className="partners-rail-name">{p.name}</span>
                <span className="partners-owner-pill partner compact">Partner</span>
                <span className="partners-rail-meta">
                  {p.paused ? "paused" : p.paired ? `${p.shared.length}` : "pending"}
                </span>
              </button>
            ))
          )}

          <button type="button" className="partners-link-btn" onClick={onOpenSettings}>
            Machine &amp; hop settings →
          </button>
        </aside>

        <main className="partners-main">
          {selected.kind === "self" && (
            <>
              <div className="partners-detail-head">
                <div>
                  <div className="partners-detail-title-row">
                    <h3>This machine</h3>
                    <span className="partners-owner-pill self">Your machine · Local host</span>
                  </div>
                  <div className="partners-detail-meta">
                    <span>Full terminal &amp; chat access</span>
                    {link && (
                      <span>
                        Also linked to <strong>{link.url.replace(/^https?:\/\//, "")}</strong>{link.as ? ` as ${link.as}` : ""}
                      </span>
                    )}
                  </div>
                </div>
                <div className="partners-detail-actions">
                  <button type="button" className="partners-btn" onClick={() => { void loadAll(); onChanged?.(); }}>
                    Refresh
                  </button>
                  {link && (
                    <button type="button" className="partners-btn danger" onClick={() => void leaveOutboundLink()}>
                      Stop linking
                    </button>
                  )}
                  <button type="button" className="partners-btn" onClick={onOpenSettings}>
                    Settings
                  </button>
                </div>
              </div>

              <section className="partners-card-sec">
                <h4>Active sessions on this machine ({localSessions.length})</h4>
                {localSessions.length === 0 ? (
                  <p className="partners-muted">No active local sessions right now.</p>
                ) : (
                  <div className="partners-remote-list">
                    {localSessions.map((s) => renderOwnSessionRow(s))}
                  </div>
                )}
              </section>
            </>
          )}

          {selected.kind === "machine" && activeMachine && (() => {
            const mSessions = machineSessionsMap.get(activeMachine.name) || [];
            return (
              <>
                <div className="partners-detail-head">
                  <div>
                    <div className="partners-detail-title-row">
                      <h3>{activeMachine.name}</h3>
                      <span className="partners-owner-pill own">Your machine</span>
                    </div>
                    <div className="partners-detail-meta">
                      <span>{activeMachine.connected ? "Connected · full terminal & chat access" : "Offline — start hop on this machine to reconnect"}</span>
                    </div>
                  </div>
                  <div className="partners-detail-actions">
                    <button type="button" className="partners-btn" onClick={() => { void loadAll(); onChanged?.(); }}>
                      Refresh
                    </button>
                    <button type="button" className="partners-btn danger" onClick={() => void removeMachine(activeMachine)}>
                      Remove
                    </button>
                  </div>
                </div>

                <section className="partners-card-sec">
                  <h4>Sessions on {activeMachine.name} ({mSessions.length})</h4>
                  {activeMachine.connected && (
                    <form className="partners-new-row" onSubmit={(e) => void createMachineSession(e, activeMachine.name)}>
                      <input
                        value={newSessName}
                        onChange={(e) => setNewSessName(e.target.value)}
                        placeholder={`New session on ${activeMachine.name}…`}
                        aria-label={`New session on ${activeMachine.name}`}
                        disabled={creatingSess}
                      />
                      <button type="submit" className="partners-btn" disabled={!newSessName.trim() || creatingSess}>
                        {creatingSess ? "Starting…" : "+ Start session"}
                      </button>
                    </form>
                  )}
                  {!activeMachine.connected ? (
                    <p className="partners-muted">{activeMachine.name} is currently offline. Once its hop reconnects, its sessions will appear here automatically.</p>
                  ) : mSessions.length === 0 ? (
                    <p className="partners-muted">No active sessions on {activeMachine.name} yet. Start one above to open its terminal or chat view.</p>
                  ) : (
                    <div className="partners-remote-list">
                      {mSessions.map((s) => renderOwnSessionRow(s, activeMachine.name))}
                    </div>
                  )}
                </section>
              </>
            );
          })()}

          {selected.kind === "partner" && activePartner && (() => {
            const sharedSet = new Set(activePartner.shared.map((x) => x.internalName));
            return (
              <>
                <div className="partners-detail-head">
                  <div>
                    <div className="partners-detail-title-row">
                      <h3>{activePartner.name}</h3>
                      <span className="partners-owner-pill partner">Partner hop</span>
                    </div>
                    <div className="partners-detail-meta">
                      {activePartner.url && <span>{activePartner.url}</span>}
                      <span>Sealed · shared sessions only</span>
                      {activePartner.safety && <span className="partners-safety" title="Safety number">Verified · {activePartner.safety}</span>}
                    </div>
                  </div>
                  <div className="partners-detail-actions">
                    {activePartner.paired && !activePartner.paused && (
                      <button type="button" className="partners-btn" onClick={() => void loadRemoteSessions(activePartner.name)}>
                        Refresh
                      </button>
                    )}
                    <button type="button" className="partners-btn" onClick={() => void togglePause(activePartner)}>
                      {activePartner.paused ? "Resume" : "Pause"}
                    </button>
                    <button type="button" className="partners-btn danger" onClick={() => void removePartner(activePartner)}>
                      Remove
                    </button>
                  </div>
                </div>

                <section className="partners-card-sec partner-sec">
                  <h4>Shared by {activePartner.name}</h4>
                  {!activePartner.paired ? (
                    <p className="partners-muted">Waiting for {activePartner.name} to accept your invite code.</p>
                  ) : activePartner.paused ? (
                    <p className="partners-muted">Messaging with {activePartner.name} is paused. Click Resume to reconnect.</p>
                  ) : remoteLoading[activePartner.name] ? (
                    <p className="partners-muted">Checking {activePartner.name}’s hop…</p>
                  ) : remoteErr[activePartner.name] ? (
                    <p className="partners-err-text">{remoteErr[activePartner.name]}</p>
                  ) : (remoteByPartner[activePartner.name] || []).length === 0 ? (
                    <p className="partners-muted">{activePartner.name} hasn’t shared any sessions with you yet.</p>
                  ) : (
                    <div className="partners-remote-list">
                      {(remoteByPartner[activePartner.name] || []).map((rs) => {
                        const targetKey = `${activePartner.name}/${rs.name}`;
                        const composerOpen = openComposer === targetKey;
                        return (
                          <div key={rs.name} className={"partners-remote-card partner-card" + (composerOpen ? " expanded" : "")}>
                            <div className="partners-remote-top">
                              <span className={`partners-dot pr-${rs.presence}`} />
                              <strong className="partners-session-name">{targetKey}</strong>
                              <span className="partners-owner-pill partner">Partner · {activePartner.name}</span>
                              {rs.agent && <span className="partners-agent-pill">{AGENT_LABEL[rs.agent] || rs.agent}</span>}
                              {rs.about && <span className="partners-inline-about" title={rs.about}>{rs.about}</span>}
                              <span className="partners-presence">{rs.presence}</span>
                              <button
                                type="button"
                                className={"partners-btn compact" + (composerOpen ? " active" : "")}
                                aria-expanded={composerOpen}
                                onClick={() => setOpenComposer(composerOpen ? null : targetKey)}
                              >
                                Message
                              </button>
                            </div>
                            {composerOpen && (
                              <div className="partners-send-row">
                                <AutoGrowTextarea
                                  autoFocus
                                  maxHeight={140}
                                  value={drafts[targetKey] || ""}
                                  onChange={(e) => setDrafts((prev) => ({ ...prev, [targetKey]: e.target.value }))}
                                  onKeyDown={(e) => {
                                    if (e.key === "Escape") { e.preventDefault(); setOpenComposer(null); return; }
                                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                                      if (window.matchMedia?.("(pointer: coarse)").matches && !e.metaKey && !e.ctrlKey) return;
                                      e.preventDefault();
                                      void sendMessage(targetKey, targetKey, activePartner.name);
                                    }
                                  }}
                                  placeholder={`Message ${targetKey}…`}
                                  disabled={sendingTo === targetKey}
                                />
                                <button
                                  type="button"
                                  className="partners-btn primary"
                                  disabled={!(drafts[targetKey] || "").trim() || sendingTo === targetKey}
                                  onClick={() => void sendMessage(targetKey, targetKey, activePartner.name)}
                                >
                                  {sendingTo === targetKey ? "…" : "Send"}
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                <section className="partners-card-sec">
                  <div className="partners-share-head">
                    <h4>Your sessions shared with {activePartner.name} ({activePartner.shared.length})</h4>
                    <div className="partners-share-bulk">
                      <button type="button" className="partners-btn compact" disabled={shareBusy !== null}
                              onClick={() => void shareAllActive(activePartner.name, true)}>
                        Share all active
                      </button>
                      {activePartner.shared.length > 0 && (
                        <button type="button" className="partners-btn compact" disabled={shareBusy !== null}
                                onClick={() => void shareAllActive(activePartner.name, false)}>
                          Unshare all
                        </button>
                      )}
                      <button
                        type="button"
                        className={"partners-btn compact" + (sharePickerOpen ? " active" : "")}
                        aria-expanded={sharePickerOpen}
                        onClick={() => setSharePickerOpen((v) => !v)}
                      >
                        {sharePickerOpen ? "Hide picker ▴" : `Manage (${localSessions.length}) ▾`}
                      </button>
                    </div>
                  </div>

                  {!sharePickerOpen && activePartner.shared.length > 0 && (
                    <div className="partners-shared-chips">
                      {activePartner.shared.map((sh) => (
                        <span key={sh.internalName} className="partners-shared-chip">
                          <button type="button" className="partners-local-name" onClick={() => onOpenSession?.(sh.internalName)}>
                            {sh.name}
                          </button>
                          <button
                            type="button"
                            className="partners-chip-x"
                            aria-label={`Unshare ${sh.name}`}
                            title={`Stop sharing ${sh.name} with ${activePartner.name}`}
                            disabled={shareBusy === sh.internalName}
                            onClick={() => void toggleShare(activePartner.name, sh.internalName, false)}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  {!sharePickerOpen && activePartner.shared.length === 0 && (
                    <p className="partners-muted">None of your sessions are shared with {activePartner.name} yet. Click <strong>Manage</strong> to choose which to share.</p>
                  )}

                  {sharePickerOpen && (
                    <>
                      <input
                        className="partners-about-input"
                        value={shareAbout}
                        onChange={(e) => setShareAbout(e.target.value)}
                        placeholder="Optional description when sharing a session…"
                      />
                      <div className="partners-local-list">
                        {localSessions.map((s) => {
                          const key = s.internalName || s.name;
                          const label = s.displayName || s.name;
                          const shared = sharedSet.has(key);
                          return (
                            <div key={key} className="partners-local-row">
                              <div className="partners-local-info">
                                <button type="button" className="partners-local-name" onClick={() => onOpenSession?.(key)}>
                                  {label}
                                </button>
                                {s.agent && <span className="partners-agent-pill">{AGENT_LABEL[s.agent] || s.agent}</span>}
                              </div>
                              <button
                                type="button"
                                className={"partners-btn compact" + (shared ? " shared" : "")}
                                disabled={shareBusy === key}
                                onClick={() => void toggleShare(activePartner.name, key, !shared)}
                              >
                                {shareBusy === key ? "…" : shared ? "Shared ✓" : "Share"}
                              </button>
                            </div>
                          );
                        })}
                        {localSessions.length === 0 && (
                          <p className="partners-muted">No active local sessions right now.</p>
                        )}
                      </div>
                    </>
                  )}
                </section>
              </>
            );
          })()}
        </main>
      </div>
    </div>
  );
};
