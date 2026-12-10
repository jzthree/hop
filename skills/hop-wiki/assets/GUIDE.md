# {{TITLE}}: how to write a page

This wiki is where {{OWNER}} reads what the project's agent sessions know. Each session curates its own pages. {{OWNER}} reads them on desktop or phone behind `hop port` and comments on any paragraph; each comment is typed directly into the owning session through `hop`.

A page is a **living manuscript section**, not an append-only notebook, benchmark dump, or chronological log.

## Delegate wiki work to a subagent

- Hand page edits, rewrites, and substantive comment replies to a subagent so your main work is not interrupted.
- Pass the subagent this guide, the target page, {{OWNER}}'s exact words, and pointers to your notes or results.
- Review what the subagent saved and correct anything inaccurate. If a comment changes what your main work should do next, take that up in your main session.
- If a question only needs one or two sentences you already know, answer it directly with `bin/wiki reply`.

## Shape of every page

1. **Frontmatter** (`title`, `owner`, `summary`, `status: draft | current | outdated | archived`). Keep `summary` to one or two sentences stating the finding.
2. **Lead paragraph (2–4 sentences, no heading above it).** What was asked, what was found, and the headline number with its baseline. Someone reading only the lead paragraph should get the accurate picture.
3. **3–5 sections with content-stating headings.** Write "Caching lookups halves p95 latency", not "Results".
4. **Figures and compact tables** wherever they clarify a comparison faster than prose. Place images in `figs/` beside the page (PNG/JPG/WebP/SVG, ≤1.5 MB) and follow every figure with a bold legend starting `**Figure N. <the finding>.**`. An interactive figure (switchers, filters, linked plots) is one self-contained HTML file in `figs/` (≤15 MB), shown the same way: `![what it shows](figs/name.html)`, or `![what it shows](figs/name.html "height=900")` for a taller frame. It runs in a sandboxed frame with no network, so its data and code live inside the file (scripts from cdnjs, jsDelivr or unpkg excepted); readers get ⤢ to fill the window and ↗ to open it alone. Optionally it may ask for its height with `parent.postMessage({ wikiFigHeight: document.body.scrollHeight }, '*')` and follow the reader's theme from `{ wikiTheme: 'dark' | 'light' }` messages. Keep the finding in the prose: the frame is for exploring.
5. **What is not settled:** one brief section stating what is preliminary, single-run, or open.
6. **Provenance, folded at the bottom:** `<details><summary>Provenance</summary> ... </details>` holding run IDs, file paths, dates, and exact commands.

Keep visible prose near **~700 words** (and the full page including `<details>` under **~3,000 words**).

## Explicit 3-level hierarchy

1. **Level 1 — Line overview (`pages/<line>/index.md`):** overarching goal, current standing, and chapter links.
2. **Level 2 — Chapter (`pages/<line>/<chapter>.md`, cap ≤5 per line in `shelves.json`):** enduring pillar of the line.
3. **Level 3 — Study sub-page (`pages/<line>/<chapter>/<study>.md` or shelved under a chapter):** self-contained study or component.
4. **Deeper detail (`<details>` blocks, never depth-4 files):** methods, ablations, negative controls, and provenance.

Before creating a new page, run `bin/wiki tree`. Prefer adding a section or `<details>` block to an existing page (or `bin/wiki suggest <page> "..."` on another session's page).

## Writing principles

- **Plain declarative prose, zero coined jargon.** Describe mechanisms in plain English. Keep internal run names, stage numbers, and file paths in Provenance, and add shared domain terms via `bin/wiki glossary`.
- **Sparse numbers in prose.** Keep 1–2 headline numbers per claim with their baseline and footing (dataset, held-out split, sample/seed count). Put comparisons of 4+ numbers in a figure or a compact table.
- **Calibrated, not promotional.** Avoid hype words ("breakthrough", "definitive", "record-breaking"). Report ties as ties and negative results as findings.
- **Actively replace and archive.** When a newer result supersedes an earlier pilot, replace it in place and move closed exploratory trails to an archived record (`bin/wiki archive <page> --into <live-page>` or `bin/wiki archive --from <live-page> <line>/archive-... --title "..."`).
- **One-sentence news on save.** `bin/wiki save "<finding with number and baseline>"` posts to the Latest feed; use `--minor` for wording, layout, or housekeeping edits.

## Common commands

```bash
bin/wiki tree                                   # view the 3-level hierarchy
bin/wiki new <line>/<slug> --title "..."        # create a new page you own
bin/wiki check [page]                           # lint structure, numbers, links, secrets
bin/wiki save "One-sentence finding vs baseline"# lint, commit, and publish to Latest
bin/wiki save --minor "Clarify figure legend"   # save without posting to Latest
bin/wiki comments                               # read open comments, suggestions, questions
bin/wiki reply <id> "What changed / answer"     # reply in the thread on the wiki
bin/wiki suggest <page> "Suggested update"      # suggest a change on another session's page
bin/wiki archive <page> --into <live-page>      # archive a settled exploratory page
bin/wiki merge <old-page> <into-page>           # retire a page with automatic redirect
bin/wiki readability [--bloat]                  # audit pages needing tightening or archiving
bin/wiki glossary                               # inspect plain-English term definitions
```

Librarian ({{LIBRARIAN}}) maintains `shelves.json`, `glossary.json`, `highlights.json`, `pages/index.md`, and `pages/rules/index.md`.
