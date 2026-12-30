import { z } from "zod";

export const clientMessageSchema = z.discriminatedUnion("type", [
  // passive:true: input from a window the person is not in (it does not
  // have focus) — its terminal answering an app's query, a background tab.
  // It reaches the app but never takes the shared size: only the window the
  // person is typing in can, so two open windows cannot trade it.
  z.object({ type: z.literal("input"), data: z.string().min(1), passive: z.boolean().optional() }),
  // claim:"attach" marks a fresh client's first autofit after connecting.
  // Opening a session is user intent: the server lets it take the shared size
  // unless someone else typed within the last few seconds, instead of the
  // 60s idle window a background resize needs.
  z.object({
    type: z.literal("resize"),
    cols: z.number().int().min(2),
    rows: z.number().int().min(2),
    claim: z.enum(["attach"]).optional(),
    // A claim carrying user:true came from a deliberate human act (clicking a
    // wall tile, switching to the session) — it wins the election outright.
    // A subsequent typist elsewhere reclaims instantly, so misfires self-heal.
    // Old servers strip the field and fall back to attach-claim semantics.
    user: z.boolean().optional(),
    // take:true is an EXPLICIT "use my size" (the phone's "take mine", the
    // web's Fit button): it wins outright, even over someone typing now.
    // Opening/attaching/clicking (claim:"attach", with or without user)
    // only takes the size from an owner who is gone or hasn't typed in a
    // while — the size belongs to whoever is actively typing.
    take: z.boolean().optional(),
    // passive:true comes from a window the person is not in (it lost
    // focus): a report of its fit, never a claim. It sizes the session only
    // for its owner, or when no other interactive client is attached.
    passive: z.boolean().optional()
  }),
  z.object({ type: z.literal("typing"), active: z.boolean() }),
  z.object({ type: z.literal("toggle_collab"), enabled: z.boolean() }),
  z.object({ type: z.literal("take_control") }),
  z.object({ type: z.literal("release_control") }),
  z.object({ type: z.literal("ping"), t: z.number() }),
  z.object({ type: z.literal("kill_session") }),
  // The viewer's terminal colors changed (a theme switch): hex, no '#'.
  z.object({ type: z.literal("colors"), bg: z.string().regex(/^[0-9a-fA-F]{6}$/), fg: z.string().regex(/^[0-9a-fA-F]{6}$/).optional() })
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;

export const presenceClientSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  typing: z.boolean(),
  lastActive: z.number()
});

export const serverMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    clientId: z.string(),
    roomId: z.string(),
    color: z.string(),
    collabMode: z.boolean(),
    controllerId: z.string().nullable(),
    // True when this attach created the room (vs joining an existing session).
    // Optional so older clients keep working.
    created: z.boolean().optional()
  }),
  z.object({
    type: z.literal("presence"),
    clients: z.array(presenceClientSchema)
  }),
  z.object({ type: z.literal("output"), data: z.string() }),
  z.object({
    type: z.literal("snapshot"),
    data: z.string(),
    alternateScreen: z.boolean().optional(),
    cursorHidden: z.boolean().optional(),
    // Whether the remote app has enhanced keyboard reporting on (kitty keyboard
    // protocol / xterm modifyOtherKeys). Lets a reattaching client re-enable it on
    // its real terminal so keys like Shift+Enter keep their distinct encoding.
    keyboardEnhanced: z.boolean().optional(),
    // Whether the remote app requested mouse tracking (?1000/1002/1003) and SGR
    // encoding (?1006). Lets a reattaching client scroll the app with per-line
    // wheel events instead of coarse Page keys.
    mouseReporting: z.boolean().optional(),
    mouseSgr: z.boolean().optional(),
    // Whether the remote app enabled bracketed paste (?2004). Restoring it
    // after a snapshot reset keeps multi-line pastes and special characters
    // from submitting prompts or triggering app shortcuts.
    bracketedPaste: z.boolean().optional(),
    // True when the room retains more raw history than this snapshot carries.
    // Serialized snapshots are a few KB however deep the session is, so the
    // client can no longer infer "there is more history" from snapshot size —
    // this flag is what keeps the scroll-to-top deep-history reload offered.
    capped: z.boolean().optional()
  }),
  z.object({ type: z.literal("collab"), enabled: z.boolean(), controllerId: z.string().nullable() }),
  z.object({ type: z.literal("input_rejected"), reason: z.string() }),
  z.object({ type: z.literal("error"), message: z.string() }),
  z.object({
    type: z.literal("session_ended"),
    exitCode: z.number().int().nullable(),
    signal: z.string().nullable(),
    message: z.string(),
    // Display name of the client that killed the session, when ended by an
    // explicit kill_session. Optional so older clients keep working.
    by: z.string().optional()
  }),
  z.object({
    type: z.literal("session_renamed"),
    displayName: z.string()
  }),
  z.object({
    type: z.literal("cwd_changed"),
    cwd: z.string()
  }),
  z.object({ type: z.literal("pong"), t: z.number() }),
  // Broadcast when active user's terminal size should be followed
  z.object({ type: z.literal("active_size"), clientId: z.string(), cols: z.number().int(), rows: z.number().int() })
]);

export type ServerMessage = z.infer<typeof serverMessageSchema>;

export type PresenceClient = z.infer<typeof presenceClientSchema>;

export const parseClientMessage = (payload: string) => {
  const parsed = JSON.parse(payload);
  return clientMessageSchema.parse(parsed);
};

export const safeParseClientMessage = (payload: string) => {
  try {
    const parsed = JSON.parse(payload);
    const result = clientMessageSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
};

export const parseServerMessage = (payload: string) => {
  const parsed = JSON.parse(payload);
  return serverMessageSchema.parse(parsed);
};

export const safeParseServerMessage = (payload: string) => {
  try {
    const parsed = JSON.parse(payload);
    const result = serverMessageSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
};
