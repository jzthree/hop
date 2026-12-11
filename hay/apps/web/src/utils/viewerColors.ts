/**
 * Tell the host what this terminal looks like: its background and text
 * colors (hex, no '#'). The host answers an app's "what's your background?"
 * with them, and on a switch between dark and light tells an app that asked
 * to hear of it (Claude Code's "Auto (match terminal)" theme), so the app
 * redraws in the new scheme at once.
 */
export const colorsMessage = (theme: { background?: string; foreground?: string } | undefined): string | null => {
  const hex = (c?: string) => (c || "").replace("#", "").slice(0, 6);
  const bg = hex(theme?.background), fg = hex(theme?.foreground);
  if (!/^[0-9a-fA-F]{6}$/.test(bg)) return null;
  return JSON.stringify({ type: "colors", bg, ...(/^[0-9a-fA-F]{6}$/.test(fg) ? { fg } : {}) });
};

export const sendColors = (ws: WebSocket | null | undefined, theme: { background?: string; foreground?: string } | undefined) => {
  const msg = colorsMessage(theme);
  if (!msg || !ws || ws.readyState !== WebSocket.OPEN) return;
  try { ws.send(msg); } catch { /* closing */ }
};
