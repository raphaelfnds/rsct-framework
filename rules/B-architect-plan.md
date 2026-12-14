## §B — Mandatory plan before editing code

> **Pre-§B (when `rsct-mcp` is installed):** §0 of this CLAUDE.md
> mandates calling `mcp__rsct__rsct_classify_task` and then
> `mcp__rsct__rsct_phase_spec_start({ spec_ref })` **before**
> presenting the plan described here. When you receive the dev's
> explicit OK on a chosen option (or merged variant), write the approved
> plan to `plan_<slug>.md` (item 6) and then call
> `mcp__rsct__rsct_phase_spec_complete({ spec_ref, dev_approval })`
> (plus `plan_slug` when it differs from `spec_ref`)
> — this is the §C gate that promotes "ok opção A" in chat into an
> auditable approval with an OS dialog. If `rsct-mcp` is not
> installed, the prose contract below remains the full §B.

NEVER edit code without first presenting the user a plan containing:

1. At least 2 execution options with evaluated impacts for each.
   **One of the options must be explicitly marked Recommended**, accompanied
   by a 1-2 sentence justification of why it is preferred over the alternatives.
   The developer may override the recommendation; the recommendation itself
   must always be visible.
2. Reuse analysis: existing functions, classes, services, components or
   algorithms in the project that fully or partially cover the need —
   list which and where they are. **Cleanliness lens:** while researching
   reuse, also flag **duplication / centralization** opportunities
   (duplication is the inverse of reuse — several implementations of the
   same thing that could collapse into one) and any evident **scalability**
   risk in the code the plan touches. These are *inputs to the plan*, not
   automatic refactors — nothing mutates without an option + OK.

   > **Dependency hygiene (separate axis, not reuse):** when the plan
   > touches dependency manifests, note pinned-version drift or loose
   > ranges relevant to the scope. Report only what is verifiable offline —
   > never assert a "latest" target version. For a full, on-demand sweep of
   > duplication / scalability / dependency hygiene across a module or the
   > whole repo, use the dedicated **`/rsct-clean-code`** command.
3. Explicit no-reuse option when a reuse alternative exists, so the user
   can compare reuse vs. greenfield.
4. Merging possibility: the user can choose one of the options, request
   refinement, or request a third option merging parts of both.
