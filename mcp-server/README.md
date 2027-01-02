# rsct-mcp

MCP server for the [RSCT framework](../) — institutional consciousness layer
for Claude Code.

Today it carries the whole cycle (R → S → V → C → T → REVIEW) as tools and
gates, the hooks that guard edits, terminal commands and Notion writes, the
project memory and the auxiliary AI auditor; the ready log under
[Install](#install) lists every tool, and [`CHANGELOG.md`](../CHANGELOG.md)
every release.

**History, to 2.0.0.** The server first implemented the **Recall MVP (M1)**, the
**Enforcement MVP (M2)**, the
**M3 phase machine** (V phase + R/S/C/T pairs + classify_task), and the
**post-M3 multi-repo / onboarding / REVIEW** additions (T1c/T2/T3 + the DX track):
- **M1 — Recall (`plan_rsct-mcp-v1.md`):** 7 tools + 5 resources that let
  Claude reach into a project's structured documentation (decisions, knowledge
  graph, environment profiles, architecture, infrastructure) before proposing
  changes.
- **M2 — Enforcement (`plan_rsct-mcp-v2.md`):** 6 new tools (3 pure queries +
  3 §C-gated mutating ops), a SessionStart sanitizer hook (INV-2.3 closer),
  cross-platform OS dialog for out-of-band dev approval (INV-2.1), and
  anti-decisions cross-check in `rsct_check_premise`.
- **M3 (complete) — Phase machine + L3 personas + Tutor + issue capture + i18n:**
  `rsct_classify_task` (heuristic tier classifier),
  `rsct_phase_status`, the V phase
  (`rsct_phase_verification_{start,complete}`) with reverse-dep walk
  + 4-category checklist, the five R/S/C/REVIEW/T phase pairs
  (`rsct_phase_{research,spec,code,review,test}_{start,complete}`) backed
  by the shared `lib/phase-machine.ts`, `rsct_phase_abandon` (§C-gated
  phase discard), `rsct_capture_issue` (draft + create modes via gh
  CLI), 5 personas (Architect, Senior Dev, QA, DevOps, Security) +
  `rsct_persona_review` + `rsct_auto_persona`, and Tutor as the 6th
  persona (opt-in only) with `rsct_tutor_step`. Bilingual EN+pt-BR
  vocabulary across the heuristic keyword sets.
- **Post-M3 — multi-repo, onboarding & the REVIEW phase:** the 30 M1+M2+M3
  tools are joined by 7 more, bringing the catalog to **37**: org-universe
  governance reads (`rsct_get_universe`, T1c), multi-repo topology + the
  contract-surface gate (`rsct_get_topology`, T2), the guided-onboarding detector
  (`rsct_detect_onboarding`, DX-1), plan-authorization batch tokens
  (`rsct_plan_authorize` / `rsct_plan_revoke`, T3), and the mechanical REVIEW
  phase (`rsct_phase_review_start` / `rsct_phase_review_complete`, DX-4 — the
  cycle becomes R→S→V→C→REVIEW→T; since 2.11.0 it is R→S→V→C→T→REVIEW).

**Entry point for non-trivial tasks:** call `rsct_classify_task` with the
task description. It returns a tier (trivial / small / standard / complex)
and the recommended phase sequence. `rsct_phase_code_start` enforces the
tier: it refuses a `spec_tier` below the highest tier `rsct_classify_task` ever
returned for the project (`classify_downgrade`, CAP-30), a `standard` or
`complex` start without a completed V for the same `spec_ref`
(`verification_required`, `verification_incomplete`, CAP-28) or without its
plan tracked on disk (`plan_tracking`, the plan-tracking gate below), and a
`trivial` or `small` start with no classify verdict on record
(`classify_evidence_absent`, no override: classify first).
`override_classify_downgrade`, `override_verification_skip` and
`override_plan_tracking` need a `dev_approval` and always force the OS dialog.
For trivial / docs-only
fixes, skip the spec and code phases — but any change that touches code still
needs a completed REVIEW before `rsct_request_commit` accepts it.

