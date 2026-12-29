import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PartnersPage, type PartnerInfo, type PartnerRemoteSession } from "../src/components/PartnersPage";
import { SessionRail } from "../src/components/SessionRail";

const PARTNERS: PartnerInfo[] = [
  {
    name: "peer",
    url: "https://peer.example.test",
    paired: true,
    paused: false,
    safety: "12345 67890",
    shared: [{ internalName: "s_demo", name: "local-demo", about: "Local example" }]
  }
];

const REMOTE: Record<string, PartnerRemoteSession[]> = {
  peer: [
    { name: "sample-site", about: "Example website", agent: "antigravity", running: true, presence: "free" }
  ]
};

describe("PartnersPage (unified Machines & Partners)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("displays partner hops and your own machines in compact single rows, expanding inline composer on demand", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ status: "sent" })
    });
    vi.stubGlobal("fetch", fetchMock);
    const onOpenSession = vi.fn();

    render(
      <PartnersPage
        placement="page"
        sessions={[
          { internalName: "s_demo", name: "local-demo", displayName: "local-demo", agent: "claude", live: true, active: true },
          {
            internalName: "test-pc~s_gpu",
            name: "build-demo (test-pc)",
            displayName: "build-demo (test-pc)",
            machine: "test-pc",
            agent: "codex",
            agentPhase: "working",
            live: true,
            active: true
          }
        ]}
        initialPartners={PARTNERS}
        initialRemote={REMOTE}
        initialMachines={[{ name: "test-pc", connected: true, sessions: 1 }]}
        onClose={() => {}}
        onOpenSettings={() => {}}
        onOpenSession={onOpenSession}
      />
    );

    // Default selects partner hop with clear Partner labels and compact 1-row layout (no empty input box yet)
    expect(screen.getByText("Partner hop")).toBeInTheDocument();
    expect(screen.getByText("Partner · peer")).toBeInTheDocument();
    expect(screen.getByText("peer/sample-site")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Message peer/sample-site…")).not.toBeInTheDocument();

    // Expand inline composer on demand, send, and verify it collapses back to 1 row
    fireEvent.click(screen.getByRole("button", { name: "Message" }));
    const partnerInput = screen.getByPlaceholderText("Message peer/sample-site…");
    fireEvent.change(partnerInput, { target: { value: "Page looks great!" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/sessions/send",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ name: "peer/sample-site", text: "Page looks great!" })
        })
      );
    });
    expect(screen.getByText("Sent to peer/sample-site.")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Message peer/sample-site…")).not.toBeInTheDocument();

    // Switch to your own linked machine: same compact row layout, clearly labeled "Your machine"
    fireEvent.click(screen.getByRole("button", { name: /test-pc/i }));
    expect(screen.getByText("Your machine")).toBeInTheDocument();
    expect(screen.getByText("Your machine · test-pc")).toBeInTheDocument();
    expect(screen.getByText("build-demo")).toBeInTheDocument();

    // Can open the linked machine's session directly
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(onOpenSession).toHaveBeenCalledWith("test-pc~s_gpu");

    // And message it inline just like a partner session
    fireEvent.click(screen.getByRole("button", { name: "Message" }));
    const ownInput = screen.getByPlaceholderText("Message build-demo…");
    fireEvent.change(ownInput, { target: { value: "check build" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/sessions/send",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ name: "test-pc~s_gpu", text: "check build" })
        })
      );
    });
  });

  it("can generate a partner invite code and a machine join command", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/partners/invite") {
        return Promise.resolve({ ok: true, json: async () => ({ ok: true, code: "hopi_testcode123" }) });
      }
      if (url === "/api/machines/add") {
        return Promise.resolve({ ok: true, json: async () => ({ ok: true, name: "office-pc", command: "hop machine join https://hop.example hopm_office-pc_abc" }) });
      }
      return Promise.resolve({ ok: true, json: async () => ({ ok: true, partners: PARTNERS, machines: [] }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <PartnersPage
        placement="page"
        sessions={[]}
        initialPartners={[]}
        initialRemote={{}}
        initialMachines={[]}
        onClose={() => {}}
        onOpenSettings={() => {}}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "+ Partner" }));
    fireEvent.change(screen.getByLabelText("Partner name"), { target: { value: "alex" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate code" }));

    await waitFor(() => {
      expect(screen.getByText("hopi_testcode123")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "+ Machine" }));
    fireEvent.change(screen.getByLabelText("Machine name"), { target: { value: "office-pc" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate join command" }));

    await waitFor(() => {
      expect(screen.getByText("hop machine join https://hop.example hopm_office-pc_abc")).toBeInTheDocument();
    });
  });
});

describe("SessionRail machine & partner grouping", () => {
  it("groups linked machine sessions under Yours and partner hops under Partner", () => {
    const onOpenPartner = vi.fn();
    render(
      <SessionRail
        docked
        sessions={[
          { name: "local-dev", displayName: "local-dev", internalName: "s_local", active: true },
          { name: "gpu-run (test-pc)", displayName: "gpu-run (test-pc)", internalName: "test-pc~s_1", machine: "test-pc", active: true }
        ]}
        folders={[]}
        partners={[{ name: "peer", paired: true, paused: false, sharedCount: 2 }]}
        currentRoom="s_local"
        onPick={() => {}}
        onAllSessions={() => {}}
        onClose={() => {}}
        onOpenPartner={onOpenPartner}
      />
    );

    expect(screen.getByText("test-pc")).toBeInTheDocument();
    expect(screen.getByText("Yours")).toBeInTheDocument();
    expect(screen.getByText("gpu-run")).toBeInTheDocument();
    expect(screen.getByText("Partner hops")).toBeInTheDocument();
    expect(screen.getByText("Partner")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /peer/i }));
    expect(onOpenPartner).toHaveBeenCalledWith("peer");
  });
});