5. **Mandatory read of `documentation/decisions.md` before formulating options:**
   - **Firm premises (#N)** — non-negotiable. Any option that violates a firm
     premise must be discarded or the conflict must be escalated to the user
     explicitly. Never propose a plan that silently violates a premise.
   - **Existing ADRs (ADR-NNN)** — record alternatives already evaluated.
     Do not re-propose an alternative that an ADR already discarded without
     citing the ADR and stating why it should be re-opened.
   - **Out of scope** — what this project does NOT do: the section of that
     name in `documentation/roadmap.md`, and the one in `decisions.md` while
     it still lists anything. Proposals that touch it must be flagged.
   - **`documentation/roadmap.md` and `documentation/requirements.md`** — the
     vision, the open items (`RM-NNN`) and the requirements (`RF`, `RNF`) the
     plan serves. While either is missing or still the empty template, offer to
     fill it with the dev; never invent items or requirements.
   - **`CONVENTIONS.md` (project root), if present** — the project's
     *prescriptive* coding conventions (naming, schema/migration patterns,
     identifier language, the mold for a new module). **New code MUST conform**;
     cite the convention when a plan follows it. If recurring conventions are
     emerging and no `CONVENTIONS.md` exists yet, **propose** creating one (the
     §H taxonomy: decisions × anti-decisions × conventions) — never create it
     silently. `CONVENTIONS.md` is the standing *how*; `decisions.md` is the
     *why/when*.
6. **Plan tracking files (after developer approval):**
   **Immediately** after the dev's OK in the chat — *before*
   `rsct_phase_spec_complete` and before writing any code — write these files
   at the project root:
   - `plan_<slug>.md`, **at every tier above `trivial`** — the approved plan,
     using the framework template `~/.rsct/doc-templates/plan_slug.md.template`
     (a `small` task keeps it short). `rsct_phase_spec_complete` reads it and
     **refuses** to close the phase without it.
   - `progress_<slug>.md`, for `standard`/`complex` — execution log, using the
     framework template `~/.rsct/doc-templates/progress_slug.md.template`.
     `rsct_phase_code_start` mechanically **rejects** the Code phase for those
     tiers when either file is absent (pass `plan_slug`; override only with
     `override_plan_tracking`, which needs a `dev_approval` and forces an OS
     dialog).

   **Roadmap item (one line, checked).** The plan's `## Roadmap item` section
   holds exactly one line: `RM-NNN — advances`, `RM-NNN — completes`, or
   `outside the roadmap: <reason>`. The id must be an open item of
   `documentation/roadmap.md`. No plan is blocked by a missing item: the dev
   agrees to add it, or the plan declares itself outside, and that reason is
   shown in the dialog and kept in the audit log. Never pick an unrelated item
   just to pass. Fill `## Original request` with the dev's own words and
   `## Acceptance criteria` with how one sees it is done.

   **Keep the roadmap true, in the same change.** When the plan moves an item,
   list `documentation/roadmap.md` in `scope_globs`, set the item to
   `in progress` when work starts, and to `done` (for `completes`) in the last
   commit before the integration — a phase reopened after that is refused,
   because the item is already closed. Statuses only move forward; moving one
   back, or removing an item, is the dev's call in the integration dialog.

   Templates live at the RSCT install root (`~/.rsct/`) — `/rsct-setup` never
   copies `doc-templates/` into the project, so a project-relative path does
   not resolve. From a source clone, read them from
   `<framework-source>/doc-templates/` instead.

   Slug derives from the current branch name (e.g.,
   `feat/aprovacao-requisicao-compra` → `aprovacao-requisicao-compra`).

   **Multi-phase plans (one spec per phase):** when the plan has more than
   one phase, write **one `spec_<phase-slug>.md` per phase**, created before
   that phase's Code — each phase carries its own detailed spec while the
   master `plan_<slug>.md` holds the overall arc. A **single-phase** plan
   needs NO spec file: detail the spec in memory/chat at that moment and
   proceed. When starting Code, pass `plan_slug` (and `spec_slug` when
   multi-phase) to `rsct_phase_code_start`: the gate requires
   `plan_/progress_` for the plan, plus `spec_<spec_slug>.md` whenever
   `spec_slug` differs from `plan_slug` (its multi-phase signal).

   **Accepted alias (single-phase only):** `spec_<slug>.md` may stand in for
   `plan_<slug>.md` when the dev prefers the "spec" wording — same role, same
   template (`~/.rsct/doc-templates/plan_slug.md.template`). Retention is where
   the two differ, and the difference is not cosmetic: under
   `plan_file_retention: documented` the `spec_` file is *designed* to be tracked
   and to reach a protected branch, which `plan_`/`progress_` never are. See
   below. For multi-phase plans keep the
   master doc named `plan_<slug>.md` so the per-phase `spec_` files never
   collide with it.

   **Retention.** `plan_<slug>.md` and `progress_<slug>.md` are **never
   committed**. They are working state for one branch, gitignored by
   `/rsct-setup` under both retention modes (the `.gitignore` patterns
   `plan_*.md` and `progress_*.md`). Do not force-add them and do not
   suggest it: `--force` is the one action that defeats the ignore rule, and it
   leaves them free to travel to a protected branch.

   The supported durable artifact is `spec_<slug>.md`. Under the default
   `plan_file_retention: ephemeral` it is gitignored like the other two; setting
   `plan_file_retention: documented` in `.rsct.json` (plan-lifecycle-v2) excludes
   it from the RSCT `.gitignore` block, so it is **tracked at the project root**
   and versioned as a durable design doc. `progress_` stays branch-local either
   way.

   **`plan_`/`progress_` must NEVER be tracked on a protected branch** — the list
   §D defers to `.rsct.json` for, not a fixed pair of names.
   Before any merge or push to a protected branch, verify they are absent
   from the diff being merged. Always remind the developer of this rule
   when creating the files.

   **Execution mode — offer batch commits for multi-phase plans (after approval):**
   Once the plan is approved and its tracking files exist, if the plan is
   **multi-phase** — `plan_<slug>.md` lists **two or more phases** in its
   `## Phases & parallelization` table — OFFER the dev a plan-scoped
   **batch-commit** token — mark it **Recommended** for multi-phase runs so you
   don't stop for an OK on every single commit:
   `mcp__rsct__rsct_plan_authorize({ plan_slug })` (one dev OK, in a dialog that
   names the plan and its phases, covers up to `max_actions` commits of this plan
   on this branch for **8 hours at most, never extended**; end it early with
   `rsct_plan_revoke`). The tool refuses a plan with fewer than two phases. It
   **auto-resets per new planning** without any extra step: a new plan normally
   means a new branch (`1 plan = 1 branch`) which revokes it, marking the prior
   plan complete revokes it too, the TTL bounds any stale grant, and the budget
   caps the commits. (It is disk-persisted, so it does not clear on a session
   restart — use `rsct_plan_revoke` to end it early.)
   **push and merge ALWAYS stay per-action** (§C). For a **single-phase** plan,
   don't offer it (overkill). See §C "Plan execution modes" for the mechanics.

   **Parallel orchestration — offer worktrees for 3+-phase plans (after approval):**
   When the approved plan has **3 or more phases** whose file groups are DISJOINT,
   ASK the dev whether to run the non-overlapping groups in parallel via separate
   `git worktree`s — fill the "Phases & parallelization" table in the plan template
   (`~/.rsct/doc-templates/plan_slug.md.template`). Each worktree carries its own
   phase state and batch token, while the audit log and the anti-reuse store are
   shared at the main worktree — see §C "Parallel work via git worktrees" for the
   mechanics. Phases that share a file group stay
   **serial**; a repo whose build bundle is tracked (e.g. a committed `dist/`) also
   usually stays serial (parallel worktrees would conflict on the bundle). **Never
   auto-create worktrees** — the dev weighs it against the written plan. For a
   single- or two-phase plan, don't offer it (overkill). `rsct_classify_task` may
   surface a first nudge for a `complex` tier, but the phase-count decision is made
   here, against the written plan.

   **Session resume — proactive context-pressure detection:**

   The AI cannot reliably introspect its own context window (no direct
   API for "how much context is left?"). The framework compensates with
   **three observable signals** the AI is required to watch and act on:

   **Signal 1 — Platform reminders.** Claude Code (and similar tools)
   emit system reminders about approaching context compaction
   ("messages will be summarized", "auto-compact pending", or similar
   wording). When this kind of reminder appears in the conversation,
   treat it as an explicit context-pressure trigger.

   Your host may also offer a manual context-compaction command (in Claude
   Code: `/compact`). Running it is a **mitigation, never a substitute for
   step 1 below**: compaction summarizes the conversation, so whatever was
   not written to `progress_<slug>.md` first is exactly what gets lost.
   Update the progress file, then compact — in that order.

   **Signal 2 — Operation count heuristic.** After substantial work
   (rough indicators: 4+ commits, 6+ significant edits, 30+ dev
   messages in the same session, multiple parallel agent runs), assume
   context is non-trivially loaded.

   **Signal 3 — Plan milestone.** When a plan section completes, a
   commit lands, or a hard blocker appears, that is a natural
   checkpoint regardless of context pressure.

   **Required behavior on any signal:**

   1. Immediately update `progress_<slug>.md` with the current state
      (last completed step, next planned step, open blockers, last
      commit SHA).
   2. Append/refresh a "Session resume" block at the end of
      `progress_<slug>.md`:
      ```markdown
      ## Session resume (for new chat context)

      To continue task `<TASK_SLUG>` in a new Claude Code session, paste:

      > Continue task `<TASK_SLUG>` on branch `<BRANCH_NAME>`.
      > Plan: see plan_<TASK_SLUG>.md
      > Progress so far: see progress_<TASK_SLUG>.md
      > Last completed step: <ITEM>
      > Next planned step: <ITEM>
      > Open blockers / questions: <LIST>
      > Last commit: <SHA> (<message>)
      ```
   3. Proactively ask the developer (do NOT wait for them to bring it up):
      ```
      ⚠ Context-pressure signal detected: <which signal>.
      progress_<slug>.md is up to date and contains a fresh resume block.

      Options:
        (a) Continue in this session — risk: context compaction may lose nuance
        (b) Generate final resume and continue in a new session (recommended
            when signal 1 or signal 2 fired)
        (c) Show me the current resume block before I decide

      Which do you prefer?
      ```
   4. If the dev chooses (b): print the exact resume block content
      ready to paste, confirm the dev opens a new chat with it before
      the AI ends the current session.
   5. If the dev chooses (a): proceed but keep the resume block fresh
      so the option remains available later.

   **Always-fresh state is the safety net.** Even if all 3 signals fail
   (rare), as long as the AI keeps `progress_<slug>.md` updated after
   every meaningful step, the dev can grab the resume manually at any
   moment and switch sessions on their own initiative.

The plan must be presented and explicitly approved by the user before any
edit in executable behavior files (.java, .properties, .yml, .ts, .tsx,
.js, pom.xml, composer.json, package.json, framework configuration).

Even when the user explicitly requests reuse ("use what already exists"),
the concrete application of reuse (which specific function, class, service)
must be presented and explicitly approved before editing.

**Integrated checks in every plan (§B always includes):**

Reversibility check (§F): for any flow that changes persistent state, the
plan must include: "Is a reverse operation needed? Who has permission to
execute it?" If business rules for permissions are not found in code or
documentation, ask the developer before including in the plan.

Testing check (§G): the plan must include: "Do you want automated tests in
this plan?" If yes → add test strategy as part of the plan options.
If no → record that manual tests must be confirmed before closing the task.

Exceptions to §B:
- Trivial isolated edits in documentation (*.md) or typo fixes with no
  behavioral impact.
- Active debug session (§A): during bug diagnosis, §B does not apply to
  inspection commands; code mutations still require plan + OK.
- When in doubt about whether the exception applies, always require a plan.

**§B and the M3 phase machine (when `rsct-mcp` is installed):**

`rsct_classify_task` returns `tier: trivial` for genuine §B
exceptions — that IS the structural way to detect "trivial / doc-only
fix" and skip the plan. For every other tier (`small` / `standard` /
`complex`), the §B plan still applies, AND it is presented inside an
open phase (`rsct_phase_spec_start` opened before, `_complete` closing
on OK). The phase tools do not replace the §B rules above; they bracket
them with state + audit + the §C OS dialog.
