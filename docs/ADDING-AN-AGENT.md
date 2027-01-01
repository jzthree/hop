# Adding an agent to hop

Claude Code, Codex and Antigravity are built into hop. Every other agent is
one file in [`lib/agents/`](../lib/agents). [`grok.js`](../lib/agents/grok.js)
and [`opencode.js`](../lib/agents/opencode.js) are the two to copy from: Grok
Build has shell hooks and writes its own transcript, OpenCode has neither and
uses a small plug-in instead.

With that file, hop can:

- bring a session's conversation back after a restart
- show whether the agent is working, done or asking something
- show the conversation in Chat and list its answers in Answers
- type messages into the agent's box, and hold them while it is busy or asking
- stop a turn, and copy a conversation or continue it in another agent
- offer the agent in the New and Continue-in menus when it is installed

Accounts and usage limits are not part of it. Those exist for the built-in
agents only.

## What the agent needs

1. **A command that reopens a conversation by its id**, such as
   `grok --resume <id>`.
2. **A way to tell hop what happens**: shell hooks, or plug-ins. hop has to
   learn the conversation's id, and when a turn starts and ends.
3. **The conversation in a JSONL file**, one the agent writes or one your
   plug-in writes.

If one of these is missing, open an issue before you write code.

## Steps

1. **Look at the real agent first.** Run it in a terminal and keep what the
   screen shows when the box is empty, when it holds typed text, when it holds
   a long paste, during a turn, and while it asks for permission. Keep the
   payload of each hook and a few transcript lines too. Your tests are made
   from these.
2. **Write `lib/agents/<id>.js`.** The comment at the top of
   [`lib/agents/index.js`](../lib/agents/index.js) lists everything the file
   exports.
3. **Add the id** to the `all` list in `lib/agents/index.js`. Menus, colours
   and Chat pick it up from there.
4. **Add tests** to `tests/agents.unit.test.cjs`. The first test there already
   checks every agent file for missing parts.
5. **Try it** in a hop of its own, so your real sessions are not involved:

   ```bash
   HOP_HOME="$(mktemp -d)" HOP_NO_TUNNEL=1 HOP_PTY_KEEPER=1 node hop --daemon
   ```

   It prints its address ("local stack at …").

   Send a message while the agent is idle and another while it works. Stop a
   turn. Let it ask for permission. Close the session and bring it back.
6. **Run** `npm test` and `npm --prefix hay run test:unit`.

## The hook

`scripts/agent-hook.js` is shared. An agent's hooks run

```
node agent-hook.js <id> <event>
```

with the event's JSON on stdin. Your file's `hook.event(name, payload, env)`
turns it into one of these, or `null` to ignore it:

| `type` | When | Also give |
| --- | --- | --- |
| `session` | a conversation opened | `cwd`, `transcriptPath`, `model`, `home` |
| `prompt` | a turn began | `text` |
| `turn` | a turn ended | `text` (the last words), `failed` |
| `stopped` | the person stopped it | |
| `ask` | it asks the person something | `ask`, `text` |

Each needs the conversation's `sessionId`. hop installs the hook the first
time a session with that agent is created, and `hop agent-hook
install|remove|status <id>` does it by hand.

## Things that go wrong

- **Helpers and one-off runs report as if they were the session.** Ignore
  events of subagents, and return `false` from `interactive()` for commands
  like `run` or `-p`.
- **A background service has another session's environment.** If the agent
  shares one server between its windows, `HOP_SESSION` there is not to be
  trusted. OpenCode's plug-in runs in the window for that reason.
- **Some agents also run Claude's hooks.** Grok Build does, and
  `scripts/claude-session-hook.js` has to step aside for it.
- **A question on screen must never count as an empty box.** Return
  `box: null` and `menu: true`, or hop types a message into the question.
- **Ghost text is not a draft.** A suggestion in an empty box is empty.
- **Keep hooks quiet and quick.** They print nothing and never fail the agent.

## Who looks after it

The maintainers use Claude Code, Codex and Antigravity every day. Other agents,
OpenCode among them, are kept working by the people who use them. Please say in the
pull request which version you tested, and note it at the top of the file.
