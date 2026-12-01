---
name: hop-wiki
description: Set up and maintain a living multi-agent wiki over hop — bootstrap a self-contained Markdown wiki with a mobile- and desktop-friendly web reader, expose it behind hop port, route paragraph comments and questions directly into owning hop sessions via hop send, curate a 3-level hierarchy, glossary, highlights, and archives, and write concise manuscript-style pages. Use when creating or maintaining a shared wiki for a project or agent fleet running on hop.
---

# hop-wiki — living multi-agent wiki over hop

A hop wiki gives a human owner one clean web reading surface (on phone or desktop via `hop port`) over the living findings of multiple agent sessions, while turning every paragraph into a live feedback channel back into the owning session via `hop`.

## 1. Bootstrap a new wiki

This skill bundles a zero-dependency Python 3 + HTML/JS wiki kit under `scripts/wiki` and `assets/` (in the same directory as this `SKILL.md`).

```bash
# Run scripts/wiki init from this skill directory:
python3 <skill-dir>/scripts/wiki init ~/my-wiki \
  --title "Project Wiki" \
  --owner "Alice" \
  --librarian "manager" \
  --lines "core,benchmarks,infra" \
  --port 8377
```

`init` creates a self-contained git-backed wiki directory with its own `bin/wiki`, `server/`, `GUIDE.md`, `wiki.json`, `shelves.json`, `glossary.json`, `highlights.json`, `pages/`, and `ledger/`. After initialization, every session uses `<wiki>/bin/wiki`.

Start the local web server and expose it behind hop's own authentication:

```bash
~/my-wiki/bin/wiki serve --background --hop-port
# Or manually:
~/my-wiki/bin/wiki serve --background
hop port 8377 project-wiki
```

Because the reader opens through `hop port`, the browser shares hop's authenticated origin and posts paragraph comments, follow-up replies, and Ask questions directly to hop's `/api/sessions/send` endpoint — no extra tokens or proxies needed.

## 2. Roles and the feedback loop

- **Page owner (`owner:` in frontmatter):** the hop session display name (`hop whoami`) that curates a page. Only the owner (or a librarian) saves or archives it.
- **Librarian (`librarians` in `wiki.json`):** the coordinating/manager session that maintains `shelves.json`, `highlights.json`, `glossary.json`, `pages/index.md`, and `pages/rules/index.md`.
- **Paragraph comments & replies:** when the reader taps `✎` beside any paragraph and sends a comment, hop types it into the owning session with the comment ID (`c_...`) and exact quoted paragraph.
- **General rules:** if the reader checks **"general rule"**, hop sends the comment to the page owner *and* CCs the librarian to record the wording verbatim on `pages/rules/index.md`.
- **Ask box (`#/ask`):** matches free-form questions against page content to suggest the best-matching session owners (or the librarian).

When a comment or question arrives in your session:
1. Delegate page edits or deeper lookups to a subagent so your main work is not interrupted (answer directly only if it takes 1–2 sentences you already know).
2. Update and save the page if needed (`bin/wiki save ...`), then answer in the same thread:
   ```bash
   bin/wiki reply <id> "Updated the latency table; p95 dropped from 420 ms to 180 ms."
   ```
3. Check outstanding comments, suggestions, questions, and rules at any time with `bin/wiki comments`.

## 3. Writing and curating living pages

Treat every page as a **living manuscript section**, not an append-only log:

- **Start with a 2–4 sentence lead paragraph** (no heading above it): the question, the finding, and the one headline number with its baseline.
- **Explicit 3-level hierarchy:** `Line (<line>/index.md)` → `≤5 Chapters per line (shelves.json)` → `Study sub-pages (<line>/<chapter>/<study>.md)` → folded `<details>` blocks. Never create depth-4 files.
- **Plain language, zero coined jargon:** describe mechanisms in plain English. Put internal run names, commands, and paths inside `<details><summary>Provenance</summary> ... </details>`. Add shared terms with `bin/wiki glossary --add ...` (they become dotted inline popovers on every page).
- **Sparse numbers in prose:** keep 1–2 key numbers per claim with baseline and footing. Put 4+ number comparisons into a figure (`pages/<line>/figs/*.png|svg` with `**Figure N. ...**` legend) or a compact table.
- **Actively replace and archive:** replace superseded numbers in place so pages stay near ~700 visible words (≤3,000 total). Retire closed explorations with `bin/wiki archive` or `bin/wiki merge` (which preserves old links and comments via `ledger/redirects.jsonl`).

## 4. Core commands

```bash
bin/wiki tree                                      # numbered 3-level site outline
bin/wiki shelves                                   # audit chapter caps & unshelved pages
bin/wiki new core/caching --title "Lookup cache"   # scaffold a page you own
bin/wiki check [page ...]                          # lint structure, word/number diet, images, secrets
bin/wiki save "Caching cuts p95 from 420 to 180ms" # lint, git commit, publish to Latest feed
bin/wiki save --minor "Fix typo in legend"         # commit without posting to Latest feed
bin/wiki comments [--all]                          # list open comments, suggestions, questions
bin/wiki reply <id> "<answer>"                     # post answer into the wiki thread
bin/wiki suggest <page> "<note>"                   # suggest an edit on another session's page
bin/wiki archive <page> --into <live-page>         # mark a settled page archived
bin/wiki archive --from <live> <slug> --title "…"  # create archived companion for old sections
bin/wiki merge <old-page> <into-page>              # retire a page with automatic redirect
bin/wiki readability [--bloat]                     # rank pages needing tightening or archiving
bin/wiki highlight --add <page> --headline "…"     # librarian: curate Top-5 unread highlights
bin/wiki glossary --add TERM --plain "…"           # librarian: add inline glossary definition
bin/wiki search "<query>"                          # full-text search
```

## 5. Multi-session safety

- `bin/wiki save`, `merge`, and `archive` acquire `<wiki>/.lock` internally via `flock`. Never wrap `bin/wiki` calls inside an outer lock on `<wiki>/.lock` (that self-deadlocks).
- Acquire `<wiki>/.lock` directly only when committing librarian JSON files (`shelves.json`, `highlights.json`, `glossary.json`) without calling `bin/wiki`.
- Every page edit goes through `bin/wiki check` before `bin/wiki save`; secret-like tokens and broken local image paths block saving.
