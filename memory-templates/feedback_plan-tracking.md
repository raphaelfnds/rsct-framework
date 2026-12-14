<!-- RSCT-GENERATED v=1.0.0 created=[CREATED_AT] sha256-body=[SHA_PLACEHOLDER] -->
name: Plan tracking — branch-local files
description: After the dev's OK and before rsct_phase_spec_complete, write plan_<slug>.md (every tier above trivial, with its one roadmap line) and, for standard/complex, progress_<slug>.md at project root; gitignored; never on main/test
type: feedback

After the dev's OK on a §B plan for any non-trivial task, and BEFORE
`rsct_phase_spec_complete` (it reads the plan and refuses without it):

1. Derive slug from current branch name (e.g., feat/foo-bar → foo-bar).
2. Create `plan_<slug>.md` at project root using ~/.rsct/doc-templates/plan_slug.md.template,
   filling all sections with the approved plan content. `## Roadmap item` holds
   exactly one line: `RM-NNN — advances`, `RM-NNN — completes` (an open item of
   documentation/roadmap.md) or `outside the roadmap: <reason>`.
   `## Original request` holds the dev's own words. A small task keeps the rest short.
3. For standard and complex, create `progress_<slug>.md` at project root using ~/.rsct/doc-templates/progress_slug.md.template,
   starting with the initial entry "Plan approved, execution starting".
   Templates live at the RSCT install root, never inside the project; from a
   source clone, read them from <framework-source>/doc-templates/ instead.
4. Remind the developer explicitly:
   "These files are gitignored and are never committed — they are working
   state for this branch. Do not force-add them. For a durable, versioned
   design doc use spec_<slug>.md with plan_file_retention: documented
   in .rsct.json. Never on main or test branches."

During execution:
- Update progress_<slug>.md after every meaningful step (commit, blocker,
  discovery, status change). Do not let it stale.
- Keep documentation/roadmap.md true in the same change (list it in scope_globs):
  the item goes to `in progress` when work starts and to `done` in the last
  commit before the integration, when the plan completes it. Statuses only move
  forward.
- If a discovery emerges that affects the plan, register it in the
  "Discoveries" section AND list 2+ options (resolve here vs defer to
  separate issue) for the dev to decide.

Before any `git push` or merge to main/test:
- Verify plan_*.md, progress_*.md, and spec_*.md are NOT in the diff
  being merged.
- If they are, warn the dev and ask to clean up before proceeding.

After a COMPLETED merge or PR — proactively SUGGEST cleanup (optional, the
dev's OK, never automatic, and only once the plan/progress/spec work is done):
1. Delete the **working branch** (local + remote):
   `git branch -d <branch>`, then `rsct_request_push` with `branch: ":<branch>"`
   or GitHub's "Delete branch" button.
2. Delete the branch-local `plan_/progress_/spec_<slug>.md` files (they must
   never be tracked on a protected branch anyway). When `rsct-mcp` is installed,
   record the keep|delete decision with `rsct_plan_dispose` (plan-lifecycle-v2)
   — it prints an **advisory** cleanup report and **never auto-deletes**, and it
   covers the GitHub-PR-merge terminal too. (In `plan_file_retention: documented`
   mode, `spec_<slug>.md` is kept — versioned as durable design docs.)

This applies to **every** merge strategy — "merge" in this framework means any
of GitHub's three PR methods, and the cleanup is identical for all:
**merge commit**, **squash and merge** and **rebase and merge**, which the
developer does on GitHub — as well as a local merge through
`rsct_request_merge`. If the dev declines, proceed without a pending item.

Naming alias: `spec_<slug>.md` is an accepted synonym of `plan_<slug>.md`
(useful when the dev prefers the M3 phase-machine wording). Same template,
same NEVER-on-protected guarantee; retention is where they differ — `spec_`
is the one file that becomes tracked under plan_file_retention: documented.
Canonical name remains `plan_<slug>.md`; only use `spec_` when the dev
explicitly asks.

Why: workflow audit trail at project root + auditable in feature branch +
clean main/test history. Files serve dev's working memory across sessions;
not part of public project knowledge.

How to apply: Activate immediately after the dev's OK on the plan. Maintain the
files until task is completed. On task completion, the files can be
kept (history) or deleted (cleanup) per dev choice. Always recall the
gitignored-and-never-committed reminder when creating the files; do not
skip the dev warning.

**Session resume — proactive context-pressure detection:** AI cannot
introspect its own context window. Watch THREE observable signals:
(1) platform reminders about auto-compaction / summarization;
(2) heuristic — 4+ commits OR 6+ edits OR 30+ dev messages OR multiple
agent runs in the same session;
(3) plan milestone — section completed, commit landed, blocker appeared.

On ANY signal: (a) update progress_<slug>.md with current state; (b)
append/refresh "Session resume" block (slug, branch, refs, last/next
step, blockers, last commit SHA); (c) proactively ASK the dev (do not
wait for request):
"⚠ Context-pressure signal: <which>. Resume is fresh. Options:
 (a) continue in this session (risk: compaction may lose nuance)
 (b) generate final resume + new session (recommended on signal 1 or 2)
 (c) show resume before deciding."

If (b) chosen: print exact resume block, confirm dev opens new chat with
it before ending current session. If (a): proceed but keep resume fresh.

Always-fresh state is the safety net: even if detection fails, the dev can
grab the resume manually and switch sessions whenever they choose.
