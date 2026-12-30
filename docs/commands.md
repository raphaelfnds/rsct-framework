# Command reference

RSCT installs four slash commands. Each is documented below with the same
structure: **purpose · when to use · preconditions · what it does · outputs ·
consent gates · re-run behavior · recovery.**

All four become available in *any* project on the machine after install +
an IDE restart. None of them push or commit to git on your behalf.

- [`/rsct-setup`](#rsct-setup) — set up or update project governance (the front door)
- [`/rsct-universe`](#rsct-universe) — create/adjust the org universe and/or link this project (unified)
- [`/rsct-uninstall`](#rsct-uninstall) — reverse RSCT in a project
- [`/rsct-clean-code`](#rsct-clean-code) — sweep for duplication/scalability/dependency hygiene

---

## `/rsct-setup`

**Purpose.** Set up — or idempotently update — RSCT governance in the current
project. This is the **front door**: besides writing the local governance files,
it orchestrates the universe/topology onboarding (connect to an existing
universe, or offer to create one when it detects same-org sibling repos).

**When to use it.** In any app/project repo, the first time and on every later
re-run to pick up framework updates. **Do not run it inside a universe repo** —
a universe is governance infrastructure, not an app. `/rsct-setup` detects a
`.universe.json` in the repo and stops with that guidance (edit the universe's
files and commit them yourself; see [`/rsct-universe`](#rsct-universe)).

**Preconditions.** RSCT installed + IDE restarted. Git is recommended but not
required to start. If the project is linked to a universe, the universe is read
(never written) unless you explicitly consent to register this app.

**What it does (goal level).**
1. Discovers your stack and project facts (a handful of questions). With the MCP
   companion, it asks once whether to turn on the project memory and the auditor, and
   records each answer in `.rsct.json` (`memory`, `auditor`), a "no" included, so the
   question does not come back.
2. Presents a plan you must approve before any file is written.
3. Writes the governance artifacts (below).
4. If a universe is linked and this app is not yet registered, offers
   (consent-gated) to register it. If same-org sibling repos are detected and no
   universe exists, offers to create one. Confirms your repo topology
   (mono / monorepo / multi-repo).
5. In a confirmed **multi-repo** setup with **two or more registered apps**, it
   can guide you through declaring a **contract** — the framework asks the
   questions (producer, surface globs, consumers) and writes the entry into the
   universe's `contracts.json`; you review and commit the universe yourself. See
   [Multi-repo & contracts](multi-repo.md).

**Outputs (in this app repo).** `CLAUDE.md`, `documentation/`, `.rsct.json`, and —
if you opted into the MCP companion — the enforcement hooks in `.claude/settings.json`;
with the auditor on, also `.claude/agents/rsct-auditor.md` and its three hooks.
Outside the repo, memory entries go under `~/.claude/projects/<project>/memory/`. When a
universe is involved, registration writes into the **universe** repo's working
tree (an `applications/<app>/` README + the `registered_apps[]` index); it never
runs git there.

**Consent gates.** The plan must be approved before any write. Registering the
app into the universe, creating a universe, and writing a contract are each a
separate explicit opt-in (mutating another repo is never silent). Confirming the
topology is an explicit answer.

**Update check.** Setup no longer asks about it and no longer writes any consent —
it prints a short notice saying the check is on, what it sends, and how to turn it
off. The check is ON by default: an unauthenticated GET of the latest release tag,
at most once a day, suggestion-only, with no project data sent. Turn it off with
`RSCT_UPDATE_CHECK=off` or by asking Claude to call `rsct_status` with
`update_check:"off"`. To refuse a single release rather than all of them, Claude
calls `rsct_status` with `decline_update:"<tag>"` — that one is never raised again,
a newer one asks once more. A choice recorded by an earlier version is never
overwritten. See
[README § Update check](../README.md#update-check-what-leaves-your-machine-and-how-to-turn-it-off).

**Re-run behavior.** Idempotent. It compares content by SHA and only creates or
updates what changed; markers it already wrote are recognized, not duplicated.

That now includes the rule sections of `CLAUDE.md` (§0, §A–§H and the conduct rules
§I–§M). Before v2.7.0 a
section froze at whatever release first installed it, so a changed rule never reached
your project and `CLAUDE.md` slowly drifted away from the MCP enforcing it. A re-run
now reconciles them, and the rule is simple: **a section body is rewritten only when
its authorship is provable.**

| What you see | What it means |
|---|---|
| `SKIP` | already matches the shipped rule |
| `STAMP` | body matches, and the marker just gained its body hash (first run after upgrading) |
| `UPDATE` | the shipped rule changed and the hash proves you never edited this section — refreshed automatically |
| `PRESERVE` | you edited it after install; left alone and reported |
| `UNVERIFIED` | installed before the hash existed AND it differs from the rule, so "you edited it" and "old release" are indistinguishable; left alone and reported |

For `PRESERVE` / `UNVERIFIED` the setup shows you a diff and asks. If you want the
canonical rule, it re-runs with `SECTIONS_TO_ADOPT="C E"` naming those sections.
`SECTIONS_TO_ADOPT="__all__"` is a shortcut for the `UNVERIFIED` ones only — it will
**not** overwrite a section the hash proves you edited; that always costs an explicit
id. Sections wrapped with `source=migrated-from-ptbr-preserved` or `hand-merged` are
your own prose and are never reconciled at all.

**Conduct rules (§I–§M, since 2.21.0).** Five more sections go into `CLAUDE.md`:
§I critical review, §J short and plain answers, §K questions in the chat text,
§L verify before claiming, and §M an RSCT reference at the end of commits, ADRs and
issues. All five are on by default. Setup asks once which to switch off and records the
answer in `.rsct.json` as `conduct_rules_off` (`[]` = all on). Later, ask in the chat
to switch any of them off or back on: the agent runs setup's switch block once to show
what would change, waits for your OK, then applies it (after any open phase closes). The block takes only §I–§M —
never §0 or §A–§H — and a section switched off goes whole, edits included. A section
marked as your own text, or with no clear `source=` mark, is never switched: edit or
delete it yourself, then ask again. They are text the agent reads; no gate depends on
them.

**Recovery.** [`/rsct-uninstall`](#rsct-uninstall) reverses what it wrote, keeps
your text outside the RSCT markers, and asks about any generated file you edited by
hand. Setup never replaces a `CLAUDE.md` that has content: one with your text is
updated in place (UPDATE mode), and only a missing or empty one is created from the
template.

---

## `/rsct-universe`

**Purpose.** One idempotent command for the whole universe lifecycle: create or
adjust the **org-level universe** repository (the skeleton that holds
organization-wide governance — naming standards, the canonical-sources map, the
`applications/` registry, and the `contracts.json` graph) **and/or** link **this**
project to it (declaring the universe as the *canonical architectural source* the
agent treats as authoritative over local guesses). When it creates a universe, or runs inside one, it also asks **where the org keeps
its governance**: in the universe's git repository (the default) or in Notion. It **replaces** the former
`/rsct-init-universe` and `/rsct-canonical-source`, which are removed on upgrade
(their engine prompts live on internally — this command reuses them).

**When to use it.** In an app repo to link it to (or create) the org universe;
inside a universe repo to refresh the skeleton, or to change where the governance
lives. `/rsct-setup` offers to invoke it when it detects you need a universe.

**Preconditions.** RSCT installed + IDE restarted; to link an app repo, `/rsct-setup`
already run there (without it, a new universe is created but not linked).

**What it does.** Runs ONE discovery probe (org slug from the git remote or
`app.org`, universe name, a superset path search, inside-universe + already-linked
detection), then routes by the detected state:

- **No universe found** → bootstraps a skeleton universe repo **and then links this
  project to it**, in the same run: `.universe.json` (the marker — org, universe
  name, empty `registered_apps[]`), `docs/governance/`, `docs/diagrams/`
  placeholders, an empty `applications/` registry, `hosts/`, and an empty
  `contracts.json`, followed by the canonical-source link below. TODO placeholders
  you fill as the org grows. With the governance in Notion, `docs/governance/` and
  `hosts/` are not created, and `.universe.json` records the link of the root page.
  If creation is declined or fails, the run stops there
  and nothing is linked — you are never left pointing at a universe that is not
  on disk.
- **Universe exists, project not linked** → fills the `## 0. Canonical architectural
  source` section in this repo's `CLAUDE.md` + the `.rsct.json` `universe` block.
  `/rsct-setup` reserves that section as a marked, empty slot; linking replaces the
  slot in place rather than adding a second heading.
- **Inside the universe repo** → adjusts/refreshes the skeleton (adds only what's
  missing; never overwrites hand-edited governance), and asks again where the governance
  lives, offering the current answer.
- **Linked, but no universe on this machine** → asks for its path, a clone or remote-only
  access, and refreshes the link; it never creates a second universe.
- **Already linked** → refreshes the link in place (marker-guarded, no duplication).

**Outputs.** In an app repo: the `CLAUDE.md` canonical-source section + the
`.rsct.json` universe link (it never writes to the universe repo when linking). With the
governance in Notion, section 0 points at the root page and `.rsct.json` gains
`universe.notion_roots`, which lets RSCT protect those pages on every machine.
When creating: a new universe repository (folders + template files, a skeleton you
own and commit).

**Consent gates.** Creating a universe repo is confirmed first. If you choose it, it runs `git init` and
`git add` there; the first commit, `git remote add origin` and any push wait for a second
explicit OK (the commit goes through `rsct_request_commit`, or you run it in your own
terminal). Any other git call there only reads. Linking edits only this repo's `CLAUDE.md` + `.rsct.json`.

**Re-run behavior.** Idempotent — every state is safe to re-run. After the org changes where
its governance lives, run it again in every project: see
[Governance in Notion](multi-repo.md#governance-in-notion).

**Recovery.** [`/rsct-uninstall`](#rsct-uninstall) removes the canonical-source
section — filled or still an empty slot — and the link from a project; a universe
repo is an ordinary git repo you revert with git.

---

## `/rsct-uninstall`

**Purpose.** Reverse what `/rsct-setup` (and `/rsct-universe`) created or
modified in **this** project — cleanly, without clobbering your own edits.

**When to use it.** To remove RSCT from a project, in full or selectively.

**Preconditions.** `.rsct.json` has its `install` block (setup 1.0.0+). Without it
the command removes nothing: it lists what an earlier install left, read-only, and
tells you to run `/rsct-setup` first — setup adopts those leftovers, and the next
uninstall removes them.

**What it does.** Excises each RSCT artifact by its marker. For generated files
it computes the current body SHA256: an unchanged file is safely deleted; a file
you edited is **preserved** (it asks rather than deleting your work). In
`CLAUDE.md`:
- your text outside the markers stays;
- a framework section goes whole, with any edit you made inside it — the report says
  so before you answer, and says whether git has a copy (committed, uncommitted,
  untracked);
- a section whose body is your own text (`migrated-from-ptbr-preserved`,
  `hand-merged`) loses only its two marker lines;
- the header lines and the conventions pointer go once no section is left;
- the file itself is deleted only when git shows setup created it and only framework
  text is left. When an older version's CREATE mode replaced a `CLAUDE.md` you had,
  it offers to restore yours from git;
- a `CLAUDE.md` that is a symbolic link is not changed at all (its target can be
  another project's file): remove the RSCT parts there by hand.

Supports a **full** uninstall and **selective scopes** (for example memory-only,
specific rules, docs-only).

**Outputs.** The RSCT-added content is removed from this repo; your hand-edited
files are kept. The report lists, before you say OK and again at the end, everything
it keeps on purpose: the audit log (with a `.rsct/.gitignore` so it stays out of git),
your edited files, `CONVENTIONS.md`, the setup branch, universe files. In a linked
worktree or a monorepo package, the audit log and the approval store live in the
repository's `.rsct/` and are shared with the other RSCT projects there: the report
names them and the uninstall never removes them. The pre-setup git SHA recorded in
`.rsct.json` is the backup — no separate backup files are created.

With the enforcement state in scope, the guard scripts in `.rsct/scripts/` go last, and
the uninstall ends by asking you to restart Claude Code: the session keeps running the
guard entries it read when it started, so once their scripts are gone it refuses terminal
commands, edits, Notion tools and, with the auditor on, Agent calls until the restart. The commit is then yours, in your own
terminal, or the agent's after the restart. Teammates who pull the commit with a session
open restart too. When a settings file cannot be read, or still registers a guard, the
scripts stay and the report says how to finish by hand.

**Consent gates.** Acts only on this repo. It removes the project-scope `.mcp.json`
`rsct` entry by key (preserving any other servers) when present, and scrubs the
matching approval — the `rsct` entry in `enabledMcpjsonServers` in
`.claude/settings.local.json`, which setup wrote because a project `.mcp.json`
does not start until the project has approved it. Both are removed by value, never
by rewriting the file: `.claude/settings.local.json` also holds your own
permission grants and any other servers' approvals, so it is deleted only when the
`rsct` approval was the single thing in it. A refusal you recorded in
`disabledMcpjsonServers` is left untouched — that decision is yours, and setup
already declines to override it.

Leaving the approval behind is why this matters: uninstall also removes the
`.gitignore` line that was keeping that file out of the repo, so a stale approval
would become a tracked file pre-granting a server that no longer exists, and it
would silently re-grant on the next install.

**Re-run behavior.** Safe to re-run; already-removed artifacts are skipped.

**Recovery.** Restore from git (the pre-setup SHA, or your branch history). This
command never pushes.

---

## `/rsct-clean-code`

**Purpose.** Run a **clean-code sweep** over existing code: surface **duplication
/ centralization**, **scalability** risks, and **dependency hygiene**, then route
any change you accept through the normal RSCT cycle. It is the on-demand
counterpart to the cleanliness lens that §B already applies inline during
planning. It writes nothing and edits nothing on its own.

**How it differs from the other review surfaces.** `/rsct-clean-code` is a
*pre-Research* sweep of **existing** code that feeds a **new** cycle. The **REVIEW
phase** is the *post-Test* audit of the code and tests **inside** an open cycle,
mandatory at every tier. `rsct_persona_review` is a *stateless* consultative lens
(focus areas + questions + anti-patterns). Three distinct tools; this one is the
"should we open a cycle to clean this up?" entry point.

**Where the cleanup sweep is practised, recorded and enforced.** Two halves, two
anchors:

- **Comments** — practised and recorded in the REVIEW phase: `rsct_phase_review_complete`
  sweeps every touched code file, requires a disposition for each removed comment and
  stamps the exact file versions it covered. **Enforced at every commit**:
  `rsct_request_commit` refuses staged code that no completed REVIEW stamped. This is
  a lexical fact about the file, checked mechanically, at every tier.
- **Dead code** — checked mechanically for JavaScript/TypeScript since 2.12.0:
  `rsct_phase_review_complete` refuses a touched file that declares a symbol nothing in
  the project references (`dead_code_remaining`), and `rsct_request_commit` scans the
  staged bytes the same way (`dead_code_staged`), unless the REVIEW recorded you keeping
  that symbol. Beyond what the scan covers, it is still attested at the **integration
  boundary**, by the `hygiene_swept` item of `pre_merge_ack` (merge, rebase/squash, push
  to a protected branch). That check verifies **coverage** — that the carried paths were
  *claimed* as swept — not that a sweep happened.

**When to use it.** In any repo, when you want a structured pass for duplication,
scalability, or stale/loose dependencies — before committing to a refactor. Works
whether or not RSCT is installed in the target repo (it falls back to the
prose-only §B discipline when the `rsct_*` tools are absent).

**Preconditions.** None hard. If the MCP companion is installed, accepted findings
are routed through the phase tools + the §C gate; if not, they are routed through
the prose §B plan (options + explicit OK).

**What it does.** (1) Agrees the scope with you (whole repo if small; otherwise
which modules). (2) Sweeps read-only across three lenses, each finding carrying
`file:line` evidence. (3) Presents findings and **debates** each — code may be the
way it is for a real business rule — so you decide **keep / refactor / defer**.
(4) For accepted items, hands off to `rsct_classify_task` + the phase tools (or
the prose §B plan) so the change goes through a real cycle. Dependency findings
report only what is verifiable offline (inventory, internal version drift, loose
ranges) and **never assert a "latest" target version**.

**Outputs.** Findings **in chat only** — there is no report file. The concrete
output is the set of accepted items, each routed into its own §B cycle (which then
creates the usual `plan_/progress_/spec_` — this command does not).

**Consent gates.** It **never mutates** anything: no edit, no dependency update, no
commit. Every accepted change is applied only later, through §B + your explicit OK
(and the §C dialog when the companion is installed).

**Re-run behavior.** Stateless — each run is a fresh sweep. Items you marked
**defer** will resurface next time; that is intentional, not a duplicate.

**Recovery.** N/A — nothing is written, so there is nothing to undo. Any change you
*routed* through the cycle is recovered like any other edit (git, or
[`/rsct-uninstall`](#rsct-uninstall) for RSCT-added artifacts).

---

See also: [Getting started](getting-started.md) ·
[Multi-repo & contracts](multi-repo.md) · [Troubleshooting](troubleshooting.md).