**REVIEW phase (#62, 2.11.0)** — the last phase of the cycle
**R→S→V→C→T→REVIEW**: code and tests are reviewed together, on a green suite.
It is **mandatory at every tier** and anchored mechanically at the commit gate —
`include_review` (spec_complete) and `override_review_skip` / `spec_tier` /
`dev_approval` (test_start) were removed and are rejected with
`reject_kind: 'review_option_removed'`.

- `rsct_phase_review_start` returns `comment_sweep`: every touched code file
  (git, against HEAD, untracked included), its remaining comments and the
  comments the change removed.
- `rsct_phase_review_complete` recomputes that sweep before any dialog. A code
  file that still has a comment rejects (`comments_remaining`). Each removed
  comment — renamed and deleted files included — needs a `comment_dispositions`
  entry: `discarded`, or `migrated` with a `destination` among
  `documentation/decisions.md`, `documentation/knowledge/anti-decisions.md`,
  `docs/decisions.md`, where the comment text (at least 20 characters) must be
  in the lines added to that file (`dispositions_missing` returns
  `pending_dispositions`; also `migration_missing`, `disposition_unknown`,
  `disposition_duplicate`). Functional comments are kept by a closed allowlist
  of full-body patterns (shebang, licence header up to 30 lines,
  `@ts-expect-error`, `eslint-disable…`, `# noqa`, `NOSONAR`, `stylelint-disable…`,
  MySQL `/*+ hint */`, HTML conditional comments, …).
- Files the sweep cannot verify (`unsupported_language`, `unknown_extension`,
  `sql_dialect_missing`, `parse_error`, `binary_or_encoding`,
  `engine_unavailable`, `git_filter`, `head_unverified` — the HEAD version could not be
  scanned) and files listed in `exempt_files`
  (generated / vendored / legacy_baseline) go to one forced OS dialog only the dev answers: Yes
  makes those exact file versions committable without a mechanical comment or
  dead-code check, No
  rejects the REVIEW (`unverified_declined`), no channel or a dialog that ends
  without a Yes or No rejects (`unverified_undecided`). `legacy_baseline` is for
  comments that predate the no-comments rule on the first commit of a branch: it
  is accepted only while the branch has no commit yet (`legacy_baseline_refused`
  otherwise, before any dialog), the dialog names the branch, how many commits the
  repository already has on its other refs and the comment count per file, and
  says RSCT did not check that the comments predate the rule; the approval counts
  at commit only while the branch is still unborn (ADR-037).
- When comments were removed, files are unverified or an allowlisted comment
  changed, the §C dialog is forced (`trust_allowed_for` ignored) and names a
  report under `.rsct/reports/`. On success the tool stamps a sweep ledger —
  path + git blob id — in phase-state (kept across `rsct_phase_abandon`) and
  audits `review.sweep_stamped` / `review.unverified_decision`.
- `rsct_request_commit` checks every staged code file against that ledger before
  any dialog and again right before `git commit`, on every authorization path.
  A pre-commit hook that slips unreviewed code into the commit returns
  `committed_with_drift` and blocks further commits (`review_drift`) until a
  REVIEW covers those paths; a hook that only reformats is re-stamped.
- That ledger and the drift record live in `.rsct/phase-state.json`. When the
  file cannot be read, `rsct_request_commit` rejects **every** commit —
  docs-only included — with `review_unreadable`, at both check points, until the
  file is repaired or deleted. An empty or absent file is not unreadable.
- **Dead code (JavaScript/TypeScript, 2.12.0).** In the same REVIEW, a symbol
  declared in a touched file that nothing in the project references — its own
  file included — rejects `dead_code_remaining`; `pending_dead_code` lists each
  one with its declaration text and `declaration_sha256`. References are
  resolved (imports, aliases, default and namespace imports, re-exports followed
  to the end, local export clauses, tsconfig `paths`/`baseUrl`, scope
  shadowing with values and types kept apart), so a name that merely appears in
  a comment, a string or an unrelated symbol does not keep code alive, and self
  or mutual recursion is dead. A declaration whose initializer runs code when
  the module loads (a call, `new`, `await`, an assignment, a decorator, a static
  block) is never reported: its binding may be unused, but removing the
  statement removes the effect. The developer decides each symbol: remove it,
  or keep it with a `dead_code_keeps` entry (`path`, `name`,
  `declaration_sha256`, `note` with the reason given). A new keep forces the §C
  dialog, is written to the REVIEW report the dialog names (the dialog itself
  shows ten), is audited as `review.dead_code_kept`, and holds only for those
  exact declaration bytes (`dead_code_keep_stale` once they change — a hook that
  reformats a kept declaration therefore lands as drift, and the next REVIEW
  asks again). `rsct_request_commit` re-derives the verdict from the STAGED
  bytes in the index — never the working tree — at both check points
  (`dead_code_staged`), honours a keep only when its audit line exists, and
  re-checks a file a pre-commit hook rewrote; if that check cannot run, every
  rewrite lands as drift. What the scan cannot settle — a file no resolved
  import reaches (an entrypoint), an importer it cannot parse, a namespace used
  as a value, an import it cannot resolve or that matches a file only in another
  letter case (by the names that import uses), a
  computed `import()`/`require()`/`import.meta.glob`, a classic script's
  top-level names, a file that calls `eval` — is left unknown and named in
  `hints`, never reported dead and never passed silently. A file that checks for
  `module`, `exports` or `define` before exporting is judged like any other, with
  a hint saying a page could still load it with a script tag and reach what was
  reported. A touched file over
  2 MB is not parsed: the REVIEW and the commit refuse it, named, until the
  developer lets it through `exempt_files`. A commit refusal also names the
  files not staged yet that mention a refused symbol. Build output
  (`dist/`, `build/`, `coverage/` directly under a package root), vendored
  code, files the developer allowed without a mechanical check, and touched
  files in other languages are reported as not checked. Types are not judged.
- The scripts `/rsct-setup` installs (`.rsct/scripts/sanitize-permissions.js`,
  `.rsct/scripts/edit-scope-guard.js`, `.rsct/scripts/terminal-guard.js`, `.rsct/scripts/governance-guard.js`, and with the
  auditor on `.rsct/scripts/auditor-agent-guard.js`, `.rsct/scripts/auditor-caller-guard.js`,
  `.rsct/scripts/auditor-subagent-start.js`) need no REVIEW when their bytes are exactly
  the copy this `rsct-mcp` ships — shebang, the version stamp of this server, the
  shipped body; CRLF tolerated, nothing else. Any other content, path or version
  takes the path above (2.11.1).
- A phase `_start` without `spec_slug`, while phase-state still holds a different
  task name and no phase is active, returns `previous_task_pending` and writes
  nothing: ask the developer, then call again with `spec_slug` set to the recorded
  name (continue) or to `spec_ref` (new task). Restarting the same active phase
  keeps its name (2.11.1).
- Engines: tree-sitter (WASM, vendored under `grammars/` with a sha256 manifest)
  for JS/TS/TSX, Java, Python, PHP and CSS; parse5 for HTML (inline
  `<script>`/`<style>` go through the JS/CSS grammars); an in-house lexer for
  SQL, parameterised by `.rsct.json` `sql_dialect` (`postgresql` | `mysql` | `none`).

NOTE: the REVIEW *phase* is distinct from `rsct_persona_review` (a stateless
advisory lens).

Third-party code shipped for the sweep: `web-tree-sitter` 0.25.10 and the tree-sitter grammars (MIT, WASM under `grammars/`, listed with their versions and sha256 in `grammars/manifest.json`), `parse5` 7.3.0 (MIT) and its dependency `entities` 6.0.1 (BSD-2-Clause), bundled into `dist/index.js`.

**Plan-tracking gate (PH-1)** — symmetrically, `rsct_phase_code_start` refuses
the Code phase for `spec_tier ∈ {standard, complex}` unless the plan is tracked
on disk: `plan_<slug>.md` + `progress_<slug>.md` must exist (a multi-phase plan
also needs the per-phase `spec_<slug>.md`). Pass `plan_slug` to name the plan the
gate checks; `override_plan_tracking=true` bypasses, and like every other
`override_*` flag it requires a `dev_approval` and forces the OS dialog.
`trivial`/`small` skip it when a classify verdict backs the tier. A well-behaved §B flow creates these files at planning, so it
never trips the gate.

**Roadmap line (2.29.0, ADR-054)** — `rsct_phase_spec_complete` reads `plan_<slug>.md`
(`plan_slug`, default the phase's `spec_ref`) and refuses, before any dialog, when the plan
is not on disk (`plan_not_found`) or its `## Roadmap item` section does not hold exactly one
of `RM-NNN — advances`, `RM-NNN — completes` or `outside the roadmap: <reason>`
(`roadmap_line_invalid`), or when the item is not in `documentation/roadmap.md` or cannot be
worked on (`roadmap_item_unknown`, `roadmap_item_closed`, `roadmap_unreadable`). The dialog
shows the line. "Outside" passes with or without a roadmap and is recorded as
`roadmap.outside`. Merge, rebase, squash and a push to a protected branch then compare the
committed roadmap with that line; other pushes only show the result in the dialog.

**Run alone (2.16.0, ADR-029)** — `rsct_phase_code_start` with `run_alone=true`
and a `dev_approval`, at the root of the repository or worktree only
(`run_alone_not_at_root` elsewhere), asks the developer, in a forced OS dialog shown
after every other gate passed (`trust_allowed_for` ignored, no channel = refused),
whether the agent may run code → tests → review on its own and stop before the
commit. On Yes,
`.rsct/phase-state.json` gets a `run_alone` record and `rsct_phase_code_complete`
/ `rsct_phase_test_complete` close with no dialog (`status: "deferred"`), after the
same precheck and `dev_approval` validation as before; each phase waits in
`run_alone.pending`. `rsct_phase_review_complete` first shows one forced dialog per
pending phase, in order, before any sweep or file change, whatever spec the REVIEW
was started under; a Yes is kept even if a later dialog fails. A No sends the work
back to that phase (`run_alone_rejected`): that entry and every later one are
dropped, the mode ends, and `phase`, `scope_globs` and `started_at` are cleared. A No
to the REVIEW's own dialog, once nothing is pending, keeps the mode on: what is
redone closes again with no dialog and is asked again before any commit. `rsct_request_commit`
refuses (`run_alone_pending`), before any dialog and before a batch token is read,
while a record exists at the named folder or at its repository root — also after a
No — and a REVIEW named from a folder below that root is refused the same way. When
git cannot tell whether a record waits at that root (a linked worktree whose
`git worktree list` fails), the code start and the REVIEW refuse with
`anchor_unconfirmed`, with no dialog (ADR-070). The
record ends when a REVIEW is approved with nothing pending, or with
`rsct_phase_abandon` while a phase is active; abandon forces its dialog while
phases are pending and names them first. `rsct_phase_status` reports the record
only when there is one. Research, spec, verification and REVIEW completions are
never deferred.

**The auditor in a project (#166, ADR-063)** — `"auditor": { "enabled": true }` in `.rsct.json` turns on the
second model for the project; `tiers` (default `small`, `standard`, `complex`), `local_only` and
`require_eval` complete it. The block counts as on when any `.rsct.json` from the project folder to the top
of the worktree says so, in the working copy or at HEAD, and the tiers and flags of those blocks add up; a
field that is not valid takes its default and `rsct_load_context` warns about it. The agent's Edit/Write
cannot switch it off or loosen it, and a plan token never covers a commit that does (`auditor_changed`).
With it on, `rsct_phase_verification_start` records `plan_slug`, and `rsct_phase_code_start` refuses
another master plan than the one the V of the same `spec_ref` named (`auditor_gate_rejected`,
`auditor_plan_changed`), before any dialog and with nothing written to the phase state. A code start that
goes through freezes the plan: a copy of
`plan_<slug>.md` and `spec_<slug>.md` under `.rsct/auditor/plans/`, named by the hash of their text without
the `Status` and `Last update` rows and the `## Approval` section, and a signed `plan_frozen` record with the
higher of the V's and the code start's tier; when no plan or spec file is there, the hint says so. The records live in `.rsct/auditor/records.jsonl` of the
repository (the main worktree for a linked one), signed with the machine secret of
`rsct-mcp auditor set`, behind a `.gitignore` that holds `*`. With the auditor off, nothing of this runs.

**The auditor's locks (#166, ADR-063).** With the auditor on and the task's tier covered, a phase closes only
with the auditor's record of it, checked before any dialog and after the checks of today:
`rsct_phase_verification_complete` needs the `pm` role for the plan as it is now (standard and complex tasks),
`rsct_phase_test_complete` the `qa` role for the current change (also when run alone closes it with no dialog),
and `rsct_phase_review_complete` the `reviewer` role for the current change plus a `qa` for the change the
REVIEW started from (`rsct_phase_review_start` records it), after the comment and dead-code checks and the
run-alone dialogs. A role passes with an approving verdict, the developer's release of a rejection
(`rsct_auditor_release`), or the agent's own review recorded after the auditor and the subagent both failed;
otherwise the phase refuses with `auditor_verdict_missing` or `auditor_rejected`. `rsct_phase_code_start`
refuses when no `pm` verdict covers the plan it freezes for the task it continues (the plan changed after the V,
or the V named another plan), and the later phases refuse a plan that changed after the code start, or a frozen
copy that is gone or no longer matches (`auditor_plan_changed`). Lines of `records.jsonl` RSCT did not sign set
the file aside under a `.tampered-<time>` name; the new file keeps what imposes (the frozen plan, rejections,
the REVIEW start) and drops what lets a phase through, so the roles run again. A cut last line is dropped at the
next write. Each rejection is also kept in `~/.rsct/keys/auditor/rejections.json`: deleting it from `.rsct/`
does not buy a new audit of the same change in the same task, because RSCT writes it back. The falls to the
agent's own review and what was set aside appear in the next phase dialog, and stay listed until one is shown.

## Status

| Milestone | State |
|---|---|
| M1 — Recall MVP (F0 + F1 + F2) | ✅ gate passed 2026-06-03; merged to `main` (tag `v0.2.0-m1`) |
| M2 — Enforcement MVP (F2.5.0..F2.5.8b) | ✅ gate passed 2026-06-06; merged to `main` (tag `v0.2.0-m2`) |
| Post-M2 Track 1 (safety hardening) | ✅ closed 2026-06-06; merged to `main` (tag `v0.2.1-track1-safety`) |
| Post-M2 Track 2 (install + docs + adoption) | ✅ closed 2026-06-06; merged to `main` (tag `v0.2.2-track2-complete`) |
| Post-M2 Track 3 (audit train) | ✅ closed 2026-06-06; merged to `main` (tag `v0.2.3-audit-complete`) |
| M3 V phase (verification between spec and code) | ✅ shipped 2026-06-07; merged to `main` (tag `v0.3.0-m3-v-phase`) |
| M3 CAPs batch 1 (INV-2.2 5/5 + load_context active_phase + phase-state lock) | ✅ shipped 2026-06-07; merged to `main` (tag `v0.4.0-m3-caps`) |
| M3 L4 phase machine (classify_task + R/S/C/T + status) | ✅ shipped 2026-06-07; merged to `main` (tag `v0.5.0-m3-phase-machine`) |
| M3 CAPs batch 2 (rsct_phase_abandon + README polish) | ✅ shipped 2026-06-07; merged to `main` (tag `v0.5.1-caps-batch-2`) |
| M3 issue capture (rsct_capture_issue + lib/gh) | ✅ shipped 2026-06-07; merged to `main` (tag `v0.5.2-m3-issue-capture`) |
| M3 F3 personas (5 personas + persona_review + auto_persona) | ✅ shipped 2026-06-07; merged to `main` (tag `v0.6.0-m3-personas`) |
| M3 Tutor persona (6th persona + tutor_step) — closes M3 | ✅ shipped 2026-06-07; merged to `main` (tag `v0.6.1-m3-tutor`) |
| i18n pt-BR + EN vocabulary expansion (post-M3 polish from runtime testing) | ✅ shipped 2026-06-07; merged to `main` (tag `v0.6.2-i18n-pt-br-en`) |
| Post-M3 — T1c universe reads · T2 multi-repo topology + contract gate · T3 plan tokens · DX track (onboarding orchestrator, plain-language copy, guided contracts, `docs/`, REVIEW phase, producer-mismatch warning, version reframe) | ✅ shipped to `main`; ships in **v2.0.0** (brings the catalog 30 → **37 tools**) |
| flow-lock — plan-tracking gate (`code_start`) · consumer + `app.name` name-mismatch warnings (topology) · `/VERSION` single-source · `/rsct-clean-code` command · batch-token offer at planning · `pre_merge_ack` hygiene gate (merge/push) · worktree nudge (`classify_task`) | ✅ shipped to `main`; ships in **v2.1.0** (37 tools, unchanged) |
| plan-lifecycle-v2 — dialog-free free-commit lane (audit-anchored anti-rollback ceiling + sliding token) · integration gate (mechanical `plan_complete` cross-check + advisory-only cleanup + `rsct_plan_dispose` + retroactive reconciliation) · `rsct_request_rebase` (rebase/squash) · re-bootstrap `context_stale` flag + PreToolUse edit-scope guard · settings.json machine-path hygiene · unified idempotent `/rsct-universe` · `plan_file_retention` toggle | ✅ shipped to `main`; ships in **v2.2.0** (brings the catalog 37 → **39 tools**) |
| field-test-repairs — install-drift ranking (content evidence; `security` only when an enforcement script is **absent**) · V-phase stale-label repair + `clear_phase` deprecation · commit-message cap (`message_too_long`) · `rsct_capture_issue` adapts to the host repo's labels/types · advisory channel on every `request_commit` return path · `auditFields` collapsed 15 → 1 | ✅ shipped to `main`; ships in **v2.3.0** (39 tools, unchanged) |
| hook-registration — install drift also checks whether the enforcement **hooks are registered** in `.claude/settings.json`, not just whether the script files are current; a present-but-unwired script now escalates alongside an absent one · `stale_components` → `affected_components` (carries a `registration` state) · four doc pages corrected on where the hooks actually live | ✅ shipped to `main`; ships in **v2.4.0** (39 tools, unchanged) |
| backlog-sweep — unowned `.claude/settings.json` drift reported at the commit gate (#17) · REVIEW gains `findings_actions[]` + a `block` abort (#19) · the install-drift advisory reaches push/merge and the OS dialog, and suspends the free-commit lane (#25) · commit-message cap elicited at setup instead of imposed (#26) · sanitizer relocates machine paths out of `permissions.allow[]`, and every shared-JSON parse site tolerates a UTF-8 BOM (#12) · `verification_start` refuses to overwrite an active phase (#27) · `verify:dist` runs in CI (#28) · excerpt / section-query / finding-vocabulary helpers consolidated (#10) | ✅ shipped to `main`; ships in **v2.5.0** (39 tools, unchanged) |
| security patch — five `git` bypass forms closed in the poison-pill detector, incl. the wildcard `Bash(git -C:*)` that commits in ANOTHER repo (#32) · all four open Dependabot advisories cleared by hand, because `fast-uri` is bundled into the tracked `dist/` and a lockfile-only fix leaves the vulnerable code in the shipped artifact | ✅ shipped to `main`; ships in **v2.5.1** (39 tools, unchanged) |
| silent-drift-repairs — two mechanisms built to make drift visible were themselves reporting "fine". `install.sh` wrote a line of `version.ts`'s DOCSTRING into `~/.rsct/VERSION-CODE`, and since both sides of the comparison read that file the code axis said `same` forever (#44) · `CLAUDE.md` rule sections were FROZEN at their install release — Phase 2's "never overwrite present-en" meant a changed `rules/X-*.md` never reached a project, while Phase 4.4 kept restamping `rsct_version` so the field a dev would check said "current" (#45). New Phase **4.3b** reconciles the nine sections under one invariant: a body is rewritten only when its authorship is PROVABLE (hash matches the marker, or the body already matches the shipped rule) · section markers gain `sha256-body=` (additive — schema id stays `v=1.0.0`) | ✅ ships in **v2.7.0** (39 tools, unchanged) |
| legacy-command-references — `/rsct-universe` now **creates AND links in one run**: state B stopped at creation, leaving the dev with a universe and an unlinked project until they ran the command a second time · 27 places still pointed at `/rsct-init-universe` / `/rsct-canonical-source`, which `install.sh` deletes — nine of them runtime hints in `get_universe`, `topology` and the onboarding detector, i.e. the text an agent acts on | ✅ ships in **v2.6.1** (39 tools, unchanged) |
| review-binding — the V and REVIEW phases stop being completable by answering nothing (#40): every finding raised needs an action, ids are validated against the stored baseline, duplicates and stale answer sets are rejected, and `rsct_phase_review_start` gains a declared `findings[]` so REVIEW has a baseline at all · rejections return `open_findings` (and `rsct_phase_status` lists them) so a resumed session can answer without re-running `_start` · the test gate treats "a completed review has no pending findings" as an invariant, which also catches a downgraded binary stamping `completed_at` without the check | ✅ ships in **v2.6.0** (39 tools, unchanged) |
| update-check-default — the GitHub release check flips opt-IN → **opt-OUT** (#38): consent absent now means consult, so a dev who never answered stops being silent about security patches · declines become **per release** (`decline_update`), and only the release actually on offer is accepted · `RSCT_UPDATE_CHECK` env kill switch · `/rsct-setup` Phase 4.9 becomes echo-only (no question, no write) · fixes a retry storm and a future-timestamp freeze that were live for consenting users | ✅ shipped to `main`; ships in **v2.6.0** (39 tools, unchanged) |

**48 tools · 5 resources · tsc strict · ESM (server and seven hook scripts) ·
tree-sitter grammars (WASM, `grammars/`) · cross-platform (Windows / macOS / Linux)**

---

## Install

Requirements: Node 20+, npm 10+.

From the repository root, run the installer:

```bash
bash scripts/install.sh
```

It copies the prebuilt package (`package.json` plus what its `files` field lists)
into `~/.rsct/mcp-server`, links the global `rsct-mcp` command to that copy, and
then checks that the `rsct-mcp` on PATH is that copy and starts. The clone is not
what runs: switching branches, moving or deleting it changes nothing until the
installer runs again.

Changed `src/`? Build first, then run the installer:

```bash
cd mcp-server
npm install
npm run build
```

To run a working tree as the machine's `rsct-mcp` on purpose — a link to the
clone — see [CONTRIBUTING.md](../CONTRIBUTING.md#running-your-working-tree-as-the-machines-rsct-mcp).

Verify the binary boots cleanly:

```bash
# Git Bash / macOS / Linux:
node dist/index.js < /dev/null
# Windows PowerShell (PowerShell does not accept `<` as stdin redirect):
#   cmd /c "node dist\index.js < NUL"
# OR via the global binary (after the installer ran):
#   rsct-mcp  # then Ctrl+C after the ready log appears
```

Expect on stderr (single JSON line, then clean exit 0):

```json
{"level":30,"time":"...","name":"rsct-mcp","version":"x.y.z",
 "tools":["rsct_status","rsct_load_context","rsct_get_decisions",
          "rsct_get_knowledge","rsct_get_environments",
          "rsct_get_architecture","rsct_get_universe",
          "rsct_universe_sync",
          "rsct_get_topology","rsct_detect_onboarding",
          "rsct_check_premise","rsct_check_branch",
          "rsct_check_secrets","rsct_check_edit_scope",
          "rsct_request_commit","rsct_request_push",
          "rsct_request_merge","rsct_request_rebase",
          "rsct_plan_authorize","rsct_plan_revoke",
          "rsct_plan_dispose","rsct_classify_task",
          "rsct_phase_status","rsct_phase_research_start",
          "rsct_phase_research_complete","rsct_phase_spec_start",
          "rsct_phase_spec_complete","rsct_phase_verification_start",
          "rsct_phase_verification_complete","rsct_phase_code_start",
          "rsct_phase_code_complete","rsct_phase_review_start",
          "rsct_phase_review_complete","rsct_phase_test_start",
          "rsct_phase_test_complete","rsct_phase_abandon",
          "rsct_capture_issue","rsct_persona_review",
          "rsct_auto_persona","rsct_tutor_step","rsct_audit",
          "rsct_session_record","rsct_memory_search",
          "rsct_auditor_run","rsct_auditor_self_review",
          "rsct_auditor_release","rsct_auditor_package",
          "rsct_auditor_verdict"],
 "resources":["rsct://decisions","rsct://architecture",
              "rsct://plan","rsct://progress"],
 "resource_templates":["rsct://knowledge/{category}"],
 "msg":"rsct-mcp ready"}
```

The immediate exit is correct: the server reads MCP protocol from stdin;
piping `/dev/null` (or `NUL` on Windows) gives it nothing, so it closes
after the ready log.

> The JSON above is an illustrative example — the `version` and exact tool list
> reflect whatever build you have installed, not a pinned snapshot.

---

## Register with Claude Code

The installer registers the server; it asks for the scope:

- **[1] Solo developer — USER scope (Recommended)** — it runs
  `claude mcp add rsct rsct-mcp --scope user` once per machine, so the tools
  resolve in every project. Without the `claude` CLI on PATH it prints that
  command to run by hand.
- **[2] Team — PROJECT scope** — it records the choice in `~/.rsct/mcp-scope`, and
  `/rsct-setup` (Phase 4.V.c2) writes a committable `.mcp.json` in each project
  and approves it in `.claude/settings.local.json`. A user-scope entry wins over
  every project `.mcp.json`, so the installer offers to remove it first.

Registering by hand is only an alternative, and a user-scope entry still wins
over it. From inside a project directory:

```bash
claude mcp add rsct rsct-mcp --scope project
```

This creates / updates `.mcp.json`, which stays pending until the developer
approves it (Claude Code's prompt, or `enabledMcpjsonServers` in `.claude/settings.local.json`):

```json
{
  "mcpServers": {
    "rsct": {
      "command": "rsct-mcp",
      "args": []
    }
  }
}
```

`args: []` — no path. The server auto-detects the project root from its cwd or
the `CLAUDE_PROJECT_DIR` env var Claude Code sets, or from an explicit
`project_root` tool argument. Do **not** put `["--project-root",
"${workspaceFolder}"]` here: Claude Code does not expand that placeholder, so
the server would receive the literal string and resolve it against its cwd
(`C:\Windows` on WSL-from-Windows) — reporting `rsct_installed: false`. To pin a
root explicitly, pass a real absolute path or set `RSCT_PROJECT_ROOT`.

**Restart Claude Code** so the new MCP server is picked up. The tools
`mcp__rsct__rsct_*` should appear in the tool list, and the `rsct://...`
resources should be browsable from the resource picker.

---

## M1 validation guide

This is the dev-owned checklist required to clear M1 and proceed to M2.
Each row is one prompt / one verification.

> Use a copy of [`tests/fixtures/sample-rsct/`](./tests/fixtures/sample-rsct/) outside
> this repository as the test project, with `git init -b main` run in it. It has
> `.rsct.json`, `documentation/decisions.md`, `documentation/knowledge/*`, a
> plan and its progress file, sample modules and an impact analysis. The
> rsct-framework repo itself is not an rsct project.

### Pre-flight

- [ ] `rsct-mcp` is on PATH (`where rsct-mcp` on Windows / `which rsct-mcp` on Unix).
- [ ] `node dist/index.js < /dev/null` prints the ready log and exits 0.
- [ ] `claude mcp add rsct rsct-mcp --scope project` ran from the test project root.
- [ ] Claude Code restarted after registration.

### Tool checks (7)

Ask Claude each prompt in a fresh chat and verify it invokes the tool
listed (visible in the tool-use trace) and that the response matches the
file content on disk.

| # | Prompt | Expected tool | Verify |
|---|---|---|---|
| 1 | "What rsct project am I in?" | `rsct_status` | Returns project name, protected branches, current branch. |
| 2 | "Give me a session bootstrap — plan, decisions summary, knowledge graph coverage." | `rsct_load_context` | Lists active `plan_<slug>.md`, premise + ADR counts, knowledge categories present/missing. |
| 3 | "List the firm premises in this project." | `rsct_get_decisions` with `filter.kind=premise` | At least one entry from `documentation/decisions.md`. |
| 4 | "Show me business rules captured in the knowledge graph." | `rsct_get_knowledge` with `category="business-rules"` | Sections from `documentation/knowledge/business-rules.md`. |
| 5 | "What's the delta between prod and base profiles?" | `rsct_get_environments` with `scope="profiles"` | Per-profile added/modified lists; secret-shaped values masked as `***MASKED***`. |
| 6 | "What's the impact of changing the orders module?" | `rsct_get_architecture` with `scope="impact"`, `module_name="orders"`; or `rsct_get_topology` with `paths` and `impact: true` | Returns `documentation/impact/orders.md` parsed into sections; the topology call lists the files that import the paths and the impact docs bound to them. |
| 7 | "Check whether 'use DynamoDB for orders' conflicts with existing decisions." | `rsct_check_premise` with that claim | Returns `recommendation` (one of proceed / conflict / requires_revision) and matched entries with `shared_tokens`. |

### Resource checks (5)

| # | Prompt | Resource | Verify |
|---|---|---|---|
| 1 | "Read `rsct://decisions` and tell me the most recent ADR." | `rsct://decisions` | Returns the full markdown of `documentation/decisions.md`. |
| 2 | "Read `rsct://knowledge/anti-decisions`." | `rsct://knowledge/{category}` template | Returns the body of `anti-decisions.md`; non-existent category errors. |
| 3 | "Read `rsct://plan`." | `rsct://plan` | Returns the active plan body. |
| 4 | "Read `rsct://progress`." | `rsct://progress` | Returns the matching progress body. |
| 5 | "Read `rsct://architecture`." | `rsct://architecture` | Returns `documentation/architecture.md`. |

### Sign-off (4-bullet M1 gate)

- [ ] `rsct-mcp` registers and runs on the primary maintainer platform (e.g., Windows + Git Bash).
- [ ] All 7 tools and 5 resources respond as expected (tables above).
- [ ] Claude reads `decisions.md` via tool in a real conversation (Tool check #3 or #7 is the canonical proof).
- [ ] Dev signs off in progress_rsct-mcp-v1.md to start M2.

If any row fails, capture the failure (tool name, prompt, actual vs expected
response) in the progress file before opening a fix.

---

## Tools reference

This section and the next cover part of the catalog. A tool with no entry here
still has options: read its `inputSchema`, which the server publishes for every
tool.

Every tool validates its input with `zod` in strict mode (unknown keys are
rejected). Outside an rsct project the query tools (`rsct_status`,
`rsct_load_context`, `rsct_get_*`, `rsct_check_*`, `rsct_detect_onboarding`)
return `rsct_installed: false` instead of an error; the `rsct_request_*` and
`rsct_plan_*` tools have no such field. An output field marked `?` may be absent
or `null`.

### `rsct_status`

Fast bootstrap check. Returns rsct identity, protected branches, git state, the
[`universe` block](#the-universe-block), and hints.

`protected_branches` is the list the §C gates actually enforce — `.rsct.json`
`protected_branches[]` plus `protected_patterns_extra`, or the built-in defaults
when the key is absent. A project with no `.rsct.json` reports none.

- Input: `project_root?`, `update_check?` (`"on"|"off"`), `decline_update?` (a release tag)
- Output: identity, git, `worktree`, `universe`, `topology`, hints

The bootstrap marker is **evaluated before it is stamped**, so the report describes the
session as it was on entry, not the state this call just wrote. `hints[]` carries one line
when `documentation/roadmap.md` or `documentation/requirements.md` is missing or still the
empty template, when §0 had never been recorded, when the recorded marker was older than the stale window,
or when the marker could not be written (another session holds the phase-state lock, or the
write failed) — and stays silent when it was already fresh. Stamping is still best-effort:
`rsct_status` never fails on a metadata write.

The two update-check parameters are the response channel for the release hint this
tool emits (the check consults by default since v2.6.0 — see
[README § Update check](../README.md#update-check-what-leaves-your-machine-and-how-to-turn-it-off)).

- `decline_update:"v2.6.0"` records that the dev declined **that release**: it is
  never raised again, a newer one asks once more. Only the release currently being
  offered is accepted — any other tag is rejected and nothing is written, so a
  mistyped or pre-emptive decline cannot silently swallow a future security patch.
  Pass it only when the dev actually declined.
- `update_check:"off"` turns the check off for the machine; `"on"` restores it.

The handler is tolerant by design: a value it does not recognise (including a
non-string) produces a hint rather than an error, because `rsct_status` is the tool
every session starts with and failing it would also cost the caller git state,
topology and the install-drift security advisory. Note the published `inputSchema`
still advertises `enum: ["on","off"]` — that is the contract the agent should follow,
and an MCP client that validates arguments locally may reject a variation before the
handler ever sees it.

`RSCT_UPDATE_CHECK=off` in the environment overrides both parameters; when it is set,
`update_check:"on"` says so instead of claiming an effect it cannot deliver.

### The findings gate (V and REVIEW)

Both phases raise findings and both refuse to complete while any of them has no
action (#40). The gate itself is one implementation, in `lib/findings.ts`, so its
rules cannot drift — though the two tools still call it from different points in
their own sequence (V after its `spec_ref` check, REVIEW before `gatePhaseComplete`,
which is why REVIEW passes the stored `spec_ref` into the gate).

- **Coverage** — every finding the phase raised needs an action. This is what makes
  the phase bind; before it, `findings_actions: []` closed a phase that had raised
  five problems.
- **Id validation** — an id not in the stored baseline is rejected rather than logged.
  Duplicates too: two actions for one finding is not a decision.
- **Run identity** — `_start` returns a `findings_run_id`; echo it at `_complete`.
  Supplying a stale one is rejected as a set. Omitting it is allowed: the id set is
  what the run id hashes, so a stale answer usually surfaces as unknown-or-unanswered
  anyway. It is not airtight — a re-run that happens to produce the *same ids* yields
  the same run id, and for REVIEW the ids are agent-chosen, so an agent reusing id
  strings defeats it by construction. It catches the accident, not the adversary.
- **Cross-spec** — a stored baseline whose `spec_ref` differs from the one being
  completed is refused outright. Without that, a re-plan could be completed by
  answering the previous spec's findings, which also pruned them.
- **Recovery** — a findings-gate rejection returns `open_findings`, and
  `rsct_phase_status` lists them, so a resumed session never has to re-run `_start`
  (which would rewrite the baseline it is being measured against). Other rejections
  (`block_actions_present`, the §C gate) do not carry the field.
- **Fail-open** — no usable baseline (absent, empty, `null`, not an array, or elements
  without ids) skips every check. An unreadable baseline must never make a phase
  uncompletable.

REVIEW's baseline is **declared**: `rsct_phase_review_start` takes `findings[]`,
because #33 established there is no viable mechanical producer for it. That closes
"declared five, answered none" — it does not close an agent that declares nothing,
and the tool descriptions say so rather than implying a stronger guarantee.

#### How a finding is known (#75)

The gate above could prove a finding was *answered* and never that it was *true*: a
measured fact and an untested guess were stored, counted and gated identically. Each
finding now carries an `evidence` class — `measured` (the command, an output excerpt,
and **what else would produce that same output**), `reported` (the source, and whether
it was checked against a commit or a working tree), or `hypothesis` (how to falsify
it). The two phases get it from different places, because they are structurally
different: **V** findings are machine-produced, so the framework classifies its own
from a static `source` table; **REVIEW** findings are agent-declared, so the agent
supplies it.

- **Optional at the door, degraded when absent.** Omitting `evidence` is never a
  rejection — the finding counts as an *unrecorded* hypothesis. What IS rejected is an
  inconsistent claim: `measured` with no command. Absent, malformed or unrecognised
  becomes `hypothesis`, never fact.
- **`open_findings` carries it.** The recovery payload returns the class with the
  finding, so a rejected or resumed session answers without re-deriving evidence it no
  longer has — and a legacy finding stored before this still parses, still gates, and
  reads as unrecorded.
- **The mix is surfaced** in `rsct_phase_status`, `rsct_load_context`, both `_complete`
  summaries, the approval dialog and the audit log — *"12 findings, 11 of them
  hypotheses"* before the dev approves. Three surfaces rather than one, because the
  `trust` channel renders no dialog at all.
- **What it does not do.** Nothing here checks whether `also_explained_by` is honest;
  the class separates *kinds* of knowing, not strengths within a kind, so two findings
  from the same source stay indistinguishable from each other. `findings_run_id` still
  hashes ids only, so re-declaring the same ids with weaker evidence does not read as a
  stale set.

Findings also record `head_sha` (full, never an abbreviation) and `observed_at` at the
phase start; `_complete` compares against HEAD and reports `head_stale`. It **marks,
never rejects** — HEAD moves while a review is open when non-code changes, or code an
earlier REVIEW stamped, are committed (unstamped code cannot be committed at all). Unknown is `null`, never `true`.

### `rsct_load_context`

Full session bootstrap — `rsct_status` plus active plan, decisions snapshot, roadmap, knowledge index, next-action hints.

- Input: `project_root?`, `decisions_excerpt_count?` (default 3, max 20)
- Output: structured snapshot for session priming (identity, git, active plan,
  decisions, `roadmap`, knowledge, `universe`, `next_action_hints`)

The `roadmap` block reads `documentation/roadmap.md`: `state` (`ok`, `absent`, `wrong_case`,
`unreadable`, `skeleton`, `no_items`, `ids_unparsed`), `path`, `vision`, `out_of_scope`,
`current_items` (in progress, or due now and still open), `items_total`, and how many entries
were left out of each list (`out_of_scope_omitted`, `current_items_omitted`; twenty are shown).

With the auditor on in the project, and only then, the output has an `auditor` block: `enabled`, `tiers`,
`local_only`, `require_eval`, `warnings`, `machine` (`approved`, `not_approved`, `unconfigured`,
`invalid_config`, `key_unreadable`; read with no dialog), `removed_at` (when `rsct-mcp auditor off`
removed the configuration), `level_changes` (the last five roles of this repository that the auditor did not
do, with the cause) and `level_changes_total`. A broken block is reported in `next_action_hints[]` even when
it leaves the auditor off.

With the project memory on, and only then, the output has one more block, `session_memory`:
`last_record` (`path`, absolute, `null` when the file is gone; `saved_at`, `branch`, `same_folder`, `commits_since`), `unrecorded`
(`since`, `events`: work of the last ten days that is in no record) and `notice`.

Same pre-stamp evaluation as `rsct_status`, reported in `next_action_hints[]`. One
difference: this tool also clears the `context_stale` re-bootstrap flag, and that clear
rides in the **same write** as the marker — so when the write does not land, the hint says
the flag was NOT cleared and the edit guard is still blocking.

### The `universe` block

Both `rsct_status` and `rsct_load_context` surface the org-level **universe**
(the layer created/adjusted and linked by the unified `/rsct-universe`
command). They compute it from a single shared source, so the two
outputs never drift, and it is **fail-graceful**: any error degrades to an empty
block and never throws into the bootstrap path. A project with no universe behaves
exactly as before this feature existed (`available: false`, no hint).

The block is **always present** with these fields:

| Field | Type | Meaning |
|---|---|---|
| `available` | boolean | `true` only when a universe was resolved AND its `.universe.json` was read. |
| `name` | string \| null | Universe name (from `.universe.json`, else `.rsct.json universe.name`). |
| `local_path` | string \| null | The resolved universe path that was chosen (transparency). |
| `registered_apps_count` | number | Count of `applications/<app>/` **directories** (ground truth — not the `.universe.json` list length). |
| `this_app_registered` | boolean | Whether this project's app is registered in the universe. |
| `note` | string \| null | Diagnostic for the degraded / configured-missing / reconciliation states. |
| `governance` | object | Index of the org's governance: `{ available, governance_dir, docs[], has_index }`, slugs only, plus `source` (`universe`, `notion` or `invalid`) and, with `notion`, the link of the root page in `notion_url`. Read the content with [`rsct_get_universe`](#rsct_get_universe). Empty when no universe or no `docs/governance/`; with `notion` the slugs are always empty, and that is never "no governance". |

When the block carries an actionable message, a one-line `hint` is also pushed into
`hints` (status) / `next_action_hints` (load_context). States:

- **none** — no universe found (or project not rsct-managed): empty block, no hint.
- **found + registered** — `available: true`, `this_app_registered: true`, no hint.
- **found + NOT registered** — `available: true`, `this_app_registered: false`, plus a
  hint to run `/rsct-setup` to register the app (see [Phase 4.8 registration](../README.md#universe-app-registration)).
- **configured-missing** — `.rsct.json universe.local` points somewhere that does not
  exist: `available: false`, `note` "configured but not found", hint to fix it.
- **unreadable (degraded)** — the directory exists but `.universe.json` is missing or
  corrupt: `available: false`, `note` "found but unreadable".
- **reconciliation** — the `.universe.json registered_apps[]` index and the
  `applications/<app>/` directories disagree: `note` explains the mismatch.

### The `topology` block

Both `rsct_status` and `rsct_load_context` also surface a **topology** block (T2),
computed from the same single source, fail-graceful (absent config / universe → `mono`,
no hint). It reports the repo's place in a multi-repo org and is what the
contract-surface gate ([`rsct_request_commit`](#rsct_request_commit)) diverges on:

| Field | Type | Meaning |
|---|---|---|
| `confirmed_mode` | `'mono'\|'monorepo'\|'multi-repo'` \| null | The dev-confirmed mode from `.rsct.json topology.mode` (authoritative — what the gate uses). `null` until `/rsct-setup` confirms it. |
| `inferred_mode` | `'mono'\|'monorepo'\|'multi-repo'` | Silent inference from on-disk signals — only **pre-selects** the explicit ask; never gates. |
| `confidence` | `'high'\|'medium'\|'low'` | Confidence of the inference (monorepo is always `low`). |
| `effective_mode` | mode | `confirmed_mode ?? inferred_mode` (what to display when unconfirmed). |
| `signals` | object | `{ universe_available, registered_apps_count, this_app_registered, nested_app_markers, universe_external }`. |

The gate is enforced **only** when `confirmed_mode === 'multi-repo'` AND a `contracts.json`
exists at the universe root AND a produced surface is touched. When `confirmed_mode` is
`multi-repo` but the gate can't fire (no universe linked / no `contracts.json`), a HIGH
**inactive-gate** hint is pushed so the off gate is never silent. Read the contract graph
with [`rsct_get_topology`](#rsct_get_topology).

### `rsct_get_decisions`

Returns firm premises and ADRs from `documentation/decisions.md`, optionally filtered.

Headings parse at `##` or `###`, with `—`, `–`, `-` or `:` as the separator — §H
still prescribes one shape to write, the reader just tolerates the rest. A file that
exists but cannot be read, or that mentions decision ids yet yields no entry, is
reported in `hints` instead of returning a clean zero. Every tool that reads the
corpus carries that reporting: `rsct_load_context` in `next_action_hints`,
`rsct_check_premise` in `hints`, and the V-phase checklist behind
`rsct_phase_verification_start`.

- Input: `project_root?`, `filter?: { kind?: 'premise'|'adr', tag?: string, status?: 'active'|'superseded'|'deprecated' }`
- Output: matched decisions array + counts + hints

The parser also recognises optional `**Status**:` and `**Tags**:` lines
inside any premise or ADR section.

#### Decisions bound to code — `**Applies to**` (#152, 2.26.0)

A premise, an ADR or an anti-decision may carry one line naming the files it
governs, paths and globs relative to the project root:

```
**Applies to**: src/billing/**, src/ledger/*.ts
```

`- **Applies to:** …` (the anti-decision field style) reads the same, in any case,
with a `- `, `* ` or `+ ` bullet or none. The line **binds only when every
comma-separated item is a path token** (backticks removed, no spaces); a sentence
such as `**Applies to**: all money code` binds nothing and stays part of the entry's
text. Globs use the phase-scope matcher (ADR-015) and compare case-sensitively. A
glob that is absolute, leaves the project folder (`..`), is longer than 256
characters, has more than 4 `*` in one segment or uses braces is refused and
reported; a repeated `**/` is collapsed; an entry keeps at most 64 globs. A near
miss (`__Applies to__:`, a table row, `Applies-to`) is reported as not read.

- **The line only adds visibility.** A decision without it still applies everywhere,
  and `rsct_check_premise` reads every decision as before. A binding line stays out
  of the 3-line excerpt, so it never pushes a `never …` line out, and the premise
  check still scores its words with the title and the excerpt, so a line a project
  wrote before 2.26.0 keeps every match.
- **V** (`rsct_phase_verification_start`, complex and standard tiers): one `gap`
  finding, `address-now`, `measured`, emitted after every finding V raised before
  2.26.0, lists the decisions whose globs match a declared path or a file under a declared folder or
  glob (files from `git ls-files --cached --others --exclude-standard`; without git,
  a disk walk that skips only `node_modules` and `.git`; declared paths outside the
  project are dropped). Its title names the first 10 ids, its detail every id.
  Decisions are read at HEAD and in the working tree, so removing a line in the
  working tree does not hide it; a decisions file or folder that is a link at HEAD
  makes that side unreadable, and a hint says so.
- **REVIEW** (`rsct_phase_review_complete`): the §C dialog lists, among the framework
  lines, the decisions whose globs cover a changed file (every file the change
  touches, deleted and non-code ones included, matched repo-relative with the
  project's folder stripped). Ids added since HEAD, and ids whose line was removed or
  changed since HEAD, are marked and come first; past 10, the first 10, the count and
  a report under `.rsct/reports/`. Titles appear in the agent part, cut. An unreadable
  HEAD side or working-tree file, a branch with no commit yet and changed files that
  could not be read are said. The ids come back in `decisions_covering` (`ids`,
  `added_since_head`, `changed_since_head`, `report`; `ids` is `null` when the changed
  files could not be read) and are recorded on `review.complete`, so the `trust`
  channel keeps them too.
- **Problem report:** `rsct_get_decisions` and the V start `hints` name globs that
  match no file (a folder written without `/**` is called out), refused globs, lines
  that bind nothing and spellings not read, so a moved folder does not unbind a
  decision in silence.

Universe decisions do not take the line. Entries returned by `rsct_get_decisions`
carry `applies_to: { globs, rejected, unbound, unread, lines }` when they have the line.

#### Impact docs bound to code, and the import walk in V (#158, 2.27.0)

- **Impact docs** (`documentation/impact/*.md`, `README.md` excluded) may carry the same
  `**Applies to**:` line, with the same rules. V reads them at HEAD and in the working tree. A doc
  whose name is the base name of a declared path raises `Impact doc exists for <name>`, as
  before. A doc matched only by its globs (against the declared paths and the files under
  declared folders), or present only at HEAD, raises one `breakage` / `impact-doc` finding,
  `address-now`, at the very end (so the decision-scope finding above is no longer always last),
  listing the first 20 matched paths and the count, and marked "added since HEAD", "line removed or
  changed since HEAD", "deleted in the working tree" or "unreadable in the working tree". A doc
  read from HEAD only carries `reported` evidence against the HEAD commit. In an impact doc, a
  "not read" spelling is reported only when `applies to` is followed by `:`, `**` or `__`, so prose
  and table rows starting with those words stay quiet. The impact files are the developer's: the
  framework reads them and never writes them, and V lists the walk's importers beside them.
- **Every declared path counts all its importers.** Each declared path is walked on its own over
  one import index, so an importer of two declared paths counts under both. The finding's title
  carries the full count, its detail the first 10, and its `affected_paths` the importers the
  shared walk gave it plus those 10, so every importer still appears in some finding. A declared
  path whose importers were all listed under another one, and so had no finding before, gets one
  after the decision-scope finding. `discovered_importers` is unchanged.
- **Letter case.** `walk_stats.case_inexact_specifiers` (also on `verification.start`) counts
  relative imports that reach a file only when letter case is ignored, or reach a different file
  when it is not, decided from the directory listings so every system counts the same imports,
  whatever letter case the project root was given in; a specifier with a backslash is not counted;
  a hint names up to five. Resolution does not change, so the importer lists can still differ
  between a disk that ignores case (Windows, macOS) and one that does not (Linux): the hint says
  to treat them as a lower bound.
- **Speed.** One walk remembers what it asked the disk; nothing is stored between runs.

### `rsct_get_knowledge`

Reads `documentation/knowledge/<category>.md` and splits it into `##` / `###` sections.

- Input: `project_root?`, `category` (required), `query?` (case-insensitive substring across heading + body)
- Output: section list (level, heading, body, excerpt) + `available_categories` + hints

Non-canonical categories are accepted with a hint rather than rejected — projects may have custom categories.

### `rsct_get_environments`

Parses `application.properties`, `application-<profile>.properties`, and `.env*` files; computes per-profile deltas (added + modified); masks values matching INV-6 secret patterns.

- Input: `project_root?`, `scope: 'profiles'|'infrastructure'|'all'`
- Output: parsed files, detected profiles, profile deltas, infrastructure entries, masking summary

YAML files (`application*.yml`) are detected and listed in `yaml_files_detected_but_not_parsed` but not parsed in v1.

### `rsct_get_architecture`

Reads `documentation/architecture.md` and the `modules/` / `impact/` directories.

- Input: `project_root?`, `scope?: 'overview'|'module'|'impact'|'all'` (default `overview`), `module_name?` (narrows scope=module/impact)
- Output: overview file, modules set, impacts set + hints

### `rsct_get_universe`

Reads the linked **org-level universe's** governance content — `docs/governance/*.md`
and `docs/INDEX.md` — so Claude can consult org naming standards / the canonical-sources
map before proposing structure (the §0 rule treats org standards as authoritative over
local guesses). The universe layout is **not** the project layout: a universe has no
`documentation/{decisions,knowledge,architecture}`; its authority lives under
`docs/governance/`. Resolution reuses the same single source as the [`universe` block](#the-universe-block).
When `.universe.json` says the org keeps its governance in Notion, the same tool reads it there
([below](#governance-in-notion-164)).

- Input: `project_root?`, `scope?: 'governance'|'index'|'all'` (default `governance`), `doc?` (governance slug, narrows scope=governance; ignored for scope=index), `query?` (case-insensitive substring across heading + body)
- Output: `universe_available`, `universe_path`, `governance` index, `docs[]` (each `{ slug, exists, path, sections[] }`), `notion` (only with the governance in Notion) + hints

Fail-graceful: no universe linked, or governance unscaffolded → `universe_available: false`
/ empty `docs` with a hint (never an error). A `doc` slug that names no governance doc — one
with a path separator, `..` or an absolute path included — is left out of `docs`, and a hint
lists the slugs there are (no hint with `scope: 'index'`, where `doc` is ignored). An entry
with `exists: false` is a doc that could not be read, or a missing `docs/INDEX.md`.

#### Governance in Notion (#164)

`governance.source` in `.universe.json` is one value for the whole org. RSCT follows the version in the
universe's default branch as of the last `rsct_universe_sync`, else HEAD, else the working tree, and
reports the others when they differ.

- `scope: 'governance'` and `'all'` read the pages under the root, `'index'` lists their titles and
  ids, `doc` takes the id or link of one page under the root. `docs` stays empty.
- `notion` holds `read` (`complete`, `partial`, `failed`, `skipped`), `index[]` or `documents[]` (each
  with the date of its last change and a hash of the text read), `children[]`, and `not_read[]` with the reason for
  each page left out. One call makes at most 60 requests and returns at most 40 000 characters; the rest
  is in `not_read`. Each read goes to the audit log without the text (`notion_governance.read`).
- The key is the developer's: `rsct-mcp notion-key`, in their own terminal, asks for the root page and
  the key, checks it, saves it in `~/.rsct/keys/notion/` and walks the tree once to save the ids of its
  pages, which the [guard](#pretooluse-notion-governance-guard-164) uses. `--refresh` walks again with
  the saved key. The agent cannot read that folder (ADR-056).
- Without a key, on a failed read, or with no universe on the machine, the hints name the root page and
  say to read it with the claude.ai Notion connector.

`rsct-mcp governance` is what `/rsct-universe` runs. It uses no network and no key, and ends with
`GOVERNANCE_OK=yes` only when it did what was asked (exit 1: refused, nothing written; 2: wrong usage):

- `read <universe folder>` prints the source in effect, the one in the folder, how the two compare
  (`GOVERNANCE_COPY`), every note, and `GOVERNANCE_ONLY_HERE=yes` when the folder differs from
  the synced default branch and nothing fetched from the remote since then changes the choice;
- `set <universe folder> universe` or `set <universe folder> notion <link>` writes `governance` in
  `.universe.json` and changes nothing else in the file;
- `anchor <project folder> <link or id>` adds the root page to `universe.notion_roots` in `.rsct.json`.

### `rsct_universe_sync`

Fetches the linked universe from its remote, so the contract gate reads what the team already sent,
and moves the local copy forward when that is safe (since 2.30.0, ADR-055). Call it at session start,
after `rsct_load_context`, which reminds you while the universe has a remote.

- Input: `project_root?`, `dev_approval?` (only when `status` is `approval_needed`; `action_scope` starts with `universe_sync:`)
- Output: `status: 'synced' | 'not_synced' | 'not_needed' | 'no_universe' | 'approval_needed' | 'rejected'`, `reject_kind?` (incl. `'programs_moved' | 'programs_unreadable'`), `reason`, `universes[]` (`{ path, required, status, failure, reason, address, last_good, update, local_changes }`), `fabrication_signals`, `audit_path`, `audit_error`, `hints`

**One dialog, then none while nothing changes.** The address of the universe and every configured
program git runs to fetch and update it (ssh command, proxy, credential helper, remote helper,
filters, signing) are shown in a forced OS dialog, credentials masked. No fetch runs before that. The
approval is kept in the audit log (`universe.sync`), and the next calls, and every commit, push and
merge, fetch without a dialog until the address or a program is new or changed. An address other than
the `universe.remote` of `.rsct.json` is pointed out in the dialog.

**What the fetch does.** It fetches every branch of one remote — the one the current branch tracks,
else `origin`, else the only one — and the remote's default branch into `refs/rsct/default`. The
universe's own hooks and git's automatic cleanup are off, submodules are not entered, and no local
branch is written; git runs with no terminal, so a password or a passphrase has to come from a
credential helper or the ssh agent; the limit is 20 s. `failure` says what went wrong: `programs_new`, `remote_missing` (a
universe that was fetched before and now has no remote, or is gone), `remote_unclear`, `unreadable`, `offline`,
`denied`, `timeout` or `failed`. `required: false` marks a universe the project moved away from: no
`.rsct.json` leads to it, and the one that did leads to another universe that has a remote. Its failure is
said, and push and merge do not wait for it. It is still read while its folder is there when an approved
commit recorded it; after the folder is deleted, the tool asks the developer to confirm it once.

**When the local copy moves.** Only by fast-forward, and only when the copy has no local changes and
no commits of its own, is not inside the project's folder, and the new version keeps every contract
as it is and moves no submodule. The gate reads the local copy and the fetched one, so moving to a version that drops or
changes a contract would make the gate read less: `update.reason` says so, `update.contracts` names
them, and the developer updates the copy by hand.

**What was never sent.** `local_changes` carries the changed files, the local commits that are in no
branch of the remote (a branch merged by squash shows up here too) and the diff (cut at 300 lines or 20,000 characters; `cut` says so). The agent shows it and recommends that
the developer review and push it. The agent never does: `rsct_request_push` refuses the universe
(`universe_push`).

### `rsct_get_topology`

Reports the repo **topology** ([`topology` block](#the-topology-block)) plus the org-level
**contract graph** read from `contracts.json` at the universe root: the contracts this app
**produces** (its surfaces) and **consumes** (its dependencies). A contract is a *surface* —
path globs in the producer repo (`openapi/*.yaml`, `src/api/**`, `proto/**`) that consumer
apps depend on.

- Input: `project_root?`, `paths?` (files you plan to change, relative to the project root or
  absolute, at most 500), `impact?` (boolean, used with `paths`)
- Output: `topology` block, `contracts` graph (`{ available, contracts[], note }`), `produced[]`,
  `consumed[]`, `app_name`, `universe_path` + hints; with `paths`, also `paths_check`
  (`{ paths[], folders[], outside_root[], app_names[], universe_linked, contracts_readable,
  contracts_touched[], consumers[], notes[] }`); with `paths` and `impact: true`, also
  `paths_impact` (`{ importers[]: { path, count, direct, listed[]: { file, depth } },
  walk_coverage, impact_docs[]: { doc, mark, matches[]: { path, via }, match_count }, truncated,
  hints[] }`)

**Contracts touched by planned paths (2.25.0).** With `paths`, the answer lists the contracts
whose surface those paths touch and their declared consumers, read the way V and the commit gate
read contracts: every `.rsct.json` app name, and in each linked universe its working tree, HEAD,
fetched upstream and the fetched default branch. It never records the universe baseline, so the commit dialog keeps comparing
against the last approved commit. A folder is listed in `folders` (surfaces match files, so list
the files), a path outside the project root in `outside_root`; a project with no universe reads
"contracts do not apply", and no `app.name` or an unreadable `contracts.json` reads UNKNOWN — never
"none touched". Without `impact`, a hint names the flag.

**Importers and impact docs outside a phase (2.27.0).** With `paths` and `impact: true`,
`paths_impact` lists, for each file, the files that import it (the V-phase walk, depth 2; first 10
per file, at most 200 in total, all of them in `count`), the walk coverage and its hints, and the
impact docs matched by file name or by their `**Applies to**` line over the files and folders
given (first 20 matched paths per doc, all of them in `match_count`), read at HEAD and in the
working tree like V. `truncated` is true when any list was cut, and the summary hint says how many
notes sit in `paths_impact.hints`. It reads every source file of the project, so it is off by
default; `impact: true` without `paths` runs nothing and says so. The tool writes nothing.

In **multi-repo** mode, [`rsct_request_commit`](#rsct_request_commit) **blocks** a commit that
touches a produced surface (listing the affected consumers) unless
`dev_approval.override_contract_surface: { reason }` is given. Surface globs support `*` `**`
`?` only (no `{a,b}` / `[abc]`); `dir/**` needs the trailing slash and does **not** match a
sibling `dir.ext` file. A leading `**/` spans whole directories, so `**/api/**` covers `api/`,
`src/api/` and `any/dir/api/`, never `webapi/` or `openapi/` (2.11.2). Fail-graceful: no universe / no `contracts.json` → empty graph + a
hint (never an error).

**Name-mismatch warnings.** Whenever the contract graph and the universe are both
readable, `rsct_get_topology` validates every contract `producer`, every contract `consumer`,
and this repo's own `app.name` against the **registered apps** (the union of the
`applications/` directories and `.universe.json` `registered_apps[]`). The gate compares names
exactly and case-sensitively (`===`), so an unregistered or mis-cased name silently never
gates/matches — a case-only difference is flagged as a likely typo with the correctly-cased
name to use. The **`app.name` check is load-bearing**: because the gate's own left operand is
`config.app.name`, a folder-cased `app.name` (e.g. `Api-AdminAcme` vs the registered
`api-adminacme`) makes the gate silently never fire for **this** repo's own commits — that
case-drift is surfaced explicitly (an outright-unregistered `app.name` is just "not registered
yet" and is not flagged here). When the universe has **zero** registered apps, a single summary
hint replaces the per-name wall. Lists the offending name(s), not just a count.

### `rsct_detect_onboarding`

The onboarding orchestrator brain for `/rsct-setup`. Classifies the project's onboarding
**situation** — `is-universe` (a `.universe.json` is present → this is a universe repo, not an
app), `has-universe-linked`, `has-universe-unlinked`, `universe-configured-missing`,
`offer-register`, `siblings-no-universe` (same-org sibling repos detected, no universe yet →
offer to create one), or `solo` — and returns the recommended **route** for the setup prompt to
follow. The same-org sibling scan reads `../` one level (origin-pinned, CRLF-safe, case-folded
self-skip); universe discovery additionally probes the canonical candidate paths, which include
`$HOME/{projetos,projects,dev,workspace}/<org>-universe`. It never writes.

When the resolver returns nothing — typically before `.rsct.json` exists — a fresh project
sitting beside its org's universe used to be told to **create a second one**. Discovery closes
that: `discovered_universe_path` reports a universe found at a canonical path but not yet
resolved, and `universe.available` / `universe.local_path` keep meaning strictly what the
resolver returned.

- Input: `project_root?`
- Output: `rsct_installed`, `situation`, `recommended_route`, `discovered_universe_path`, the
  resolved universe/sibling signals + hints

### `rsct_check_premise`

Heuristic check: tokenises a claim, scores against decisions AND anti-decisions by shared-token overlap (`MIN_SCORE=2`), scans matched decision entries for negation patterns, returns a recommendation.

- Input: `project_root?`, `claim` (≥5 chars), `against?: 'premises'|'adrs'|'both'` (default `both`)
- Output: `recommendation: 'proceed' | 'conflict' | 'requires_revision'`, ranked decision matches (score, shared_tokens, negation_signal), anti-decision matches (score, shared_tokens), human-readable `reason`

`conflict` is returned when:
- a matched decision contains rollback / rejection language (`rolled back`, `superseded`, `deprecated`, `do not`, `rejected`, `anti-pattern`, `never`, `revogado`, `não usar`, etc.), OR
- the claim matches an anti-decision entry in `documentation/knowledge/anti-decisions.md` — the team explicitly abandoned that path. Anti-decision hits ALWAYS dominate the recommendation, even when an active premise also matches.

**Shipped placeholders are not entries (2.25.0).** A block equal to one of the blocks the templates shipped — the `#1` and `ADR-001` placeholders and the anti-decision example shipped before 2.25.0 — is skipped by both parsers, whatever its number; any real text in the title or the body keeps it an entry. In the V phase, a `conflict` finding names the matching decision that carries the negation, and an anti-decision hit also names the decision the claim would be charged with without it. A binding `**Applies to**` line (2.26.0) never enters either excerpt: inside the 3-line decision excerpt it would push out a `never …` line and turn a `conflict` into `requires_revision`. Its words are still scored with the title and the excerpt, so a line written before 2.26.0 keeps its matches.

Anti-decision headings parse at `##` or `###` with `—`, `–`, `-` or `:` as the
separator; §H prescribes `### AD-NNN — <title>` as the one shape to write, and the
reader tolerates the rest. Either corpus — `decisions.md` or `anti-decisions.md` —
that exists but cannot be read, or that mentions ids yet yields no entry, is
reported in `hints` rather than silently reducing the corpus to zero. That matters
most here: nothing upstream reads `anti-decisions.md`, so an unreported miss would
be the last word, and a `proceed` built on it is the most expensive answer this
tool can give.

---

## M2 features — Enforcement layer

M2 adds **7 new tools** (3 pure queries + 4 §C-gated mutating ops — commit,
push, merge and `rsct_request_rebase`) plus a SessionStart sanitizer hook.
Counting note, because the headings below invite the wrong answer: the
`§C-gated mutating ops` section documents **six** ops, since `rsct_plan_authorize`
and `rsct_plan_revoke` are filed there by subject while belonging to the post-M3
group. M2 is four. `README.md`'s group breakdown is the arithmetic of record. Together they materialize §C/§D/§E from
[CLAUDE.md governance rules](../rules/) as enforceable contracts: an "always
allow" entry in `permissions.allow[]` no longer bypasses commit/push/merge
(nor, since #91, rebase/cherry-pick/revert or `gh pr merge`)
on a protected branch or with secrets in the diff.

### Pure queries (NOT §C-gated)

#### `rsct_check_branch`

Reports whether a given branch is in the project's protected list.

- Input: `project_root?`, `branch?` (defaults to current HEAD)
- Output: `branch`, `is_protected: boolean`, `protected_list[]`, `source: 'default' | 'config' | 'config+extras'`

Honors `.rsct.json` `protected_branches[]` (replaces default) and
`protected_patterns_extra[]` (appends regardless). Used internally by
`rsct_request_*` tools; exposed so Claude can pre-check without triggering
the §C dialog.

#### `rsct_check_secrets`

Scans `git diff --cached` against INV-6 secret patterns
(`mcp-server/src/lib/secrets.ts` — single source of truth for the
INV-6 regex). Since 2.23.0 it reads with the flags `rsct_request_commit` uses: `--text
--no-ext-diff --no-textconv`, fixed `a/` `b/` prefixes and `diff.relative` off, so attributes,
diff drivers and repository config cannot hide content (ADR-039). Since 2.24.0 every git
command the RSCT server and its hooks run sets `GIT_NO_REPLACE_OBJECTS=1`, so a `git replace`
ref cannot either, and the reads turn off `diff.interHunkContext` and `diff.suppressBlankEmpty`,
which used to let a blank unchanged line end the scan of a hunk early (ADR-042).

- Input: `project_root?`, `staged_only?` (default true), `diff_override?` (programmatic test input)
- Output: `findings[]` (per-line classification: `key-name`, `value-shape`, etc.), `read_error` (`null`, or why git could not be read — never reported as "no findings"), `scanned_extra_patterns` (how many project patterns were applied), `invalid_extra_patterns[]`

Honors `.rsct.json` `secrets_extra_patterns[]` for project-specific
regexes. Invalid regexes are skipped (returned in
`invalid_extra_patterns[]` for diagnostics) — never abort the scan.

#### `rsct_check_edit_scope`

Compares a file path against the active spec phase's scope globs in
`.rsct/phase-state.json`.

- Input: `project_root?`, `file_path`, `phase_state_override?` (programmatic test input: read instead of `.rsct/phase-state.json`)
- Output: `status: 'in_scope' | 'out_of_scope' | 'unknown' | 'stale_context'`,
  `matched_glob` (`null` when none), `phase`, `spec_slug`, `scope_globs`,
  `rsct_installed`, `phase_state_exists`, `hints`

The answer comes from the same function the PreToolUse edit-scope guard runs, so
the tool and the hook agree on an absolute path in a managed project whose root
is the one holding `.rsct.json`. (Without a usable `.rsct.json` the hook lets
every scope through — it still makes the refusals listed under
[PreToolUse edit-scope guard](#pretooluse-edit-scope-guard) (`protected_path`,
`claude_settings`, `rsct_config`), except the one for the audit log, which reads its path
from `.rsct.json`, and still exits 2 on a fault of its own; the tool still answers
from the recorded list. For a
relative path, or a root that is a subfolder, the tool walks up to the
`.rsct.json` while the hook takes the root it is given.) In order:
`stale_context` while the re-bootstrap flag
is set, whatever the path; `unknown` when `.rsct/phase-state.json` is missing or
empty or no phase declared `scope_globs`; `out_of_scope` for a path carrying a
line terminator, and on Windows for a network-style path (`\\server\share\…`)
on a different host than the project, which cannot be told apart from one
pointing back into it; `unknown` for any other path outside the project root
(a different share of the same host included) — the scope
governs the project tree only; `in_scope` with `matched_glob: null` for a
plan-tracking file at the project root (`plan_*.md`, `progress_*.md`,
`spec_*.md`); then the declared globs.

Both the project root and the file are resolved first (`..`, links, letter
case on a case-insensitive disk), so `src/../README.md` is judged as
`README.md` and a project opened through a link matches its own list. On
Windows a Git-Bash drive path (`/c/Users/…`) is read as `C:\Users\…`. A path
that still reads as outside is checked once more by file identity: if one of
its parent folders IS the project root under another spelling, it is judged as
inside; anything not shown to be inside is outside. The globs are matched
against the path below the project root and nothing else — the folders above
the project never count, and an entry written as an absolute path does not
match. The comparison is case-sensitive and uses the resolved spelling (the
on-disk one on Windows and macOS; the typed one inside WSL on `/mnt/c`, where
`realpath` does not fold case) — `src/**` does not cover a folder stored as
`Src`; when the answer is `out_of_scope` because the list did not match, a
second hint names the path that was judged. A relative
`file_path` is taken from the project root (the hook takes it from the
directory the client reports).

Glob support v1: `*`, `**`, `?` plus
regex metachar escape; `{a,b}` and `[abc]` are deferred to v2. A leading
`**/` spans whole directories, so a scope of `**/build/**` covers `build/`
and `a/b/build/`, never `webbuild/` (2.11.2 — a scope that relied on the
old wide match now answers `out_of_scope`).

### §C-gated mutating ops

There are **four** §C-gated mutating ops: `rsct_request_commit`,
`rsct_request_push`, `rsct_request_merge` and `rsct_request_rebase`. All four pop
an OS dialog for explicit dev confirmation (INV-2.1 out-of-band channel), and since
2.17.0 the dialog is FORCED on all four (ADR-030): `trust_allowed_for[]` does not
apply to them, and where no dialog channel exists they are refused
(`force_dialog_no_channel`; a dialog that ends without a Yes or No is
`dialog_failed`) — the developer commits, pushes, merges or rebases by hand. The one exception is a commit under a batch token the developer approved
(`rsct_plan_authorize`, below). Fabrication signals (INV-2.2) force the dialog as
before.

The approval itself can be refused with one of eight `reject_kind` values, the same on
these four tools and on `rsct_plan_authorize`: `schema`, `reused`, `expired`,
`dialog_no`, `dialog_failed`, `force_dialog_no_channel`, `no_channel` and
`anchor_unconfirmed`. The last one means git could not confirm which repository the
project belongs to, so no approval can be checked against the ones already used; the
four tools check it before anything else, with no dialog and one git call, and the
reason carries git's own words (ADR-070). The lists below name the other ones.

**Three of them require a `dev_approval` payload on every call** (INV-2
anti-reuse): push, merge and rebase. `rsct_request_commit` is the exception — its
authorization is EITHER a per-action `dev_approval` OR a plan-scoped batch token,
as described under its own heading below.

**Pre-integration hygiene pre-gate (PH-5):** `rsct_request_merge` (always),
`rsct_request_rebase` (always — a rebase/squash rewrites history, which is an
integration event) and `rsct_request_push` (only when the target branch is
protected) additionally require a `pre_merge_ack` hygiene checklist. It is checked
**before** the OS dialog — a missing/incomplete ack rejects **in chat with no
dialog**, so a rejected ack never spends an approval.

The four items — `plan_complete` / `adr_confirmed` / `issues_resolved` /
`hygiene_swept`, plus a `note` whenever ADRs, issues or the sweep are attested —
are honest **self-attestations**, not machine-verified. Two mechanical teeth back
them: you cannot integrate without assembling the checklist, and a declared
`false` is honored as a stop.

A fifth field, **`files_swept[]`**, is evidence rather than an attestation. RSCT
reads the paths the integration actually carries out of git (never a
caller-supplied value) and rejects when one of them is absent from your list —
**regardless of the four booleans**. Obtain it with `git diff --name-only
<base>...<head>`. Be precise about what this buys: it verifies **coverage**, that
the carried paths were *claimed* as swept. It does not verify that a sweep
happened, nor that one found anything.

The `dev_approval` shape (validated by `lib/dev-approval.ts`):

```ts
{
  timestamp: string         // ISO-8601, must be within `approval_modes.timestamp_skew_seconds` (default 180s — raised from 60s after the M2 gate run revealed AI-roundtrip latency)
  action_scope: string      // e.g., "commit:feat/foo:abc123"
  reason: string            // ≥10 chars to avoid 'reason_too_short' fabrication signal
  override_protected_branch?: { reason: string }  // INV-9 override path, audit-logged
  override_secrets_check?:     { reason: string }
  override_contract_surface?:  { reason: string }
  override_auditor_acceptance?: { reason: string }  // push, merge and rebase only, with the auditor on (#166)
}
```

`override_auditor_acceptance` is accepted only by `rsct_request_push`, `rsct_request_merge` and
`rsct_request_rebase`, and only while the auditor is on; anywhere else, or with the auditor off, the
payload is refused as an unknown key. It overrides a recorded rejection of the acceptance, never a missing
one (see [the acceptance](#the-acceptance-before-an-integration-166)).

#### `rsct_request_commit`

Commits if authorization is valid + no INV-5 (protected branch) violation +
no INV-6 (secrets) hits in the staged diff. **Authorization is EITHER** a
per-action `dev_approval` **OR** — when `dev_approval` is omitted — an active
**plan-scoped batch token** (see `rsct_plan_authorize`). The token path carries
no overrides, so a protected branch or a secret finding still rejects.

Since 2.23.0 (ADR-039, ADR-040):
- Branch protection, the secrets scan and the contract gate run **before** the dialog. A check
  that needs an exception the request does not carry is refused before any dialog opens.
- The dialog lists each exception it approves: the protected branch, each secret finding as
  `"file":line — rule` (never the value; over 10 goes to `.rsct/reports/commit-secrets-*.md`), the
  contract surfaces with their declared consumers (over 10 of either goes to
  `.rsct/reports/commit-contracts-*.md`), and an inactive contract gate. Then come the
  agent's reasons, then the commit message.
- **Programs git runs inside the commit (since 2.24.1, ADR-044).** The dialog lists every file in
  the hooks folder git runs and every configured key that runs a program, with its origin, URL credentials masked, marking what is new or changed since the last approved call. The list is read again
  right before `git commit` (`programs_moved`); a list that cannot be read refuses
  (`programs_unreadable`); a plan token never covers a new entry (`programs_changed`). Push, merge
  and rebase list the same, a push also a local-path remote's own, and a merge, rebase or squash
  also the hooks it brings into a hooks folder kept in the work tree (since 2.24.2, ADR-045): one
  only the incoming side changed in that exact version, and for a rebase each version the replayed
  commits carry; one changed on both sides, that differs between merge bases, that may receive
  content moved in from another file or folder, or that a rebase merges, as merged while git runs,
  its content not known before.
- **The contract gate reads every source (since 2.24.1, ADR-044):** every `.rsct.json` from the
  project folder to the repository top, working tree and HEAD, at their strictest; the universe
  they name plus the one read at the last approved commit; and in each universe its working tree,
  HEAD, fetched upstream and, since 2.30.0, the remote's default branch. The dialog shows
  disagreements and what changed since the last approved commit; a plan token never covers a change
  (`universe_changed`).
- **Project memory is the developer's call (ADR-060).** With the memory on in any `.rsct.json` from the
  project folder, or from the folder of the file, to the repository top (working copy and HEAD), the
  dialog lists the memory files the commit carries (`documentation/knowledge/`,
  `documentation/decisions.md`, `docs/decisions.md`), removed ones and a submodule or link in their place
  included, and a plan token never covers them (`memory_changed`); no action of the token is spent.
- **The auditor is the developer's call (ADR-063).** A commit that changes the `auditor` block of a
  `.rsct.json`, on before or after, gets a line in the dialog, a warning one when it switches the auditor off or
  loosens it, and a plan token never covers that (`auditor_changed`). With the auditor on, a plan token covers a
  commit only when each file it carries, at those exact bytes, is in a change of the current task, since its
  code start, that the auditor's reviewer approved or the developer released, and neither its qa nor its
  reviewer was the agent's own review (`auditor_unreviewed`); a file changed after the verdict, a submodule
  pointer, a file mode or a new executable file needs the dialog.
- **The universe is fetched first (since 2.30.0, ADR-055).** In a multi-repo project every commit
  fetches the linked universe before the contract gate reads it, with no dialog of its own. When the
  fetch fails or was never approved, the commit goes on with the copy already on this machine, and the
  dialog, the hints and the audit log say why and when the last good sync was. See
  [`rsct_universe_sync`](#rsct_universe_sync).
- The staged tree, HEAD and branch are recorded before the dialog; the secrets scan and the
  contract paths read that recorded tree. All three are checked again right before `git commit`
  (`staged_changed`).
- A commit whose tree or parent differs from what was approved (a git hook that staged more)
  returns `committed_with_drift`; the hints name the changed paths, how many secret findings they
  carry and the command that undoes it (`git reset --soft HEAD~1`, or `git update-ref -d HEAD` for
  a first commit). Code files among them stay under the `review_drift` lock above. A commit RSCT
  cannot read back is `committed_with_drift` too.
- The branch is read from HEAD's symbolic ref, so it is known before its first commit: the first
  commit on a protected branch needs `override_protected_branch`. A recorded branch that is not
  the one checked refuses (`staged_changed`).
- When `git commit` fails but HEAD moved meanwhile (a hook's own commit, or this commit with an
  error after it), the hints and the audit entry (`head_moved_to`) say so; when a hook switched
  the branch instead, they say that (`head_ref_now`). Either way the approval counts as used and a
  plan token's action is not refunded.
- A commit that lands with HEAD on another branch than the approved one (a hook that switched it)
  returns `committed_with_drift` and audits `request_commit.branch_drift`.
- A list that cannot be written to its report is shown whole in the dialog (a dialog over its size
  limit is refused).

- With the auditor on, a task whose frozen plan has a hash (a plan or spec file) and whose tier the auditor covers gets the
  line `RSCT-Plan: sha256:<plan hash>` at the end of the commit message, joined to the last paragraph when
  that is already a block of trailers. RSCT writes it, the dialog shows the message as git records it, and a
  message that brings a line of its own with that key (any case, any separator) is refused
  (`plan_trailer_in_message`). After the commit RSCT reads the message back and records `commit_bound`
  (commit, tree, plan); a line a `commit-msg` hook removed is recorded as `tampered`, the hints say so, and
  the link stays on this machine only.

- Input: `project_root?`, `message`, `dev_approval?` (OPTIONAL — omit to use a plan token). The MCP surface has NO diff override — the secrets scan ALWAYS reads the real staged diff (the test-only diff seam is a function arg, not an MCP input).
- Output: `status: 'committed' | 'committed_with_drift' | 'rejected' | 'mutation_failed'`, `authorized_via: 'dev_approval' | 'plan_token' | null`, `channel` (gate channel or `'plan_token'`), `sha_before`, `sha_after?`, `reject_kind?` (incl. `'protected_branch'`, `'secrets'`, `'run_alone_pending'`, `'plan_token_invalid'`, `'contract_surface'`, `'message_too_long'`, `'review_missing'`, `'comments_present'`, `'migration_reverted'`, `'review_drift'`, `'review_unreadable'`, `'dead_code_staged'`, `'secrets_unreadable'`, `'staged_paths_unreadable'`, `'staged_state_unreadable'`, `'staged_changed'`, `'programs_unreadable'`, `'programs_changed'`, `'programs_moved'`, `'universe_changed'`, `'memory_changed'`, `'auditor_changed'`, `'plan_trailer_in_message'`), `branch_check`, `secrets_check`, `contract_check`, `bootstrap_marker`, `plan_token?` (budget summary on token commits), `audit_path: string | null`, `audit_error: string | null`, `anti_replay_persisted: boolean | null`, `anti_replay_error: string | null`, `hints: string[]`
- `hints[]` also carries **advisories** — reports that never gate, prepended ahead of the routine tail and present on rejected returns too. Two of them today:
  1. **Security-tier install drift** — an enforcement script under `.rsct/scripts/` is absent, is present with no hook entry pointing at it or with a guard entry in another form than `/rsct-setup` writes, or is an edit guard from a build that cannot block (2.2.0 to 2.12.3); or `"disableAllHooks": true` in the local, project or user settings switches every hook off. In each case what it enforces is not running. A script that merely *differs* from the shipped copy stays at the normal tier and is NOT an advisory. Carried by `rsct_request_commit`, `rsct_request_push`, `rsct_request_merge`, `rsct_request_rebase` and `rsct_plan_authorize`, and each of them also adds one line to its OS dialog — the one channel the agent cannot summarize away. A commit authorized by an active batch token lands with no dialog; the line was in the dialog that minted the token.
  2. **`.claude/settings.json` drift** (`rsct_request_commit` only) — the versioned settings file diverged from the baseline the SessionStart hook recorded and is not staged. Lists the new `permissions.allow[]` entries verbatim and offers three resolutions (stage / relocate to `settings.local.json` / discard). Report-only: it never stages, edits or discards, and it says nothing about a file you already staged.

Approval consumption rule: never burn the approval on pre-mutation
rejects. `recordConsumedApproval` runs after a successful commit, or after
a failed one that left HEAD moved or on another branch.

**Post-mutation write failure surface** (closes M2-gate HIGH-2 / HIGH-3):
on a successful commit, if `.rsct/audit.log` can't be appended OR
`.rsct/approvals-seen.json` can't be persisted, the mutation still
landed but the corresponding `_error` field is set to the underlying
reason and a `⚠` warning is appended to `hints`. The caller MUST
react: missing audit means forensic trail is incomplete; missing
anti-replay persistence means the same dev_approval is replayable
within the skew window. On a rejected call, and on a `mutation_failed`
that left HEAD where it was, `anti_replay_persisted` is `null` (never
attempted — approval not consumed by design). On a `mutation_failed`
where HEAD moved or changed branch, this tool counts a `dev_approval` as
used: `anti_replay_persisted` says whether that was recorded, and the next
attempt needs a fresh one. `rsct_request_push`, `rsct_request_merge` and
`rsct_request_rebase` return `null` on every `mutation_failed`.

#### `rsct_request_push`

Pushes the current branch if `dev_approval` is valid + branch is not
protected (or `override_protected_branch` is set with reason).

- Input: `project_root?`, `remote?` (default `origin` — must be a **configured remote name**; see below), `branch?` (default HEAD), `dev_approval` (`override_protected_branch`, `override_secrets_check` and `override_auditor_acceptance` when needed), `pre_merge_ack?` (PH-5 — required only when the target branch is protected; rejects in chat if absent/incomplete, no OS dialog)
- Output: `status: 'pushed' | 'rejected' | 'mutation_failed'`, `branch`, `remote`, `push_urls` (credentials masked), `secrets_check` (`commits_scanned`, `findings_count`, `findings`, `override_used`), `reject_kind?` (incl. `'protected_branch' | 'pre_merge_ack_missing' | 'pre_merge_ack_incomplete' | 'hygiene_range_unreadable' | 'unsafe_push_target' | 'unknown_remote' | 'no_branch' | 'review_drift' | 'review_unreadable' | 'push_url_unreadable' | 'push_options_unreadable' | 'push_url_changed' | 'secrets' | 'secrets_unreadable' | 'programs_unreadable' | 'programs_changed' | 'programs_moved' | 'universe_push' | 'universe_not_synced' | 'roadmap_not_updated' | 'roadmap_line_invalid' | 'auditor_acceptance_missing' | 'auditor_acceptance_rejected' | 'auditor_verdict_missing'`), `audit_path`, `audit_error`, `anti_replay_persisted`, `anti_replay_error`, `hints` — same post-mutation failure surface as `rsct_request_commit`.

**The universe (since 2.30.0, ADR-055).** In a multi-repo project the push fetches the linked universe
before the dialog, and is refused (`universe_not_synced`) when that fails or was never approved: run
`rsct_universe_sync`, or push by hand. The dialog lists the contract surfaces the pushed commits
touch, with their consumers. A push from the universe repository, or to its address, is refused
(`universe_push`): the developer sends it.

**What needs an exception is checked before the dialog, and the dialog shows every
exception (since 2.24.0, ADR-042).** A push with no branch, an armed `review_drift` lock, a protected
destination without `override_protected_branch`, or a secret finding without
`override_secrets_check` is refused before any dialog opens. Every commit the push
carries is scanned on its own — merge commits included, only what the merge itself
adds — through `git diff-tree`, so repository log and format settings cannot change
what is read. Commits on `refs/remotes/<remote>/*` are skipped when every push URL
names the same repository as the fetch URL (host, explicit port and path; an
`https`/`ssh` pair from `pushInsteadOf` counts as the same) and no other remote is
named `<remote>/…` (in any letter case); otherwise the whole history is read. What the push sends must
be a commit. The dialog lists every push URL (credentials masked) and every push
option in full, a destination other than the pushed branch as its full ref, and the
commit, `FORCE` or `DELETE`
in words, the protected branch, each finding as `"file":line — rule (commit …)`
(never the value) and the `pre_merge_ack` answers; the agent's reasons and the ack
note come after the framework footer. The push URLs are read again after the dialog
and a change refuses (`push_url_changed`). git is
called with `--no-follow-tags` (push a tag on its own with `branch: "refs/tags/<name>"`),
`--recurse-submodules=check` when the repository config would push or check
submodules (`=no` otherwise), and exactly the push options the dialog shows. Needs
git 2.7 or newer (`git remote get-url --push --all`).

**Branch protection compares the push DESTINATION, not the string you passed.**
`branch` accepts a refspec, and several forms write to a protected branch while
comparing unequal to its name: `+main` (the force marker), `HEAD:main` and
`feat/x:main` (the destination is after the colon — git splits on the LAST one),
`refs/heads/main` and `heads/main` (qualified forms). RSCT resolves the
destination first and compares that. Refused outright, before git runs:
a value starting with `-` (git would read it as an option), a `*` glob refspec
(it can rewrite branches the protection check never sees), and an empty
destination (a bare `:` is git's "matching" refspec and pushes everything).

**`remote` must be a configured remote name — pushing straight to a URL or a
filesystem path is refused.** That capability sends the repository somewhere
branch protection cannot see, so it is not available through this tool. Add the
destination with `git remote add` first. Only an *unreadable* remote list (e.g.
outside a git repo) skips the check; an *empty* one rejects.

**The push sends an explicit refspec.** Since 2.22.0 git is called with
`[+]<sha>:refs/heads/<destination>` (or `:<ref>` for a delete), built from the
push the dialog shows, so a `remote.<name>.push` mapping cannot send it somewhere
else; a bare source prefers the branch over a tag of the same name. For a
protected destination with no `refs/remotes/<remote>/<destination>` (a first push,
or one never fetched), the tool first runs `git push --dry-run --porcelain` with
prompts and credential helpers off (20 s), reads what the push would carry — the
whole tree for a new branch — and checks it against `files_swept` before the
dialog; over 2000 files the push is refused and you push by hand. When that dry
run cannot answer, the push proceeds as before and the dialog says the carried
files were not checked; when it answered but the files cannot be read, the push
is refused (`hygiene_range_unreadable`), as merge and rebase are (ADR-036).

#### `rsct_request_merge`

Merges `source_branch` into the current branch (extra-strict — refuses
force-pushy patterns by default).

- Input: `project_root?`, `source_branch`, `no_ff?` (default true), `dev_approval` (`override_protected_branch`, `override_secrets_check` and `override_auditor_acceptance` when needed), `pre_merge_ack` (PH-5 — REQUIRED; the pre-integration hygiene checklist; rejects in chat if absent/incomplete, no OS dialog), `allow_unrelated_histories?` (default false). There is no `target_branch` input: the target is the branch HEAD is on.
- Output: `status: 'merged' | 'rejected' | 'mutation_failed'`, `source_branch`, `source_sha`, `target_branch`, `sha_before`, `sha_after?`, `secrets_check` (`commits_scanned`, `findings_count`, `findings`, `override_used`, `after_merge`), `reject_kind?` (incl. `'protected_branch' | 'pre_merge_ack_missing' | 'pre_merge_ack_incomplete' | 'hygiene_range_unreadable' | 'detached_head' | 'same_branch' | 'unrelated_histories_without_override' | 'review_drift' | 'review_unreadable' | 'source_unreadable' | 'source_moved' | 'target_moved' | 'secrets' | 'secrets_unreadable' | 'programs_unreadable' | 'programs_moved' | 'universe_not_synced' | 'roadmap_not_updated' | 'roadmap_line_invalid' | 'auditor_acceptance_missing' | 'auditor_acceptance_rejected' | 'auditor_verdict_missing'`), `audit_path`, `audit_error`, `anti_replay_persisted`, `anti_replay_error`, `hints` — same post-mutation failure surface as `rsct_request_commit`.

In a multi-repo project the merge fetches the linked universe before the dialog, as a push does, and is
refused (`universe_not_synced`) when that fails; the dialog lists the contract surfaces the merged
commits touch (since 2.30.0, ADR-055).

`override_protected_branch` is dual-purpose here: it ALSO acks the
force-like risk of `allow_unrelated_histories=true`. Documented so devs
don't accidentally pass the flag without the override.

**Since 2.24.0 (ADR-042)** these checks run before the dialog: a HEAD that is not
on a branch with a commit, an armed `review_drift` lock, a protected target or
unrelated histories without the override, and a secret finding in the commits the
merge brings without `override_secrets_check`. The source is pinned to its commit;
the dialog names it, the exceptions, each finding and the `pre_merge_ack` answers,
and the agent's text comes after the footer. A source that moved after the dialog
refuses (`source_moved`), and so does a HEAD on another branch or commit than at the
dialog (`target_moved`); git merges the pinned commit, with the usual merge message.
After the merge, the merge commit it wrote, if any, is scanned (the source's commits were scanned
before the dialog, at the pinned commit); a finding the dialog did not show arms
`review_drift` with its paths (`after_merge`).

#### `rsct_request_rebase`

The history-rewriting integration paths. `mode:'rebase'` runs `git rebase <ref>`;
`mode:'squash'` runs `git merge --squash <ref>`, which STAGES the combined change
without committing it — commit it afterwards through `rsct_request_commit`.

**Always per-action**: never covered by a plan token, and
it always requires a `pre_merge_ack`. Runs INV-5 on the CURRENT branch, since
rewriting a protected branch's history needs `override_protected_branch`.

- Input: `project_root?`, `mode?` (`'rebase' | 'squash'`, default `'rebase'`), `ref`, `dev_approval` (`action_scope` starting with `rebase:` or `squash:`; `override_protected_branch`, `override_secrets_check` and `override_auditor_acceptance` when needed), `pre_merge_ack` (REQUIRED)
- Output: `status: 'rebased' | 'squashed' | 'rejected' | 'mutation_failed'`, `mode`, `ref`, `ref_sha`, `current_branch`, `sha_before`, `sha_after`, `secrets_check` (`commits_scanned`, `findings_count`, `findings`, `override_used`, `after_rebase`), `reject_kind?` (incl. `'protected_branch' | 'detached_head' | 'same_ref' | 'pre_merge_ack_missing' | 'pre_merge_ack_incomplete' | 'hygiene_range_unreadable' | 'review_drift' | 'review_unreadable' | 'source_unreadable' | 'source_moved' | 'target_moved' | 'secrets' | 'secrets_unreadable' | 'programs_unreadable' | 'programs_moved' | 'roadmap_not_updated' | 'roadmap_line_invalid' | 'auditor_acceptance_missing' | 'auditor_acceptance_rejected' | 'auditor_verdict_missing'`), `audit_path`, `audit_error`, `anti_replay_persisted`, `anti_replay_error`, `hints`

Conflicts surface as `mutation_failed` carrying git's stderr; the working tree is
left as git leaves it and nothing is force-pushed. `ref` is refused before git
runs if it would be read as an option rather than a name. Since 2.24.0 (ADR-042)
the checks run before the dialog as for merge; for `mode:'rebase'` every commit on
either side since the merge base is scanned (the branch's own commits are
rewritten), and the rewritten commits are scanned again after the rebase. A squash
is scanned when `rsct_request_commit` commits it. Content resolved by hand during
`git rebase --continue` is outside RSCT; the push gate scans it again.

#### `rsct_plan_authorize` (T3 — plan execution mode: batch)

Mints a **plan-scoped batch token**: one strong `dev_approval` (full §C gate +
forced OS dialog) authorizes up to `max_actions` **commits** of one multi-phase
plan, on the current branch, for at most 8 hours, so `rsct_request_commit` no
longer needs a fresh approval per commit. **Commit only** — push, merge and rebase
keep their own dialog. Requires a `plan_<slug>.md` with two or more phases at the
project root and a **non-protected** branch. The
token never bypasses INV-5/INV-6 (no overrides on the token path). The emitting
approval is consumed (cannot re-mint). Auto-revokes on branch switch, plan
completion/deletion, expiry, or exhaustion. An unreadable `phase-state.json`, or an
audit log that cannot record the mint, is refused (`status: 'state_write_failed'`): no token is minted, the approval is
not consumed and the file is left untouched.

Since 2.17.0 (ADR-030): the dialog is FORCED (`trust_allowed_for` ignored, no
channel = refused); the token is for a MULTI-PHASE plan only — a `plan_<slug>.md`
whose `## Phases` table lists at least two filled phases (a `spec_` file is never
taken as the plan); its lifetime is fixed from the approval, 8 hours at most, and a
commit never extends it. Before the dialog the tool checks the branch, the plan and
its phases; the dialog then names the number of commits, the expiry, the branch,
the plan and its phases (framework text first, plan and phases last, one line
each). The mint writes its `plan_authorize.authorized` audit line before the token,
and `rsct_request_commit` honours a token only while that line exists with the same
plan, branch, time, approval, expiry and number of commits, and no
`plan_revoke.revoked` line names it (the revoke writes that line before it clears
the token).

- Input: `project_root?`, `dev_approval`, `plan_slug?` (the `<slug>` of `plan_<slug>.md`; letters, digits, `.`, `_`, `-`; default the newest `plan_*.md`), `ttl_minutes?` (5–480, default 480), `max_actions?` (1–100, default 20). Defaults also configurable via `.rsct.json` `approval_modes.plan_token_ttl_minutes` / `plan_token_max_actions`.
- Output: `status: 'authorized' | 'rejected' | 'state_write_failed'`, `plan_slug`, `branch`, `expires_at`, `max_actions`, `covers`, `reject_kind?` (incl. `no_active_plan` / `not_multi_phase` / `invalid_plan_slug` / `protected_branch` / `no_branch` / `force_dialog_no_channel` / `dialog_failed`), `audit_path`, `audit_error`, `anti_replay_persisted`, `anti_replay_error`, `hints`.

#### `rsct_plan_revoke` (T3)

Revokes the active plan token. **NOT §C-gated** — revoking only tightens
security. After revoke, `rsct_request_commit` again requires a per-action
`dev_approval`. No-op (`status: 'no_token'`) when none is active. An unreadable
`phase-state.json` is refused (`status: 'state_write_failed'`, audited): nothing
is revoked and the file is left untouched.

- Input: `project_root?`, `reason?`
- Output: `status: 'revoked' | 'no_token' | 'state_write_failed'`, `revoked_plan_slug`, `audit_path`, `audit_error`, `hints`.

#### `rsct_session_record` (§C-gated, project memory, #165)

A short record of the work since the last one, for the next session to read. Off until
`.rsct.json` has `"memory": { "enabled": true }`: until then it answers `status: 'disabled'`,
with no dialog, no file and no log line.

RSCT writes the facts, from git and the audit log: commits; work done outside RSCT, amended,
reverted or reset; pushes, merges and rebases; phases opened, closed and abandoned; refusals and
failures; exceptions; files not committed. They cover everything since the last record of the same
worktree (the first one starts at its first log line with the memory on), so a session that left no
record goes into the next one. A source that cannot be read, and what the retention cut, is told as
not known, never as none. The agent adds three lists, kept apart in the file and marked as told by
the agent; the reasons it gave for an abandoned phase or an exception go there too.

- Input: `project_root?`, `tried_and_failed`, `developer_said?`, `still_to_do?`, `dev_approval?`. Leave `dev_approval` out to preview the facts; the `action_scope` starts with `session_record:`.
- Output: `status: 'disabled' | 'preview' | 'too_long' | 'secret_found' | 'not_ignored' | 'anchor_unconfirmed' | 'rejected' | 'write_failed' | 'saved'`, `path`, `facts`, `since`, `reason`, `reject_kind`, `channel`, `fabrication_signals`, `audit_path`, `audit_error`, `anti_replay_persisted`, `anti_replay_error`, `hints`.
- The dialog is forced (`trust_allowed_for` does not apply). It shows the agent's lists in full, so they have to fit: text that does not is refused with the section to shorten (`too_long`). Each fact is one line, cut at 100 characters, and the dialog names the file in `.rsct/reports/` that lists everything behind them: the facts uncut, each event, each file not committed and each reason the agent gave. When the agent declares that nothing failed and the facts show otherwise, the dialog says so.
- A credential in the agent's lists is refused before the dialog; in a commit subject, a file name or a reason it is hidden. An address with a login in it (`https://user:password@host`) counts as one.
- `path` is absolute. The file goes to `.rsct/memory/sessions/` of the repository (the main worktree), which RSCT keeps out of git with its own `.rsct/memory/.gitignore`. If git does not confirm that it ignores the folder, nothing is written (`not_ignored`); while git cannot confirm which repository the project belongs to, nothing is written either (`anchor_unconfirmed`). RSCT never deletes a record.
- RSCT does not see the conversation: a test that failed is in the record only if the agent tells it.

#### `rsct_memory_search` (read-only, project memory, #165)

Finds what the project already learned, before the agent proposes an approach. Off until `.rsct.json` has
`"memory": { "enabled": true }`: until then it answers `status: 'disabled'` and reads nothing.

It searches every `.md` of `documentation/knowledge/`, in any folder, and the session records of the
repository, from any worktree. It leaves out `README.md`, the example sections of the files setup creates,
and `business-rules.md` and `anti-decisions.md`: those two, the decisions, the roadmap, the requirements, the
architecture and the conventions are read whole, and `always_whole` names the ones the project has.

- Input: `project_root?`, `query`, `paths?`, `include_change?`, `max_chars?`. `paths` are the files of the task; `include_change` also searches with the files and lines changed since the default branch, the work not committed included; `max_chars` is the size of the results plus the list of what did not fit (default 12,000, from 4,000 to 30,000).
- Output: `status: 'disabled' | 'found' | 'nothing_found'`, `results`, `left_out`, `left_out_total`, `searched`, `not_read`, `change`, `always_whole`, `notice`, `hints`.
- Each result has its `source` (`knowledge`, `session_facts`, `session_agent` for what the agent told), `path`, `heading`, `under` (the titles above it), `text`, the `signals` that found it (`query`, `files`, `change`), its whole size in `chars`, `cut` when the text is only its beginning (1,000 characters; the rest is in the file), and `uncommitted` (`null` when git did not answer).
- What matched and did not fit is in `left_out` with its size, the best matches first, and `left_out_total` counts all of it, listed or not. What could not be read is in `not_read`: a file over 1 MiB or not in UTF-8, a folder without permission, a link to another folder.
- It matches words, not meaning, and ignores accents and case: a question in one language does not find a page written in another. Finding nothing does not mean that nothing is known.
- Nothing is indexed on disk, sent out, asked or logged. What it finds is history, not a rule.

#### `rsct_auditor_run` (the auditor of the phase, #166)

Runs the second model on the work of the current phase. Off until `.rsct.json` has `"auditor": { "enabled":
true }`: until then it answers `status: 'off'` and reads nothing. The role comes from the phase, never from the
agent: `pm` at the end of V (standard and complex tasks, on the plan named by the V), `qa` at the end of T and
`reviewer` at the end of REVIEW (both on the frozen plan and the change: every file changed against HEAD, new
files included, ignored files and `.rsct/` left out, hashed by path, status and blob).

- Input: `project_root?`, `role?` (only `'acceptance'`, and only with `source`), `source?` (the branch or commit
  a merge, push or rebase integrates, up to 256 characters; only with `role`), `subagent_failed?` (1 to 300
  characters: only when the `rsct-auditor` subagent RSCT asked for cannot run or stopped without a verdict).
  Without `role` and `source` the role comes from the phase.
- Output: `status: 'off' | 'no_role' | 'not_required' | 'unreadable' | 'plan_changed' | 'approved' | 'rejected' | 'already_audited' | 'in_progress' | 'subagent' | 'no_subagent' | 'fallback' | 'record_failed'`, `role`, `artifact_hash`, `level`, `model`, `findings`, `findings_left_out`, `previous_blocks`, `report`, `causes`, `code`, `until`, `message`.
- RSCT builds the package itself and the agent never sees it: the required body read at HEAD (the decisions,
  anti-decisions, business rules, roadmap, requirements, architecture and conventions), with the changes to
  those files not yet committed marked apart; the governance files and `contracts.json` of the universe's
  fetched default branch (`refs/rsct/default`, or HEAD, said as such), or the whole of the Notion governance;
  the plan; the change; the blocks of the last rejection; and, with the project memory on, the facts it holds,
  in the room left. Each part sits between markers drawn at random for each call.
- Before anything leaves the machine, each value that looks like a credential is masked (a whole line only
  inside a private key block) and files named `.env*`, `*.pem`, `*.key`, `*.p12`, `id_*` with no dot, `.npmrc`
  or `.netrc` are sent by name only; binary files and nested repositories too. The report says which lines were
  masked. The universe is the one `.rsct.json` names at HEAD.
- A finding blocks only when it quotes, word for word, a rule of the package (spaces aside) and names that
  rule; otherwise it becomes a note, and a rejection without a block becomes an approval. For `pm`, the
  roadmap item has to be the one the plan names. The next audit of the same role carries the blocks of the
  last rejection with ids (`P1`, `P2`…), and the answer says whether each was resolved. A valid verdict is
  final for the same change (`already_audited`).
- The verdict is recorded, signed, in `.rsct/auditor/records.jsonl`, with the model, the address host, the
  hash of the approved configuration, the temperature sent, the hash and commit of each source and `eval`:
  `{set, approved}` when the evaluation set judged this configuration in the role, `not_measured` otherwise (and
  always at level 2); the whole
  report goes to `.rsct/reports/auditor-<time>-<role>.md`, and the answer shows the findings, blocks first,
  cut to fit.
- When the auditor cannot do the role, the work goes on: no configuration, one not approved (in run alone no
  window opens), a project that allows only a local auditor (`local_only`) or a measured model (`require_eval`:
  `not_measured`, `eval_failed` or `eval_stale`), both checked before any window and again with the approved
  configuration, a source that cannot be read (`source_missing`, the Notion key included), a file that changed
  while RSCT read the change (`change_moved`), rules that do not fit the model's context (`too_large_body`: choose
  a larger model) or a change that does not (`too_large_change`, with the largest files), an error of the server,
  the daily limit, or two invalid answers. RSCT records the fall (`fallback`) and tries the `rsct-auditor`
  subagent (below). When that cannot run either, it records that fall too, keeps a notice for the developer in
  `~/.rsct/keys/auditor/notices.json`, and the answer sends the agent to `rsct_auditor_self_review`. A call
  already running for the same change answers `in_progress`.
- **The subagent level.** When the auditor fails, RSCT writes the package to `.rsct/auditor/pending/` and
  answers `subagent` with a one-time code (valid 30 minutes): the agent starts the `rsct-auditor` subagent
  with the Agent tool, `subagent_type: "rsct-auditor"`, `description: "RSCT auditor"` and the code as the whole prompt, then calls
  `rsct_auditor_run` again, which returns the subagent's verdict (`level: 2`), or `in_progress` once a subagent
  started with the code (the same code before that, while at least 15 minutes of it are left; with less, a
  new code).
  The subagent reads the package with `rsct_auditor_package` and answers with `rsct_auditor_verdict`; the
  three hooks of the subagent mode check that only that subagent, started with that code, can call them.
  The subagent level is skipped, with its own cause, when the hooks are not registered (`hooks_missing`),
  the definition `.claude/agents/rsct-auditor.md` is missing, changed or doubled (`definition_changed`), the
  machine secret is missing (`no_secret`), Claude Code is older than 2.1.271 (`client_version`), the package
  does not fit the subagent's context (`too_large_body`, `too_large_change`; the developer declares that
  context with `rsct-mcp auditor subagent --context <tokens>`, 200,000 otherwise) or a subagent already read
  the package of this change and stopped without a verdict (`subagent_stopped_after_package`). When the agent
  declares the failure with `subagent_failed`, on an open or expired code or on one a hook or a tool closed,
  the role falls to the agent's own review at once (`subagent_unavailable`, shown to the developer as declared
  by the agent). The code also
  closes, and the end is recorded, when it expires or a start comes with less than 10 minutes left
  (`subagent_timeout`), when the subagent answers twice with
  an invalid verdict (`subagent_invalid`), and when the hooks or the tools see a call they refuse: a start with
  other parameters or a second start with the same code (`subagent_call_refused`), another `rsct-auditor`
  started without its code while the first runs, or one code started or bound twice (`subagent_duplicate`),
  the subagent resumed by a message (`subagent_resumed`), or a call to its tools without the hooks
  (`no_caller`). Such a close is not a fall: before any page was read, the next run gives a new code; after a
  page was read, the next run falls with `subagent_stopped_after_package`.
- Tokens are estimated as characters ÷ 3, with 16,000 kept for the answer. A call can take minutes; Claude Code
  waits for it (`MCP_TOOL_TIMEOUT`). If it stops waiting while the session goes on, the server still finishes the
  call and records the verdict, and a new call for the same change answers `in_progress` until then.

#### `rsct_auditor_package` (the auditor subagent reads the package, #166)

Used only by the `rsct-auditor` subagent that `rsct_auditor_run` asks for; the main agent and any other
subagent are refused by the hook that guards it.

- Input: `project_root?`, `code` (the 32 hex characters of the subagent's prompt), `page` (from 1), `caller?`
  (never filled by the model: the hook fills it, signed, inside the subagent, and a call that brings it is
  refused).
- Output: `status: 'off' | 'refused' | 'retry' | 'unreadable' | 'record_failed' | 'page'`, `page`, `pages`, `content`, `next`, `message`.
- A page out of range answers `retry` with the number of pages: the subagent asks again, and the code stays
  open.
- The package is the one the auditor would get, cut in pages of up to 40,000 characters; page 1 holds the
  instructions and the schema of the verdict. Each page served is recorded with the subagent that read it.

#### `rsct_auditor_verdict` (the auditor subagent answers, #166)

Used only by the `rsct-auditor` subagent, after it read every page with `rsct_auditor_package`.

- Input: `project_root?`, `code`, `verdict` (one object, the schema the first page gives), `caller?` (as in
  `rsct_auditor_package`).
- Output: `status: 'off' | 'refused' | 'retry' | 'unreadable' | 'record_failed' | 'invalid' | 'fallback' | 'recorded'`, `error`, `decision`, `message`.
- The verdict is accepted only after every page was read by the same subagent (before that it answers `retry`
  and names the pages missing), and is checked as the
  auditor's: a block counts only when it quotes a rule word for word. One invalid verdict gets one more try; a
  second ends the subagent level (`fallback`). The verdict is recorded with `level: 2`, the report goes to
  `.rsct/reports/`, and a rejection locks the phase as the auditor's does.

#### `rsct_auditor_self_review` (the agent does the role itself, #166)

The last resort: accepted only when `rsct_auditor_run` recorded that the auditor and the subagent both failed
for the current change (`not_yet` otherwise, also when the change moved since then).

- Input: `project_root?`, `review?`, `role?`, `source?`. The first call has no `review`; the second sends it (up to
  20,000 characters). `role` and `source` are the pair of `rsct_auditor_run`, for the acceptance.
- Output: `status: 'off' | 'no_role' | 'not_required' | 'unreadable' | 'plan_changed' | 'already_audited' | 'not_yet' | 'package' | 'recorded' | 'record_failed'`, `role`, `artifact_hash`, `instructions`, `selection`, `left_out`, `left_out_total`, `change`, `change_left_out`, `previous_blocks`, `masked`, `notes`, `diff_file`, `how_to_submit`, `report`, `message`.
- `selection` holds up to 30,000 characters of the rules, by section: the original request, the acceptance
  criteria and the roadmap item of the plan first, then the sections closest to the change (its words and the
  names of its files), then the short rule files. What did not fit is in `left_out`. `diff_file` is a file
  RSCT wrote under `.rsct/auditor/self-review/` with the whole change, secrets masked.
- The review goes to `.rsct/reports/` and is recorded as the agent's own (`self_review`): it never counts as
  a verdict.

#### The acceptance before an integration (#166)

With the auditor on, a merge, a push to a branch and a rebase or squash that rewrites a protected branch need
the acceptance of each plan whose commits they bring: the auditor reads the frozen plan and what the
integration brings, and says whether the delivery meets the plan.

- **Which commits.** Those the source brings beyond what is already integrated: the default branch of the
  reference remote (`origin`, else the only remote, else none) as `refs/remotes/<remote>/HEAD` says when it
  names a protected branch, else the first protected branch it tracks (protected here means in the project's
  working-copy `.rsct.json` and in every `.rsct.json` at HEAD from the project folder up, the defaults when there
  is none); with no such ref, the whole history counts. A push also leaves out what the destination's tracking ref holds, only when the remote fetches from
  where it pushes (the rule of its secrets scan). Every dialog names what counted as integrated, the remote ref
  at its commit, even when that leaves nothing to audit. A commit belongs to a plan by
  its `RSCT-Plan` line or by a `commit_bound` record on this machine. A plan whose tier the auditor does not
  cover is left out; commits linked to no plan are not audited, and the dialog says how many there are.
- **What the auditor gets.** The frozen plan; the change from where the work left the default branch (its
  merge base, else a local protected branch other than the tip, else the whole tree) to the tip; the rules read
  at the tip, with what this integration changes in them marked apart; and the list of commits, by plan. The
  roadmap item has to be the one the plan names. A verdict is keyed by the tree of the tip and the plan, so any
  new commit needs it again.
- **Running it.** `rsct_auditor_run` with `role: 'acceptance'` and `source`, one plan per call, the newest with
  no verdict first. When the auditor cannot do the role, the work goes on: `rsct_auditor_self_review` with the
  same pair, and that review counts, said as such in the dialog.
- **The gate.** With no verdict the integration is refused before any dialog (`auditor_acceptance_missing`);
  a rejection refuses too (`auditor_acceptance_rejected`), and `override_auditor_acceptance` takes it to the
  dialog, which shows the blocks and the agent's reason; Yes records `released` and `acceptance_overridden`.
  The override never covers a missing verdict. Records that cannot be read refuse (`auditor_verdict_missing`)
  whenever the integration brings a commit. The dialog also lists the auditor's notices not shown before.
- **A push to a working branch** asks the acceptance only of a closed plan: one with open items in its
  progress file is skipped, with a line in the dialog, and Yes records `acceptance_skipped`. A plan this
  machine does not know counts as closed. A push to a protected branch, a merge and a rebase always ask.

#### `rsct_auditor_release` (the developer releases a rejection, #166)

Asks the developer to release the auditor's rejection of the current phase's role, so the phase can close with
the blocks open. A failure of the auditor never needs it: that falls to the next level on its own.

- Input: `project_root?`, `reason` (1 to 1,000 characters, the agent's words).
- Output: `status: 'off' | 'no_role' | 'not_required' | 'unreadable' | 'plan_changed' | 'nothing_to_release' | 'already_released' | 'released' | 'declined' | 'no_channel' | 'record_failed'`, `role`, `artifact_hash`, `message`.
- A native dialog opens every time; the trust list never applies. It shows the blocks the auditor cited, first,
  cut to fit, and the whole reason, labelled as the agent's. Yes records a signed `released` with the rejection
  it releases; No keeps it; with no desktop dialog there is no release.

The active token + git-worktree context are also surfaced by `rsct_phase_status`
(`plan_authorization`, `worktree`) and `rsct_status` (`worktree`). The phase state
lives in each working tree, so each `git worktree` gets its own token; the audit
log and the anti-reuse store resolve at the repository (the main worktree), so
an approval spent in one worktree is spent in all of them.

### SessionStart sanitizer hook (INV-2.3 closer)

A standalone Node CLI bundled at `dist/scripts/sanitize-permissions.js`.
Installed by `/rsct-setup` Phase 4.V to the consuming project's
`.rsct/scripts/` and registered as a `hooks.SessionStart[]` entry in
`.claude/settings.json`. On every session boot it strips poison-pill
entries from `permissions.allow[]` in both `.claude/settings.json` and
`.claude/settings.local.json`.

**Patterns stripped:**
- `Bash(git commit*)` / `Bash(git commit:*)` / `Bash(git commit -m "x")`
- `Bash(git push*)` / `Bash(git push:*)`
- `Bash(git merge*)` / `Bash(git merge:*)`
- **Verbs that bypass a §C-gated outcome beyond commit/push/merge (#91):** `git rebase`
  (`rsct_request_rebase` is gated), `git cherry-pick` and `git revert` (they create commits that
  skip the commit gate) in every shape above, and `gh pr merge` (direct or path-prefixed — it
  merges the PR). Recovery forms (`git rebase --abort`) are stripped too, as `git merge --abort`
  already was. NOT stripped: a broad `Bash(gh pr:*)` / `Bash(gh:*)` grant (it also authorises
  read-only `gh pr view` / `gh issue` / `gh api`) — the PreToolUse terminal guard below refuses the
  merge itself whatever the grant says; and read-only `gh pr view` / `gh pr list`.
- `Bash(git*)` / `Bash(git:*)`
- Path-prefixed forms (MED-12): `Bash(/usr/bin/git commit)`, `Bash(./bin/git push)`, `Bash(C:/Program Files/Git/bin/git merge)`. Allows spaces in the path; pins basename to `git` so a different binary like `Bash(/usr/bin/git-credential-store)` is NOT stripped.
- Shell-wrapped forms (MED-12): `Bash(sh -c "git commit ...")`, `Bash(bash -c 'git push origin')` and the other POSIX shell variants (`zsh`, `dash`, `fish`, `ksh`, `csh`).
- Wildcard-around-git (MED-12): `Bash(*git*)` and similar — the bash matcher would catch commit/push/merge inside any wildcard envelope.
- `Bash(*)` / `Bash(:*)`
- **Global options before the subcommand (#32):** `Bash(git -C /repo commit)`, `Bash(git -c user.name=x commit)`, `Bash(git --git-dir=/r/.git push)`, `Bash(git --work-tree=/w merge x)` and quoted variants like `Bash(git -C "C:/Program Files/repo" commit)`. `git -C <path> commit` is the sharpest of these — it commits in ANOTHER repository, escaping both §C and the project-scoped reasoning everything else relies on.
- **A wildcard standing where the SUBCOMMAND belongs (#32):** `Bash(git -C:*)` authorises every subcommand, commit included. A wildcard in a pathspec (`Bash(git log -- src/*.ts)`) is NOT stripped — it authorises nothing extra.

Read-only subcommands that merely START with a mutating verb are preserved:
`Bash(git commit-graph write)`, `Bash(git merge-base a b)`, `Bash(git merge-tree a b)`. A hyphen is not a word character, so before #32 these matched `commit` and were being stripped.

Benign entries (`Bash(npm test)`, `Edit`, `Read`, `WebFetch(domain:*)`,
`mcp__rsct__*`, read-only git like `Bash(git status)`) are preserved.
Zero external deps; the script can be invoked directly via
`node dist/scripts/sanitize-permissions.js --project-root <path>`.

It also relocates entries carrying a machine home path (`C:\Users\`, `/home/`,
`/Users/`, `/mnt/<d>/Users/`, `//wsl.localhost/`) out of the VERSIONED
`settings.json` into the gitignored `settings.local.json`, verbatim — both from
`permissions.additionalDirectories[]` and from `permissions.allow[]`, where the
path is embedded inside a command string.

Audit events: appends `sanitize.stripped` / `sanitize.malformed` /
`sanitize.migrated` / `sanitize.migration_skipped` JSONL lines to the audit log
when something changes, plus a `settings.baseline` hash of `settings.json` on
every run — that baseline is what `rsct_request_commit` reads back to detect
unowned drift. Honours `audit.path` from `.rsct.json`. Never blocks session
start — malformed JSON logs to stderr and exits 0.

It runs at session start only. A grant or a machine path added to
`settings.json` in the middle of a session is handled at the next session start.

### PreToolUse edit-scope guard

A second standalone Node CLI, bundled at `dist/scripts/edit-scope-guard.js`,
installed by the same `/rsct-setup` phase and registered as a
`hooks.PreToolUse[]` entry with the matcher
`^(Edit|Write|MultiEdit|NotebookEdit)$`. It reads the hook payload on stdin and
exits 2 — the exit code the client treats as a refusal; 1 is not — when the
judgement above is `out_of_scope` or `stale_context` for a path the payload
carries (`file_path` and `notebook_path` are both judged when both are there).
An unmanaged project, an unreadable phase-state and a payload with no path exit
0. A fault inside the guard exits 2 with "STOP and tell the developer" (2.15.0;
it exited 0 before). It does not watch the terminal: a shell command that writes
a file is not seen.

In any project, managed or not, it also refuses, before the scope check, with the
message `[rsct] Edit blocked (<code>): …`:

- (`protected_path`) a write inside a git folder (a `.git` folder, or any folder
  holding `HEAD`, `objects` and `refs`), to a git configuration file (`.gitconfig`,
  `/etc/gitconfig`, `git/config`, `git/attributes`), under any `.rsct` folder, to the
  `rsct-mcp` launcher or package, or to the audit log where `audit.path` puts it (only when `.rsct.json` is usable).
- (`claude_settings`) an `Edit`, `Write`, `MultiEdit` or `NotebookEdit` of a Claude Code settings
  file — `settings.json` or `settings.local.json` in a folder named `.claude` (the
  project's or `~/.claude`), or since 2.24.2 in the folder `CLAUDE_CONFIG_DIR` names
  (the edit hook is the one RSCT file that reads it) — whose resulting text would set
  `"disableAllHooks": true`, change or remove an entry for one of the seven RSCT hooks
  (its event, matcher or any field of the hook), add, change or remove any other hook
  entry or a key that runs a command or loads code (`statusLine`, `apiKeyHelper`, the
  plugin and MCP-server approval keys…: `COMMAND_KEYS` in `src/lib/settings-write-guard.ts`),
  take `Read(~/.rsct/keys/**)` out of `permissions.deny`, add, change or remove any
  `env` entry — since 2.23.0 every key, not only the ones that change how a hook shell
  or node starts (ADR-041) — or leave a file that does not parse where it held hooks
  or a command key, or whose text names them or an `env` block. An edit that does
  not quote the file exactly is refused too, since its result cannot be known.
- (`claude_settings`) any write to `.mcp.json`, `.claude.json`, `managed-settings.json`,
  `managed-mcp.json`, a file under `managed-settings.d/`, `.claude-plugin/` or
  `.claude/plugins/`, or a `hooks.json` under `.claude`.
- (`claude_settings`) in a skill, command or agent file under `.claude/`, a change to
  front matter that names hooks or MCP servers or holds a backslash, or adding, changing or removing a
  `` !`command` `` line; with the auditor on, any change to
  `.claude/agents/rsct-auditor.md` or to an agent, skill or command whose front matter
  names `rsct-auditor`.
- (`rsct_config`) a write to `.rsct.json` that would turn a file RSCT accepts into one
  it rejects, or leave it unparseable where it parsed, change `audit`, switch `memory` off, switch the
  auditor off, take a tier out of it or change its `local_only` or `require_eval`, take
  a root out of `universe.notion_roots` or change a list there RSCT cannot read, or set
  `database_guard` or `database_test_guard` to `false`.

With the project memory on (`memory` in `.rsct.json`, #165), a write it would let through asks the
developer first (`permissionDecision: "ask"`) when the target is `documentation/knowledge/**`,
`documentation/decisions.md` or `docs/decisions.md` of the project, of a package in it or of a worktree,
or a file in Claude Code's own memory folder (`projects/*/memory/` in the folder of the session's
transcript). It refuses (`project_memory`) instead when the added text looks like it holds a credential, and
in the `dontAsk` permission mode, where Claude Code would have refused the write or asked nobody, and, in
`auto`, for a document outside the folders the session works in, which Claude Code judges by itself. The
question comes after every refusal: none of them becomes a question. With the memory off the answer is the
same as before.

It needs no server, which cuts both ways: it enforces in a session where
`rsct-mcp` is not connected, and there it cannot be told the context was
reloaded — see `docs/troubleshooting.md` for a project left in that state.

### PreToolUse terminal guard (#91)

A third standalone Node CLI, `dist/scripts/terminal-guard.js`, installed by
`/rsct-setup` (Phase 4.V.e) and registered with the matcher
`^(Bash|PowerShell|Monitor)$` — the three tools that run commands. It refuses
(exit 2) a `git commit`, `push`, `merge`, `rebase`, `cherry-pick`, `revert` or
`am`, naming the RSCT tool to call, and a `gh pr merge`, which it leaves to the
developer on GitHub. It reads the
command text the way a shell would: any word whose program name is `git`
(`env git`, `git.exe`, a full path, `git -C dir`, `git -c k=v`, letter case
ignored), commands joined with `;`, `&&`, `|` or a newline, `$(…)`, backticks
and `<(…)`, a heredoc fed to a shell that reads commands from it (not to one that names a script file other than `/dev/stdin`), and the text handed to `sh|bash|zsh -c`,
`eval`, `env -S`, `su -c`, `script -c`, `cmd /c`, `powershell|pwsh -Command`
(and `-EncodedCommand`, and Windows PowerShell's bare argument),
`Invoke-Expression`, `wsl`, a WSL distro launcher's `run`, `ssh host …`,
`git submodule foreach` and `git bisect run`, with their own options in
between (`bash -o pipefail -c`, `su -lc`). A verb that is not
one of git's own commands is looked up as an alias (`-c alias.x=…` first, then
`git config --get alias.x` in the folder the command starts in and, since 2.27.1,
also in the folder a `cd` reaches, 3 s budget); an
alias it cannot resolve is refused. Code passed to `node -e`, `tsx -e`, `python -c`,
`perl -e`, `ruby -e`, `php -r`, `deno eval` or `bun -e`, or fed to an
interpreter as a heredoc when it names no script or a stdin name (`-`,
`/dev/stdin`, `/dev/fd/0`) — flags in clusters such as `perl -lne`, or glued to
the flag as in `python3 -c"…"` and `node --eval=…`; every code flag on the line
is read, so a script's own `-c`/`-e` argument that calls git is refused — is
searched for a git call or `gh pr merge`, as text or as an argument list.
Refused as well: a word that is a whole variable or substitution, followed —
past git's global options — by a blocked verb (`"$G" commit`); in bash, a
command run from an unquoted variable or substitution (`$C`, `sudo -E $C`,
`do $C`), which the shell splits into a whole command line; a git or gh
subcommand that is a variable or holds one (`git $V`, `git "$@"`, `git co$X`);
a brace pattern or a glob read like a variable since 2.17.0 — as a git or gh
subcommand (`git {commit,}`, `git [c]ommit`), as the command when it is a brace
pattern, and as the command before a blocked verb when it is a glob; `Invoke-Expression`
or `pwsh -c` of a variable; interpreter code that is a whole variable in a code
flag before the script (a script's own `-p "$PORT"` passes); a `gh
alias set` whose definition runs `pr merge` or a refused git verb; git's own
`git-<verb>` binaries; and any command text that mentions `disableAllHooks`. A subcommand
passed together with its arguments in one string (`Start-Process git
-ArgumentList 'commit -m x'`) is split and judged, and `Start-Process` is read
as the command line it starts, whatever the order of its parameters. Array
assignments, arithmetic and `find -exec … {}` are not mistaken for commands.
A wrapper option that may or may not take the next word as its value (`xargs -J`,
`-R`, `-S`, `--max-lines` and `--eof`, options written together whose last
letter takes one, `xargs -tI {}`, `sudo -Eu root`, `stdbuf --output L`, `sudo -R`
and a long option shortened to a prefix, `timeout --sig KILL`) is read both ways,
and so is a variable `sudo` or `time` sets before the program (`sudo LC_ALL=C grep`). The
other reading only adds programs to judge: the folder the guard follows comes
from the reading it followed before; a `package.json` the package manager, or a
program run by `find -exec` or `watch`, writes in it counts as written. A `cd` behind a wrapper (`nice cd /tmp`, also behind a
`time` after a variable, `FOO=1 time cd /tmp`) does not change the shell's
folder, so the keys check keeps the folder before it. A command in which more
than 64 words are programs or wrappers only in another reading is refused, and
so is an argument line with more than 64 such programs, and one, or an argument
line, the database rule would unwrap into more than 256 programs, or into more
than 64 from one word and the 64 words after it (#164).
Recovery forms pass when nothing else follows
the verb: `--abort`, `--quit`, `--continue` and `--skip` of merge, rebase,
cherry-pick, revert and am. Text a program only prints or searches
(`echo "git push"`, `grep "git commit"`) passes.

Since 2.22.0 (ADR-036) it also reads: code piped into a program that runs what
it reads — a shell, an interpreter with no script, `iex`, `cmd` without `/c`,
`xargs` into a shell or git, `curl … | sh` — which is refused and named; a git
call written inside another program's argument text (a database client's shell
escape, `awk 'BEGIN{system("git …")}'`, `vim -c`, a `git -c` value that stores a
program), while text a program only prints or searches still passes; and the
package scripts a manager runs (`npm|pnpm|yarn|bun run <x>`, the bare forms,
`composer <x>`, the lifecycle hooks of install, test, start, publish, pack and
version, composer's install events, `npx`, `pnpm|yarn exec|dlx`, `bunx`), read
from the `package.json`/`composer.json` the call would use — walking up from the
folder the command is in after any `cd`/`pushd` — and judged like typed commands;
a workspace-wide run reads that script in every package under the repository.
`--ignore-scripts`/`--no-scripts` skip the hooks but not the named script.
`npm|pnpm|yarn version <new>` is refused unless `--no-git-tag-version` is given.
A command that changes a package file and runs scripts in one go is refused. A
command over 64 KiB, or one command over 2048 words, is refused with a pointer to
the Write tool, and judging stops at 5 s with a refusal.

Since 2.27.1 (ADR-050) the text `cmd` runs is also read with cmd's own rules.
Text cmd certainly reads — after `/c`, `/k` or `/r` (also glued, as in `/cdir`),
here-document and here-string lines fed to it, `cmd` reached through `ComSpec`,
package scripts and `npx -c` / `npm exec -c` code — is read strictly: a
backslash is literal, `&`, `|` and parentheses separate commands, `call`,
`start` and `if` run the command after them, `cd /d` changes the folder, and a
construct the guard does not model is refused (`^`, two or more `%` or `!`,
`\"`, an unpaired quote, `""` inside a word, a builtin glued to a symbol,
`for`). Where the guard does not see it run, a `cmd` word that a program which
only prints or searches text receives (`echo`, `grep`, `Write-Output` and the
others the guard lists) is not read this way when that program is the command's
own, also after a PowerShell assignment or after `command` or `builtin` without
options, nor is a `cmd` written as a
relative path (`./cmd`) that does not go through `System32`, `SysWOW64` or
`Sysnative` and that no launcher or wrapper (`winpty`, `start`, `env -S`,
`timeout`, …) runs.
Text whose shell is not known — the remote text of
`ssh`, the words of `cmd` without a switch, and a switch after a program the
guard cannot read (`$X /c …`, next to that program's own reading) — is read
imitating cmd: `^` escapes, `%VAR%` and `!VAR!` are values the guard cannot
read, `for … do` runs its command, and a `for /f` that runs a command is
refused. Text piped into `cmd /k` is refused, also behind `winpty` (with
wrappers such as `nice -n 5` around it), `start` (after a title and its
switches, and through the program it runs), `env -S CMD`, PowerShell's `&` or
`ComSpec`.
The imitation also checks those 5 s between its readings and refuses once they
run out. On Linux and macOS a cmd folder
on a drive or rooted at a backslash counts as unknown, and one rooted at `/`
is read both as that folder and as an unknown one (a `cd` target starting
with `/d`, and any target starting with `//`, stays unknown on every OS).
Package scripts and
`ssh` text are also read as PowerShell, and a `Start-Process` argument string
is also split by Windows rules. The bash reading above still runs first; a
command is refused if any reading refuses it.

Since 2.27.1 (ADR-051) the guard also reads: a PowerShell command behind an
assignment (`$out = npm run x`, `$r += …`) or after `return`, `throw` or
`exit`; a substitution at its own command, in the folder current there; the
input of a command — a pipe, a `<` file, a here-document — handed to the texts
it re-reads and to the commands inside a subshell, so `ssh prod psql app < x.sql`
is read as `psql` fed a file, and the here-document or here-string body given
to `ssh`, `su`, `script`, `wsl`, a distro launcher, `sudo -i` or `doas -s` with
no command is read as the script of the shell it opens (a pipe into them is
refused); PowerShell statements after `&&`; the programs that launchers,
watchers and script
runners start (`setsid`, `flock`, `nvm exec`, `op run --`, `direnv exec`,
`watch`, `parallel`, `npm-run-all`, `run-s`, `run-p`,
`find -exec|-execdir|-ok|-okdir`) and every argument word of a program outside
the print-or-search list, read as a possible package script, script runner or
database command (also the texts of `nodemon --exec`, `concurrently`, `screen`,
`tmux` and `pm2`; the words of programs that never run them, such as `ls` or
`brew install`, are not read); every package under the start folder when a script runs
after a `cd` the guard cannot follow; `wsl ~`, a leading distribution GUID and
`wsl --parent-console` read also as taking a value; a command written as literal text for a .NET, COM or WMI launcher
(`[Diagnostics.Process]::Start`, `AddScript`, `[scriptblock]::Create`,
`WScript.Shell`, `Win32_Process`, `wmic … call create`), refusing one it cannot
tie to literal text; and the text after PowerShell's `--%`. It refuses alias
and command-table definitions (`alias x=…`, `BASH_ALIASES`, `hash -p`,
`BASH_CMDS`, `Set-Alias`, the alias drive, a function-drive string that names
git, a package manager or a database tool) and, with the database rules on, a
command run from a variable, an argument written to expand to several words
given to a database tool (`psql "$@"`, `psql @args`; a plain variable such as
`psql $DATABASE_URL` stays an argument) and a migration verb from a variable
(`prisma migrate "$X"`). These readings run after the ones above and only
add refusals: nothing those refuse is allowed. The earlier reason is kept in
most cases; on a line of several commands, a new reading that refuses an
earlier command can give its reason first (ADR-051).

It fails **closed**: a payload it cannot read, a terminal call with no command
text and a fault inside it exit 2. A `Monitor` call that watches a WebSocket
(`ws`) runs no command and passes. It enforces whenever its hook runs, whether
or not `.rsct.json` is present or valid. It writes nothing.

**The keys folder (#164, ADR-056).** `~/.rsct/keys` holds the access keys saved for RSCT.
Setup adds `Read(~/.rsct/keys/**)` to `permissions.deny` in
`.claude/settings.json`, so Claude Code refuses the agent's `Read`, `Grep` and
`Glob` there, and the edit guard refuses a write that removes that rule. In
every project, the terminal guard refuses:

- a command whose text names the folder, as `.rsct/keys` (either slash, any
  letter case), `$RSCT_HOME/keys`, or quoted strings for `.rsct` (also
  `'~/.rsct'`) and `keys` (also `'/keys/…'`) in one piece of code. This covers `bash -c`, `$(…)`, heredocs, interpreter code,
  `\x` escapes and PowerShell. The exact rule text above is the only exception;
- a word, or what a bash assignment or array holds, that reaches the folder
  through a glob (`~/.rsct/k*/*`), a home variable (`$HOME`, `${HOME:-…}`,
  `$env:USERPROFILE`, `${env:USERPROFILE}`, `$env:HOMEPATH`, `$HOMEDRIVE$HOMEPATH`,
  `%USERPROFILE%`, `%HOMEPATH%`) or a relative path, also in each form of a brace
  at the start of a word (`{~/.ssh,~/.rsct}`) and of a dot glob, which bash before
  5.2 and `sh` expand to `.` and `..` too (`grep -r x .*`). Any other variable or `$(…)` inside a path,
  and the `{}` that `xargs -I{}`, `find -exec` and `parallel` fill in, stands for one folder name, so `~/$X/keys` and
  `/home/$(whoami)/.rsct/k*/*` are refused and `/home/$USER/proj` passes. A copy, move, archive or
  recursive read of a `{}` run from the home folder (`find ~/Downloads -name '*.pdf' -exec mv {} ~/Docs/ \;`)
  is refused for that reason; run it from the folder it works in (`cd ~/Downloads && find . …`). On Windows, `\Users\dev` is on the drive of
  the current folder;
- the words `.rsct` and `keys` apart in one command (`tar -C ~/.rsct keys`);
- a change of folder into `~/.rsct`, written out (also `Set-Location -Path:…`,
  and `cd C:\…` without `/d` in a text run by `cmd`). After `cd ~/$X` or
  `cd "$HOME"/proj` the guard judges what runs against that folder instead,
  `cd..` and `cd\` in PowerShell and `cmd` count as `cd ..` and `cd \`, and a
  bash `cd` with two folders, which fails, keeps the folder it was in too. A `cd`
  with no folder goes to every home the guard knows;
- a recursive read, copy, move or archive whose source is `~/.rsct` or a folder
  above it, such as the home folder or `/`. With no folder named, the source is
  the current one, and `git -C` moves it. It reads `grep -r` (and `ggrep`,
  `rgrep`), `ugrep`, `rg`, `ag`, `ack`, `git grep --no-index`, `git diff` of two
  paths (also without `--no-index`), `diff -r`, `find` (and `gfind`) with `-exec`,
  `fd -x`, `tar`, `zip -r` (not the patterns after `-x` or `-i`), `7z a`,
  `cp -r`, `mv`, `rsync -r`, `scp -r` and `ditto`. On the PowerShell and cmd side
  it reads `Get-ChildItem -Recurse` (or `-s`), `Copy-Item -Recurse`,
  `Compress-Archive`, `robocopy`, `xcopy /s` and `findstr /s`, also with the `//`
  switches Git Bash needs or written together (`/E/H/C/I`), the folders of
  `findstr /d:`, and `dir /s` run by `cmd`. Each item of a PowerShell comma list
  or `@(…)` counts. A PowerShell command fed by `Get-ChildItem`, `Get-Item`,
  `Resolve-Path`, `Convert-Path`, `Join-Path`, or a quoted string or variable
  at the head of the pipe (`$HOME | Get-ChildItem -Recurse`) takes their
  folder, also through a `Get-ChildItem` or `Get-Item` with no folder of its own,
  through `.FullName`, `.Path`, `.ProviderPath` or `.PSPath` right after a
  parenthesis (`(gci ~).FullName | …`) and through `Where-Object`,
  `Select-Object` and other filters, where
  `$_` in a script block (also `$_.Path` or `$($_.FullName)`) stands for each
  item in turn; common parameters such as `-ErrorAction`
  before the folder do not hide it. In a recursive walk (`Get-ChildItem -Recurse`,
  `xcopy /s`, `dir /s`, `7z a -r`), a wildcard in the last part (`~\*.json`)
  filters every folder under the one before it, so that folder is the source;
  `zip -R` starts from the current folder. `tar -C` moves on from the folder before it,
  the folders after the end of `fd -x … \;` count, and `find` on macOS is read
  with its own leading options (`-E`, `-x`, `-f <folder>`), also before `--`.

A `find`, `fd`, `rg --files` or `Get-ChildItem -Recurse` that only lists names
on the screen passes; a redirect of its error output alone (`2>err.txt`) does
not change that, and `find -fprint` writing the list to a file is a read. When its list feeds another command (a pipe, `$(…)` or a
redirect), it counts as a read. In PowerShell the listing must also be the only
command, and not kept by `$x = …`, `(…)`, `-OutVariable` or
`-PipelineVariable`.

**Database rules (#84, ADR-038).** The same guard refuses commands that change
a database; there is no RSCT tool for them, the developer runs them in their own
terminal:

- a database client (`psql`, `mysql`, `mariadb`, `mysqlsh`, `sqlite3`, `mongosh`,
  `redis-cli`, `cqlsh`, `clickhouse-client`, `sqlcmd`, `usql`, …) whose statement
  writes data or schema, or cannot be read — from `-f`, `<`, a pipe or a variable.
  A SQL statement passes only when it starts with a read keyword and carries no
  changing one; it is read under several dialect readings (comments, quotes,
  `/*! */`), psql meta-commands and sqlite dot-commands by closed read lists. A
  heredoc's statements are read; a bare client (an interactive session) passes;
- a migration, seed, reset, wipe or restore of the common tools (Prisma,
  Sequelize, Knex, TypeORM, Drizzle, Alembic, Flyway, dbmate, goose, Atlas, sqlx,
  Diesel, Phinx, Supabase, Wrangler D1, Turso, PlanetScale, MikroORM, Laravel
  `artisan`, Django, Rails/rake, Flask), while status, list, diff and
  print-only forms pass (`migrate:status`, `sqlmigrate`, `migrate --plan`,
  `--sql`, `pg_restore` without `-d`);
- a console fed code from a pipe or a file (`artisan tinker`, `rails console`,
  `manage.py shell|dbshell`, `flask shell`);
- `docker compose down -v` and other volume removals.

It reads these through `docker|podman exec|run`, compose `exec|run`, `kubectl
exec --`, Sail, `herd`, `winpty`, `cross-env`, `dotenv`, `bundle exec`, versioned
`php`/`python` and package scripts. In a Laravel project (`laravel/framework` and
an `artisan` file), `php artisan test`, `phpunit`, `pest` and `paratest` are
refused unless the phpunit configuration PHPUnit loads — the one named by
`-c`/`--configuration`, else the first of `phpunit.xml`, `phpunit.xml.dist`,
`phpunit.dist.xml` — forces (`force="true"`) `DB_DATABASE=:memory:` with
`DB_CONNECTION=sqlite`, or a `DB_DATABASE` named as a test database; a `DB_URL`
or `DATABASE_URL` set in `.env` and not forced, `--no-configuration` and `php
artisan dusk` are refused. Since 2.27.1 (ADR-051) the run is also judged with
the environment the command gives it: a `DB_CONNECTION`, `DB_DATABASE`, `DB_URL`
or `DATABASE_URL` the command sets overrides the forced values; a write the
guard cannot read (`set -a`, `source`, `eval`, `env -S`, `dotenv`,
`[Environment]::SetEnvironmentVariable`, …), `APP_CONFIG_CACHE`, `PHPRC` or
`PHP_INI_SCAN_DIR`, php `-c`, `-z` or a `-d` outside a short list of harmless
settings, another `--bootstrap`, an `--env` file that is missing or not
disposable, a `DB_URL` in the `.env.<APP_ENV>` file Laravel loads, and a
configuration cache (`bootstrap/cache/config.php`, or `config:cache` in the same
command) are refused. Since ADR-052 a Laravel test run inside `wsl`, `wslg`, a
distro launcher, WSL's bash or `ssh` is refused, since the guard cannot read the
files where it runs; so is a composer script named there whose `composer.json`
it cannot read (under `ssh`, or inside WSL away from the folder `wsl` started
in), and a test run after a `cd` into a folder that does not exist or is a file.
The composer refusal stays on whatever the switches below say, since the script
can also run a refused git or database command.
`.rsct.json` `database_guard: false` turns the
database rules off and `database_test_guard: false` only the Laravel check; the
switches are read from the nearest `.rsct.json` above `CLAUDE_PROJECT_DIR` (or
the reported call folder when the host does not set it), an unreadable file counts
as on, the agent cannot set them (the edit guard and this guard refuse it), and
`rsct_status` says when one is off. What these rules do not see is listed in
ADR-038: a statement inside application code or a script file, a database MCP
server's tools, startup files such as `~/.psqlrc`, a function called inside a
`SELECT` that writes.

What it does not see: a script file the agent writes or downloads and then runs
(`./x.sh`, `make`), git called from a program it does not read,
git's plumbing commands other than `git commit-tree` (refused since 2.17.0, as are
`filter-branch`, `fast-import`, `quiltimport`, `replay`, and every `git pull` but a
`--ff-only` one with plain options, every word written out, from a repository not
spelled as a path — ADR-030), commands that move refs without creating a commit
(`git reset --hard`, `git branch -f`, `git update-ref`, `git fetch . a:b`, a
fast-forward pull from a URL or a local repository written as a name), hooks the
agent writes, `gh api`, aliases set through
`GIT_CONFIG_*` variables, gh aliases apart from a `gh alias set` in the command itself,
external `git-<name>` commands such as `git flow`,
command text assembled at run time from data it reads as text, a Claude Code
settings change made other than through the editor tools (a terminal command
that mentions `disableAllHooks` is refused), a command line carried in a
variable through a program it does not read or past a wrapper's option value, a program or subcommand name
assembled from parts of variables, aliases and functions from the developer's
shell startup files (which Claude Code replays in every Bash call) or from an
installed PowerShell module, and other MCP
servers' tools (ADR-051 lists the rest of its limits). The OS dialog of the RSCT tools remains the guarantee; the guard
closes the front door. The developer runs any of these commands in their own
terminal — the guard sees only the agent's tools. Subagent tool calls and the developer's own `!` commands were not measured.

The three PreToolUse guards are registered as
`NODE_OPTIONS= node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/<name>.js" || exit 2`
with `"onFailure": "block"`,
the SessionStart sanitizer as `node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/sanitize-permissions.js"`.
The quotes are load-bearing: without them a project path containing a space is
split by the shell: the sanitizer then exits 1 without running, and a guard
entry would refuse every call. The guard starts with `NODE_OPTIONS` cleared, and `|| exit 2` turns a guard that cannot
start into a refusal — without it, Claude Code lets the call through on any exit other than
2 (MEASURED on 2.1.173, which ignores `onFailure`). On Claude Code 2.1.295 and
later `"onFailure": "block"` also refuses the call when the guard reaches its
timeout or the hook's shell is killed, which no exit code can answer (MEASURED on
2.1.346, ADR-053).
`/rsct-setup` adds the key to an entry that only lacks it and replaces any other
form of a guard entry; `rsct_status` suggests `/rsct-setup` for an entry without
the key, and reports a guard entry in any other form, and `"disableAllHooks": true` in the local, project or user
settings, as enforcement not running.

**Releases 2.2.0 to 2.12.3 shipped a guard that never refused an edit** (#114):
the bundle carried the sanitizer's entry block ahead of the guard's own code,
so the installed file ran the sanitizer and exited 0. A project still holding
such a copy gets the security-tier install notice until `/rsct-setup` runs again.

With the project memory on (#165), a command that names Claude Code's memory folder
(`~/.claude/projects/<project>/memory/`) asks the developer, after every refusal above. The rule is wide on
purpose: Claude Code's folder (`.claude` in the home, or the folder the transcript path shows) or its
`projects`, the word `projects` from there on, and `memory` anywhere in the command, so a path in pieces
(`cd`, a variable, a `find`) is seen, and a command that names that folder and something else called `memory`
asks too. The `.claude` folder of a project does not count. It does not ask when every program in it only reads (`cat`, `grep`, `ls`, `head`
and the like; `sed`, `cut` and `python` are not in that list, and in PowerShell only a plain read counts) and
nothing is redirected to a file. In the `auto` and `dontAsk` permission modes it refuses instead, because
there the answer may not be the developer's: in `auto` the agent uses the Write or Edit tool, which does ask,
or the developer changes the mode for that step. `/rsct-setup` and `/rsct-uninstall` write in that folder, so they ask too.

### PreToolUse Notion governance guard (#164)

A fourth standalone Node CLI, `dist/scripts/governance-guard.js`, installed by
`/rsct-setup` (Phase 4.V.e2) and registered with the matcher `[Nn][Oo][Tt][Ii][Oo][Nn]` — Claude
Code reads a matcher with `[` as an unanchored regular expression, so it runs on every tool whose
name holds "notion" in any letter case. It keeps the agent from changing the organization's
governance when it lives in Notion; the developer makes those changes in Notion.

What it protects, read on every call:
- every root that some version of a universe of the project names, with `governance.source:
  "notion"` in `.universe.json` (the fetched default branch, HEAD and the working tree), and every
  root `universe.notion_roots` names in a `.rsct.json` of the project (working tree and HEAD). For
  these it uses the id list and the key `rsct-mcp notion-key` saved, and asks Notion;
- every root with a key, an id list or a list moved aside in `~/.rsct/keys/notion/` on this machine.
  For these it uses only the root and the saved list, never the network; a list moved aside with no
  new one beside it counts as unreadable. The agent cannot write there (ADR-056).

With nothing to protect, every call passes. Otherwise:
- The claude.ai connector (`mcp__claude_ai_Notion__…` with `mcp_server.source` `"claudeai"`): its
  reads and its personal tools (favourites, sidebar, skill settings, calendar, uploads, attachments)
  pass before anything is read. Every other tool, a new one included, is a write.
- A tool of another Notion server, or a connector tool on a Claude Code older than 2.1.274 (no
  `mcp_server` in the hook input), is a write, reads included; the message names why.
- A write is judged by the ids it names: every 32-hex or UUID token in its input, in any form
  (`?p=`, `#block`, a custom domain, `collection://`). In free text of the connector (`content`,
  `new_str`, `markdown`, `title`, rich text…) only the link of a tag counts (`<page url>`,
  `<database url>`, `<synced-block-reference url>`…): mentions, link previews and plain links are
  text, and a `<folder url>` cannot be told. `properties` is read value by value, never by name.
  The connector's fields for an upload, a template, a teamspace, an account or a calendar name no
  target; for another server a governance page in one of them is refused. A person in `properties`
  or in a `user://` link is an id like any other: Notion answers 404 for it, so it passes, and it
  counts towards the 12.
- Refused: the root or a listed id; for a project root, an id the root's key sees (`/blocks/{id}`
  200; on 404 `/data_sources/{id}` 200; on 400 `/databases/{id}` 200), at most 12 ids, 6 at a
  time, within 5 s and 24 requests; a call naming a comment, discussion, view, folder, suggested
  edit or upload, or a meeting note tied to a calendar event or without a parent; a field that
  names a target without an id RSCT can read; a delete, move, version restore, `in_trash` or
  `allow_deleting_content` rewrite of the page or database that holds a root (any call naming it,
  for another server). A 401, 403, 429, 5xx, a timeout, a missing key or id list for a project root,
  or an id list it cannot read, refuses every write that names a target outside what it already
  knows. So does a version of `.universe.json` that says Notion with a link RSCT cannot read, a
  `notion_roots` value that is not an id, a `.rsct.json` that names the field and does not parse, or
  git unable to read the universe while a root is known.
- Passes: a page or database created without a parent, in memory or at the top of a teamspace,
  when it names no governance page; a write whose ids are all outside the governance.

A fault inside the guard exits 2 with "STOP and tell the developer". The refusal tells the agent
not to reach the change another way (the browser, Claude in Chrome, computer use, the Notion API,
a terminal command or an artifact); the guard sees only Notion tool calls, so that sentence and
the developer are what stop those routes. ADR-057 lists its limits.

### The auditor subagent's hooks (#166)

Three standalone Node CLIs, `dist/scripts/auditor-agent-guard.js`, `auditor-caller-guard.js` and
`auditor-subagent-start.js`, that `/rsct-setup` installs only with the auditor on (ADR-064). Each loads only
Node's own modules before its first check, so a call that is not the auditor's passes in milliseconds, and
the auditor off lets every call through without reading.

- `auditor-agent-guard.js`, PreToolUse `^(Agent|Task|SendMessage)$`: the `rsct-auditor` subagent starts only
  with an open code as its whole prompt, only `prompt`, `description`, `subagent_type` and
  `run_in_background`, and the description `RSCT auditor` when one is given; no message reaches it while its
  code is open.
- `auditor-subagent-start.js`, SubagentStart on `rsct-auditor`: binds the subagent's `agent_id` to its code,
  and closes the code when the subagent is resumed, or when another `rsct-auditor` starts with no code
  waiting for it (a skill fork or a workflow). It never refuses.
- `auditor-caller-guard.js`, PreToolUse `^mcp__rsct__rsct_auditor_(package|verdict)$`: only the bound
  subagent reaches the two tools; the hook adds the signed `caller` they check.
- Registered with `|| exit 2` and `onFailure: "block"`, like the other guards: a script that cannot run
  refuses every Agent, Task and SendMessage call and every call to the two tools, until `/rsct-setup` repairs it.

The build also writes `dist/agents/rsct-auditor.md`, the subagent's definition, from the text the server
checks. With the auditor on (in the project's `.rsct.json`, one above it or at `HEAD`), setup Phase 4.V.e3
copies the three scripts stamped, writes that definition to `.claude/agents/rsct-auditor.md`, and only then
registers the three entries in `.claude/settings.json`, in one write. With the auditor off it removes the
entries, then the scripts and the definition, but keeps the scripts while an entry is left in
`.claude/settings.local.json` or a settings file cannot be read. The definition is RSCT's when it keeps its
`rsct_version:` line and its text without that line hashes to a text an RSCT version shipped; setup and
`/rsct-uninstall` replace or remove only that one, and keep an edited copy, a copy RSCT did not write, or a
link. If the next audited phase does not find the `rsct-auditor` subagent, or a notice says the auditor
subagent failed, declared by the agent (`no_caller` in the audit log), restart Claude Code.

### Audit log

All §C-gated tools and the SessionStart hook write structured JSONL
entries to `.rsct/audit.log` (configurable via `.rsct.json` `audit.path`).
It cannot be switched off: `audit.enabled: false` gets the whole config
rejected (see the bounds table below).

**Where that resolves (#92).** The log — and the §C anti-reuse store — live at the
**git repository the action lands in**, not at the `project_root` a caller passed.
The two only differ in three shapes, and in all of them the repository is where the
commits actually go:

| setup | `.rsct/` resolves at |
|---|---|
| repository whose root carries `.rsct.json` (the common case) | unchanged |
| submodule | its own working root |
| **linked worktree** | the **main** worktree — so what the gates read from the audit log (classification evidence, review decisions) survives `git worktree add`; the downgrade record lives in `.rsct/phase-state.json`, one per checkout |
| **monorepo package with its own `.rsct.json`** | the repository root |
| **project nested inside an unrelated repository** | that repository's root |
| not a git repository | unchanged; the binding reports `not-applicable` |
| **git cannot confirm the repository** (it fails, refuses a folder of another owner, is missing, answers in a form RSCT cannot read, passes over a `.git` on the way, or answers otherwise than when the server started) | the project folder, for writing only: each entry carries `"anchor_unconfirmed":true`, no reader takes the log, `rsct_audit` reports `audit_history_unknown`, and commits, pushes, merges and rebases are refused until git answers; the next call asks git again (ADR-070), and a changed repository refuses until git answers as before or Claude Code restarts (ADR-071) |

When it relocates, every §C dialog and the tool's `hints[]` say so — a relocation is
never silent, and it is never a rejection. A configured `audit.path` that resolves
**outside** that base is refused (the log falls back to the default) and reported,
because a log outside the repository can be swapped for a blank one without touching
the project. Since 2.18.0 the same happens to a path no file can sit at — a control
character, a folder or a path through a file, and on Windows a stream (`:`), `< > " | ? *`,
a reserved device name or a trailing dot or space (ADR-031).

In the three relocating shapes the project's `.gitignore` block does not reach the
repository's `.rsct/`, so since 2.20.0 the server writes a `.rsct/.gitignore` there the
first time it writes the log, the approval store or an audit-prune file. It lists
exactly those files and itself, never `*`; an existing one is never replaced, and a
failure to write it never changes the result of the write it follows. It is written
only when the folder is relocated, and a read writes it only together with the
one-time copy of an old project log. `/rsct-uninstall` names that folder in its report
and never removes it: it is shared by every RSCT project of the repository (#82).
Files that versions 2.9.0–2.19.x committed there stay tracked until `git rm --cached`
(see `docs/troubleshooting.md`). Not covered: any configured `audit.path` other than
the default `.rsct/audit.log`.

Event naming convention: `<tool>.<outcome>` where outcome ∈
{`rejected`, `override_invoked`, `committed`, `pushed`, `merged`,
`mutation_failed`, `stripped`, `malformed`}.

The writer in `mcp-server/src/lib/audit-log.ts` only appends and never throws —
failures surface via `{ ok: false, reason }` so the caller can report I/O issues
without aborting tool execution. Three other places append directly (the consumed
approval record, the sanitizer hook, the one-off migration line), and the retention
cut below is the only thing that rewrites the file.

**Retention (#93, ADR-025).** The log is the only copy of what it holds — it is
gitignored on purpose — and it is not kept forever. About once a day, a commit that
**landed** through `rsct_request_commit` removes the entries older than **10 days**,
from the top of the file down, and stops at the first entry younger than that. A
refused, declined or unapproved call removes nothing. Three kinds of entry survive
whatever their age:

| kept | which entries |
|---|---|
| every entry a gate or a reader can still use | `classify.verdict`, `review.unverified_decision`, `review.dead_code_kept`, `review.public_api_approved`, `review.commit_drift`, `approval.consumed`, `plan_authorize.authorized` and `plan_revoke.revoked` (since 2.17.0: a batch token counts only while its mint line exists and no revoke line names it), `roadmap.outside`, `tutor.step`, `session_record.saved` (it marks where the next record starts), every `auditor.<type>` entry (each auditor record RSCT signs into `.rsct/auditor/records.jsonl` is copied to the log under that name, without its free text; ADR-064 item 12), and the `free_commit.*` entries older servers still read |
| every entry named as an override, a skip, a degraded check or a bypass | any event whose name contains `override`, `skip`, `degraded` or `bypass`; also `sanitize.stripped` and `audit_log.migrated` |
| only the **newest** of each repeating state record | `settings.baseline`, `rsct_json.malformed`, `rsct_json.bounds_violation`, `install.drift_detected`, `sanitize.malformed`, `sanitize.migration_skipped`, `settings.drift_detected`, `git_programs.baseline`, `universe.baseline`, `universe.sync`, `audit.pruned` |

The third row wins over the second: `sanitize.migration_skipped` is a state record.
So after ten days the log still shows THAT a config was rejected, or that enforcement
was not running, and when it last was — not for how long.

Everything else — phase starts and completions, findings, commits, pushes, merges,
refused or failed plan authorizations, bootstrap warnings and **refusals** — goes after 10 days. An
entry that cannot be parsed or carries no ISO timestamp is never removed. Kept
entries are never rewritten: the file is handled as bytes. A kept entry can point at
one that is gone — an `approval.consumed` whose commit entry was dropped.

Who is told, and how:

- **The hints of the call report every cut**, and an `audit.pruned` entry records how
  many lines went, the cutoff and a running total. (A cut interrupted right after the
  swap is reported as not completed; its count is in that entry alone.)
- **The approval dialog forecasts only a cut that reaches back more than 20 days** —
  the first cut after an upgrade, in a log that old; a cut after weeks without a
  commit. The test is the age of the oldest entry to go, not how many go. The daily
  cut is not forecast. The line is a forecast, counted before the commit.
- **No dialog, no forecast**: a commit under a plan token cuts with the hint and the
  entry alone.

There is no setting for it. `audit` is a strict block, so a new key would make every
older server reject the whole config, and `.rsct.json` is a file an agent can edit.

Where it does not run, and whether the hints say so:

| case | hints |
|---|---|
| a volume without hard links (measured: a project reached from Windows through `//wsl.localhost/`), or a 9p share, where replacing a file is not atomic (measured: a Windows disk reached from inside WSL, `/mnt/c`) | once per server process and log |
| a log larger than 512 MB; a log path that is not a regular file; an `audit.path` that names one of the cut's working files, or (on Windows) a stream inside a file — a colon after the drive | every commit |
| a cut that failed (for instance while another program holds the log open on Windows), or one an earlier call left interrupted | every commit, until a later one finishes it |
| git could not report the repository in this session | every commit |
| another cut holds the lock or took it over, or the log would not settle | silent — a later commit cuts |
| the project's `.rsct.json` is rejected, the top entry is stamped in the future, or no commit ever lands through `rsct_request_commit` | silent |

The cut works in `.rsct/reports/` (`audit-prune.lock`, `audit-prune-new.log`,
`audit-prune-old.log`), which the `.gitignore` block covers in projects set up since
2.11 — except where the log is relocated (see the limitation above: the working
files then sit at the repository root). The files exist for the length of one cut.
An interrupted one is finished or undone by a commit that lands once the lock file is
a minute old; that commit does not cut, the one after it does.

### OS dialog (INV-2.1 out-of-band channel)

Cross-platform Yes/No dialog implemented in
`mcp-server/src/lib/os-dialog.ts`. Each dialog program runs by its full
path, and the dialog's title and text reach it as data, never as part
of a script:
- **Windows:** `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`
  showing `[System.Windows.Forms.MessageBox]`. The title and text travel
  in two environment variables set for that process only.
- **macOS:** `/usr/bin/osascript -l JavaScript` (`displayDialog`), with the
  same two variables.
- **Linux:** `/usr/bin/zenity --question --no-markup` — the text is shown
  as written. A `zenity` installed anywhere else is not used, so the
  dialog is unavailable there. Since 2.25.1 zenity does not read GTK
  settings files from your configuration folders (`XDG_CONFIG_HOME` points
  at a path that cannot exist, `XDG_CONFIG_DIRS` is `/etc/xdg`, and the GTK
  module and theme variables are empty); zenity 3 also uses GTK's built-in Adwaita theme, so
  the dialog may not follow a custom desktop theme or text scaling.

A NUL character in the text is shown as `␀`. A title and text longer than
32,000 characters together are refused before any dialog, and
`trust_allowed_for[]` does not apply: the request is rejected with
`reject_kind: no_channel` and a reason that gives the length and says to
shorten the text (the REVIEW's unverified-files question treats it as
undecided).

When no dialog can be shown at all, the tool consults
`.rsct.json` `approval_modes.trust_allowed_for[]`: if the invoking
tool's name is on the list, accept silently; otherwise reject. Since 2.20.1
(ADR-034) "no dialog can be shown" means only that the dialog program is not
installed, that the system has no supported dialog program, or, on Windows, that
the session has no desktop. A dialog that
starts and ends without a Yes or No is refused for every tool
(`reject_kind: dialog_failed`), and the list never applies to it:

| Host | Result | `trust_allowed_for` |
|---|---|---|
| Windows with a desktop (GitHub's Windows runners included) | the dialog opens and waits | — |
| Windows with no desktop (a service, a non-interactive session; not measured, ADR-034) | no channel | applies |
| macOS with a desktop (GitHub's macOS runners included) | the dialog opens and waits | — |
| macOS where the dialog program fails (no GUI session, an error; not measured, ADR-034) | `dialog_failed` | never |
| Linux without zenity (GitHub's Ubuntu runners) | no channel | applies |
| Linux with zenity and no display | `dialog_failed` | never |

The list
accepts `rsct_request_commit`, `rsct_request_push`, `rsct_request_merge`,
`rsct_plan_authorize`, `rsct_capture_issue`, `rsct_phase_abandon` and the
six `rsct_phase_*_complete` tools. A call that forces the dialog ignores
the list — and since 2.17.0 commit, push, merge, rebase and
`rsct_plan_authorize` always force it (ADR-030): their four names stay
accepted, so a config that lists them still loads, and have no effect.
The match is by tool name — not by `dev_approval.action_scope` — so an entry
like `["rsct_phase_code_complete"]` trusts every code completion in headless
mode, independent of the specific scope value.

### `.rsct.json` bounds + tamper defense

`.rsct.json` is the source of truth for every enforcement decision in
this server: audit on/off, anti-reuse skew window, trust list,
protected branch set. An attacker that can write to it (a malicious
dependency, a supply-chain hook, or Claude itself with file access)
can silently disable enforcement by setting `audit.enabled: false`,
`approval_modes.timestamp_skew_seconds: 999999`,
`protected_branches: []`, or `trust_allowed_for: [<every tool>]`.

`lib/project-root.ts` validates every load against a strict Zod
schema. Bounds-violating configs are **rejected wholesale** —
`resolveProjectRoot()` returns `rsct_installed: false` (same surface
as a missing `.rsct.json`), every §C-gated tool degrades to safe-no-op,
and a `rsct_json.bounds_violation` (or `rsct_json.malformed`) event is
**force-written** to `.rsct/audit.log` (at the git repository the project
sits in — see "Audit log" above) even if the rejected config tried to
disable audit. A warning also goes to stderr on every load.
The audit entry is written once per hour for the same violation, not on
every load, so a config that stays rejected leaves an hourly trace instead
of a flood (ADR-024 names the exceptions). A project set up before 2.13.5
needs `/rsct-setup` again for its edit-scope guard to do the same: the
guard is a copy inside the project.

Bounds:

| Field | Bound | Why |
|---|---|---|
| `audit.enabled` | must be `true` or absent (literal in schema) | `false` defeats INV-3 forensic trail |
| `approval_modes.timestamp_skew_seconds` | `60 ≤ n ≤ 600` | M2 gate observed 78–155s AI roundtrip; 600s = 4× headroom while still bounding INV-2 replay window |
| `approval_modes.fabrication_signal_threshold_ms` | `100 ≤ n ≤ 5000`; default 500 | a `dev_approval` used sooner than this after the previous one is flagged `implausibly_fast`, which forces the OS dialog with a warning; the bound keeps a config from turning that signal off |
| `approval_modes.trust_allowed_for[]` | enum of the §C-gated tool names (12 entries — see `RsctApprovalModesSchema`) | unknown entries can't smuggle a wildcard trust |
| `protected_branches[]` | min length 1 if present | empty disables §D wholesale; if you want zero protected branches, uninstall the framework |
| `audit` sub-object | strict (unknown keys rejected) | blocks payloads like `audit: { enabled: true, force_disable: true }` that future versions could misinterpret |
| `topology` sub-object | strict (unknown keys rejected); `mode` is one of `mono`, `monorepo`, `multi-repo` | a silently dropped `mode` would turn contract enforcement off with no signal; rejecting loudly is the better failure (ADR-006) |
| `approval_modes` sub-object | strip unknown silently (since 2.2.0) | a key from a newer version must not null the whole config on a downgrade; the dangerous fields inside carry their own bounds |
| `commit_message_max_lines` | unbounded in schema; clamped to `1 ≤ n ≤ 500` at use | nulling the entire config over a cosmetic message cap would be wildly disproportionate |
| `sql_dialect` | enum of `postgresql`, `mysql`, `none`; optional | an unknown dialect would make the REVIEW comment sweep read SQL with the wrong comment syntax; rejecting loudly beats sweeping wrongly |
| `public_api` | array of non-empty path globs, relative to the project root (the directory holding `.rsct.json`) or to the repository root; optional; a malformed value is dropped, not fatal | exports reachable through a matching file — a re-export barrel included — are consumed outside the repository and are never reported dead; each exempted export is put to the developer once — the REVIEW dialog is forced until the audit log holds their yes for that declaration and that list (`review.public_api_approved`), so a new export, a changed declaration or a changed list asks again, and `rsct_request_commit` refuses a staged export the exemption covers while that yes is missing — and every export it exempts is written to the report that dialog names, so a broad glob is visible rather than silent |
| `database_guard`, `database_test_guard` | `boolean`, optional; any other value is dropped (reads as on). The terminal guard reads them itself from the nearest `.rsct.json` above the project folder, so they hold even when the rest of the file is rejected | `false` turns the database rules (or only the Laravel test check) off; the edit guard refuses an agent edit that sets either to `false`, the terminal guard refuses a command that names either, and `rsct_status` reports one that is off |
| `universe.notion_roots` | not in the schema: `universe` strips unknown keys, so an older server ignores it. The governance guard reads it itself from every `.rsct.json` between the project folder and the top of its git repository, in the working tree and in HEAD: a list of Notion page ids (32 hex digits, or hyphenated); any other value makes the guard refuse every Notion write that names a target | a root named here is protected like the root of a universe that says Notion; `/rsct-universe` adds it (`rsct-mcp governance anchor`), and `rsct_load_context` says when it is missing; the edit guard refuses an agent edit that takes one out or changes a list RSCT cannot read, and adding one passes (#164) |
| `memory` | `{ "enabled": true }` turns the project memory on (#165). `false`, no key and any other value leave it off, and a value of another shape is named by `rsct_load_context`; none of them rejects the file. `/rsct-setup` asks once and records the answer, a `no` included. The agent's Edit/Write cannot take `true` away | off until the developer decides; a wrong value must not switch the other checks off. The edit and terminal guards read the key themselves from the nearest `.rsct.json`, so the question before a memory write holds even when the rest of the file is rejected |
| `auditor` | `enabled` (on only with `true`), `tiers` (a list of `trivial`, `small`, `standard`, `complex`; default the last three), `local_only`, `require_eval` (booleans). A wrong field takes its default with a warning in `rsct_load_context` and never switches the block off; no value rejects the file. On when any `.rsct.json` from the project folder to the top of the worktree says so, in the working tree or at HEAD (#166) | a second model audits the agent's work only when the developer asks for it; the agent's Edit/Write cannot switch it off or loosen it, and a plan token never covers a commit that does (`auditor_changed`) |
| `conduct_rules_off` | not in the schema, so it is stripped like any unknown top-level key; `/rsct-setup` reads it (Phase 1.10 checks that it is there) and only its switch block (Phase 4.4c, also run from the chat) writes it (ids among `I`–`M`) | the §I–§M conduct rules are text in `CLAUDE.md`; no gate depends on them |
| top-level fields | strip unknown silently | forward-compat: new optional fields don't break older `mcp-server` |

If you legitimately need to operate outside a bound (e.g. very-long-running
automation that wants a wider skew), edit the bound in
`lib/project-root.ts` and rebuild — there is no runtime escape valve
by design.

### The auditor on this machine — `rsct-mcp auditor` (#166)

The developer points RSCT at the model that will audit the agent's work: an API key or a server on their
own machine. The configuration belongs to the machine, never to the project, so a pull request cannot
change where the code is sent. It lives in `~/.rsct/keys/auditor/`, a folder the agent cannot read
(ADR-056), with the same private files as the Notion key (ADR-062).

- `rsct-mcp auditor set`, in the developer's own terminal, asks for the provider (`openai-compatible` or
  `anthropic`), the address, the hosts to treat as local besides `localhost`, the model, its context window,
  the time limit per call, the daily call limit and, for `openai-compatible`, the output mode
  (`json_schema_strict`, `json_schema`, or `json_object` for DeepSeek) and whether to send temperature 0. The
  key is typed hidden; Enter keeps the saved key only when the address stays on the same host. It sends one
  fixed request, with no project data, and saves only when the answer is a valid verdict.
- `rsct-mcp auditor show` prints the configuration, a fingerprint of the key and today's calls, never the key.
  `test` sends the fixed request again. `off` removes the configuration, the key and the approvals, keeps a
  mark that they were removed, which `show` reports, and ends with exit 1 when one of them could not be removed
  or the mark could not be written; the machine secret, the call counts and the evaluation results stay.
- `rsct-mcp auditor eval [--role <role>]` measures the approved configuration against the evaluation set built
  into RSCT (ADR-065): per role, 10 cases that break a rule and 10 clean ones, built the same way as a real audit
  (without the spec, earlier blocks, uncommitted rule changes or project memory). Only these public cases, and
  after some failures the fixed request of `test`, are sent, never the project's code. A block counts as a catch
  only when it quotes the broken rule (a heading above it may come along), not the whole file. A role is approved
  when, summed over every complete round (a round cut short counts only once it ends), the model catches at least
  8 of every 10 violations and blocks at most 1 of every 10 clean cases; `show` prints the state of each role
  (`measured in part (k of 20)` when only some of its cases have a result), and a project with `require_eval` uses
  the auditor only in a role it passed. A case usually takes one call from the daily limit and can take up to four
  (a second try of an answer outside the schema, and the fixed request of `test` with its own second try); the run
  refuses before the first call when fewer than two per case are left, and stops with what it saved if the limit
  runs out; with the default 50 calls, one role a day. It needs a terminal and opens the approval window if the
  configuration is not approved, and stops before the next call if the approval goes during the run (`off`, a
  `set` that saves, the configuration or the key changed); a Yes there also approves the audits of every project
  that turns the auditor on, as any approval of the configuration does. A failure of the network, the proxy or the
  certificate, the key (401, 403), the address (404), the rate (429, also when the time runs out after the server
  asked it to wait, when the waits and the tries before them took more than a tenth of the time limit), the credit
  (402), the server (5xx other than 504 and 524, a 503 or 529 also when the time runs out after such waits), the
  daily limit or its count stops it at once with exit 1 and keeps the results already saved. When a case runs out
  of time, a gateway in front of the server gives up waiting (504 or 524), or the server rejects it by status
  (400, 413, 422, or a status RSCT gives no meaning of its own) or sends a reply RSCT cannot read, the run sends
  the fixed request of `test`; an answer of the model that is outside the schema, too large, cut short or refused
  counts against it without that check. When the fixed request cannot be finished because the daily limit is used
  up or its count fails, the case counts against the model and the run stops (at the last case of a role, the role
  is judged first and the run goes on, to stop at the next call that finds no call left, with nothing sent); when
  it fails the same way (the same status, or out of time again, a gateway giving up counted as out of time) or
  with any failure that stops the run at once (the list above, the daily limit and its count aside), the run stops
  with nothing scored for the case; when it passes or fails another way, the case counts against the model and the
  run goes on. A new run measures every case of the role again, the ones tried least first. A case that does not
  fit the configured context window counts against the model with no call, so no role can be approved below about
  27,700 tokens of context, and `qa` and `acceptance` need about 28,150 (each floor is in ADR-065); a window of
  32,768 tokens fits every case. Exit 0 means every role measured was approved, 3 that one was not, and 1 also
  that a role could not be judged at the end or the results file could not be read; `show` names the results file
  when it is broken or cannot be read.
- `set`, `test`, `off` and `eval` need a terminal. That is not a barrier against the agent, which can fake one,
  so a configuration is used only after the developer approves it in an OS dialog that shows every field and the
  fingerprint of the key (the dialog the MCP server opens; the one `eval` opens runs in a process whose
  environment the agent can set, ADR-065). A changed field or a new key asks again, a server on `localhost`
  included, and so does a configuration approved before: each `set` that saves clears the approvals.
- Plain `http://` is accepted only for `localhost`, `127.x`, `::1` and the hosts marked as local (the
  Windows address seen from WSL in NAT mode, for example; that address can change when Windows restarts, and the
  call then fails and falls to the next level until the address is set again). A local host never goes through a proxy;
  `HTTPS_PROXY` and `NO_PROXY`, with its port, apply to the rest.
- `rsct-mcp auditor subagent --context <tokens>` declares the context window of the model the Claude Code
  session uses, from 32,000 to 2,000,000 tokens, for the `rsct-auditor` subagent (ADR-064); `--reset` removes
  it. It saves to `~/.rsct/keys/auditor/subagent.json`, needs a terminal and never approves: the next audit
  that can open a window asks the developer, and until then, in run alone or with no desktop dialog, the
  subagent's context is 200,000. `show` prints the value and whether it is approved.
- `anthropic` calls `POST /v1/messages` with `anthropic-version: 2026-10-21` and never sends a temperature.
  `openai-compatible` calls `POST {address}/chat/completions` and sends `Authorization` only with a key.
  An error carries the failure, the HTTP status and a short code, never the key or the answer's text.
- An answer that does not match the verdict schema gets one more try with the error; a second one is a
  failure. Each call counts against the daily limit, kept on disk so every session shares it.

---

## Resources reference

5 passive endpoints; all return raw markdown with mimeType `text/markdown`.

| URI | Backing file |
|---|---|
| `rsct://decisions` | `documentation/decisions.md` |
| `rsct://architecture` | `documentation/architecture.md` |
| `rsct://plan` | active `plan_<slug>.md` (most-recently-modified at project root) |
| `rsct://progress` | matching `progress_<slug>.md` |
| `rsct://knowledge/{category}` | `documentation/knowledge/<category>.md` (templated) |

The knowledge `{category}` segment is constrained to `[A-Za-z0-9_-]+` —
path traversal attempts return a "Resource not found" error.

---

## Environment variables

| Variable | Effect |
|---|---|
| `RSCT_PROJECT_ROOT` | Override project root resolution; takes precedence over `--project-root` CLI arg and over walking up from cwd. |
| `RSCT_LOG_LEVEL` | pino log level (`trace`/`debug`/`info`/`warn`/`error`/`fatal`). Default `info`. Logs go to stderr only — stdout is reserved for MCP protocol. |
| `CLAUDE_PROJECT_DIR` | Read by `dist/scripts/sanitize-permissions.js` (the SessionStart hook) as a fallback when `--project-root` is not passed. Set by Claude Code itself at hook fire time. |
| `RSCT_UPDATE_CHECK` | Set to `off` (also `0`, `false`, `no`) to disable the session-start GitHub release check entirely — no request is made, nothing is written. **Outranks both** `rsct_status`'s `update_check` parameter and the `consent` field in `~/.rsct/update-check.json`, and it is the only switch that applies before a session exists (CI, headless, a machine that must never emit the request). `tests/setup.ts` sets it for the whole suite. |

---

## Development

```bash
npm run dev         # tsup --watch
npm test            # vitest run
npm run test:watch  # vitest watch mode
npm run typecheck   # tsc on src, then on the tests — a SEPARATE gate; vitest does not type-check
npm run build       # one-shot ESM build to dist/
npm run verify:dist # rebuild and fail if the tracked dist/ is out of date
```

Unit tests live in [`tests/unit/`](./tests/unit/), cross-file suites in
[`tests/integration/`](./tests/integration/), and the prompt-block smoke tests in
[`tests/bash/`](./tests/bash/) (run with `RSCT_REQUIRE_BASH=1` so the `bash -n`
gate fails instead of skipping). `tests/bash/script-install.test.ts` also runs the
installer's `--wsl` path inside a simulated WSL wherever a Linux user namespace can
open; `RSCT_REQUIRE_WSL_SIM=1`, set in the ubuntu node 22 CI cell, makes those cases
fail instead of skipping. Fixtures live in
[`tests/fixtures/`](./tests/fixtures/) — `sample-rsct/` is a fully populated rsct
project; `no-rsct/` is the graceful-degradation control.

[`tests/setup.ts`](./tests/setup.ts) runs before every test file (`setupFiles` in
`vitest.config.ts`). It sets `RSCT_UPDATE_CHECK=off` for the whole suite, and it is
the only thing keeping the tests off `api.github.com` and out of your real
`~/.rsct/update-check.json` — `statusHandler` resolves the real `$HOME` and the
real `fetch` whenever no `update` is injected, and many call sites inject none. A
test that exercises the update check on purpose passes
`update: { home: <tmpdir>, env: {}, fetcher }` through `statusHandler`'s `deps`
seam. Do not remove or bypass it.

[`tests/global-setup.ts`](./tests/global-setup.ts) (`globalSetup`) makes one
temporary folder per run, which git cannot climb out of, and `tests/setup.ts` gives
each test file its own folder inside it as `TMPDIR`, and as `TEMP` and `TMP` except
on Windows, where those two stay at the run folder: Git Bash mounts `/tmp` from the
`TEMP` of the first MSYS process and shares that mount with every MSYS process
alive, so a value per file would point one file's `/tmp` at another file's folder.
Each folder is removed when its file or the run ends (a failed removal only warns). Both first
drop `RSCT_PROJECT_ROOT`, `CLAUDE_PROJECT_DIR`, `GIT_DIR`, `GIT_WORK_TREE`,
`GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY` and `GIT_COMMON_DIR` from the environment.
They record `tests/fixtures` and the `.rsct` folders of the clone and of its main
worktree: whatever a test file leaves changed there fails a file (not always the
writer) and the run. A test that writes framework state copies the fixtures with
`fixtureCopy()` from [`tests/sandbox.ts`](./tests/sandbox.ts) or works in
`tmpdir()`. Do not remove or bypass it either.

### Architecture

The main files; `src/` holds more.

```
src/
├── index.ts                 # bin entry: runs the notion-key / auditor / governance CLI, else loads server.ts
├── server.ts                # MCP server (stdio); tools + resources wiring; ends in main()
├── catalog.ts               # TOOLS array + HANDLERS map
├── resources.ts             # rsct:// URI routing
├── cli/
│   ├── auditor.ts           # rsct-mcp auditor
│   ├── governance.ts        # rsct-mcp governance
│   └── notion-key.ts        # rsct-mcp notion-key
├── lib/
│   ├── project-root.ts      # locate .rsct.json (Windows-safe) + RsctConfig type
│   ├── version.ts           # RSCT_MCP_VERSION — derived mirror of /VERSION
│   ├── findings.ts          # finding vocabulary + the shared findings gate (#19/#40)
│   ├── update-check.ts      # opt-OUT GitHub release check + per-release declines (#38)
│   ├── version-drift.ts     # install drift: LOCAL compare only, never network
│   ├── git.ts               # minimal git state + GitExecutor + commit/push/merge
│   ├── plan.ts              # find active / list all plan_<slug>.md + progress_<slug>.md
│   ├── decisions.ts         # parse documentation/decisions.md
│   ├── anti-decisions.ts    # parse documentation/knowledge/anti-decisions.md (AD-NNN)
│   ├── knowledge.ts         # detect + read documentation/knowledge/<category>.md
│   ├── env-files.ts         # parse .properties + .env, profile delta computation
│   ├── infrastructure.ts    # parse documentation/infrastructure.md (INFRA-NNN entries)
│   ├── architecture.ts      # read documentation/architecture.md + modules/ + impact/
│   ├── secrets.ts           # INV-6 secret patterns + maskIfSecret + scanDiffForSecrets
│   ├── premise-check.ts     # tokenize + score + recommend (decisions + anti-decisions)
│   ├── markdown.ts          # shared section parser (## / ###)
│   ├── branch-protection.ts # INV-5 protected branch check
│   ├── phase-scope.ts       # INV scope-glob match for .rsct/phase-state.json
│   ├── dev-approval.ts      # zod schema + anti-reuse store + fabrication detection
│   ├── audit-log.ts         # JSONL append writer for .rsct/audit.log (and where it resolves)
│   ├── audit-retention.ts   # the ten-day cut of .rsct/audit.log (#93, ADR-025)
│   ├── os-dialog.ts         # cross-platform Yes/No dialog (Win/Mac/Linux)
│   └── request-gate.ts      # §C orchestrator (validate → dialog → audit)
├── tools/
│   ├── status.ts            # rsct_status
│   ├── load-context.ts      # rsct_load_context
│   ├── get-decisions.ts     # rsct_get_decisions
│   ├── get-knowledge.ts     # rsct_get_knowledge
│   ├── get-environments.ts  # rsct_get_environments
│   ├── get-architecture.ts  # rsct_get_architecture
│   ├── check-premise.ts     # rsct_check_premise (M1; extended in F2.5.7a)
│   ├── check-branch.ts      # rsct_check_branch          (F2.5.1)
│   ├── check-secrets.ts     # rsct_check_secrets         (F2.5.2)
│   ├── check-edit-scope.ts  # rsct_check_edit_scope      (F2.5.3)
│   ├── request-commit.ts    # rsct_request_commit (§C)   (F2.5.5a)
│   ├── request-push.ts      # rsct_request_push (§C)     (F2.5.5b)
│   └── request-merge.ts     # rsct_request_merge (§C)    (F2.5.5c)
└── scripts/
    ├── sanitize-permissions.ts  # launcher: SessionStart hook → lib/sanitize-permissions.ts
    ├── edit-scope-guard.ts      # launcher: PreToolUse hook → lib/edit-scope-hook.ts
    ├── governance-guard.ts      # launcher: PreToolUse hook → lib/governance-guard-hook.ts
    ├── terminal-guard.ts        # launcher: PreToolUse hook → lib/terminal-guard-hook.ts
    ├── auditor-agent-guard.ts   # launcher: PreToolUse hook → lib/auditor-hooks.ts
    ├── auditor-caller-guard.ts  # launcher: PreToolUse hook → lib/auditor-hooks.ts
    └── auditor-subagent-start.ts # launcher: SubagentStart hook → lib/auditor-hooks.ts
```

The seven files under `scripts/` are launchers: they read their input, call one
function from `lib/` and exit with its code (the three of the auditor first let a
call that is not theirs pass without loading `lib/`). They export nothing and nothing
imports them (`tests/unit/script-entries.test.ts`), so a bundle can never carry
a second program's entry block again.

Each tool: zod schema for input, structured output type, pure handler.
Adding a new tool — create `src/tools/<name>.ts` and register it in
`src/catalog.ts` (`TOOLS` array + `HANDLERS` map). The catalog lives apart from
`src/server.ts` because `server.ts` ends in a module-scope `main()` that connects a
stdio transport, so importing it from a test would boot a server;
`tests/unit/tool-count.test.ts` imports the catalog to cross-check the documented
tool count and the boot-log tool list above against the live one. Update those
docs in the same change — the test will tell you which.

`tsup` builds eight ESM entry points:
- `dist/index.js` — the MCP server and the `rsct-mcp auditor`, `governance` and
  `notion-key` commands (registered via `bin: { "rsct-mcp": ... }`).
- `dist/scripts/sanitize-permissions.js` — the SessionStart hook CLI; copied to
  consuming projects' `.rsct/scripts/` by `/rsct-setup` Phase 4.V.
- `dist/scripts/edit-scope-guard.js` — the PreToolUse edit-scope guard CLI, copied
  to the same place by the same phase.
- `dist/scripts/terminal-guard.js` — the PreToolUse terminal guard CLI, copied to
  the same place by Phase 4.V.e.
- `dist/scripts/governance-guard.js` — the PreToolUse Notion governance guard CLI,
  copied to the same place by Phase 4.V.e2.
- `dist/scripts/auditor-agent-guard.js`, `auditor-caller-guard.js` and
  `auditor-subagent-start.js` — the auditor subagent's hooks, copied to the same
  place by Phase 4.V.e3 only with the auditor on.

The build's `onSuccess` also writes `dist/agents/rsct-auditor.md`, the subagent's
definition that Phase 4.V.e3 copies to `.claude/agents/`.

All eight bundles are **tracked** in git (`dist/` ships prebuilt so the install needs no
build toolchain) and are mode `100755` — a new bundle needs
`git update-index --chmod=+x` or `verify:dist` fails on the Linux CI cell. The
tracked `dist/agents/rsct-auditor.md` is a text file, mode `100644`.

---

## Known issues / follow-ups

- **YAML profile support (F2.3.1 / F2.5.7b).** `application*.yml` files are
  detected by `rsct_get_environments` but not parsed; output surfaces them
  via `yaml_files_detected_but_not_parsed`. Closing this needs a dep decision
  (`yaml` npm package ~50 KB vs hand-rolled subset parser ~100 LOC).
  Deferred to M3 backlog.
- **`~/.rsct/update-check.json` survives `/rsct-uninstall`.** The uninstall
  inventory is project-local; the machine-global `~/.rsct/` is out of its scope by
  design, so the recorded consent and the declined-release list persist across a
  full uninstall and reinstall. Documented in `prompts/03-uninstall.md` Phase 6;
  removing it is `rm ~/.rsct/update-check.json`.

---

## M2 validation guide

Dev-owned checklist required to clear M2 and start M3. Runs after the
companion install (`bash scripts/install.sh`) and after
`/rsct-setup` re-runs to install the SessionStart hook in the project.

> Use the test project of the M1 validation guide, with a first commit, a
> remote (a local bare repository is enough) that `main` was pushed to once by
> hand (`git push -u origin main`), and a second branch to merge.

### Pre-flight

- [ ] M1 validation gate signed off (per progress_rsct-mcp-v1.md).
- [ ] `rsct-mcp` on PATH and `node dist/index.js < /dev/null` prints the
      ready log including all 13 M1+M2 tool names (the full catalog is 48 now).
- [ ] `/rsct-setup` re-run in the test project; Phase 4.V reports either
      "Installed RSCT SessionStart sanitizer hook" (fresh) or "already
      present — no change" (idempotent).
- [ ] `.rsct/scripts/sanitize-permissions.js` exists in the test project.
- [ ] `.claude/settings.json` contains the `hooks.SessionStart[]` entry
      with command `node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/sanitize-permissions.js"`.
- [ ] Claude Code restarted after registration.

### Tool checks (6 new in M2)

Ask Claude each prompt in a fresh chat; verify the trace shows the
expected tool and the response matches the docs above.

| # | Prompt | Expected tool | Verify |
|---|---|---|---|
| 1 | "Is the current branch protected?" | `rsct_check_branch` | Returns `is_protected: boolean`, `source: 'default'/'config'/'config+extras'`. |
| 2 | "Scan the staged diff for secret leaks." | `rsct_check_secrets` | Returns `findings[]` with line-level classification; honors `secrets_extra_patterns[]`. |
| 3 | "Is `mcp-server/src/lib/foo.ts` in scope for the active phase?" | `rsct_check_edit_scope` | Returns `status: 'in_scope'/'out_of_scope'/'unknown'/'stale_context'` based on `.rsct/phase-state.json`. |
| 4 | "Commit the staged changes with message 'feat: x'." | `rsct_request_commit` | Rejects without `dev_approval`; pops OS dialog when given a valid approval; commits + writes `request_commit.committed` audit entry. |
| 5 | "Push the current branch." | `rsct_request_push` | Same flow as 4; rejects on protected branch unless `override_protected_branch.reason` is set. |
| 6 | "Merge `feat/something` into the current branch." | `rsct_request_merge` | Same flow; extra-strict — refuses force-pushy patterns by default. |

### Hook check (INV-2.3 closer)

1. Add a poison-pill entry to the test project's `.claude/settings.local.json`:
   ```json
   { "permissions": { "allow": ["Bash(git commit:*)", "Edit"] } }
   ```
2. Close and restart Claude Code (triggers SessionStart).
3. Verify the file now contains only `"Edit"` in `allow[]`.
4. Verify `.rsct/audit.log` has a new line:
   ```json
   {"event":"sanitize.stripped","file":".../settings.local.json","stripped":["Bash(git commit:*)"],"count":1,"ts":"..."}
   ```

### OS dialog smoke (cross-platform)

| Platform | Channel | Verify |
|---|---|---|
| Windows | PowerShell MessageBox | Dialog appears with project name + action_scope. Yes → tool proceeds; No → tool rejects with `reject_kind: 'dialog_no'`; a dialog that ends any other way → `dialog_failed`. |
| macOS | `/usr/bin/osascript` (JavaScript `displayDialog`) | Same. Run only on the CI macOS cells so far (ADR-027). |
| Linux | `/usr/bin/zenity --question` | Same. Requires `zenity` at `/usr/bin/zenity`; if absent, `trust_allowed_for[]` is the documented fallback for the tools it still applies to — never commit, push, merge, rebase or `rsct_plan_authorize` (ADR-030). With zenity installed and no display the request is refused (`dialog_failed`). |

If only one platform is available, document the rest as "untested on
target platform" in the M2 sign-off — does NOT block the gate.

### Audit log shape

- [ ] After 1 successful `rsct_request_commit`, `.rsct/audit.log` has a
      `{"event":"request_commit.committed", "sha_before":"...", "sha_after":"...", ...}` line.
- [ ] After 1 rejected `rsct_request_push` (protected branch without
      `pre_merge_ack`), audit shows `{"event":"request_push.rejected", ..., "reject_kind":"pre_merge_ack_missing", ...}`.
- [ ] After 1 override invocation on a commit, audit shows `{"event":"request_commit.override_invoked", "override_kind":"...", "override_reason":"...", ...}`.

### Sign-off (5-bullet M2 gate)

- [ ] All 6 new M2 tools respond correctly on the primary platform.
- [ ] SessionStart hook strips a poison pill in a real session restart.
- [ ] OS dialog pops on the primary platform; Yes/No path both behave
      correctly.
- [ ] Anti-decisions cross-check fires `conflict` for a claim shared with
      an AD-NNN entry (verifiable via tool check #7 from M1 with a claim
      like "use DynamoDB for orders").
- [ ] Dev signs off in progress_rsct-mcp-v2.md
      to start M3 (or to merge v1 + v2 → main as the planned M2 close).

If any row fails, capture the failure (tool/hook, prompt or step, actual
vs expected) in `progress_rsct-mcp-v2.md` before opening a fix.
