/**
 * A line for a session's agent — a briefing reply chip, a pulse note, or a Chat
 * composer submit — sent through hop (/api/sessions/send), never typed straight
 * down a socket: hop types it into the agent's input box when idle, or holds it
 * in the session queue until the turn ends (`mode: "queue"`), or types it now
 * mid-turn: `mode: "enter"` as Enter does in that CLI, `mode: "now"` with the
 * CLI's own send-now key, so it isn't left in the CLI's queue.
 *
 * Resolves "sent", "queued", or false (with the reason, when hop gave one).
 */
export const sendToSession = async (
  internalName: string,
  text: string,
  from = "you",
  mode?: "now" | "enter" | "queue",
  /** Refuse where no agent runs: these words are not a shell command. */
  agentOnly = false
): Promise<{ status: "sent" | "queued" | false; id?: string; reason?: string; error?: string }> => {
  if (!text) return { status: false };
  try {
    const res = await fetch("/api/sessions/send", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ internalName, text, from, ...(mode ? { mode } : {}), ...(agentOnly ? { agentOnly } : {}) })
    });
    const data = await res.json().catch(() => ({})) as { status?: string; id?: string; reason?: string; error?: string };
    if (data?.status === "not-agent") return { status: false, error: "No agent is running here, so this wasn’t sent." };
    if (!res.ok || (data?.status !== "sent" && data?.status !== "queued")) {
      return { status: false, error: data?.error || "Delivery wasn’t confirmed. Check the session before sending again." };
    }
    return {
      status: data.status,
      ...(typeof data.id === "string" ? { id: data.id } : {}),
      ...(typeof data.reason === "string" ? { reason: data.reason } : {})
    };
  } catch {
    return { status: false };
  }
};
