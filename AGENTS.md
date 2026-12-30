# AGENTS.md (hop2)

Guidance for agents working on hop2.

## Project shape
- `hop` is the main Node.js CLI/server entry point (bin target).
- `sessions.html` is the built-in session picker UI.
- `hay/` contains the terminal sharing stack (server/cli/web).
- `hay-web/` is the built web client output served by `hop`.

## Local state & config
- Default config dir is `~/.hop2` (override via `HOP_HOME`).
- State files here should remain private (permissions matter).
- Be careful with migrations: preserve backward compatibility where possible.

## Testing with a private daemon
- Prefer the integration tests (`tests/*.integration.test.cjs`): they start a daemon in a temp `HOP_HOME` with fake
  agent binaries (`HOP_CLAUDE_BIN`, `HOP_CODEX_BIN`, `HOP_AGY_BIN`, `CODEX_HOME`, `HOP_GEMINI_HOME`) and clean up.
- By hand: start it with `env -u HOP_SESSION HOP_HOME=<tmp> HOP_NO_TUNNEL=1 HOP_NO_UPDATE_CHECK=1 node hop --daemon`
  and stop it with `HOP_HOME=<tmp> hop stop --all`, which touches only that home.
- Never `pkill`/`killall`/`kill $(pgrep …)` by pattern. On macOS options after the pattern become patterns:
  `pkill -f "node hop --daemon" -U 501 -n` also matched `-n`, which ended every live Codex session
  (`--no-daemon`) and the Antigravity sessions launched with `--model gemini-4-neon-…` (2026-12-10, 20 sessions).

## Change discipline
- Keep changes focused and consistent with existing patterns.
- Avoid unrelated refactors; minimize surface area.
- Add concise comments only for non-obvious logic.
- Update docs when user-visible behavior changes.

## Going live

- Relaunch hop with `hop restart` as soon as an update is implemented and its tests pass, unless that would disrupt running agents. Open pages, the Mac app included, load the new page by themselves within about a minute. Reopen the Mac app (`macos/build.sh install`) only when files under `macos/` changed. Do not leave finished work waiting for a commit or a batch.
- The main process and the session host restart without ending sessions. Anything that ends terminals or interrupts agents (the terminal keeper) needs the owner's yes first.

## Build & test
- Build web assets via `npm run build` (builds `hay` then syncs to `hay-web`).
- Basic sanity check: `npm test` (runs `node --check hop`).
- If you don’t run tests, say so and suggest likely commands.

## UI work
- Preserve existing visual language unless a redesign is intended.
- Ensure layouts remain usable on desktop and mobile.

## Server/CLI work
- Prefer clear errors and non-zero exit codes on failures.
- Keep security-sensitive behavior conservative and explicit.
