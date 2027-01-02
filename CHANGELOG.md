# Changelog

All notable changes to the RSCT Framework are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

> **Stable.** `v1.0.0` was the first stable, open-source release of the RSCT
> Framework. The framework **release version** (the prompts/rules set plus the
> `rsct-mcp` code) bumps per release; the embedded **marker schema id** (`v=1.0.0`)
> is a separate, frozen axis — it keys marker idempotency and changes only when the
> marker *format* does, not on every release. New changes are recorded under
> **[Unreleased]** until the next tagged release.

## [Unreleased]

### Changed

- **Internal consolidation with no behaviour change** (#173; ADR-072). The `pre_merge_ack` refusal audit payload of
  `rsct_request_merge`, `_push` and `_rebase` is built in one place, the symbol and comment scans share one parser
  setup, `rsct_status` and `rsct_load_context` share one `project` block, and git merge, rebase and squash share one
  failure result. Tool answers and audit lines keep the same fields in the same order, now pinned by tests, and the
  hook bundles did not change. The other groups #173 listed stay as they are, each with its reason in ADR-072.

### Fixed

- **The link step and setup look for a local universe where rsct-mcp does, in its order** (#173). The link step
  (`02-canonical-source.md` Phase 1.2, run by `/rsct-universe` and by setup's link and create offers) took any
  folder with the right name, even one without `.universe.json`, and then read its `CLAUDE.md` as the org's
  protocol. It also missed the universe `04-init-universe.md` creates by default for an org whose name ends in
  `-<digits>` (`~/projetos/acme-23-universe`), so creating a universe and linking it could end in "not found
  locally". Setup's own probe (Phase 1.9) required the marker but looked in fewer places, in another order. Both
  now probe the 11 places rsct-mcp's resolver probes when `.rsct.json` names no universe, in the same order, and
  take only a folder that holds `.universe.json`. Two things you may notice: a folder with the right name and no
  `.universe.json` now gives "not found" and the three options, where the link step used to stop in Phase 3.0, or
  to link it when rsct-mcp was missing; and on a machine with two universes of the same org, both prompts now pick
  the one rsct-mcp picks, so a `/rsct-setup` run on a linked project can ask about `universe.local` where it did
  not before, or stop asking. The probe of `/rsct-universe` itself (`06-universe.md` Phase 1) did not change.
- **While git cannot confirm which repository a project belongs to, RSCT refuses what depends on it instead of
  taking the project folder for the repository** (#196, first step; ADR-070). A git that failed, refused a folder
  of another owner (`detected dubious ownership`), was missing, or answered in a form RSCT could not read used to
  read as "this folder is the repository": the audit log and the approval store moved to the project folder,
  where the approvals already used at the top of the repository were unknown, and that answer stayed until a
  restart. Now `rsct_request_commit`, `_push`, `_merge` and `_rebase` check this before anything else and refuse
  with `reject_kind: 'anchor_unconfirmed'` and git's own words, with no dialog; every approval is refused the same
  way, also in `rsct_plan_authorize`. The entries written meanwhile go to the project's own log marked
  `"anchor_unconfirmed":true`, no reader takes them, and `rsct_audit` reports `audit_history_unknown`.
  `rsct_session_record` answers `anchor_unconfirmed`, run alone refuses when it cannot tell where its task waits,
  the auditor reads as on, and its hook for messages decides from the markers in the project folder alone. A
  failure lasts only for the call that met it: once git answers, the next call works, with no restart.
  `/rsct-uninstall` stops in Phase 1.6 with git's first line (the `safe.directory` hint only when git refused the
  owner, and only if you trust the owner), and names the marked entries apart (`UNCONFIRMED_ENTRIES`); setup
  reads the auditor switch as `unknown` in a folder without a work tree. Three things you may notice: on a
  machine without git, or while git refuses the folder, RSCT refuses every commit, push, merge and rebase; a
  project reached through a link in the middle of its path now has the identity of its real folder, so auditor
  records and anchored refusals written before read as another project's; and the last commit is read from the
  top of the repository, which fixes the settings drift check of a project below the top. An answer git gives
  for the wrong place is the next entry.
- **A `.git` git passes over, or a repository that changes during a session, is refused too** (#196, second step;
  ADR-071). Git skips a `.git` it cannot use without a word: inside another repository it answers for the outer
  one, and with none around it says the folder is not a repository. RSCT took both answers, so the audit log, the
  approval store and the auditor records moved, and the project's own `.rsct.json` was not read: an unreadable
  `.git` switched the auditor off from the terminal. Now RSCT checks git's answer against the first `.git` on the
  way up, and outside a repository looks at a `.git` above with git from that folder alone, honouring
  `GIT_CEILING_DIRECTORIES` and the mount point git names: a `.git` git passed over is a failure that names its
  folder ("a .git at <folder> that git did not use"). The first answer git gave is kept for the session and
  compared at every call; a change ("the repository this folder belongs to changed since the server started")
  refuses until git answers as before or Claude Code restarts, except a `git init` in the project folder itself,
  which is taken. `rsct_check_branch` and `rsct_check_secrets` name these failures instead of "Not inside a git
  repository", and `rsct_status` reports the git failure in `git.failure`. `/rsct-uninstall` stops in Phase 1.6
  with `UNUSED_GIT <folder>`, setup reads the auditor switch as `unknown`, and both blocks now run from a file on
  Windows, where they are too long to send inline. Things you may notice: after a `git init` above the project, or
  a `.git` moved during a session, every commit, push, merge and rebase is refused until you restart Claude Code;
  a project under an unreadable or empty `.git` is refused where it used to go on in another repository; and each
  tool call asks git for the layout once.

### Measured — does the project memory fill the agent's context? (#195)

Not answered yet, and nothing changes (ADR-069). In one real project, the 5 sessions whose `rsct_load_context`
answers carried the project memory (2.32.0, memory on) never called `rsct_session_record` nor
`rsct_memory_search`: no record was saved, so the two re-reads #195 suspects did not run. The numbers are counts,
not weight or tokens, so they decide none of the results the issue lists. The next measurement needs sessions on
2.33.0 or later, whose bootstrap names both tools, with records saved; #195 stays open.

## [2.33.2] - 2026-12-30

### Changed

- **`npm run typecheck` also checks the test files** (#78). It ran `tsc` on `src/` only, and vitest does not check
  types, so a type error in a test reached `main` unseen. It now checks `src/` as before, then the tests through
  `mcp-server/tsconfig.test.json`, with the same compiler options; CI already runs it on every cell. The 92 errors it
  found in 35 test files are fixed. Some dialog stubs answered with values RSCT never returns, and three dead-code
  REVIEW tests read a dialog field that does not exist, so that part of their check had never read anything; they now
  use what RSCT returns.
- **The test suite runs in a sandbox and fails when a test writes into the repository** (#78). Each test file gets
  its own temporary folder inside one folder per run, which git cannot climb out of, and both are removed at the
  end (on Windows, `TEMP` and `TMP` stay at the run folder, because Git Bash shares one `/tmp` mount among its
  processes): a full run on Linux left about 236 folders behind and now leaves none. Before and after each file, and
  around the whole run, the suite records `tests/fixtures` and the `.rsct` folders of the clone; any change fails
  the file and the run. `rsct_load_context` and `rsct_status` on the shared fixtures had written 806 audit lines
  into the repository's own `.rsct/`; those tests now work on a copy of the fixtures. `npm run smoke` is gone: it
  failed in `cmd` on Windows, nothing ran it, and `dist-standalone.test.ts` already boots `dist/index.js` on every
  CI cell.
- **The `--wsl` install path is tested end to end** (#145). Install, a second install, uninstall, the four refusals
  and the companion branch of `scripts/install.sh --wsl` and `scripts/uninstall-framework.sh --wsl` now run inside a
  simulated WSL: a Linux namespace without root with a WSL kernel release, a `wslpath` stub and an empty C: drive.
  The scripts do not change. The ubuntu node 22 CI cell requires the simulation; elsewhere the cases skip when the
  namespace cannot open. Each CI job is now capped at 60 minutes (#78).
- **A guard refuses when `node` is missing, also with a tool input larger than a pipe buffer** (#202, ADR-067).
  Measured on Linux with Claude Code 2.1.358: every guard refused the call without `node` on the PATH of the hooks,
  with an input of 200,000 characters, and the terminal guard refused with the script missing. The hook line does
  not change.

### Fixed

- **`rsct_classify_task` lists the verification phase for a standard task** (#198). It recommended
  `research, spec, code, test, review`, while `rsct_phase_code_start` refuses to start the code of a standard task
  without a completed verification for the same `spec_ref`. The list now carries `verification`, the reasoning says
  the V is required, and a test ties the list to the tiers the gate lets through.
- **The uninstall removes the guard scripts last, and asks for a restart** (#197, ADR-068). It deleted
  `.rsct/scripts/` right after taking the guard entries out of the settings files, then kept running terminal
  steps. A Claude Code session keeps the hooks it read when it started, so the rest of the run was refused, and a
  guard entry left in a settings file that did not parse came back without its script once the file was fixed. The
  scripts now go in the last terminal step, and stay while a settings file cannot be read or still registers a
  guard: the report names such a file before the OK and says how to finish by hand. The review of the diff runs
  before that step, the commit is the developer's (or the agent's after a restart), and the report asks for a
  restart and tells teammates to restart after they pull. The scrub also removes a guard entry under any event or
  written with backslashes.
- **Setup records a declined universe offer once `.rsct.json` exists** (#199). On a first setup the decline was
  written before the file was created, so it was lost and the offer came back on the next run. Phase 4.6d records
  it, as 4.6b and 4.6c record their answers.
- **The setup leak review skips the hook scripts setup stamped** (#199). Phase 5 scanned every new file, and the
  copied guard scripts matched in many lines; a script whose second line is the setup stamp is skipped. The review
  is now a block the lint and the tests check, and it ends with the number of matched lines.
- **Setup runs 4.V.c2 right after 4.V.c** (#199), so Phase 4.V follows the order of its names.

### Upgrading

1. `git pull` and run the installer again, then restart Claude Code. The standard tier's phase list (#198) lives in
   `rsct-mcp`, and the installer copies the setup and uninstall prompts (#197, #199) into `~/.claude/commands/`.
2. Nothing to run in a project. The setup fixes apply the next time `/rsct-setup` runs, and the uninstall fixes the
   next time `/rsct-uninstall` runs. The hook scripts did not change; the next `/rsct-setup` updates only the version
   stamp on their second line.

## [2.33.1] - 2026-12-28

### Fixed

- **What the audit package masks:** `SECURITY.md`, `README.md`, `docs/getting-started.md`, `mcp-server/README.md`
  and `rules/E-secrets-leak.md` said that lines that look like credentials are masked; RSCT masks the values that
  look like credentials, and a whole line only inside a private key block. A project set up earlier receives the
  corrected rule when `/rsct-setup` runs again, unless its copy of that section was edited after install or RSCT
  cannot prove it wrote it: setup lists such a section and replaces it only when the developer names it.

### Security

- **The secrets scan finds credentials under compound names and in the common key shapes** (ADR-066). The scan
  behind the commit, push, merge and rebase gates, `rsct_check_secrets`, the memory and dialog checks, and the mask
  of `rsct_get_environments` read a secret name only when the whole name was a secret word, so a line such as
  `GITHUB_TOKEN=…`, `OPENAI_API_KEY=…` or `DB_PASSWORD=…` passed every git gate, and the environment tool showed
  the value. The name is now read word by word: in the environment mask always; in the scan as before, plus a
  value written as one (in code, a quoted value or text inside a string; elsewhere, any value that is not a
  reference such as `${{ secrets.X }}`). The scan and the masks also know the documented prefixes of Anthropic,
  OpenAI (`sk-proj-`, `sk-svcacct-`, `sk-admin-`), GitHub, Stripe, Slack, Google, GitLab, npm, AWS temporary and
  Hugging Face keys, and JWTs, with no name around them. The excerpt of a finding masks every credential of its
  line; before, a token after `Bearer`, the value of a typed declaration or a second key on the line stayed
  visible. Every line found before is still found. Commits made before the update and not yet pushed can bring
  new findings to the push, merge or rebase dialog. Updating `rsct-mcp` fixes the gates and the environment
  tool; the memory checks of the hooks reach a project when `/rsct-setup` refreshes `.rsct/scripts/`.

## [2.33.0] - 2026-12-27

### Added

- **The auditor's configuration on the developer's machine** (#166, ADR-062). `rsct-mcp auditor set`, in the
  developer's own terminal, points RSCT at the model that will audit the agent's work: an OpenAI-compatible
  API (OpenAI, Groq, Together, xAI, DeepSeek, or Ollama and LM Studio on this machine) or the Anthropic API.
  It reads the key hidden, sends one fixed request with no project data, and saves to `~/.rsct/keys/auditor/`
  only when the answer is a valid verdict. `show`, `test` and `off` complete it. A configuration is used only
  after the developer approves it in an OS dialog that shows every field and a fingerprint of the key. Nothing in
  a project uses it yet.
- **The auditor in a project** (#166, ADR-063). `"auditor": { "enabled": true }` in `.rsct.json` turns it on for
  the project; `tiers` chooses the tiers it covers (default `small`, `standard`, `complex`), `local_only` accepts
  only an auditor on `localhost` or on a host marked as local in `rsct-mcp auditor set` (a remote one falls with
  no approval window), and `require_eval` only a model that passed the evaluation set. The agent's Edit/Write
  cannot switch it off or loosen it, and a plan token never covers a commit that does (`auditor_changed`). With it
  on, the V records the master plan, the code start refuses another one (`auditor_plan_changed`) and freezes the
  plan in signed records under `.rsct/auditor/`, and `rsct_load_context` says whether this machine's configuration
  is approved. `/rsct-setup` adds `.rsct/auditor/` to the `.gitignore` block, and `/rsct-uninstall` removes the
  folder unless linked worktrees of the repository use it.
- **The auditor audits the phase** (#166, ADR-063). `rsct_auditor_run` picks the role from the phase (`pm` at the
  end of V, `qa` at the end of T, `reviewer` at the end of REVIEW), builds the package from the rules read at
  HEAD, the governance and contracts of the universe's fetched default branch (or Notion), the plan and the
  change, masks credentials, withholds private files, and records a signed verdict. A finding blocks only when it
  quotes a rule word for word, and the next audit says whether each earlier block was resolved. When the auditor
  cannot do the role, the work goes on: RSCT records the fall, tells the developer through `rsct_load_context`,
  and `rsct_auditor_self_review` hands the agent the role and a selection of the rules to do it itself, recorded
  as such. A failed call names its cause in the record: a 402 is `credits`, a 504 or 524 `gateway_timeout`, and a
  call that runs out of time after a 429, 503 or 529 asked it to wait, when the waits and the tries before them
  took more than a tenth of the time limit, keeps that answer (`rate` or `unavailable`) (ADR-062 item 7, ADR-065
  item 6). The catalog goes from 43 to 45 tools.
- **The phases wait for the auditor** (#166, ADR-063). With the auditor on and the tier covered, the V, the T
  and the REVIEW close only with the role's record for the plan or change as it is now
  (`auditor_verdict_missing`, `auditor_rejected`), and the REVIEW also needs the `qa` of the change it started
  from. A role passes with an approving verdict, the developer's release in a dialog (`rsct_auditor_release`),
  or the agent's own review after the auditor and the subagent failed. The code start needs the `pm` for the
  plan it freezes, and a plan that changes after it refuses the later phases (`auditor_plan_changed`). A plan
  token covers a commit only when each file is in a change of the current task the reviewer approved or the
  developer released, and neither its qa nor its reviewer was the agent's own (`auditor_unreviewed`). Records
  RSCT did not sign are set aside and stop letting a phase through, and rejections are kept in the key folder
  too. The falls and what was set aside appear in the next phase dialog. The catalog goes from 45 to 46 tools.
- **An integration waits for the acceptance of its plan** (#166, ADR-063). With the auditor on, a commit of a
  task with a frozen plan or spec gets the line `RSCT-Plan: sha256:<plan hash>`, written by RSCT (a message that brings
  its own is refused: `plan_trailer_in_message`). A merge, a push to a branch and a rebase or squash of a
  protected branch need the auditor's acceptance of each plan whose commits they bring beyond the remote default
  branch: `rsct_auditor_run` with `role: 'acceptance'` and `source` audits the frozen plan against what the
  integration delivers. With no verdict the integration is refused (`auditor_acceptance_missing`); a rejection
  is refused too (`auditor_acceptance_rejected`) unless `override_auditor_acceptance` takes it to the developer's
  dialog, which never covers a missing verdict. A push to a working branch skips a plan that is still open, and
  says so in the dialog. When the auditor cannot run, the agent's own review counts, said as such.
- **The auditor subagent** (#166, ADR-064). Where the project has the subagent mode and the machine auditor
  cannot do a role, `rsct_auditor_run` answers `subagent` with a one-time code: the agent starts the
  `rsct-auditor` subagent with that code as its whole prompt, the subagent reads the package with
  `rsct_auditor_package` and answers with `rsct_auditor_verdict`, and the verdict is recorded at level 2 and
  locks like the auditor's. Three hooks check that only that subagent, started with that code, reads and
  answers, and that no message reaches it while it works. With the auditor on, the agent's Edit/Write cannot
  change `.claude/agents/rsct-auditor.md`, nor an agent, skill or command whose front matter names
  `rsct-auditor` (`claude_settings`). A failure never stops the work: the code expires
  after 30 minutes, the agent can declare the failure (`subagent_failed`, shown to the developer as declared),
  and every cause falls to the agent's own review, named. Once a subagent read the package of a change, a stop
  with no verdict leaves that change to the agent's own review. `rsct-mcp auditor subagent --context <tokens>`
  declares the subagent's context, used once the developer approves it in a dialog. With the audit log on,
  every auditor record is copied there. The catalog goes from 46 to 48 tools.
- **`/rsct-setup` asks about the auditor once and installs its subagent mode** (#166, ADR-064). While
  `.rsct.json` has no `auditor` key, setup asks whether to turn the auditor on and records the answer, a "no"
  included. With the auditor on, here, in a folder above or at `HEAD`, setup copies the three hook scripts,
  writes `.claude/agents/rsct-auditor.md` from the `dist/agents/rsct-auditor.md` the package now ships, and
  then registers the three hooks; with it off, it removes them, but keeps the scripts while an entry is left
  in `.claude/settings.local.json`. A definition that was edited, was not written by RSCT or is a link is kept,
  and setup says how to get the shipped one back. When a `.rsct.json` or git cannot be read, setup changes
  nothing and names the file or the step. `/rsct-uninstall` removes the hooks and the definition RSCT wrote,
  and keeps the others.
- **The evaluation set, and `require_eval` that can be met** (#166, ADR-065).
  `rsct-mcp auditor eval [--role <role>]`, in the developer's own terminal, sends the approved auditor 20 public
  cases per role built into RSCT (10 that break a rule, 10 clean, two of each kind with the rule buried in a long
  document), built the same way as a real audit and never the project's code. A role passes when, summed over
  every complete round (a round cut short counts only once it ends), the model catches at least 8 of every 10
  violations and blocks at most 1 of every 10 clean cases; the results stay in `~/.rsct/keys/auditor/eval.json`
  (50 entries at most; a run names the one it drops), and `show` prints the state of each role. A project with
  `require_eval` uses the auditor only in a role it passed, and falls with `not_measured`, `eval_failed` or
  `eval_stale` otherwise; every verdict records `eval`. A case that does not fit the context window counts against
  the model, so a role needs about 27,700 to 28,150 tokens of context, by role. The bar was tested with a fake
  provider only, not against a real model. A case usually takes one call from the daily limit and can take up to
  four; the run starts only with two per case left: with the default 50, one role a day. A timeout, a gateway that
  gave up waiting (504 or 524), a rejection by the server (400, 413, 422, or a status RSCT gives no meaning of its
  own) or a reply with no answer RSCT can read in it (not JSON, or JSON with no answer, such as a gateway's
  `200 {"error": …}`) is checked with the fixed request of `rsct-mcp auditor test`, so a network or server that
  fails every call stops the run instead of failing the model; an answer outside the schema, too large, cut short
  or refused counts against the model without it; a 429 that ran out of time after it asked to wait, when the
  waits and the tries before them took more than a tenth of the time limit, stops the run as the rate limit, and a
  503 or 529 as a server error (otherwise the time out is checked like any other); and a run stops before the next
  call when the approval goes (`off`, a `set` that saves). The approval window says that its Yes covers the audits
  and the evaluation, and what a No does in each.

### Changed

- **A lock RSCT leaves behind expires by the time written inside it** (#166, ADR-064). The locks of the auditor
  and of the saved Notion list hold the time they were taken, and a lock older than 30 seconds by that time is
  taken over, also when its file time is ahead or behind, as across the WSL boundary; a lock from an older
  version keeps the file-time rule. One process at a time takes over a dead lock, under a guard file
  (`<lock>.break`). A busy auditor record names its lock file.
- **WSL coverage of #166 is simulated.** The auditor's parts run on real Linux, Windows (Git Bash) and macOS
  runners; the conditions of WSL (a root through a link, a Windows root written with other slashes and case, a PATH without
  `node` or with one that fails, `core.autocrlf=true`, a lock whose file time disagrees with its own) are
  simulated there. Nothing was run on a real WSL machine; what stays unmeasured is listed in ADR-064.
- **Upgrading:** when a release changes the evaluation set or the auditor's instructions, its notes say so, and
  `rsct-mcp auditor eval` must run again; until then a project with `require_eval` falls with `eval_stale`.

### Fixed

- **`/rsct-universe` no longer writes a `.rsct.json` that RSCT rejects.** Linking a project where `/rsct-setup`
  never ran used to create a `.rsct.json` with only the `universe` block, which RSCT reads as not installed (no
  `rsct_version`, no `app`). The link step now stops before the report and before any change, and asks for
  `/rsct-setup` first; in a folder without `.rsct.json`, a new universe is still created and the link waits. A
  `.rsct.json` with neither `rsct_version` nor `install.setup_commit_sha_before`, left by an earlier run, now stops `/rsct-setup` and
  `/rsct-universe` with the way out: delete it, run `/rsct-setup`, then `/rsct-universe` again.
- **`/rsct-setup` states the commit message limit as it is enforced:** `commit_message_max_lines` (default 15)
  counts the non-empty lines of the whole message `rsct_request_commit` receives, subject and trailers included, not only the body.
- **The documentation matches 2.33.0:** what leaves the machine (the update check, the Notion API, the auditor's
  address, and the git and `gh` calls RSCT makes), where the keys live, the auditor and the project memory in the
  setup and in a task, the hooks of the auditor, and the gates of the code start.
- **The rules and memory templates RSCT installs describe 2.33.0:** what RSCT sends over the network and that
  the agent must never read its keys (§E), the auditor and the project memory in a task (§0), the auditor's acceptance,
  the `RSCT-Plan` line and what a plan token never covers (§C), the three artifacts of §H, and the V as mandatory in
  the `standard` and `complex` tiers. A project set up earlier receives them when `/rsct-setup` runs again, except
  a copy edited after install or one RSCT cannot prove it wrote: setup lists those, replaces such a rule section
  only when the developer names it, and such a memory file only after the developer deletes it and runs
  `/rsct-setup` again.

### Security

- **`hono` 4.13.18 → 4.13.28** (#193) — the open Dependabot alert, GHSA-fchq-xxfc-3c5m (hono's AWS Lambda adapters
  put the `Host` header into the request URL), fixed in 4.13.26, and the other advisories hono lists in its release
  notes for 4.13.23 (GHSA-656w-x92q-369m, GHSA-586x-c76g-h528, GHSA-mhwf-w6q6-q58w), 4.13.27 (GHSA-4g8q-x826-x59j,
  GHSA-wc4m-2pcm-27j4, GHSA-35wx-x9pq-979x, GHSA-w7f3-43qv-6mx9, GHSA-j3r2-rrfw-mq2r) and 4.13.28
  (GHSA-mw99-gmf7-9h45, GHSA-fp85-3h2p-83r3, GHSA-c3fr-c59r-vjqg). It comes in through the MCP SDK's HTTP server,
  which `rsct-mcp` does not use (it runs over stdio). It is a dev dependency, not bundled, so it never shipped.

## [2.32.0] - 2026-12-20

### Added

- **A project memory, off until the developer turns it on** (#165, ADR-059). With `"memory":
  { "enabled": true }` in `.rsct.json`, `rsct_session_record` saves a short record of the work for the
  next session. RSCT builds the facts from git and the audit log (commits, work done outside RSCT or
  undone, phases, refusals, exceptions, files not committed), and the agent adds only what the developer
  said, what failed and what is left, marked as told by the agent. No record is saved without a Yes in
  the OS dialog, which shows the agent's lists in full and one line per fact, and names the file that
  lists everything behind them. Each record covers everything since the last one, and stays on this
  machine, out of git.
- With the memory on, `rsct_load_context` names the last record and the work that is in none, and the
  audit-log lines the tools write say which worktree and project folder they came from (#165).
- With the memory on, the agent's Edit/Write cannot switch it off in `.rsct.json` (#165).
- **With the memory on, the agent asks before it writes something durable** (#165, ADR-060). A write to
  `documentation/knowledge/`, to `documentation/decisions.md` or `docs/decisions.md`, or to Claude Code's
  own memory folder, and a terminal command that names that folder and does more than read, stop at a Claude
  Code question, saved allow rules included. They are refused when the text looks like it holds a
  credential, in the `dontAsk` mode, and, in `auto`, for a terminal command and for a document outside the
  folders the session works in.
- With the memory on, the commit dialog lists the memory files the commit carries, and a plan token never
  covers them (`memory_changed`) (#165).
- **`rsct_memory_search` finds what the project already learned** (#165, ADR-061). With the memory on, the
  agent searches `documentation/knowledge/` and the session records by words, by the files of the task and by
  the current change. Each result says what found it and whether the page is committed, and what did not fit
  is listed with its size. It is read-only, builds no index on disk and sends nothing out. The business
  rules, the anti-decisions and the decisions are not searched: the answer names them, to be read whole.
- `/rsct-setup` asks once whether the project wants the memory, and records the answer in `.rsct.json`. An
  update that gets no clear answer changes nothing and asks again next time (#165).

### Changed

- `/rsct-uninstall` keeps the session records and says where they are (#165).

## [2.31.0] - 2026-12-19

### Added

- **The org chooses where its governance lives: in the universe (git) or in Notion** (#164, ADR-058).
  `/rsct-universe`, run inside the universe, asks and records the answer in `.universe.json`; the
  default is the universe, and nothing changes for an org that keeps it. With Notion, where directors
  and managers can edit, the universe keeps contracts, the app registry and diagrams, and
  `docs/governance/` and `hosts/` are not created. In a project, `/rsct-universe` writes section 0 of
  `CLAUDE.md` for the source in effect and records the root page in `.rsct.json`. The change takes
  effect when it is merged into the universe's default branch and synced. The steps are in
  `docs/multi-repo.md`, "Governance in Notion".
- `rsct_get_universe` reads the governance pages from Notion, read-only, with a key each developer
  saves once with `rsct-mcp notion-key` in their own terminal. It lists what it did not read, and
  without a key it names the root page and the claude.ai Notion connector. Text it returns goes to the
  session's model: keep no credentials in those pages (#164).
- `rsct-mcp governance read|set|anchor`, which `/rsct-universe` uses to read and record the source
  without touching the rest of the file (#164).
- `rsct_load_context` says to run `/rsct-universe` when section 0 still points at `docs/governance/` or
  `.rsct.json` does not name the root page (#164).
- **The agent cannot change the org's governance in Notion** (#164, ADR-057). A new PreToolUse hook,
  `governance-guard.js`, runs on every tool whose name holds "notion" in any letter case. When a
  universe of the project keeps its governance in Notion, `.rsct.json` names a governance root, or this
  machine keeps a Notion key for one, it refuses a write of the claude.ai Notion connector that names a
  governance page: the root, a page in the list `rsct-mcp notion-key` saved, or, for the project's own
  roots, a page that root's saved key can see. It also refuses a write whose target it cannot tell (a
  comment, a view, a folder, a meeting note filed by a calendar event), and a delete, move or
  `allow_deleting_content` rewrite of the page or database that holds the root. Every tool of another
  Notion server counts as a write, its reads included, and is judged the same way. The
  connector's reads and its personal tools (favourites, sidebar, calendar, uploads) pass without reading
  anything, and so does a page or database created without a parent that names no governance page. With
  no Notion governance anywhere, every call passes.
- `.rsct.json` can name governance roots in `universe.notion_roots`. The guard protects every root that
  the working tree or HEAD names, and the edit guard refuses an agent edit that takes one out or that
  changes a list RSCT cannot read (#164).
- `rsct-mcp notion-key` keeps the page or database that holds the governance root, and says when the root is not at
  the top of the workspace (#164).
- **The agent cannot read the folder where RSCT keeps keys** (#164, ADR-056). `/rsct-setup` adds
  `Read(~/.rsct/keys/**)` to `permissions.deny` in `.claude/settings.json`, so Claude Code refuses
  the agent's `Read`, `Grep` and `Glob` there. The edit guard refuses a write that removes that rule,
  and `/rsct-uninstall` removes it. In every RSCT project, the terminal guard refuses a command that
  names `~/.rsct/keys`, reaches it through a glob, a home variable or a relative path, or changes
  folder into `~/.rsct`. It also refuses a recursive read, copy or archive whose source is `~/.rsct`
  or a folder above it (`grep -r`, `rg`, `find … -exec`, `tar`, `cp -r`, `Get-ChildItem -Recurse`
  piped on or kept in a variable, `Get-Item ~\.rsct | Copy-Item -Recurse`, `robocopy`, `dir /s`, and
  the others the server README lists), also when the folder comes in a PowerShell comma list, a
  leading brace (`{~/.ssh,~/.rsct}`), `$_` in a script block or a wildcard filter of a recursive walk
  (`gci -r ~\*.json`). Listing names on the screen still passes.
- The secrets scan and the masking of environment values recognise a Notion key (`ntn_…`, and the
  older `secret_…`) (#164).
- `uninstall-framework.sh` says, before it removes anything, that `~/.rsct/keys` goes with the rest
  when it exists (#164).

### Changed

- **Upgrading:** before an org moves its governance to Notion, every developer updates RSCT on every
  machine. An older server ignores the choice and suggests creating `docs/governance/`, and an older
  `/rsct-universe` can drop the recorded root page from `.rsct.json` (#164).
- **Upgrading:** `/rsct-setup` installs the governance guard (Phase 4.V.e2) in every project, and until
  it runs `rsct_status` reports the guard missing as enforcement not running (#164). The guard needs
  Claude Code 2.1.274 or later: an older one does not say which server a tool comes from, so the guard
  counts every Notion tool as a write, and where there is Notion governance to protect, a search or a read
  of a governance page is refused too, with a message that says to update. A teammate who opens the project
  without RSCT installed still runs the committed guard; without a saved key, their Notion writes that
  name a page are refused when the project shows the guard a governance root: a clone of the universe
  that says Notion, or `universe.notion_roots` in `.rsct.json`. With neither, their writes pass.
  `/rsct-uninstall` removes it.
- **Upgrading:** run `/rsct-setup` in each project to get the rule and the new guard (#164). A
  search, copy, archive or comparison of the home folder (`grep -r x ~`, `grep -r x` run there,
  `tar czf x.tgz ~`, `git diff ~ /tmp/x`, or `grep -r x .*` from a project right under it) is now refused:
  name the folder you mean. So is a copy, move, archive or recursive read of the `{}` of `find -exec`,
  `xargs -I{}` or `parallel` run from the home folder (`find ~/Downloads -name '*.pdf' -exec mv {} ~/Docs/ \;`):
  run it from the folder it works in. When `permissions` in `.claude/settings.json` is not an object or
  `permissions.deny` is not a list, setup still registers the terminal guard, leaves them as they
  are, and ends with an error that names the file; fix it and run `/rsct-setup` again. A
  `settings.json` that is not a JSON object (`[]`, `null`) is left untouched with an error, as
  malformed JSON is.
- In PowerShell, `Set-Location -Path:<folder>` (a value joined by a colon, also `-LiteralPath:` and
  `Push-Location -Path:`) now changes the folder the terminal guard follows, as PowerShell does: a
  `npm run` after it is judged against that folder's `package.json`, not the home folder's (#164).
- The terminal guard reads a wrapper option that may or may not take the next word both ways, so the
  program after it is judged in each reading: `xargs -J`, `-R`, `-S`, `--max-lines` and `--eof`,
  options written together whose last letter takes a value (`xargs -tI {}`, `sudo -Eu root`),
  `stdbuf --output L`, `sudo -R` and long options shortened to a prefix (`timeout --sig KILL`). So
  `ls | xargs -tI {} bash -c 'echo {}'` is now refused, as `ls | xargs -I {} sh -c 'echo {}'` already
  was, and so is `echo 'git push' | sudo FOO=1 sh`, a program behind a variable `sudo` or `time` sets. The folder
  the guard follows still moves only as before, and a `cd` behind a wrapper (`nice cd /tmp`, also
  `FOO=1 time cd /tmp`), which does not change the shell's folder, keeps the folder before it for the keys
  check. A `package.json` that the package manager, or a program run by `find -exec` or `watch`, writes in
  another reading counts as written. A command in which more than 64 words are programs or wrappers only
  in another reading, an argument line with more than 64 such programs, or one the database rule would
  unwrap into more than 256 programs, or into more than 64 from one word and the 64 words after it, is
  refused. A long command read in dozens of ways can take the guard seconds, and past its 5 s budget it
  is refused, as any command it cannot judge in time (#164).

### Fixed

- `/rsct-universe` no longer writes an empty `local` or `remote` in `.rsct.json`, which made RSCT answer
  as if the project did not use it, and stops when it finds one (#164).
- A project linked to a universe that is not on the machine is no longer offered a new one:
  `/rsct-universe` asks for a path, a clone or remote-only access, and `rsct_detect_onboarding` answers
  `universe-configured-missing` (#164).

## [2.30.0] - 2026-12-14

### Added

- **RSCT fetches the universe by itself** (#155, ADR-055). The contract gate read only what was already
  on the machine, so a contract a teammate had sent was missed until somebody ran `git fetch`. The new
  `rsct_universe_sync` fetches it at session start, and in a multi-repo project every
  `rsct_request_commit`, `rsct_request_push` and `rsct_request_merge` fetches it again. One OS dialog
  shows the universe's address and the programs git runs to reach it; after that there is none until
  one of them changes. None of the universe's hooks run, nothing asks for input in a terminal (a
  password comes from a credential helper, a passphrase from the ssh agent), and the limit is 20 s.
- The same tool moves a clean local copy forward (fast-forward only) when the new version drops or
  changes no contract and moves no submodule, and shows with their diff the changes to the universe that were never sent (#155).

### Changed

- **A push and a merge are refused when the universe could not be synced** (`universe_not_synced`), in
  projects whose confirmed mode is `multi-repo` and whose universe has a remote (#155, ADR-055). A
  commit goes on and its dialog says when the last good sync was. The push and merge dialogs now also
  list the contract surfaces they carry. After a project moves to another universe that has a remote,
  push and merge do not wait for the old one while its folder is there.
- **The contract gate also reads the default branch of the universe's remote** (#155), not only the
  upstream of the branch the local copy is on.
- **`rsct_request_push` refuses to send the universe** (`universe_push`): the developer reviews and
  pushes it (#155).
- **Upgrading:** in a multi-repo project, push and merge are refused until `rsct_universe_sync` is
  approved once. Run it at the start of the next session. Re-run `/rsct-setup` in each project for the
  updated rules.

## [2.29.0] - 2026-12-14

### Added

- **A roadmap and a requirements document in every project** (#163, ADR-054). `/rsct-setup` creates
  `documentation/roadmap.md` (vision, out of scope, items `RM-NNN`) and
  `documentation/requirements.md` (`RF-NN`, `RNF-NN`, each with its verification). Setup never
  overwrites an edited file, and uninstall asks before it touches one. `rsct_load_context` returns
  the vision, the out-of-scope list and the items in progress or due now; `rsct_status` names a
  document that is missing or still the template.

### Changed

- **A plan names its roadmap item** (#163, ADR-054). `rsct_phase_spec_complete` reads
  `plan_<slug>.md` from disk (new optional `plan_slug`) and refuses, with no dialog, a plan without one
  line saying which item it advances or completes, or that it is outside the roadmap and why. So the
  plan is written before the spec phase closes, also for a small task. The trivial tier does not
  change. "Outside the roadmap" always passes, is shown in the dialog and stays in the audit log.
- **The integration checks the roadmap** (#163, ADR-054). A merge, a rebase, a squash and a push to a
  protected branch are refused when the item the plan completes is not `done` in the commit, when the
  one it advances is not `in progress`, or when an item is dropped with no reason; an item that goes
  back or disappears is listed in the dialog. A push to another branch only shows whether the two
  agree. A merge done on GitHub is not seen.
- **Upgrading:** this reaches a project as soon as the server is updated. A plan already approved gets
  the `## Roadmap item` section by hand; with no roadmap yet, "outside the roadmap: <reason>" passes.
  Re-run `/rsct-setup` in each project for the two documents and the updated rules.
- `/rsct-setup` no longer creates a document beside one whose name differs only in letter case
  (`ROADMAP.md`): it says how to rename it (#163).

### Fixed

- **The tool reference matches the code** (#83). `mcp-server/README.md` named an output field that
  does not exist (`route`, which is `recommended_route`), left `reject_kind` values out, said every
  tool returns `rsct_installed`, that a wrong `doc` slug comes back with `exists: false`, and that a
  failed commit never uses up the approval. It now also says that it covers part of the catalog. A
  test compares the input list of each entry with the published `inputSchema`, by name; output
  fields, optional marks and the prose after the list are not checked by a test. The validation
  guides name the real audit events and a test project that exists. The root README no longer calls
  `rsct_audit` read-only.
- **The `java-spring` example** (#83): its tests document moved from the example's README to
  `documentation/tests/`, and `examples/README.md` says which documents are filled in and which are
  stubs.

## [2.28.0] - 2026-12-13

### Changed

- **A guard that reaches its timeout now refuses the call** (#160, ADR-053). `/rsct-setup` writes
  `"onFailure": "block"` on the two PreToolUse entries, and Claude Code 2.1.295 and later then block
  the edit or the command when the guard itself fails. Until now a guard that reached its timeout, or
  whose shell was killed, let the call through: its `|| exit 2` only covers a guard that exits. Older
  versions ignore the key and keep refusing through `|| exit 2`, which stays. Re-run `/rsct-setup` in
  each project to get it: it adds the key to the existing entries and keeps their other fields.
  Until then `rsct_status`, `rsct_audit` and `rsct_load_context` suggest it, and name the file; no
  dialog changes. A copy of a guard entry in `.claude/settings.local.json` is yours to fix, because
  Claude Code uses it over the shared one. A value Claude Code rejects on a guard entry is reported as
  enforcement not running, since it makes the whole settings file be dropped. On Windows without
  Git Bash, where hooks run in PowerShell and the guards cannot start, every edit and terminal
  command is now refused (from the Claude Code documentation, not measured): install Git for
  Windows. Measured on Linux with Claude Code 2.1.346, on `Bash` and `Write` calls.

## [2.27.2] - 2026-12-11

### Changed

- **The terminal guard refuses a Laravel test run inside WSL or `ssh`** (#168, ADR-052). A folder
  named inside `wsl`, a distro launcher, WSL's bash or `ssh` was looked up on the guard's own disk;
  nothing was found there, so the run was allowed unchecked, against a real database too
  (`wsl -d Ubuntu -e bash -lc "cd /home/u/app && ./vendor/bin/phpunit"`). Every Laravel test run
  there is now refused, and the reason names the way out: run the suite in the distro's terminal,
  or open Claude Code inside WSL (`--wsl` install), where the guard reads the project it runs in.
  `wslg` is read like `wsl`, and the words after `wsl` or a launcher are also read with their quotes
  kept (`wsl bash -c 'php artisan test'`). A composer script named inside `ssh`, or inside WSL away
  from the folder `wsl` started in, is refused too (`ssh dev composer test`): the composer.json on
  the guard's disk is not the one that runs. Locally, a test run after a `cd` into a folder that
  does not exist, or into a file, is refused: the `cd` fails and the suite would run in the folder
  before it. A project gets the new guard when `/rsct-setup` refreshes `.rsct/scripts/`.

### Security

- **`cross-spawn` 7.0.6 → 7.1.2** (#170) — the three open Dependabot alerts, all Windows-only:
  GHSA-ghv9-86vm-4v8m (critical, command injection when spawning batch files), GHSA-w3gc-668g-rf8f
  (high, the same when the command is not a plain program name) and GHSA-m6qr-m48x-3xhh (high,
  argument injection via backslashes before a double quote). It comes in through the MCP SDK, a dev
  dependency; not bundled, so it never shipped.

`npm audit` reports **0 vulnerabilities**.

## [2.27.1] - 2026-12-09

### Changed

- **The terminal guard also reads `cmd` text with cmd's own rules** (ADR-050). Text that cmd
  certainly reads — after `cmd /c`, `/k` or `/r`, here-document and here-string lines fed to `cmd`,
  package scripts and `npx -c` / `npm exec -c` code — is read strictly: backslashes, `&`, `|`,
  parentheses, `call`, `start`, `if` and `cd /d` are read the way cmd reads them, and a construct
  the guard does not model is refused (`^`, two or more `%` or `!`, `\"`, an unpaired quote, `""`
  inside a word, a builtin glued to a symbol, `for`, a builtin line over 64 words). Every `cmd` word
  gets this reading — also after `$r =`, `winpty`, `start` or `find -exec` — except, where the guard
  does not see it run, one that a program which only prints or searches text receives (`echo`,
  `printf`, `grep`, `rg`, `Write-Output` and the others the guard lists), also after a PowerShell
  assignment or `command` or `builtin` without options, and a `cmd` written as a relative path
  (`./cmd`) that does not go through `System32`, `SysWOW64` or `Sysnative` and that no launcher
  or wrapper (`winpty`, `start`, `env -S`, `timeout`, …) runs. Package scripts get it on every OS.
  Text
  whose shell is not known — the remote text of `ssh`, the words of `cmd` without a switch, and a
  switch after a program the guard cannot read (`$X /c …`) — is read imitating cmd every way it may
  read it; there a `for /f` that runs a command, a builtin line over 64 words, more than four
  `for` loops, a `for` whose items, filled in, add more than the 64 KiB a command may hold, text
  with too many variants or caret passes, and a command whose program holds a cmd variable where cmd starts a
  command, also inside a block that `(` opens where cmd starts a command (after an `if` condition,
  `do` or `else`, nested blocks included, also with `@` before the `(`), are refused. Text piped
  into `cmd /k` is refused, as it
  is for `cmd` without a switch, also behind `winpty` (with wrappers and their values around it),
  `start` (after a title and its switches, and through the program it runs), `env -S CMD`,
  PowerShell's `&` or ComSpec. The imitation checks the guard's 5-second budget between its
  readings and refuses once it runs out. On
  Linux and macOS a cmd folder on a drive or rooted at a backslash counts as unknown, and one
  rooted at `/` is read both as that folder and as an unknown one (a `cd` target starting with
  `/d`, and any target starting with `//`, stays unknown on every OS). Package
  scripts and `ssh` text are also read as PowerShell, and a `Start-Process` argument string is also
  split by Windows rules. A command is refused if any reading refuses it; nothing refused before
  passes now. New refusals include `cmd /c echo %PATH%` and package scripts such as
  `echo %npm_package_version%` or `mocha --grep "^unit"`, and on Linux and macOS, after `cd /…` or
  `pushd /…` in cmd text, a Laravel test run, a script the starting folder refuses, or a script
  run after a write to a package file. A command whose cmd readings, strict or imitating, read
  and build more than 16 MiB is refused. A project gets the new guard when
  `/rsct-setup` refreshes `.rsct/scripts/`.
- **The terminal guard reads more of what a command really runs** (ADR-051). It also reads a
  PowerShell command behind an assignment (`$out = php artisan test`) or after `return`, `throw`
  or `exit`; a substitution at its own command, in the folder current there
  (`cd ../app && out=$(npm run x)`); the input of a command handed to the texts it re-reads
  (`ssh prod psql app < cleanup.sql`), also into a subshell (`(cd infra && psql app) < x.sql`);
  the here-document or here-string body given to `ssh`, `su`, `script`, `wsl`, a distro launcher,
  `sudo -i` or `doas -s` with no command (`ssh prod <<'EOF' … EOF`), which the shell it opens runs
  as its script, a pipe into them, a distro launcher's `-c` text and BSD `script … file command`;
  PowerShell statements after `&&` (`npm ci && $out = npm run x`);
  the programs launchers, watchers and script runners start (`watch`, `setsid`, `flock`,
  `nvm exec`, `op run --`, `direnv exec`, `parallel`, `npm-run-all`, `run-s`, `run-p`,
  `find -exec|-execdir`) and every argument word read as a possible package script or database
  command (also the texts of `nodemon --exec`, `concurrently`, `screen`, `tmux` and `pm2`); every
  package under the start folder when a script runs after a `cd` the guard cannot follow
  (`for d in packages/*; do (cd "$d" && npm run x); done`); `wsl ~`, a leading distribution GUID
  and `wsl --parent-console` read also as an option that takes a value;
  a command written as literal text for a .NET, COM or WMI launcher, refusing one it cannot tie to
  literal text; the text after PowerShell's `--%`; and a git alias in the folder a `cd` reaches. It
  refuses alias and command-table definitions (`alias`, `BASH_ALIASES`, `hash -p`, `Set-Alias`, the
  alias drive, a function-drive string naming git, a package manager or a database tool) and, with
  the database rules on, a command run from a variable (`"$PSQL" -c …`), an argument written to
  expand to several words given to a database tool (`psql "$@"`, `psql @args`) and a migration
  verb from a variable (`prisma migrate "$X"`), while a plain variable stays an argument
  (`psql $DATABASE_URL`). A Laravel test run is also
  judged with the environment the command gives it: a database variable the command sets
  (`DB_URL=… ./vendor/bin/phpunit`), a write the guard cannot read (`set -a`, `source`, `eval`,
  `dotenv`, …), php configuration options, another `--bootstrap`, the file `--env` or `APP_ENV`
  loads and a configuration cache. An env file that starts with a UTF-8 byte order mark (common
  for files saved on Windows) is now read from its first key, also by ADR-038's `.env.testing`
  check. A variable the line writes more than 64 times counts as a write the guard cannot read; a
  PowerShell statement with more than 64 assignments in a row before its command is refused; the
  text a `ProcessStartInfo` variable adds each time a .NET launcher names it counts toward the
  64 KiB a command may hold.
  These readings run after the existing ones and only add
  refusals; a command refused before is still refused, in most cases with the same reason (on a
  line of several commands a new refusal of an earlier command can come first). New refusals
  beyond those forms include
  `alias ll='ls -la'`, `declare -p BASH_ALIASES`, `"$PY" script.py` with the database rules on, and
  a Laravel test run while `bootstrap/cache/config.php` exists or with `--env=testing` and no
  `.env.testing`, and a package script, `npx -c` or `npm exec -c` text that runs a package script
  and then writes a package file (`npm run b && npm pkg set version=2`). A command nested so deeply that the guard runs out of stack (thousands of
  parentheses) is now refused with that reason instead of failing the guard. A command the guard
  is still judging when Claude Code's hook time limit (600 s by default) runs out still runs;
  the 49 inputs the last reviews built to make the guard run long now end in at most 2 s on Linux,
  and a test runs eight of them through the installed hook line on Windows, Linux and macOS.

## [2.27.0] - 2026-11-16

### Added

- **Impact docs bound to code** (#158, ADR-049). A file in `documentation/impact/` may carry the
  same `**Applies to**: <glob>, <glob>` line as a decision. V reads the impact docs at HEAD and in
  the working tree and matches a doc by its file name, as before, or by its globs against the
  declared paths and the files under declared folders. A doc matched only by its globs, or present
  only at HEAD, gets its own finding at the very end, listing the first 20 matched paths and the
  count, marked when it was added, deleted, changed or cannot be read. Deleting a doc or its line in
  the working tree no longer hides it. Your impact files stay yours: the framework reads them and
  never writes them.
- **Importers and impact docs outside a phase.** `rsct_get_topology` takes `impact: true` with
  `paths` and returns `paths_impact`: the files that import each path (first 10 per file, at most
  200 in total, all of them counted), the walk coverage and the impact docs bound to the paths (first
  20 matched paths each, all of them counted); `truncated` says when a list was cut. It writes
  nothing.
- **Imports that work only because the disk ignores letter case** are counted
  (`walk_stats.case_inexact_specifiers`, also recorded on `verification.start`) and named in a hint,
  the same on Windows, macOS and Linux: an import spelled `./Widget.js` for `widget.js` reaches the
  file on Windows and macOS and nothing on Linux.

### Changed

- **Every declared path counts all its importers.** A file that imports two declared paths was
  counted under the first only, and a declared path whose importers were all listed under another
  one got no finding. V now titles each path's finding with its full count and lists its first 10;
  a path that had no finding gets one after the decision finding, so the ids V already used do not
  move.
- **The import walk is faster**: it remembers what it asked the disk during one walk. Same result;
  measured 290 ms → 128 ms on this repository, 12.7 s → 8.5 s on 10,000 files, 20 s → 4.8 s from WSL
  over `/mnt/c`. No dependency graph is stored between runs.
- The impact README template documents the optional line.

### Upgrading

1. Run the installer from an updated clone and restart the IDE: V and `rsct_get_topology` live in
   `rsct-mcp`.
2. Run `/rsct-setup` in every project to get the updated impact README template (if you did not
   edit it). The hooks did not change.

## [2.26.0] - 2026-11-15

### Added

- **Decisions bound to code** (#152, ADR-048). A premise, an ADR or an anti-decision may carry
  `**Applies to**: <glob>, <glob>`, paths relative to the project root. The line binds only when
  every item is a path; a sentence binds nothing and stays part of the entry. It only adds
  visibility: a decision without it still applies everywhere, and the premise check reads every
  decision as before.
  - **V** raises one finding, after every other finding, listing the decisions whose globs match a
    declared path or a file under a declared folder, read at HEAD and in the working tree.
  - **REVIEW** lists, in the approval dialog, the decisions whose globs cover the changed files,
    with the ones added since HEAD, and the ones whose line was removed or changed since HEAD,
    marked and listed first; the ids also come back in `decisions_covering` and are recorded on
    `review.complete`.
  - **`rsct_get_decisions`** and the V start hints name globs that match no file, refused globs and
    lines not read, so a moved folder does not unbind a decision in silence.
  - The line stays out of the 3-line excerpt, where it pushed out a `never …` line and turned a
    premise check from `conflict` into `requires_revision`; its words still count in the premise
    check, so a line a project wrote before 2.26.0 keeps every match.

### Changed

- §H, the `decisions.md` and `anti-decisions.md` templates and the ADR memory entry document the
  line; adding or fixing it on an existing entry is metadata, not a rewrite.

### Fixed

- ADR-047's context said zenity 4 read no user GTK file in the tested cases; before 2.25.1 it did
  read the user's GTK 4 style file, which 2.25.1 already covers. ADR-048 records the correction.

### Upgrading

1. Run the installer from an updated clone and restart the IDE: V, REVIEW and
   `rsct_get_decisions` live in `rsct-mcp`.
2. Run `/rsct-setup` in every project to get the updated §H and templates (files and sections you
   did not edit).

## [2.25.1] - 2026-11-15

### Security

- **The Linux approval dialog no longer reads GTK settings files from your configuration folders**
  (ADR-047). zenity runs with its own configuration path, the system configuration list only
  (`/etc/xdg`) and empty GTK module and theme variables; zenity 3 uses GTK's built-in Adwaita theme.
  The dialog may not follow a custom desktop theme or text scaling. Windows and macOS are unchanged.

### Fixed

- **Glob matching runs in linear time** (ADR-047); scope globs, contract surfaces and the import walk
  answer as before.

### Upgrading

1. Run the installer from an updated clone and restart the IDE.
2. Run `/rsct-setup` in every project: the guards are hook scripts each project keeps its own copy of.

## [2.25.0] - 2026-11-14

### Fixed

- **Shipped placeholders and the template example are no longer read as decisions** (#79,
  ADR-046). A fresh `decisions.md` held `#1 — <TODO: name>` and `ADR-001 — <TODO: name>`, and
  `anti-decisions.md` held the example `AD-003`, and the premise check matched them like real
  entries. Both parsers now skip a block only when it equals one of those three shipped blocks,
  whatever its number (CR ignored). Any real text, in the title or the body, keeps it an entry, an
  edited example is an entry again, and a malformed real id is no longer hidden by the example. The
  template example's id is now `AD-EXAMPLE`.
- **A conflict finding names the right decision** (#79, ADR-046): the matching decision that carries
  the negation, not the top-scored match. An anti-decision hit also names the decision the claim
  would be charged with without it.
- **A declared path with importers is no longer called unavailable** (#54, ADR-046). A JSON or CSS
  file, or a file outside the project root, could get its importers listed while the hint said its
  importer set was UNAVAILABLE and no declared path was analyzable. The hint now says those
  importers were found and are a lower bound, and names the paths that stay unavailable.
- **The knowledge templates no longer say `rsct_check_premise` reads them** (#79): it reads
  `decisions.md` and `anti-decisions.md` only; the README template no longer says research and spec
  start load knowledge.

### Added

- **`rsct_get_topology` takes `paths`** (#54, ADR-046) and answers which contracts the files you
  plan to change touch, read the way V and the commit gate read contracts (every `.rsct.json` app
  name; each universe's working tree, HEAD and fetched upstream). It never records the universe
  baseline. A folder, a path outside the project root, a project with no universe or no `app.name`,
  and an unreadable `contracts.json` are each said as such, never as "none touched".
- **The premise audit fields** (#79, ADR-046): `verification.finding` records `score`,
  `shared_tokens`, `match_count` and `claim_index` for premise findings, and `verification.start`
  records `claims_count`, so the score distribution can be measured from the audit log. The claim
  text is never recorded.
- **The V checklist says when a knowledge file is still the untouched template** (#79, ADR-046), in
  the prompt's detail, using the same test `/rsct-setup` uses to decide a file was not edited. Every
  prompt is still raised and answered.

### Changed

- The `forgotten` prompts are taken in name order by code, not in the order a directory listing
  returns.
- ADR-046 records that the contract fact is raised at two points on purpose: V warns for any
  project with a linked universe, the commit gate refuses only in a confirmed multi-repo project.
- AD-009 records why the premise check is not cut by stopwords, rarity or a higher threshold, with
  the measured numbers.
- CI: `actions/checkout` and `actions/setup-node` v7 (Node 24 runtime), and Node 24 in the test
  matrix.

### Upgrading

1. Run the installer from an updated clone and restart the IDE.
2. Run `/rsct-setup` in every project: it updates the knowledge templates you never edited.

## [2.24.2] - 2026-11-14

### Security

- **Merge, squash and rebase dialogs list the hook versions git really runs** (ADR-045). The 2.24.1
  notes said these dialogs list the hooks an operation brings "in the version git will run"; that held
  only for a hook the incoming side alone changed. Now:
  - a hook only the incoming side changed is listed in that exact version;
  - a hook only your branch changed is not listed as brought by a merge or squash: git runs the version
    already on disk, which the dialog lists as a hook file;
  - a hook changed on both sides, that differs between merge bases, or that git may fill with content
    moved in from another file or folder (one side adds the hook and deletes a file the other side
    changed, or the other side adds a file to a folder this side moved out of), is listed as merged
    while git runs: its content is not known before git runs it;
  - a rebase also lists each version the replayed commits carry, and lists a hook as merged during the
    rebase when the upstream changed it too (even if it changed it back), a merge sits among the
    replayed commits, or content may move into it the same way;
  - the hooks folder is read the way git finds it: in any letter case where git ignores case, and as
    written when it is a tracked link; a hooks folder the incoming side changes is listed;
  - with `merge.autoStash` or `rebase.autoStash` on, each tracked hook is also listed as committed at
    HEAD, the version git runs after it puts local changes aside;
  - unrelated histories no longer make the list unreadable.
- **The push coverage dry run no longer recurses into submodules** (ADR-045). With `submodule.recurse`
  or `push.recurseSubmodules` set, it ran the submodules' `pre-push` hooks before any dialog.
- **The agent's editor tools are refused on more of RSCT itself** (ADR-045): every `.rsct/` folder,
  the one in your home included (it holds the installed server and the hook scripts each project
  copies), the `rsct-mcp` launchers of any extension and an `rsct-mcp` package folder. Each path is
  judged as written and as its real path.
- **The folder `CLAUDE_CONFIG_DIR` names is guarded like `.claude`** (ADR-045): its settings files,
  plugins, hooks, skills, commands and agents get the same refusals. Only the edit hook reads the
  variable; the server still never reads host configuration.
- **The terminal guard reads planting variables everywhere `git init` or `git clone` runs** (ADR-045):
  nested shells, `eval` texts and the package scripts a command starts, names split by quotes or
  escapes, home folder variables set by `read`, `for`, `printf -v` or a declaring builtin, and
  PowerShell names joined from quoted strings or set through `Env:`; `git init-db`, `gh repo clone`
  (and `fork`/`create --clone`), `scalar clone` and `git-init` get the same check. In bash, a command
  that runs `git init` or `git clone` is refused when it glues part of a git or home folder variable
  name to a variable, a substitution, or a brace or glob pattern.
- **The contract gate reads the universe a linked project folder finds as written too** (ADR-045), and
  the dialog says when the folder as written and its real folder find different universes.

### Changed

- Examples and tests use the placeholder org name `acme`.

### Upgrading

1. Run the installer from an updated clone and restart the IDE.
2. Run `/rsct-setup` in every project: the guards are hook scripts each project keeps its own copy of.

## [2.24.1] - 2026-11-13

### Security

- **Commit, push, merge and rebase dialogs list the programs git runs inside them** (ADR-044).
  - Every file in the hooks folder git runs (`.sample` files excluded, `.exe` hooks on Windows included)
    and every configured key that runs a program — ssh command, credential helper, filters, merge
    drivers, signing, remote programs, transport helpers, the gc hook — with where each comes from; for
    a push to a local path, that repository's own; for a merge, rebase or squash, the hooks it brings
    into a hooks folder kept in the work tree, in the version git will run. Credentials in URLs are
    masked; a shell credential helper is shown by its length.
  - What is new or changed since your last approved call is marked. The first call after the upgrade
    marks everything.
  - The list is read again right before git runs; a change refuses (`programs_moved`), and a list that
    cannot be read refuses (`programs_unreadable`).
  - A plan token never covers a new or changed entry (`programs_changed`); commit with a per-action
    approval to see the list.
  - The coverage dry run of a protected push runs only when nothing in the list is new.
- **The contract gate reads every source of the universe** (ADR-044).
  - Commit and V read every `.rsct.json` from the project folder up to the repository top, in the
    working tree and at HEAD, at their strictest; the universe they name plus the one read at the last
    approved commit; and in each universe its working tree, its HEAD and its fetched upstream. A
    contract fires when any of them matches.
  - The dialog says when those `.rsct.json` files disagree, when a universe has no upstream or is not a
    git repository, and what changed since the last approved commit: a universe added or gone, the gate
    mode or app name, history that moved backwards or no longer resolves, a switch to another branch, contracts gone, changed or no longer readable. A plan token never covers
    such a change (`universe_changed`).
- **The agent's editor tools are refused on more of what git or Claude Code runs** (ADR-044). The edit guard
  refuses the following, and a malformed `.rsct.json` no longer turns it off:
  - files in a git folder, also one moved by `git init --separate-git-dir`, git configuration files,
    the project's `.rsct/` folder and a configured audit log, and a write that leaves a `.rsct.json` the server rejects or changes its `audit` key;
  - `.mcp.json`, `.claude.json`, managed settings and plugin files, whole;
  - any hook entry, and any key that runs a command or loads servers or plugins, in
    `.claude/settings.json` and `.claude/settings.local.json`;
  - hooks and `` !`command` `` lines in skills, commands and agents, and an agent's MCP servers; a
    front matter change that holds an escape, or a front matter with no closing line, is read as one
    that names them.
  Names are compared without regard to case on every system.
- **The terminal guard refuses** `git config` writes in sections whose keys run programs, `git init` and
  `git clone` that plant hooks or configuration, and remotes that name a transport helper.

### Changed

- `/rsct-setup` writes the contract handoff's scratch files outside the project, and the malformed-JSON
  messages of `/rsct-setup` and `/rsct-uninstall` say you repair the file in your own editor.
- Adding an MCP server, a plugin, a hook or a command key is your own edit: the agent's editor tools are
  refused there.

### Tests

- The suite reads its own git configuration (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`,
  `XDG_CONFIG_HOME`), and slow setup blocks have room under load (#78).

### Upgrading

1. Run the installer from an updated clone and restart the IDE.
2. Run `/rsct-setup` in every project: the guards are hook scripts each project keeps its own copy of.
3. The first plan-token commit after the upgrade is refused once (`programs_changed` when git runs any hook or configured program, `universe_changed` in a multi-repo project); one commit with a per-action approval records both.

## [2.24.0] - 2026-11-09

### Security

- **Push, merge and rebase dialogs show every exception they are asked to approve**, as the commit
  dialog has since 2.23.0 (ADR-042).
  - Branch protection and `--allow-unrelated-histories` used to be checked after you answered, with
    the override filled in by the agent, and push, merge and rebase did not scan for secrets. These
    checks now run before the dialog, and a request that lacks the override a check needs is refused
    before any dialog opens.
  - The dialog lists the protected branch, unrelated histories, each secret finding
    (`"file":line — rule (commit …)`, never the value) and the `pre_merge_ack` answers. The agent's
    reasons and the ack note come after the framework footer.
- **Push scans every commit it sends.** Until now a push carried commits made outside
  `rsct_request_commit` unscanned.
  - Each commit is read on its own with `git diff-tree`, which repository log and format settings
    cannot change. For a merge commit, only what the merge itself adds counts. A secret added and
    then removed is still found.
  - Commits on the remote's tracking refs are skipped when every push URL names the fetch URL's
    repository; otherwise the whole history is read. What the push sends must be a commit.
  - A finding needs `override_secrets_check`. A scan that cannot finish refuses
    (`secrets_unreadable`).
- **Push shows where it goes, and git gets only what it shows.**
  - Every push URL (`git remote get-url --push --all`) is listed with credentials masked; a
    `pushurl` used to send a push elsewhere while the dialog said `origin`.
  - A destination other than the pushed branch is shown as its full ref, and `FORCE` and `DELETE`
    in words.
  - The push URLs are read again after the dialog; a change refuses (`push_url_changed`).
  - Push options are listed and sent explicitly. Tags `push.followTags` would add are no longer sent,
    and submodules are checked, never pushed, when the configuration would push or check them.
- **Merge and rebase scan what they bring before the dialog, and what they wrote after it.**
  - The source branch or `ref` is pinned to its commit, and git runs on that commit; one that moves
    after the dialog refuses (`source_moved`), and so does a HEAD that moved to another branch or
    commit (`target_moved`).
  - A finding in what the operation wrote that the dialog did not show arms `review_drift`.
  - A squash only stages; it is scanned when `rsct_request_commit` commits it.
- **An armed `review_drift` lock now refuses push, merge and rebase**, as it refused commits. The
  REVIEW that releases a lock armed by secret findings lists them and forces the dialog.
- **`git replace` can no longer change what a gate reads.** A replaced blob hid a staged secret from
  the commit scan, and a content merge through a replaced blob wrote the replacement's content.
  Every git command the RSCT server and its hooks run now sets `GIT_NO_REPLACE_OBJECTS=1` and turns
  the file-system monitor off.
- **Two diff settings can no longer hide a staged secret from the commit scan.** With
  `diff.interHunkContext` and `diff.suppressBlankEmpty` set, git joined nearby hunks and printed a
  blank unchanged line as an empty line; the scan stopped there and skipped the lines after it, in
  `rsct_request_commit` and `rsct_check_secrets`. The gate reads now turn both settings off, and the
  scanner reads an empty line inside a hunk as an unchanged one.
- **A commit that lands while `git commit` reports a failure** is checked as one that succeeded: it
  is scanned for secrets, and unreviewed code or findings no dialog showed arm `review_drift`.
- **The REVIEW sweep of a commit reads the staged tree recorded for the approval**, not the live
  index.
- **A branch is named only when HEAD points at `refs/heads/`.** A detached HEAD, or HEAD pointing at
  a remote-tracking ref, now has no branch, so the refusals for a missing branch apply to
  `rsct_plan_authorize`, merge, rebase and push.
- **The `rsct_phase_code_start` bypass dialog shows the real state** of each bypass (V started or
  not, the recorded tier, a missing plan file, or "not needed") and the agent's reason after the
  footer. The approval is recorded as used once the code phase starts.
- **A dialog says when an approval looks auto-generated, and why**, in one line at the top.
  `rsct_request_rebase` approvals start with `rebase:` or `squash:`, and `rsct_phase_code_start`
  approvals with `code_start:`.
- **The V and REVIEW complete dialogs list each finding** with the action the agent proposes. Over
  ten, the rest go to a report under `.rsct/reports/`. The finding ids, titles and notes come after
  the footer.
- `zod` 4.6.7, for GHSA-mrhx-c7xc-m3w5: validating a large array could exhaust memory. The zod code
  the MCP SDK uses is bundled into `rsct-mcp` (not into the hook scripts); every earlier 2.x release
  carries the unpatched version.
  - RSCT's own schemas now import `zod/v3`, the v3 API zod 4.6.7 still ships, so what they accept
    and the errors they return do not change: the old and new servers gave the same tool list and
    the same answers to valid and invalid calls (ADR-043).
  - One call shape changes who refuses it: arguments with a `constructor` key were refused by the
    SDK and are now refused by RSCT's strict schemas.
- `body-parser` 2.4.0 (GHSA-27r3-jxmh-p828) and `ip-address` 10.7.6 (GHSA-rxp7-6hxx-x8q5) come in
  through the MCP SDK's HTTP server, which `rsct-mcp` does not use (it runs over stdio). Neither is
  in the bundle, so only the development toolchain changes. `npm audit` reports 0 vulnerabilities.

### Changed

- `rsct_request_push`:
  - no longer sends tags `push.followTags` would add — push a tag on its own with
    `branch: "refs/tags/<name>"`;
  - refuses, through git, a push whose configuration pushes or checks submodules when a submodule
    commit is not on a remote-tracking branch of its submodule;
  - reads the whole history when a push URL names another repository than the fetch URL (a fork),
    or when another remote is named `<remote>/…` (in any letter case);
  - needs git 2.7 or newer.
- A dialog that cannot show its text asks the agent to shorten what it wrote; the framework lines
  stay.
- `mcp-server/README.md`: the merge entry no longer lists a `target_branch` input, which the tool
  never accepted (part of #83).

### Migration for existing projects

- Run the installer again: the gates live in `rsct-mcp`.
- `/rsct-setup` refreshes the three hook copies in each project: their git reads now go through the
  same launcher (replace refs and the file-system monitor off). Nothing breaks without it.

## [2.23.2] - 2026-11-08

### Security

- `@hono/node-server` 2.1.6 (Dependabot #150), for GHSA-rmxm-3fg6-px4f: `serveStatic` decoded a
  request path twice. `@hono/node-server` comes in through the MCP SDK's HTTP server, which
  `rsct-mcp` does not use (it runs over stdio). The `@hono/node-server` code is not in the bundled
  `rsct-mcp`, so only the development toolchain changes.

### Fixed

- A git read with a zero time budget fails at once, without starting git. One commit-refusal test
  used a zero budget and raced git under CPU load: it failed 7 times in 25 runs with every core
  busy, and once in CI. No user setting reaches a zero budget; the commit scan's budget stays
  120 s.

### Migration for existing projects

- Nothing to do. Running the installer again picks up the new version.

## [2.23.1] - 2026-10-28

### Security

- `qs` 6.17.0 (Dependabot #147), for GHSA-6pq8-jhm2-2vcw: `qs.stringify` with
  `arrayFormat: 'comma'` could throw on crafted array elements. `qs` comes in through the MCP SDK's
  HTTP server, which `rsct-mcp` does not use. The `qs` code is not in the bundled `rsct-mcp`, so
  this changes the development toolchain only.

### Migration for existing projects

- Nothing to do. The bundled `rsct-mcp` is 2.23.0 apart from its version number. Running the
  installer again only updates that number.

## [2.23.0] - 2026-10-28

### Security

- **The commit secrets scan reads exactly what git will commit.** Until now these inputs reached a
  commit with zero findings, with no override, through `rsct_request_commit`:
  - a staged `.gitattributes` that marks a file `-diff` or `binary`;
  - a file with a NUL byte;
  - a `textconv` diff driver;
  - `diff.external` or `GIT_EXTERNAL_DIFF`;
  - `diff.relative` set in the repository config;
  - an added line that starts with `++` (the rest of that file went unscanned);
  - UTF-16LE text, and lines stored with CRLF against an end-anchored `secrets_extra_patterns`
    entry.

  The scan now reads the staged diff as a stream with `--text --no-ext-diff --no-textconv`, fixed
  `a/` `b/` prefixes and `diff.relative` off. A read that fails, times out or cannot tell whether the
  folder is a repository refuses the commit (`secrets_unreadable`, `staged_paths_unreadable`,
  `staged_state_unreadable`) instead of scanning nothing. The key/value pattern runs in linear time with the same matches.
  See ADR-039.
- **The commit approval dialog shows every exception it is asked to approve.**
  - Branch protection, the secrets scan and the contract gate used to run after you answered, with
    the overrides filled in by the agent. They now run before the dialog.
  - The dialog lists the protected branch, each secret finding (`"file":line — rule`, never the
    value), the contract surfaces and their consumers, then the agent's reason for each exception.
    Over 10 findings, surfaces or consumers, the dialog shows the first 10 and names a report under
    `.rsct/reports/` with the full list; if the report cannot be written, it shows them all (a
    dialog over its size limit is refused, as before).
  - A check that needs an exception the request does not carry is refused before any dialog opens.
  - The staged tree, HEAD and branch are recorded before the dialog, the scan reads that recorded
    tree, and all three are checked again right before `git commit` (`staged_changed`). The
    recorded branch must also be the one the protection check and the dialog used.
  - The branch is read so that it is known before its first commit: the first commit on a
    protected branch now needs the protected-branch exception, like any other commit there.
  - A commit that a git hook changed after your approval returns `committed_with_drift` and names
    the changed paths, how many secret findings they carry, and the command that undoes it. Code
    files the hook changed that no REVIEW covers stay locked until a REVIEW, as before. A commit
    RSCT cannot read back is `committed_with_drift` too, and so is a commit that lands with HEAD
    on another branch than the approved one.
  - When `git commit` fails but HEAD moved or the branch changed meanwhile, the result says so
    and points at the commit to check before any push; the approval counts as used and a plan
    token's action is not refunded.

  See ADR-040.
- **The agent cannot add, change or remove any `env` entry in a Claude Code settings file**, not
  only the keys that change how a hook starts. A developer who wants an env value set edits the
  file by hand. See ADR-041.

### Changed

- `rsct_check_secrets` reads with the same flags as the commit and reports a read it could not
  make in `read_error`, never as "no findings".
- `fast-uri` 3.1.9 (Dependabot #144), bundled into `rsct-mcp`.
- Inside WSL, the installer tests that need the scripts to run are skipped (the scripts refuse
  there without `--wsl`, by design), and two tests check that refusal. #145 tracks testing the
  `--wsl` path itself.

### Migration for existing projects

- Run the installer from an updated clone (`scripts/install.sh`, with `--wsl` for a Claude Code
  inside WSL) and restart the IDE: the commit scan and the commit dialog travel with `rsct-mcp`.
- Then run `/rsct-setup` in each project: its bundled copy of the edit guard (`.rsct/scripts/`) is
  refreshed with the env rule. A project not re-set-up keeps the old guard.
- The first commit of a new repository on `main` (or any protected branch) now asks for the
  protected-branch exception: approve it in the dialog, or start on a feature branch.

## [2.22.0] - 2026-10-25

### Security

- **The terminal guard now reads three more ways an AI agent could reach a gated git verb (commit,
  push, merge, rebase) without the approval dialog**, all present since the guard shipped in 2.15.0:
  - code piped into a shell or interpreter (`echo '…' | sh`, `printf … | python3`, `… | iex`);
  - a git call written inside another program's argument text (a database client's shell escape,
    `awk 'BEGIN{system("git …")}'`, `vim -c '!git …'`, a `git -c <key>=<value>` that stores a
    program);
  - the package scripts a manager runs — `npm run <x>`, `yarn <x>`, `pnpm <x>`, `bun run <x>`,
    `composer <x>`, lifecycle hooks (install/test/publish/version), `npx`/`pnpm exec`/`bunx`,
    read from the package.json/composer.json the call would use.
  See ADR-036.
- **`npm|pnpm|yarn version <new>` is refused** (it commits and tags with git) unless
  `--no-git-tag-version` is given.
- **The guard is bounded**: a command over 64 KiB or over 2048 words is refused with a pointer to
  the Write tool; a crafted input can no longer make the match run long (the code-search patterns
  were rewritten to run in linear time).
- **`rsct_request_push` sends an explicit full refspec** built from the push it showed you, so a
  `remote.<name>.push` mapping in the repository config can no longer send the push to a different
  branch. For a protected branch with no local remote-tracking ref (a first push, or a never-fetched
  one) it runs a no-prompt `git push --dry-run` to read exactly what the push carries and checks it
  against `files_swept` before the dialog; a first publication over 2000 files is one you push by
  hand. A local branch literally named `origin/main` no longer makes the coverage check pass
  silently. See ADR-036 (and ADR-031).
- **An edit of a Claude Code settings file or of `.rsct.json` whose old text is not in the file
  exactly as written is refused**: the edit guard cannot tell what such an edit would write.

### Added

- **The terminal guard refuses commands that change a database (#84):** a database client
  statement that writes or that the guard cannot read (from a file, stdin, a pipe or a variable), a
  migration, seed, reset, wipe or restore of the common tools (Prisma, Sequelize, Knex, TypeORM,
  Drizzle, Alembic, Flyway, dbmate, goose, Atlas, sqlx, Diesel, Phinx, Supabase, Wrangler D1, Turso,
  PlanetScale, MikroORM, Laravel `artisan`, Django, Rails, Flask), a console fed code from a pipe,
  and `docker compose down -v` or a volume removal. It reads them through wrappers (`docker compose
  exec`, `docker exec`, Sail, `kubectl exec`, `bundle exec`, `cross-env`, `dotenv`, `herd`) and in
  package scripts. Read-only statements and commands pass (`psql -c "select …"`, `migrate:status`,
  `sqlmigrate`, `--sql`, a bare interactive client). There is no RSCT tool for these: you run them in
  your own terminal. See ADR-038.
- **A Laravel test run needs a disposable test database (#84):** in a Laravel project, `php artisan
  test`, `phpunit`, `pest` and `paratest` are refused unless the phpunit configuration PHPUnit loads
  forces (`force="true"`) an in-memory sqlite database or a database named as a test one
  (`app_test`, `testing`). The refusal names the two lines to add. `php artisan dusk` is refused
  (it swaps in its own environment file).
- **Two switches in `.rsct.json`, yours to set:** `database_guard: false` turns the database rules
  off, `database_test_guard: false` turns only the Laravel test check off. The agent cannot set
  either (the edit guard and the terminal guard refuse it); `rsct_status` tells you when one is off.
- **First publication of an existing project (#130):** in the REVIEW, `exempt_files` accepts a third
  reason, `legacy_baseline`, for comments that predate the no-comments rule — accepted only for the
  first commit of a branch (the branch has no commit yet), through your dialog, bound to the exact
  file versions, and honoured at commit only while the branch is still unborn. The dialog names the
  branch, how many commits the repository already has on its other refs, and says RSCT did not check
  that the comments predate the rule. See ADR-037.

### Migration for existing projects

- Run the installer from an updated clone and restart the IDE (the push tool and the REVIEW change
  travel with it), then run `/rsct-setup` in each project: its bundled copies of the terminal guard
  and the edit guard (`.rsct/scripts/`) are refreshed with the new rules, and §C and a memory entry
  say what the database rules refuse. A project not re-set-up keeps the old guards.
- In a Laravel project, check `phpunit.xml` before the first test run: if it sets `DB_CONNECTION` and
  `DB_DATABASE` without `force="true"`, the guard refuses the run until you add it (or switch the
  check off with `database_test_guard: false`).

## [2.21.0] - 2026-10-22

### Added

- **Five conduct rules in `CLAUDE.md`, on by default (#129):** §I critical review — the agent
  points out a problem before agreeing, once; §J short, plain answers in the chat; §K questions in
  the chat text, numbered, with the recommended option marked; §L verify before claiming, with
  checks that change nothing outside a test environment; §M an RSCT reference at the end of
  commits, ADRs and issues (it counts toward the commit-message cap, which is never raised for
  it). `/rsct-setup` asks once which to switch off and records them in `.rsct.json` as
  `conduct_rules_off`. Later, ask in the chat to switch any of them off or back on: the agent
  first shows what would change and waits for your OK, and never switches during an open phase.
  The switch takes only §I–§M. Switching one off removes its section whole, an edit you made to
  it included (the agent names that first; commit the edit to keep it). A section marked as your
  own text, or with no clear mark, is never switched: the agent stops; edit or delete it
  yourself, then ask again so the list records it. See ADR-035.
- **§G asks which database a test suite, migration, seed or reset reaches** before the agent runs
  or suggests it; if it may not be a disposable test database, the agent stops and tells you first.
  §C lists running them against such a database among the actions that need your OK. This is text:
  a mechanical check on database access is #84.

### Fixed

- `/rsct-setup` can update a rule section in a `CLAUDE.md` with mixed line endings. Before, that
  update could fail on every run (safely, with an error).
- The rule-section update of `/rsct-setup` and the section removal of `/rsct-uninstall` stop with
  `CLAUDE.md` untouched when it is not valid UTF-8 text, instead of writing it back with those
  bytes replaced; the new conduct-rules switch does the same. Other setup and uninstall steps that
  rewrite `CLAUDE.md` do not check this yet.

### Migration for existing projects

- Run the installer from an updated clone, restart the IDE, then run `/rsct-setup` in each
  project. It asks once about the conduct rules, adds the ones you keep on, and updates §0, §C, §G,
  two memory entries and `documentation/knowledge/anti-decisions.md` where you did not edit them. A
  section you edited is kept as it is and reported; to take the new text, answer with its id
  (`SECTIONS_TO_ADOPT`, as setup's report explains).

## [2.20.1] - 2026-10-22

### Security

- **An approval dialog that ends without a Yes or No is refused for every tool.** Before, any
  failure of the dialog program on Windows, and some on Linux and macOS, counted as "no dialog
  channel", so a tool listed in `approval_modes.trust_allowed_for` was approved with nobody answering
  (since 2.17.0 this no longer applied to commit, push, merge, rebase and `rsct_plan_authorize`). Now
  only a dialog program that is not installed, a Windows session with no desktop, or a system with no
  supported dialog program counts as no channel. Every other ending is refused as `dialog_failed`, which the list never approves. See
  ADR-034.
- **The Windows dialog script calls only .NET**, with PowerShell's module autoloading turned off.
- zenity is given its exit codes explicitly.

### Fixed

- On Linux with zenity and no display, and on macOS when the dialog program fails, the refusal is no
  longer recorded as your decision: a phase closed on its own stays pending, and the REVIEW's
  unverified-files question stays undecided.
- On Node 20, a dialog program that is not installed no longer makes the approval tools fail with an
  error: it is "no channel", as on Node 22 and as documented.

### Migration for existing projects

- Run the installer from an updated clone and restart the IDE. No `/rsct-setup` is needed: no hook
  script copied into a project contains the dialog code. A session started before the restart keeps
  the old behaviour.

## [2.20.0] - 2026-10-22

### Fixed

- **`/rsct-setup` no longer replaces a `CLAUDE.md` that has your text.** Versions before this one
  sent a `CLAUDE.md` with content but no RSCT rules to CREATE mode, which wrote the template over
  it. Now CREATE is only for a missing or empty file (spaces, blank lines or a byte-order mark
  count as empty), the CREATE writer checks again and stops on a file with content, and a
  `CLAUDE.md` with your text is updated in place: the RSCT sections go between markers and the
  conventions pointer goes after your first heading. A new read-only block in Phase 1.5 decides
  which rules are present by their markers, and no longer counts the framework's own text as a
  rule you wrote. In a repository with no commit yet, setup records `INITIAL` instead of a broken
  two-line value.
- **`/rsct-uninstall` keeps your text and removes the framework lines it used to leave (#82).**
  - The header lines (`<!-- RSCT_VERSION -->`, `<!-- RSCT_APP -->`, `<!-- Generated by RSCT
    Framework -->`) and the conventions pointer are removed once no RSCT section is left; a pointer
    you edited is kept.
  - A section whose body is your own text (`migrated-from-ptbr-preserved`, `hand-merged`) loses
    only its two marker lines. Before, it was removed with your text.
  - A section marker that is nested, has no END, or has no BEGIN stops the removal before anything
    is written. Before, the range delete could run to the end of the file.
  - The old placeholder of an install from before 2.7.3 that was linked to a universe and later
    refreshed is removed too.
  - `CLAUDE.md` itself is deleted only when git shows setup created it and only framework text is
    left; when an older CREATE replaced your file, the uninstall offers to restore it from git. A
    `CLAUDE.md` that is a symbolic link is never changed: its target can be another project's file.
  - The slot and canonical-section markers count only at the start of a line, so a marker you
    quoted in your own text no longer takes the lines between with it.
  - In the main worktree of a repository with linked worktrees, the approval store is kept: the
    linked worktrees use it too. The report says the audit log is shared as well.
  - The report says that a framework section goes whole, with any edit you made inside it, and
    whether git has a copy; before the OK and at the end it lists everything it keeps on purpose.
  - Without an `install` block in `.rsct.json` it still removes nothing, and now lists what an
    earlier install left and how to remove it (`/rsct-setup`, then `/rsct-uninstall`).
  - A partial uninstall that removes the canonical section sets `canonical_source_added` to
    `false` by changing that one value, without rewriting `.rsct.json`. An empty `.claude/` folder
    is removed.
  - On Linux and macOS, removing the `.gitignore` block from a CRLF `.gitignore` no longer leaves
    a blank line behind; the file comes back with LF line endings on every system.
- **The audit log of a monorepo package or a linked worktree stays out of git.** There the log,
  the approval store and the audit-prune files live in the repository's `.rsct/`, which the
  project's `.gitignore` block does not reach. `rsct-mcp` now writes a `.rsct/.gitignore` there the
  first time it writes one of those files; it lists exactly those files and itself, never `*`, and
  never replaces one that exists. `/rsct-uninstall` names that folder and never removes it: it is
  shared by every RSCT project of the repository. When the uninstall keeps a project's audit log,
  it writes the same `.rsct/.gitignore` next to it.
- The status, audit and classify tools, rules §B and §C and the server README said the approval
  store was per worktree. It is the repository's, kept in the main worktree: an approval spent in
  one worktree is spent in all. The phase state and a batch token stay per worktree.

### Migration for existing projects

- Run the installer from an updated clone and restart the IDE, then run `/rsct-setup` in every
  project: rules §B and §C and the SessionStart and edit-scope hook scripts changed, and each
  project has its own copy of them.
- A project already uninstalled by an older version keeps the header lines and the conventions
  pointer in its `CLAUDE.md`. Run `/rsct-setup` and then `/rsct-uninstall`: the leftovers go too, and
  a `CLAUDE.md` that held only them is deleted.
- In a monorepo or a linked worktree, files that versions 2.9.0 to 2.19.x left **committed** in
  the repository's `.rsct/` stay tracked. Untrack them once, from the repository root, and commit:
  `git rm --cached --ignore-unmatch .rsct/audit.log .rsct/approvals-seen.json` and
  `git rm -r --cached --ignore-unmatch .rsct/reports`. The files stay on disk.

## [2.19.0] - 2026-10-21

### Added

- **Claude Code inside WSL can be installed with `--wsl` (#110).** From a shell inside the distro,
  `bash scripts/install.sh --wsl` installs for a Claude Code whose CLI runs there, and
  `bash scripts/uninstall-framework.sh --wsl` removes it. With `--wsl` both scripts drop every
  Windows-side folder from PATH, stop if `node`, `npm` or `claude` is still a Windows program, and
  stop before writing or removing anything when a folder they would touch (`~/.rsct`,
  `~/.claude/commands`, Claude Code's config file and folder, npm's global folder) is on the Windows
  side or cannot be checked. The installer also stops when no Claude Code CLI is installed inside
  WSL, and does not register the companion while the Windows `rsct-mcp` still comes first on PATH.
  A Windows install is not touched. Without `--wsl` the scripts still refuse to run under WSL, and
  `--wsl` outside WSL stops. Both scripts now need `scripts/rsct-lib.sh` beside them. See ADR-032
  for the limits.

### Changed

- **The uninstaller removes the user-scope registration from the file Claude Code uses (#82).** It
  reads `$CLAUDE_CONFIG_DIR/.claude.json` when that is set (otherwise `.claude.json` in your home
  folder, as Claude Code does, also on Windows), finds the entry with node even when no `claude`
  CLI is on PATH, offers it even when nothing else is left, and re-reads the file after
  `claude mcp remove` to confirm. When the registration stays — no CLI, the entry still there, or
  you kept it — the closing line says so instead of "RSCT framework removed"; when the file can no
  longer be read after the removal it says the removal is not confirmed; without node it says the
  registration was not checked.
- On Linux and macOS a `CLAUDE_CONFIG_DIR` that holds a backslash is no longer rewritten when the
  scripts look for Claude Code's config file, and without node both scripts follow
  `CLAUDE_CONFIG_DIR` too (before, the installer read `$HOME/.claude.json`).
- **`/rsct-setup` takes the hook scripts only from the link the installer creates** (or the link a
  contributor makes to a clone); a plain folder under that name in npm's global folder is not used.
  The undocumented `RSCT_FRAMEWORK_SOURCE` override is removed. When the scripts are not found, the
  messages and the session rules point at `bash scripts/install.sh`.
- `/rsct-uninstall`'s final report points at `scripts/uninstall-framework.sh` for removing RSCT
  from the machine, instead of a hand-typed `npm uninstall` and `rm -rf`.

### Migration for existing projects

- Run the installer from an updated clone and restart the IDE. Run `/rsct-setup` in a project to
  refresh its session rules (the "not installed" fallback now names the installer).
- If you installed the companion any other way than the installer or the contributor link, run
  `bash scripts/install.sh` before `/rsct-setup`; otherwise `/rsct-setup` skips the hook scripts
  and says why.

## [2.18.0] - 2026-10-21

### Security

- **Approval dialogs show the framework's lines before anything the agent wrote.** In every dialog
  — commit, push, merge, rebase, the completion of research, spec, code, test, review and V, the
  bypass and abandon dialogs, the REVIEW's unverified-files question and issue creation — the
  question, its warnings and the repository line (for issue creation, where gh runs) come first,
  and what the agent supplied (spec
  name, reason, title, labels, file paths, comment excerpts, notes) comes last, one line per value,
  with line breaks turned into spaces and invisible characters removed. Branch, ref and remote names
  stay on the question line, flattened; the push dialog also names the destination branch. The
  commit message is shown last, under "Commit message:", with runs of blank lines collapsed and
  invisible characters shown as `�`. A run of more than four combining marks on one letter is cut
  to four, so it cannot draw over the lines above it. Nothing else the dialogs showed before is cut,
  except a name on a framework line past 1,000 characters. The completion dialogs gain the
  repository line. See ADR-031.
- **An `audit.path` no file can sit at is ignored.** A configured path with a control character,
  one that names a folder or goes through a file, and on Windows one that names a stream inside a
  file, holds `< > " | ? *`, a reserved device name such as `NUL`, or ends in a dot or a space, is
  ignored like a path outside the project: the log stays at `.rsct/audit.log` and the tool hints
  say why. While the value names a stream, retention cuts no log, so what is already there is kept.
  See ADR-031.

### Changed

- **The REVIEW dialog says what process the work went through (#89):** the latest and the highest
  classification on record, and whether a V phase completed for this spec. `rsct_phase_code_start`
  is optional, so the REVIEW every code commit needs is where this is shown.
- **An unreadable `.rsct/phase-state.json` no longer comes with advice to delete it (#89):** the
  refusal and the hints of `rsct_load_context` and `rsct_status` tell the agent to stop and ask you,
  and name what deleting drops.
- **Plan lists have one order on every system (#86):** files with the same modification time are
  ordered by name, so a tie picks the same plan on Windows, Linux and macOS.
- **The integration check finds the plan through the spellings git accepts for a branch (#86):**
  `refs/heads/x`, `heads/x` and another letter case (a `Branch` row written exactly as the name is
  preferred); a push reads the plan of the pushed source (`HEAD:main` and `x:main` included), and a
  squash reads the plan of the squashed ref as well as the current branch.

### Migration for existing projects

- Run the installer from an updated clone and restart the IDE, then **run `/rsct-setup` in every
  project**: each project holds its own copies of the edit-scope guard and the session-start
  sanitizer (`.rsct/scripts/`), which carry the new `audit.path` rule, and only `/rsct-setup`
  replaces them. Until then `rsct_status` reports those copies as different from the shipped ones.

## [2.17.0] - 2026-10-18

### Security

- **The terminal guard reads brace patterns and globs like variables.** A git or gh subcommand
  written as a bash brace pattern (`git {commit,} -m x`) or a glob (`git [c]ommit -m x`) is
  refused, as is a brace pattern run as the command and a glob run as the command before a
  refused verb; a subcommand built partly from a variable (`git co$X`, `git "co$X"`) is refused
  too. In bash a `{` or `}` separates commands only as a word of its own. Patterns where git takes
  an argument (`git add src/*.ts`, `stash@{0}`) and `case` patterns still pass. See ADR-030.

### Changed

- **Every commit goes through your dialog; the only exception is a batch token for a multi-phase
  plan, 8 hours at most.** `rsct_request_commit` with a `dev_approval`, `rsct_request_push`,
  `rsct_request_merge`, `rsct_request_rebase` and `rsct_plan_authorize` always show the OS dialog:
  `approval_modes.trust_allowed_for` no longer applies to them, and with no dialog channel they are
  refused (`force_dialog_no_channel`). A config that lists them still loads; the entries have no
  effect. See ADR-030.
- **The batch token (`rsct_plan_authorize`) lives 8 hours at most from your approval and a commit
  never extends it.** The sliding window (re-armed on every commit, up to 24 hours or more) is gone;
  `ttl_minutes` / `plan_token_ttl_minutes` set the fixed lifetime, 5–480 minutes, default 480. `plan_token_ttl_slide_minutes` and
  `plan_token_ttl_abs_minutes` are removed (a config that has them still loads).
- **The batch token is only for a plan with two or more phases**, listed in the `## Phases` table of
  `plan_<slug>.md` (`not_multi_phase` otherwise). `plan_slug` names the plan; without it, the newest
  `plan_*.md` — a `spec_` file is never taken as the plan. The branch, plan and phase checks run
  before the dialog, and the dialog now names the number of commits, the expiry, the branch, the
  plan and its phases.
- **A token counts only while the audit log holds the `plan_authorize.authorized` line its
  approval wrote** — plan, branch, time, approval, expiry and number of commits all equal — and no
  `plan_revoke.revoked` line names it; the mint writes that line first and mints nothing when it
  cannot, and the revoke writes its line before it clears the token. A revoked token written back
  into the state file does not count, and a commit that failed no longer brings one back.
  `rsct_phase_status` says when a token has expired or has no matching line.
- **The terminal guard also refuses `git commit-tree`, `filter-branch`, `fast-import`,
  `quiltimport`, `replay`, and every `git pull` except `git pull --ff-only` with plain options**
  (every word written out — no variable or pattern, also inside a word — no `--no-ff` / `-r`, no
  repository spelled as a path, no `-c pull.*`, also before an alias). `git fetch` passes. Inside
  code passed to `node -e`, `python -c` and the like, any `git pull` is refused.
- Dialog texts drop U+061C and U+2060–U+2064 as well as the zero-width and bidirectional controls.

### Migration for existing projects

- Run the installer from an updated clone and restart the IDE, then **run `/rsct-setup` in every
  project**: each project holds its own copy of the terminal guard (`.rsct/scripts/terminal-guard.js`),
  and only `/rsct-setup` replaces it, so the brace and glob fix (advisory GHSA-xrvg-vqxr-rp8v)
  reaches a project only then; it also brings the updated rules (§B, §C) and memory templates. Until
  then `rsct_status` reports that copy as different from the shipped one. On a machine with no dialog channel (CI,
  headless), commit, push, merge and rebase through RSCT stop working: the developer runs them by
  hand. A token minted before the update no longer counts — the audit line an older version
  wrote lacks what is now checked — so authorize again.

## [2.16.0] - 2026-10-18

### Added

- **Run alone (#128).** `rsct_phase_code_start` takes `run_alone`, at the root of the repository or
  worktree: a forced OS dialog, shown after every other gate passed, asks the developer whether the
  agent may run code → tests → review on its own and stop before the commit. On Yes, `rsct_phase_code_complete` and `rsct_phase_test_complete`
  close with no dialog (`status: "deferred"`) and wait for the developer. When the developer is back,
  `rsct_phase_review_complete` asks for each of them, in order, before any sweep or file change, then
  for the REVIEW. A No sends the work back to that phase (`run_alone_rejected`), and it and every later
  phase are redone with their dialogs. Until that REVIEW is approved, `rsct_request_commit` refuses
  every commit (`run_alone_pending`), before any dialog and before a batch token is read, also when
  the commit or the REVIEW names a folder below that root, and `rsct_phase_abandon` forces its dialog
  while phases are pending. Nothing changes where it is never chosen in the repository or worktree,
  apart from the
  unreadable-state message, which now says that deleting the file also drops the run-alone record.
  See ADR-029.

### Migration for existing projects

- Run the installer from an updated clone and restart the IDE. Run `/rsct-setup` in a project to get
  the updated rules (§0, §D) that tell the agent when to stop; the tools work without it.

## [2.15.0] - 2026-10-17

### Added

- **A terminal guard (#91).** A third hook, `.rsct/scripts/terminal-guard.js`, installed by
  `/rsct-setup` (Phase 4.V.e) on the three Claude Code tools that run commands — `Bash`,
  `PowerShell` and `Monitor`. It refuses `git commit`, `push`, `merge`, `rebase`,
  `cherry-pick`, `revert` and `am` and names the RSCT tool to call instead, and it refuses
  `gh pr merge` (the developer merges on GitHub).
  It reads the command the way a shell would: `env git`, `git.exe` or a full path, `git -C dir`,
  commands chained with `;` `&&` `|` or a newline, `$(…)`, heredocs fed to a shell that reads them as commands, `sh -c`,
  `cmd /c`, `powershell -Command`, `wsl …`, `ssh host …`, git aliases, a redirect before the
  verb (`git >out commit`), and code passed to `node -e` / `python -c` or fed to an interpreter
  as a heredoc (when no script file is named) that calls git, as text or as an argument list; `Start-Process` is read as the
  command line it starts, in any parameter order; a subcommand passed in one string
  (`Start-Process git -ArgumentList 'commit -m x'`) is split, one that is a whole variable is
  refused, and so is, in bash, a command run from an unquoted variable (`$C`), which the shell splits into
  a whole command line — quoted (`"$PY" script.py`) it passes unless a refused verb follows it
  past git's global options (`"$G" commit` is refused). `--abort`, `--quit`, `--continue` and
  `--skip` pass when nothing else follows the
  verb (`git merge -m --abort x` is a merge and is refused). Quoted text that a command only
  prints or searches (`echo "git push"`) passes. It fails closed — a guard that cannot read
  the call, or cannot start, blocks the command — and it enforces whether or not `.rsct.json` is
  valid. The developer runs any of these commands by hand in their own terminal; the guard sees
  only the agent's tools. What it cannot see — a script file the agent writes and runs, other MCP
  servers' tools, git plumbing — is listed in `mcp-server/README.md`; the approval dialog stays
  the guarantee. See ADR-028.

### Changed

- **The edit-scope guard fails closed and guards the Claude Code settings files.** Both
  PreToolUse guards are registered as `NODE_OPTIONS= node "…/<name>.js" || exit 2`: a guard that
  cannot start blocks the call (Claude Code lets a call through on any other exit), and the guard
  starts with `NODE_OPTIONS` cleared. A fault inside the edit-scope
  guard now refuses the edit instead of allowing it. In any project it refuses an `Edit`,
  `Write` or `MultiEdit` of a Claude Code `settings.json` / `settings.local.json` that would set
  `"disableAllHooks": true`, change or remove an RSCT hook entry, leave a file that holds RSCT
  hooks unparseable, or set an env key that changes how a hook shell or node starts
  (`NODE_OPTIONS`, `PATH`, `BASH_ENV`, the loader keys and the like, also in a result that does
  not parse); every other edit of those files passes.
- **"Enforcement is not running" covers two more cases**: every Claude Code hook switched off by
  `"disableAllHooks": true` in the local, project or user settings (the file whose value wins is
  named), and a guard hook entry that is not in the form `/rsct-setup` writes. The warning line
  now also appears in the `rsct_request_rebase` and `rsct_plan_authorize` dialogs.
- `/rsct-setup` replaces a guard hook entry in any other form with the one it installs; other
  hooks are not touched. Its last step commits through `rsct_request_commit` (or the developer
  commits, when the tools are not loaded yet), and `/rsct-universe` hands the universe commit to
  `rsct_request_commit` with `project_root`, or to the developer. `/rsct-uninstall` removes both
  guard entries whenever it removes the enforcement state, from `.claude/settings.json` and
  `.claude/settings.local.json`, before it deletes `.rsct/scripts/`: a guard entry whose script is gone refuses every call it matches, so
  the staged-uninstall option of keeping the edit-scope guard entry is gone.
- The rules and the plan-tracking memory template no longer suggest `git push origin --delete`
  or `gh pr merge --delete-branch` for branch cleanup: the remote branch is deleted with
  `rsct_request_push` (`branch: ":<name>"`), GitHub's "Delete branch" button, or by the developer.

### Migration for existing projects

- Run the installer from an updated clone, restart the IDE, then **run `/rsct-setup` in every
  project**: until it runs, `rsct_status` and the approval dialogs report enforcement not running
  (the terminal guard is missing and the edit-scope guard entry is in the older form).
- Uninstall a 2.15.0 project with the 2.15.0 `/rsct-uninstall`: an older one removes only the
  edit-scope guard entry, and the terminal guard entry left behind refuses every terminal command
  (`docs/troubleshooting.md`, "Every terminal command, or every edit, is refused").
- The guard entries live in the repository's `.claude/settings.json`, so they reach every Claude
  Code session in it. A teammate whose machine has no `node` on the hook PATH has every edit and
  every terminal command refused; install Node. On Windows without Git Bash, Claude Code runs
  hooks in PowerShell (from the documentation; not measured): PowerShell 7 would refuse every
  call, and Windows PowerShell 5.1 would not run the guards at all, which `rsct_status` cannot
  tell; install Git for Windows. Automation that runs Claude Code in the repository and commits
  with git is refused the same way as the agent.

## [2.14.1] - 2026-10-16

### Security

- **The approval dialog receives its title and text as data, on every platform.** On Windows
  and macOS the dialog program runs a fixed script and reads the title and text from two
  environment variables set for that process only; nothing from a commit message, branch name,
  spec ref or reason is placed inside the script. macOS now uses `osascript -l JavaScript`. On
  Linux, `zenity` shows the text with markup off (`--no-markup`). Each dialog program runs by its
  full path — `powershell.exe` under `%SystemRoot%\System32\WindowsPowerShell\v1.0`,
  `/usr/bin/osascript`, `/usr/bin/zenity` — so a program of the same name earlier on `PATH` is not
  used; a `zenity` installed elsewhere is no longer found and the dialog is then unavailable.
  Upgrade and restart the IDE; no `/rsct-setup` needed. See ADR-027.
- A title and text over 32,000 characters together are refused before any dialog opens, and that
  refusal does not fall back to `approval_modes.trust_allowed_for`. A NUL character is shown as `␀`.

### Fixed

- A typographic apostrophe (`’`) in a commit message no longer stops the Windows dialog from
  opening.
- `mcp-server/README.md` listed three tools for `approval_modes.trust_allowed_for` (and eleven in its
  bounds table); the config accepts twelve, now all listed. Its §C section said a listed tool skips
  the dialog; the list applies only where no dialog channel exists.

### Removed

- `RSCT_TEST_DIALOG_RESPONSE`. Set in the server's environment, it answered every dialog without
  showing one. Headless use goes through `approval_modes.trust_allowed_for`.

## [2.14.0] - 2026-10-11

### Changed

- **`.rsct/audit.log` keeps ten days of routine history (#93).** The log had no bound and is the
  only copy of what it holds. About once a day, a commit that **landed** through
  `rsct_request_commit` now removes the entries older than 10 days, from the top of the file down,
  stopping at the first younger one; a refused, declined or unapproved call removes nothing. Three
  kinds of entry stay whatever their age: every entry a gate or a reader can still use
  (`classify.verdict`, the three `review.*` decisions, `review.commit_drift`, `approval.consumed`,
  `tutor.step`, `free_commit.*`); every entry named as an override, a skip, a degraded check or a
  bypass (events named `…override…`, `…skip…`, `…degraded…`, `…bypass…`, plus `sanitize.stripped`
  and `audit_log.migrated`); and the **newest** of each repeating state record
  (`settings.baseline`, `rsct_json.malformed`, `rsct_json.bounds_violation`,
  `install.drift_detected`, `sanitize.malformed`, `sanitize.migration_skipped`,
  `settings.drift_detected`, `audit.pruned` — a state record is newest-only even when its name
  contains one of those words). Dropped: phase starts and completions, findings,
  commits, pushes, merges, plan authorizations, bootstrap warnings and **refusals**. No gate
  changes its answer. **On upgrade, the first commit that lands cuts existing logs, which can
  remove months at once; copy the file first if you want the old history.** The hints report
  every cut and an `audit.pruned` entry records it with a running total. The approval dialog
  forecasts a cut only when it reaches entries more than 20 days old — so that first cut is
  forecast in a log that goes back that far, and not in a younger one — and a commit under a plan
  token, or an approval trusted with no dialog channel, shows no dialog at all. It is
  server-side: no `/rsct-setup` needed. **Not cut**, and the hints say so: a project on a volume
  without hard links (measured: one reached from Windows through `//wsl.localhost/`) or on a 9p
  share, where replacing a file is not atomic (measured: a Windows disk reached from inside WSL),
  a log over 512 MB, a log path that is not a regular file. Not cut, silently: a project whose `.rsct.json`
  is rejected. No setting — see ADR-025 for the rule, the measurements and the limits.
- **The companion is not published to npm, on record (#112).** ADR-026 states the decision and
  what it gives up: a registry package named `rsct-mcp` is not this project's. `README.md` now
  says in the install section where the
  companion comes from, `SECURITY.md` narrows its "a link is not replaced" sentence to the case
  that was measured, and the contributor command in `README.md` and `CONTRIBUTING.md` carries
  `--install-links=false`. A test now fails on any line of the docs, prompts, rules, templates,
  scripts, workflows or server source that installs the companion from a registry or runs it
  through a package runner.
- **`rules/C-reauthorize.md` states the retention rule.** The §C section says how long an entry
  stays; projects get the new text at their next `/rsct-setup`.
- **`/rsct-uninstall` removes the working files an interrupted audit-log cut can leave** in
  `.rsct/reports/`.

### Fixed

- **`mcp-server/README.md` said the audit log is "disabled when `audit.enabled: false`".** That
  value gets the whole config rejected, as the bounds table in the same file already said.

## [2.13.5] - 2026-10-10

### Fixed

- **A rejected `.rsct.json` no longer writes an audit line on every call (#93, partial).** The
  config loader appended an `rsct_json.malformed` / `rsct_json.bounds_violation` line each time
  `resolveProjectRoot` met a rejected config — nearly every tool call in the server, and every
  edit in the edit-scope guard — so a config that stayed rejected kept growing `.rsct/audit.log`.
  The same violation is now written once per hour: the log still shows that the config was
  rejected and roughly for how long, to the hour rather than to the call. Nothing else changes —
  the entry still lists every failure in full, the stderr warning still prints on every load, and
  no other audit writer is gated. **Projects already set up need `/rsct-setup` again** for the
  guard half: the guard is a copy inside the project, and an older copy keeps writing one line
  per edit. **Still open (#93):** entries written by real work have no retention policy, and
  every commit still scans the whole file. ADR-024 says why and names the limits — among them, an
  entry larger than 64 KB is still written on every call.

## [2.13.4] - 2026-10-09

### Removed

- **The dialog-free free-commit lane is removed (#80).** `trivial`/`small` tasks no longer
  commit without an OS dialog through a budget-capped lane — MEASURED over 663 field commits,
  none used it. `rsct_request_commit` without a `dev_approval` now goes straight to the batch
  plan token (`rsct_plan_authorize`); no token gives a coherent `plan_token_invalid` refusal.
  Removed with it: the per-plan budget and lock latch, the `free_commit.*` ledger events, the
  `free_commit` channel / `authorized_via` / output field, and the `free_commit_max`,
  `free_commit_max_files` and `free_commit_max_lines` config keys (silently dropped from an
  existing `.rsct.json` — `approval_modes` is `.strip()`, so no project breaks). The batch plan
  token is unchanged (33 of those 663 commits used it). See ADR-023.

### Changed

- **`rsct_audit` reports `mechanical_health` in place of `free_commit_eligibility`.** The
  fault-vs-fresh-install diagnostic (torn phase-state / stale lock / corrupt config) is kept
  under a lane-neutral name, and "no audit history yet" is reported as the non-fault it is. The
  install-drift SECURITY NOTICE still rides `hints[]` on every gated call (advisory-only); only
  the "dialog-free lane suspended" consequence is gone.

## [2.13.3] - 2026-10-09

### Security

- **The SessionStart sanitizer strips standing grants for `git rebase`, `git cherry-pick`,
  `git revert` and `gh pr merge` (#91, partial).** It stripped only `commit`/`push`/`merge`, so a
  standing `permissions.allow[]` entry for a rebase (a §C-gated tool), a cherry-pick/revert (they
  create commits that skip the commit gate) or `gh pr merge` (it merges the PR) let the agent run
  those in the ungated Bash tool with no prompt. The three git patterns gain the verbs and a new
  pattern catches `gh pr merge`; recovery forms (`git rebase --abort`) are stripped too, as
  `git merge --abort` already was. **Still open (#91):** this is the SessionStart doorbell
  (deleting a grant restores Claude Code's "ask"), not a lock — the mechanical Bash guard ships
  with #84, and a broad `Bash(gh pr:*)`/`Bash(gh:*)` grant and the user-scope settings file are not
  covered.

## [2.13.2] - 2026-10-08

### Changed

- **The V-phase premise-check findings now show the match score and the shared tokens (#79, step 1).**
  A finding read only "shares vocabulary with `<id>`", so a two-generic-word match and a
  four-distinctive-word match looked identical. The three `gap` findings now carry
  `score N, shared: …`, taken from the match the scorer already produced, so the developer can
  triage by strength and the score distribution is recoverable from an ordinary V run. Display-only:
  the findings gate keys on `id`/`category`/`title`/`evidence`, never on `detail` — nothing raised,
  and no severity, changes. Steps 2 (scoring a real corpus) and 3 (tuning `MIN_SCORE`) of #79 stay
  open.

## [2.13.1] - 2026-10-08

### Security

- **Three advisories cleared.** `@modelcontextprotocol/sdk` 1.30.0 → 1.32.1 (high — OAuth client),
  which pulls `proxy-addr` 2.0.7 → 2.0.8 (critical — IP spoofing), and `source-map-js` 1.2.1 →
  1.2.2 (high — event-loop DoS). `npm audit` now reports **0 vulnerabilities**. MEASURED: none of
  the three reaches the bundled `dist/index.js` — `proxy-addr` is a transitive dep of the SDK's
  HTTP server (this project uses only the stdio transport) and `source-map-js` is a build-time
  dependency — so the shipped artifact was never exposed. The bump clears the GitHub Dependabot
  alerts and is rebuilt into `dist/`.

## [2.13.0] - 2026-10-08

### Fixed

- **The edit-scope guard now blocks; from 2.2.0 to 2.12.3 it never did (#114).** The installed
  `.rsct/scripts/edit-scope-guard.js` carried the sanitizer's entry block ahead of its own code: on
  every edit it ran the sanitizer and exited 0. No edit was ever refused — not outside the
  `scope_globs` a phase declared, not after a plan closed (`stale_context`). MEASURED on the builds
  of 2.2.0, 2.8.0 and 2.12.3 (Windows) and 2.12.3 (WSL2), and end to end with Claude Code 2.1.173;
  all 25 released tags carry the line. The two hook programs are now launchers that call one library
  function and exit; nothing can be bundled ahead of them, and a test drives the compiled files in
  the layout the installer writes.
  **What changes for you:** once `/rsct-setup` has run again in a project, an `Edit`, `Write`,
  `MultiEdit` or `NotebookEdit` outside the list a phase declared is refused, and so is every edit
  after a plan closes until `rsct_load_context` runs. Until then the project keeps the old copy —
  see the notice under "Changed". A hook that was already registered starts refusing the moment
  setup replaces the file, with no restart: if setup's own next write is refused with
  `stale_context`, run `rsct_load_context` and carry on.
- **The hook command is registered with the path quoted (#114).**
  `node ${CLAUDE_PROJECT_DIR}/.rsct/scripts/<name>.js` was split by the shell when the project path
  contained a space; node exited 1, which the client does not treat as a refusal, so neither hook
  ran there. MEASURED with the real client: unquoted — the file was written; quoted — refused.
  `/rsct-setup` now writes `node "${CLAUDE_PROJECT_DIR}/…"` and rewrites the exact command older
  setups wrote. A command edited by hand is left alone.
- **The guard judges the file an edit really reaches (#114).** The project root and the file are
  resolved first (`..`, links, letter case on a case-insensitive disk): `src/../README.md` no longer
  passes a `src/**` list, and a project opened through a link, or typed in another letter case, no
  longer has its own files refused. The list is matched against the path BELOW the project root
  only. MEASURED before that: with the project under a folder named `src`, a list of `**/src/**`
  put every file of the project in scope, because the folders above it were matched too. An entry
  written as an absolute path no longer matches — entries are relative to the project root — and
  an entry is compared, case-sensitively, with the resolved spelling (the on-disk one on Windows
  and macOS; inside WSL on `/mnt/c` the typed one, since `realpath` does not fold case there):
  `src/**` does not cover a folder stored as `Src`, and the refusal names the path it judged.
  `rsct_check_edit_scope` runs the same judgement as the hook. They can
  still differ in three cases: a project with no usable `.rsct.json` (the hook lets everything
  through), a relative path (the tool starts from the project root, the hook from the
  directory the client reports), and a session whose root is a subfolder of the project (the
  tool walks up to the `.rsct.json`, the hook takes the root it is given).
- **The commit dialog carries the enforcement-down warning (#25, #114).** The rules and the 2.5.0
  notes said the dialog a suspended lane falls back to shows it; only the push and merge dialogs
  did. `rsct_request_commit` now adds the same single line.

### Changed

- **Plan-tracking files are always editable while a list is active (#114).** `plan_*.md`,
  `progress_*.md` and `spec_*.md` at the project root answer `in_scope` (`matched_glob: null`).
  MEASURED on 19 real projects: 316 of 421 recorded code phases declared a list that left the
  progress file out, so a guard that blocks would have refused the update the framework itself asks
  for. `stale_context` still refuses them. For `rsct_check_edit_scope` this takes effect with the
  server upgrade, before any re-setup: it used to answer `out_of_scope`.
- **A path outside the project is not governed by the phase scope (#114).** It answers `unknown`
  and the edit goes through — the client's memory folder, a temp file, a sibling repository.
  `stale_context` still refuses it. A path counts as inside when it resolves under the project
  root, or when one of its parent folders IS the project root under another spelling — checked by
  file identity (MEASURED inside WSL with the project on the Windows disk: `/mnt/c/USERS/…` and
  `/mnt/c/Users/…` are one folder, and the first used to pass as outside). Whatever is not shown
  to be inside is treated as outside, with one exception: on Windows a network-style path
  (`\\server\share\…`) on a **different host** than the project is refused, because it cannot be
  told apart from a path that points back into the project (MEASURED: `\\localhost\C$\…` reaches
  the project's own files). A different share of the SAME host counts as outside and is allowed —
  reaching an in-project file that way would need the server to expose the project under two share
  names, which was not measured (see the limit in ADR-022). On Windows a Git-Bash-style drive path
  (`/c/Users/…`) is read the way the client reads it, as `C:\Users\…`.
- **An installed guard that cannot block is reported as enforcement not running (#114).** A project
  holding a 2.2.0–2.12.3 copy gets the security-tier install notice in `rsct_status`,
  `rsct_load_context` and `rsct_audit`; a warning line in the commit, push and merge dialogs; one
  `install.drift_detected` audit line per commit, push, merge or `rsct_load_context` call; and the
  dialog-free commit lane is withheld (the batch token is unaffected). Nothing is refused. That is
  every project set up before this release, until `/rsct-setup` runs again and the IDE restarts.
- **The sanitizer runs at session start only (#114).** Because of the defect above it also ran on
  every edit. Two things follow, both on the less strict side and both decided: a poison-pill
  grant, and a machine path added to `settings.json`, that appear in the middle of a session are
  handled at the next session start instead of at the next edit. The audit log gets one
  `settings.baseline` line per session instead of one per edit (MEASURED on the same projects:
  9,938 of 30,644 audit lines, up to 430 in one day). One more consequence: the commit-gate report
  "`.claude/settings.json` has changed since this session started" (#17) now compares with the
  session start, as designed; while the sanitizer rode on every edit, any edit reset it.
- **Rules §0, §C and §D describe the guard as it behaves now.** A project receives them on its next
  `/rsct-setup`, like any rule change.

Not closed, named on purpose: a phase that declares no list leaves the guard nothing to enforce; the
terminal is not watched (#91); a teammate whose `rsct-mcp` is 2.12.3 or older puts the old copy back
by running `/rsct-setup` — everyone on a fixed server then sees the notice again; and a project left
with a closed plan and no `rsct-mcp` to reload the context has every edit refused until the hooks
are removed (`docs/troubleshooting.md`).

## [2.12.3] - 2026-10-04

### Fixed

- **The companion no longer runs from the clone (#74).** `scripts/install.sh` ran
  `npm install -g .` inside `mcp-server/` and printed "✓ rsct-mcp installed globally". npm LINKS a
  folder install (measured from 6.14 to 11.1; only 9.0.0–9.4.1 copy), so the global command was the
  clone: the branch checked out there was the enforcement binary of every project on the machine,
  and moving the clone broke it everywhere. MEASURED with
  the clone inside WSL and the installer run from Git Bash: npm left a link to
  `C:\wsl.localhost\…`, which does not exist, and the installer still printed "✓". The installer
  now copies `package.json` plus what its `files` field lists into `~/.rsct/mcp-server` and links
  the global command to that copy. It then proves, by file identity, that the `rsct-mcp` on PATH is
  that copy, starts it once, and prints what it verified: it runs from the copy; it is the copy but
  did not start; or the command on PATH could not be confirmed as the copy — named, and never run.
  An update builds
  the new copy beside the old one and swaps it in: if the copy step fails, the companion that was
  running is untouched; if npm fails after the swap, the message says whether the command on PATH
  already runs from the new copy.
  **What changes for you:** after `git pull` the running server changes only when the installer
  runs again — the step that already updates prompts and rules. A machine installed before this
  release is switched over by its next installer run.
- **`uninstall-framework.sh` follows the copy (#74).** Keeping the companion keeps
  `~/.rsct/mcp-server`; removing it deletes the copy right after `npm uninstall -g rsct-mcp`. Once
  npm reports success the script resolves `rsct-mcp` again and says what is true: removed; still
  running from the copy, which is then kept (it belongs to another npm prefix); or another
  `rsct-mcp` still on PATH, named. A folder it cannot delete is a warning, not an abort that would
  leave the user-scope registration behind, and every hint about removing the copy later says to
  run the uninstaller again — it prints no `rm -rf` to paste.

  Two limits, both repaired by running the installer again: an uninstaller older than this release,
  run against this layout, deletes `~/.rsct` first and leaves the command's shims behind on
  Windows; and deleting `~/.rsct` by hand leaves the global command pointing at nothing.

### Changed

- **The docs point at the installer, not at `npm install -g .` (#74).** `docs/troubleshooting.md`
  and `mcp-server/README.md` no longer send a user to install the companion from inside the clone.
  `README.md` keeps that command for contributors, `CONTRIBUTING.md` now documents it, and both say
  what it does — it links the global command to the working tree.
- **WSL is named as a fourth environment** in `CLAUDE.md` and `CONTRIBUTING.md`, with the measured
  differences. The installer still refuses to run inside WSL; that case is #110.
- **`SECURITY.md` says where the companion comes from.** It is not distributed through npm; a
  package named `rsct-mcp` on the registry is not this project's.

## [2.12.2] - 2026-10-04

### Fixed

- **Four tools no longer answer over an unreadable `phase-state.json` (#101).** MEASURED on a file
  cut mid-object: `rsct_plan_authorize` replaced it with its token; `rsct_request_commit` committed
  a docs-only change straight past an armed `review_drift` lock, and replaced the file when a
  pre-commit hook slipped code in; `rsct_plan_revoke` and `rsct_phase_abandon` wrote nothing but
  answered "no token" and "the state is already clean". Each now refuses, leaves the file
  byte-identical and says it could not be read. No token is minted and the approval is not spent.
  Revoke and abandon answer `state_write_failed` — abandon before any dialog — and log it. **Every
  commit is rejected (`review_unreadable`), docs-only included, until the file is repaired or
  deleted**, checked before the approval dialog and again right before `git commit`. An empty or
  absent file is not corruption and behaves as before. `rsct_audit` no longer says commits still
  work in that state. Not changed: deleting the file still resets what it recorded, the drift lock
  included (#89); see `docs/troubleshooting.md` before deleting.
- **Three guards that worked but had no test (#101).** The `recorded` field of the `classify.verdict`
  audit line, `reject_kind: 'state_unreadable'` on a refused phase start, and the letter-case check
  on an import that leaves the project root are now pinned, each by a test proven with the mutation
  that used to survive.

### Security

- **`fast-uri` 3.1.7 → 3.1.8** — GHSA-hrr3-gc8f-f4qj (moderate): inconsistent host case
  normalization via percent-encoded octets. This package is **bundled** into the tracked `dist/`,
  so the lockfile change alone would have left the old code in the shipped artifact. The bundle is
  rebuilt, and the rebuild is confined to `require_fast_uri`: 2 hunks, no other module touched.
  GitHub listed no alert for it yet; `npm audit` did.
- **`ip-address` 10.4.0 → 10.7.2** (#107) — the one open Dependabot alert (moderate). Not bundled,
  so it never shipped.

`npm audit` reports **0 vulnerabilities**.

## [2.12.1] - 2026-09-24

### Fixed

- **A refusal now says what git said (#104).** When a git read fails, the comment sweep and the
  dead-code gate hand back git's own message — `detected dubious ownership in repository at
  '//wsl.localhost/…'`, `index file smaller than expected`, `not a git repository` — instead of the
  fixed phrase `could not list the touched paths`. MEASURED: a repository living in the WSL
  filesystem, with the server on Windows, failed every read on git's ownership guard and the REVIEW
  could only say it had not managed to list; the message names the cause and the one
  `git config --global --add safe.directory …` line that fixes it. The message is quoted, cut at
  200 characters and shown with a shortened command, so it cannot pose as the framework speaking;
  a read that fails silently is not recorded, at most five are kept, and the record belongs to the
  call that made it, so two checks running at once never take each other's errors.

## [2.12.0] - 2026-09-23

### Added

- **Dead code is refused in the REVIEW and at the commit gate (#62, release 2).** For every
  JavaScript/TypeScript file a change touches, a declared symbol that nothing in the project
  references — its own file included — rejects `rsct_phase_review_complete`
  (`dead_code_remaining`, with `pending_dead_code`) and `rsct_request_commit` (`dead_code_staged`).
  References are resolved, not searched by name: imports, aliases, default and namespace imports,
  named, star and `export * as ns` re-exports followed to the end, local `export { a as b }`,
  tsconfig/jsconfig `paths` and `baseUrl`, scope shadowing with values and types kept apart, and
  self or mutual recursion (which is dead). A declaration that runs code when its module loads is
  never reported. The developer decides each symbol: remove it, or keep it through
  `dead_code_keeps` — a new keep forces the developer dialog, is written to the audit log and to the
  REVIEW report, and holds only for those exact declaration bytes. The commit gate reads the staged
  bytes from the index, never the working tree, and re-checks after a pre-commit hook; a check that
  cannot run refuses, or after the commit lands as drift. What the scan cannot settle — an
  entrypoint, an unparseable or computed import, an import it cannot resolve or that matches a file
  only in another letter case, a namespace used as a value, a classic script, `eval` — is reported
  as unknown with the reason, never as dead and never silently. A file that checks for `module`,
  `exports` or `define` before exporting is judged like any other, and the report says a page could
  still load it with a script tag and reach what was reported. A touched file over 2 MB is not
  parsed: it is refused, named, until the developer lets it through `exempt_files`. When the commit
  gate refuses a symbol, it names the files not staged yet that mention it. Measured on real code in
  ADR-018.
- **`public_api` in `.rsct.json`** — path globs, relative to the project root or the repository
  root, whose exported symbols are consumed outside the repository (a published library),
  honoured through re-export barrels, and matched the same when the project root is reached through
  a symlink or junction. Every export it exempts is written to the REVIEW report, and each one is
  put to the developer once: the dialog is forced until the audit log holds their yes for that exact
  declaration and that exact list, so a new export, a changed declaration or a changed list asks
  again. `rsct_request_commit` refuses a staged export the exemption covers while that yes is
  missing, the bar a kept dead symbol already had.

### Fixed

- **The walk now sees `.mts` and `.cts` files and resolves `.mjs`/`.cjs` specifiers to them
  (#101 Part A).** The coverage hint's suffix list is derived from the scan list, so the two can no
  longer disagree.
- **The walk resolved `./utils` to `utils/index.ts` even when `utils.ts` exists.** It now tries the
  file and its extensions before a directory index, the order TypeScript and Node use — and, as they
  do, `.`, `..` and a trailing `/` still mean the directory. The V phase sees a different importer
  only in a project holding both.
- **The walk missed an importer whose import braces hold a comment with a quote in it**
  (`import { a, // it's used` …). The import reader now also matches the braced form across quotes.

### Removed

- `readFullSha` in `lib/comment-sweep/git-reads.ts` — referenced by nothing, tests included; the
  dead-code scan's first real finding.

## [2.11.2] - 2026-09-20

### Fixed

- **The V phase could not see the repository it was auditing (#76, #77).** A leading `**/` in a
  glob compiled to "any characters", so `**/build/**` excluded `webbuild/`, `app-build/`,
  `redist/` and `test-coverage/` from the reverse-dependency walk; and a NodeNext specifier
  (`'./x.js'` for a file stored as `x.ts`) resolved to nothing. MEASURED on this repository before:
  611 unresolved specifiers and **0 importers**; after: **81 importers, 1 unresolved**.
  `**/` now spans whole directories, a trailing `**` still covers everything below, and a `**`
  glued inside a name still spans anything (ADR-015). The resolver maps `.js` → `.ts`/`.tsx` only
  after today's probes and only when the basename matches exactly, so the graph cannot differ
  between operating systems (ADR-016).
- **A corrupt `phase-state.json` is no longer overwritten by the phase machine (#77).** The four
  stamps (`stampContextStale`, `stampClassifyVerdict`, `stampReviewCompleted`,
  `stampPlanDisposition`) and **every `rsct_phase_*_start`** refuse with `unreadable_state` and say the file could not be read and
  that nothing was overwritten — the posture the bootstrap marker already had.
  `rsct_phase_verification_start`, which has its own plumbing, refuses too. An absent, EMPTY or
  whitespace-only file is not corruption and is still written, a UTF-8 BOM is tolerated, and an
  array at the top level is treated as corruption.
  The sweep-ledger write in `rsct_phase_review_complete` carries the same guard as insurance; that
  tool already refused earlier with `no_active_phase` (measured with the guard present and removed).
  `rsct_classify_task` now says when the tier was not recorded, and its audit line
  carries `recorded: false` instead of implying a stamp. Other writers (`rsct_plan_authorize`,
  `rsct_plan_revoke`, `rsct_request_commit`'s bookkeeping) still overwrite; that is tracked, not
  claimed fixed.
- **The edit-scope guard got stricter.** A `scope_globs` entry starting with `**/` now covers whole
  directories only, so a file under `webbuild/` is `out_of_scope` for a `**/build/**` scope that
  used to cover it. A path whose name carries a line terminator (`\n`, `\r`, U+2028, U+2029) is
  never in scope — `rsct_check_edit_scope` and the PreToolUse guard refuse it outright, because no
  single glob semantics can fail closed for both a gate that allows on a match and one that blocks
  on a match.
- **Abandoning a phase no longer resets the tier ratchet (#77).** `last_classify` joins the
  preserve list, so the highest tier ever classified survives `rsct_phase_abandon` and
  `rsct_phase_code_start` keeps refusing a downgraded tier. Other ways to reset that verdict are
  tracked in #89 (ADR-017).
- **Contract surfaces now block exactly what they declare.** Under `**/api/**`, `api/`, `src/api/`
  and `any/dir/api/` still block a producer commit; `webapi/` and `openapi/billing.yaml`, which no
  declaration asked for, no longer do. The four places that teach the glob rule were corrected with
  it, and the shipped `contracts.json.template` already promised these semantics.

## [2.11.1] - 2026-09-18

Three defects the first field test of 2.11.0 hit while running `/rsct-setup` in two
projects.

### Fixed

- **The setup commit was refused by the framework's own gate.** The two scripts setup copies
  into `.rsct/scripts/` carry comments, so the commit needed a REVIEW with an `exempt_files`
  dialog. A staged copy that is byte-identical to what this `rsct-mcp` ships (CRLF
  tolerated, nothing else) now commits without a REVIEW; any other content, path or version
  takes the REVIEW path as before (ADR-013).
- **A phase start inherited the name of an old task and could complete only under that
  old name.** A `_start`
  without `spec_slug`, over a state that still holds a different task name and no active
  phase, now returns `previous_task_pending`, writes nothing, and asks the agent to put the
  choice to the developer: continue that task (`spec_slug=<old>`) or start a new one
  (`spec_slug=<spec_ref>`). `rsct_phase_verification_start` accepts `spec_slug` too
  (ADR-014). **Behaviour change:** every start without `spec_slug`, with no phase active,
  whose `spec_ref` differs from the recorded name now stops with that question — including a multi-phase
  plan that starts later phases under the plan name. The hint tells the agent to keep
  passing the chosen `spec_slug` on every later start of the task.
- **Phase 4.4b could not run inline on Windows.** The Claude Code Bash tool cuts commands
  above ~8,000 characters. `01-setup.md` gains rule 6 of the execution mandate and marks
  its five oversized blocks `▶ Run from a file`: the variables and helper functions from
  earlier phases go at the top of the file, above the unchanged block, because
  `bash <file>` starts a new shell. A new test refuses an unmarked oversized block. No
  bash changed.

## [2.11.0] - 2026-09-17

REVIEW stops being something the agent chooses to run. It becomes the last phase of the
cycle, mandatory at every tier, and it removes every comment from the code a change
touches — with the commit gate refusing anything it did not cover.

### Breaking — REVIEW is mandatory and runs after the tests (#62)

- The cycle is now **R→S→V→C→T→REVIEW**: code and tests are reviewed together, on a green
  suite. `nextPhase('test')` is `review`, and closing the REVIEW arms `context_stale`.
- Removed: `include_review` on `rsct_phase_spec_complete`; `override_review_skip`,
  `spec_tier` and `dev_approval` on `rsct_phase_test_start`, which no longer gates
  anything. Old callers get `status: 'rejected'`, `reject_kind: 'review_option_removed'`
  — never a schema throw. The review decision block (`decision`, `decided_at`) is gone
  from phase-state and from `rsct_phase_status`.
- `rsct_classify_task` recommends `review` for every tier, `trivial` included.

### Added — the comment sweep, enforced at the commit gate (#62)

- `rsct_phase_review_start` returns `comment_sweep`: each touched code file, its remaining
  comments and the comments the change removed.
- `rsct_phase_review_complete` rejects a touched file that still has a comment, requires a
  `comment_dispositions` entry per removed comment (renamed and deleted files included) and
  checks every `migrated` entry against the lines added to the destination decisions file.
  Files the sweep cannot verify, and generated or vendored files listed in `exempt_files`,
  go to a developer-only OS dialog. When anything was removed or allowed, the §C dialog is
  forced and names a report under `.rsct/reports/`. On success it stamps a ledger of git
  blob ids, kept across `rsct_phase_abandon`.
- `rsct_request_commit` refuses staged code the ledger does not cover or that still carries a
  comment — before any dialog and again right before `git commit`, on the dev_approval, plan
  token and free-lane paths alike (`review_missing`, `comments_present`,
  `migration_reverted`, `review_unreadable`). A pre-commit hook that slips unreviewed code
  into the commit returns `committed_with_drift` and blocks further commits
  (`review_drift`) until a REVIEW covers those paths, or the commit that carries their
  reviewed fix lands; a hook that only reformats a reviewed file is re-stamped and said so.
- Engines: tree-sitter WASM grammars vendored under `mcp-server/grammars/` (JS/TS/TSX,
  Java, Python, PHP, CSS) with a sha256 manifest, parse5 for HTML, and a SQL lexer for
  PostgreSQL and MySQL. Functional comments (shebang, licence header, tool directives) are
  kept by a closed allowlist of full-body patterns.
- `.rsct.json` gains `sql_dialect` (`postgresql` | `mysql` | `none`). `/rsct-setup` asks it
  once, writes it only when valid, and backfills it on UPDATE by text splice.
- `.rsct/reports/` joins the RSCT `.gitignore` block (with a backfill); `/rsct-uninstall`
  removes the `review-comments-*.md` reports.

### Not closed — stated on purpose

- No push or merge backstop in this release: a commit made outside `rsct_request_commit`
  is not checked. The dead-code half of #62 waits for #76 and #77; `pre_merge_ack`
  `hygiene_swept` keeps covering it by attestation.
- Phase-state and the audit log are writable by a same-user agent; re-scanning the staged
  blob defeats a forged `clean` entry, not a forged unverified decision.

## [2.10.0] - 2026-09-12

The gates that decide whether a phase may be skipped stop accepting the agent's word for
it. Nothing here changes a call that skips nothing: a `code_start` or `test_start` with no
override, at a tier backed by a classification, behaves exactly as it did in 2.9.1.

### Fixed — a phase could be deleted by typing `true`, with no dialog anywhere

MEASURED against the shipped server over stdio, in throwaway repositories: in the same tool
family, **closing** a phase demanded a `dev_approval` (`rsct_phase_code_complete` with none
rejects, `reject_kind=schema`) while `rsct_phase_code_start` with
`override_verification_skip`, `override_classify_downgrade` and `override_plan_tracking` all
`true` returned `status=started` in **186 ms** — no approval, no dialog, nothing the
developer could see at the time. The same held for `override_review_skip` at
`rsct_phase_test_start`. The overrides were audit-logged, which tells the developer
afterwards and only if they look. No other mechanism covered them: the installed
`PreToolUse` hook matches `^(Edit|Write|MultiEdit|NotebookEdit)$` and never sees an MCP
call.

Every `override_*` flag now requires a `dev_approval` **and forces the OS dialog**, reusing
the posture `request-gate.ts` already applies to approvals that look auto-generated:
`trust_allowed_for` is ignored, and a machine with no dialog channel is refused
(`force_dialog_no_channel`). Several bypasses in one call ask **once**.

Deliberately breaking: a project with no dialog channel can no longer override. That is the
point — a bypass of V or REVIEW is exactly the decision that must not be self-service.
Adding the `_start` tools to `trust_allowed_for` was rejected: trust matches on the tool
name, so it would pre-authorise every code start rather than the bypass.

### Fixed — the quiet bypass that needed no flag at all

Found by auditing the fix above, before it shipped. `trivial` and `small` skip the V phase,
the REVIEW phase and plan tracking **by design**, and `spec_tier` is declared by the caller
on every `_start` call. MEASURED, with **zero** override flags: a fresh project that never
called `rsct_classify_task` started the Code phase at `spec_tier=trivial`; so did the Test
phase, skipping REVIEW; and a task classified `complex` started as `trivial` after `.rsct/`
was wiped. None of it left an override event in the audit log — the flags at least leave a
record, this left none.

Gating only the flags would therefore have closed the loud door and left the quiet one open,
which is worse than it looks: it makes the class appear closed. So the gate keys on the
**effect**, not the keyword. A tier that bypasses ceremony is refused
(`classify_evidence_absent`) unless an `rsct_classify_task` verdict is on record, read from
the audit log and phase-state together. The sanctioned flow already mandates
`rsct_classify_task` (`rules/B-architect-plan.md`), so this rejects only the shortcut. A tier
that bypasses nothing is untouched and pays no log read.

**Not closed, stated plainly:** a full `.rsct/` wipe removes the verdict with everything
else, and the agent can classify again with softer words. That residual surface is #89.
What closes here is the bypass that needed no call at all.

### Fixed — one config line could switch the whole framework off

`rsct_phase_review_complete` was the only gated `_complete` tool missing from
`TRUST_ALLOWED_TOOL_NAMES`. MEASURED: a `.rsct.json` listing it is rejected whole —
`rsct_installed: false`, `bounds_violation` — so a developer on a machine with no dialog,
trying to make the REVIEW phase completable, turned off every gate and got one stderr line.
Drift, not design: the list was created at v1.0.0, `phase-review-complete.ts` arrived later
with DX-4, the name was never in it, and `rsct_plan_authorize` **was** added when it
shipped. The enum now carries it; the fail-closed posture for genuinely unknown names is
unchanged and pinned by its own test.

### Changed — source code carries no comments

New project rule. A comment sits beside code, is never checked against it, drifts, and
becomes a confident false statement — the same failure class the framework exists to prevent
in an agent. Decisions, ADRs, anti-decisions and conventions move to their own files, and
`docs/decisions.md` is added to hold them for this repository (the framework is deliberately
not installed in itself, so it has no `documentation/decisions.md`).

317 comment lines were removed from the 10 files this release touches, and every measured
fact they carried was migrated rather than deleted. Two declarations that a linter reports as
unused are **kept**: `_KeysMissingFromSchema` and `_KeysMissingFromInterface` in
`project-root.ts` exist precisely to fail compilation, which is the case where an unused-code
tool is wrong and the call graph is right.

This also simplifies #62. Detecting a comment that disagrees with the code needed a
heuristic, and #33 measured that at 163 findings and zero true positives; "no comments at
all" makes the same check a lexical sweep with no false positives.

### Tests

1808 → **1822** passing. New coverage: each of the four overrides rejected without an
approval; rejection when the developer declines; `trust_allowed_for` ignored with no dialog
channel; one dialog for several bypasses; no dialog when nothing is bypassed; the evidence
gate at both tools; a verdict honoured from phase-state alone; and a non-bypassing tier left
alone. Two mutations confirmed the suite is not decoration: removing the `forceDialog` branch
reddens the trust-ignored test by name, and disabling the evidence gate reddens three.

## [2.9.1] - 2026-09-12

Security patch. Every one of the six open advisories is closed and `npm audit` reports
**0 vulnerabilities**. No behaviour change: nothing under `mcp-server/src/` is touched,
the tool catalog stays at **40**, and the marker schema id stays `v=1.0.0`. The only
line of `dist/index.js` that differs for reasons other than the dependency itself is
the version literal.

### Fixed

- **`fast-uri` 3.1.5 → 3.1.7** (#87) — the four HIGH advisories: IDN canonicalization
  skipped on scheme-relative references, SSRF via malformed IPv6 normalization, SSRF via
  repeated hostname percent-decoding, and host confusion via percent-encoded scheme
  normalization. This is the one bumped package that is **bundled** into the tracked
  `dist/`, so the lockfile change alone would have left the vulnerable code in the
  shipped artifact — the same trap recorded under 2.5.1. The bundle is rebuilt in the
  same PR, and the rebuild is confined to `require_utils`, `require_schemes` and
  `require_fast_uri`: 53 hunks, no other module touched.
- **`hono` 4.13.0 → 4.13.7** (#88), **`vitest` 4.1.8 → 4.1.11 with `@vitest/mocker`**
  (#90), **`nanoid` → 3.3.18** (transitively, via `postcss`), and **`qs` → 6.16.0**.
  None of these is bundled, so none ever shipped. `qs` needed forcing: `npm audit fix`
  will not move a pinned indirect dependency even when the parent's own range admits
  the fix.

### Measured — is the vulnerable `fast-uri` code reachable?

Worth recording so the next audit does not re-open it. The answer is **yes, it executes,
and no, it is not exposed** — and the first half refutes what this repository previously
assumed.

With every `fast-uri` export instrumented and the SDK's own `Ajv` configuration fed the
40 tool schemas read back from the running server: `parse` is called **81 times**, so the
code is not dead. But it is called with exactly two constant strings — `""` (80×) and
`"http://json-schema.org/draft-07/schema"` (1×). Caller-supplied values never reach it:
no RSCT tool schema declares `format`, `$ref`, `$id` or `$schema`, and the one server-side
path that would hand a third party's schema to Ajv is elicitation, which this server never
calls. A control schema declaring `$id` and `$ref` does move the counters, so the zero is
a real measurement rather than a probe that never ran.

The upgrade stands on its own regardless: one future tool declaring `format: "uri"` would
re-open the path with no signal.

### Changed

- `mcp-server/README.md` corrects the shipped artifact sizes, stale since 2.9.0:
  ~1.28 MB server, ~19 KB sanitize-permissions hook, ~152 KB edit-scope guard.

## [2.9.0] - 2026-09-10

### Fixed — the trust anchor is no longer addressed by a string the agent supplies (#92)

Every framework anchor used to resolve **down** from the `project_root` a caller passed,
while `git` resolves **up** from it to the real repository, and nothing reconciled the two.
MEASURED end to end: a real `rsct_request_commit` with `project_root` pointed at a crafted
subdirectory returned `status=committed`, moved HEAD **in the parent repository**, debited a
budget that lived in the crafted directory, and left **no trace** in the real project's audit
log. The same string made `rsct_plan_authorize` mint a 20-commit batch token on `main` that
the real root rejects.

- **The audit log and the §C anti-reuse store now resolve at the repository the mutation
  lands in.** The derivation is conditional because both one-line forms are measured wrong
  for a submodule: a linked worktree resolves to its **main** worktree (so the free-commit
  ceiling survives `git worktree add`), everything else to its own toplevel.
- **`audit.path` is contained.** A configured path resolving outside the project is refused
  and reported instead of silently honoured — measured, an absolute `audit.path` relocated
  both free-lane anchors *from the correct root*, so it survived the root binding untouched.
- **A spent `dev_approval` stays spent after `rm .rsct/approvals-seen.json`.** Consumption is
  now recorded in the append-only log as well as the store, and "already consumed" is the
  union of the two. `action_scope` and the approval timestamp are recorded; `reason` never is.
- **Every §C dialog names the repository the action affects**, and warns when that is not the
  folder the caller passed. The dialog is the one channel an agent cannot forge — it could,
  however, be aimed.
- **A `.rsct.json` that protects FEWER branches than the built-in default now says so** in the
  dialog and the audit. Narrowing stays legal and deliberate (`prompts/01-setup.md:261-266`
  documents why); what changes is that it stops being silent. The reachable form of the
  branch-protection defect needed no crafted root at all — just an edit to `.rsct.json`.
- **Existing installs are migrated.** Where the anchor relocates, a log at the old location is
  copied forward (never moved) and the migration is audited. Without it the first run after
  upgrade would have orphaned the ceiling, the `free_commit.locked` latch and the tier ratchet
  — silently unlocking a locked budget.

### Changed

- `sanitize-permissions` no longer carries its own copy of the audit-path resolver. The
  duplication was justified by *"`resolveAuditPath` sits in a module that reaches zod"*, which
  is measurably no longer true; the SessionStart bundle still contains **zero** `zod`
  occurrences (13.3 KB → 19.2 KB).
- `git.ts` exports `safeGitRead`, a re-export of its internal trimmed reader, so the timeout
  and failure-to-null contract stay in one module.

### Known limitation

**`/rsct-uninstall` and the `.gitignore` block do not yet follow a relocated `.rsct/`.** In a
monorepo package, a project nested inside an unrelated repository, or a linked worktree, the
log now lives one level up while the uninstall enumeration and the ignore block are still
project-relative — so uninstall can report the project clean and leave the file behind, and the
log can appear in `git status`. **The common case (a repo whose root carries `.rsct.json`) is
unaffected.** Tracked on **#82**; deferred deliberately because fixing it in the prompts means
a third copy of the anchor derivation, in bash, right after this release deleted a second one.

### Performance

`deriveAuditCeiling` full-scans the audit log. MEASURED: 2.1 ms at 1k lines, **15.1 ms at 10k**,
87.5 ms at 50k, 314 ms at 200k. This release adds a second scan on the approval-validation path
and, for parallel worktrees, points both at one shared log. Bounding it needs checkpoints or a
backwards read — that is **#93**'s design, not this one's.

## [2.8.1] - 2026-09-02

Two silent failures become named ones. **Nothing about the shipped product changes** —
no file under `mcp-server/src/` is touched, the tool catalog stays at **40**, and the
marker schema id stays `v=1.0.0`. A user upgrading from 2.8.0 gets identical behaviour.

What changes is what the repository can no longer do to itself. A tool module that was
never registered used to reach `main` with a fully green suite; now it fails, and so do
the three ways a module can slip past a directory scan. And the test suite, which failed
71 times on Windows for anyone whose `bash` was WSL's, now runs from PowerShell, cmd and
Git Bash alike — or, where no usable bash exists, says so once instead of 71 times.

Both issues stay **open**: this delivers one acceptance item from each, and the rest of
#83 and #78 is untouched.

### Added

- **A tool module that is not registered in `src/catalog.ts` now fails the suite
  instead of disappearing in silence** (#83, acceptance item 5). Registration in
  `catalog.ts` is what puts a tool on the wire — `index.ts` takes its whole tool surface
  from `TOOLS` and `HANDLERS` — and nothing checked it: `tool-count.test.ts` reads from
  the catalog *outward* (docs, boot log, handler lockstep), while 44 test files import
  `src/tools/*` directly. A contributor could therefore write a tool **and a fully green
  unit test for it** and ship a server that never exposes it. Measured before the fix: a
  valid unregistered tool left the full suite at 1727 passed / exit 0.

  The new `tests/unit/tool-registration.test.ts` scans from disk inward. It fails, rather
  than passing over, on the three ways a module can escape a directory scan: a
  subdirectory (`readdirSync` does not recurse), a non-`.ts` extension, and a tool
  declaration it cannot parse. The exemption list for genuine non-tool helpers cannot
  hide a tool — unparsed modules are re-checked for anything tool-shaped regardless of
  what is exempted. `CONTRIBUTING.md` and the PR template now name `src/catalog.ts` as
  the registration point.

  Scope, stated because the neighbouring gap is real: this guards **tools**. Resources
  are registered separately in `src/resources.ts` and have no equivalent check.

  Not a behaviour change: no `mcp-server/src/` file is touched and `dist/` is unchanged.

### Fixed

- **The test suite runs from any Windows shell, and an unusable `bash` is now named
  instead of producing 71 unexplained failures** (#78, comment item 5). `tests/bash/` hands bash a
  Windows path, and `bash` on `PATH` is frequently WSL's — which mounts drives at
  `/mnt/c/`, eats the backslashes, and reports "No such file or directory" for a file
  that was written correctly. Measured before: `npx vitest run` from PowerShell failed
  71 tests; the same commit from Git Bash passed. The message reads as broken prompt
  logic, and two sessions hit it on the same day.

  The harness now resolves bash rather than trusting `PATH`: on Windows it takes the
  first candidate whose `uname -s` is `MINGW*`/`MSYS*`, deriving Git Bash from
  `git --exec-path` before `%ProgramFiles%` and `PATH`. Measured after: the full suite
  from PowerShell is **1740 passed / 1 skipped**, identical to the Git Bash run.
  `RSCT_BASH` overrides the search and is treated as an instruction — a wrong override
  fails naming itself instead of silently falling back.

  When no usable bash exists, a test fails carrying the binary found, its `uname -s`,
  every candidate tried and both fixes, and the bash blocks skip instead of failing.
  (Under `RSCT_REQUIRE_BASH=1`, as CI sets it, a second test reports the same cause.)
  `assertBashPolicy`
  stopped reporting *"bash was not found on PATH"* for a bash that was found and was
  the wrong one. `canonical-source-slot.test.ts` gained the skip gate its four siblings
  already had.

  **Linux and macOS are untouched by construction**: the platform check returns the
  literal `bash` before any candidate logic, any spawn or any cache read.

  Contributor-facing only — no `mcp-server/src/` change, `dist/` unchanged.

## [2.8.0] - 2026-08-30

Six issues closed and one advanced by a stage. Most of them share a shape: a gate,
a report or a menu that **looked** like it was working. **One new tool — the catalog
goes 39 → 40** — and the marker schema id is still `v=1.0.0`.

What changes for a user: choosing **project** scope in the installer now actually
produces project scope. The `[3] Skip` option is gone, so the menu is a real binary.
A `§0` bootstrap report no longer describes state the same call just wrote, and a
corrupt `phase-state.json` stops being silently overwritten. The hygiene sweep the
rules have always instructed is now **required** by `pre_merge_ack` rather than
suggested. The V phase says what it could **not** analyse instead of returning an
empty impact set that reads as a clean bill of health. A finding now records **how
it is known**, and the developer sees the mix before approving. `rsct_audit` reports
install drift, free-commit-lane eligibility, open-phase age and stalled plans in one
read-only call. And the git-exec sites reject option-shaped values instead of handing
them to git.

**What this release deliberately does NOT claim.** #54 shipped **stage 1 of four** —
honest walk coverage. Contract consultation in the V phase, the persisted graph and
the impact-doc reconciliation are open, and #54 stays open with them. `also_explained_by`
is not validated and cannot be; the evidence class separates **kinds** of knowing, not
strengths within a kind. Four accuracy and hygiene issues found during the program were
opened rather than fixed here: #76, #77, #78, #79, plus #80.

### Security

- **The ref/remote injection class is closed on the git exec sites.**
  `execFileSync` removes the shell, but **git itself executes** the program named by
  `--exec=` and `--receive-pack=`, so removing the shell was never sufficient.
  Agent-controlled operands — including the **remote**, not only the branch — now go
  through a predicate that rejects an empty value, a leading `-`, and control
  characters, and the push argv places `--` **before** the remote rather than after
  it. A push destination is parsed as a refspec: `+` is stripped, the split is on the
  **last** colon (matching git, measured), and the resolved candidates are compared
  against the protected list.

  Precision, because an overstated security note ages badly: `+main`,
  `refs/heads/main`, `heads/main`, `main:main` and `HEAD:main` are **recognised as
  protected** — they reject without `override_protected_branch` and proceed with it.
  They were never "blocked". And the destination check defends against a
  **garbage ref** (`main:--all` creates a branch literally named `--all`, rc=0); the
  execution vectors are all *pre*-colon and it is the leading-`-` reject that closes
  those.

- **A repair to unreleased work, not a disclosure.** While reviewing the above, the
  ref-store resolution arm was found dead: `git rev-parse --symbolic-full-name --
  <x>` puts rev-parse into **echo-the-operands** mode, so the answer never starts
  with `refs/`. `branch: 'HEAD'` therefore reported `protected: false`, skipping the
  ack, the coverage check and the override — while the audit recorded it as
  unprotected. **Both the flaw and its repair were introduced and fixed inside this
  unreleased cycle; no published version ever carried it.**

### Added

- **`pre_merge_ack` gains a fourth item, `hygiene_swept`**, with a coverage check
  that cross-references the paths a merge, rebase or push actually carries. Dead
  code, leftover scaffolding and comments that no longer match the code were
  instructed by the rules and required by no phase; now they are required at the
  gate. Applies at every tier — there is no exemption. The claimed list is compared
  against `git diff --name-only --diff-filter=d <base>...<head>` — deletions are
  excluded, because sweeping a file the integration removes is incoherent — and it
  **rejects regardless of the four booleans**, with a 2,000-path cap.

- **`rsct_audit` — the 40th tool (#55), read-only, no slash command.** One call
  reports install drift, free-commit-lane eligibility (named for what it gates, not
  as "health"), the age of an open phase, and every `plan_`/`spec_` file at the root
  with its progress movement. It states its own coverage boundary in the tool
  description: **a clean report is not a clean project.** Settings drift stays at the
  commit gate rather than being restated here. Honest about one thing that surprised
  its own author: it is **not** write-free — a rejected `.rsct.json` makes the shared
  `resolveProjectRoot` append one violation entry, exactly as `rsct_status` already
  does. That is the shared resolver's behaviour, disclosed rather than hidden, and
  the consequence for the free-commit lane is tracked in #80.

- **A finding records how it is known (#75).** `evidence` is `measured` (the command,
  an output excerpt, and **what else would produce that same output**), `reported`
  (the source, and whether it was checked against a commit or a working tree), or
  `hypothesis` (how to falsify it). It is **optional at the door**: omitting it is
  never a rejection — the finding counts as `unrecorded` and the developer sees the
  mix ("12 findings, 11 of them hypotheses") **before** approving. Absent, malformed
  or unrecognised degrades to `hypothesis`, **never to fact**. What is rejected is an
  inconsistent claim, such as `measured` with no command. Two mechanisms, because the
  phases differ: the V phase has no agent-declared channel, so it classifies its own
  findings from a static source-to-class table; REVIEW takes evidence from the agent.
  Findings also carry `head_sha` + `observed_at`; a moved HEAD is **marked, never
  rejected**, because committing the fixes you found is the normal case.
  **Not claimed:** nothing validates whether `also_explained_by` is honest, and the
  tool description says so rather than implying a guarantee.

- **The V phase answers adjacency from the contract graph (#54 stage 2 groundwork,
  shipped with #75).** A declared path matching a surface this app produces raises a
  `breakage` finding naming the declared consumers, classed `measured`. It is a no-op
  in four states — no universe, no `contracts.json`, oversized, unreadable — and all
  four are reported. `contracts.json` is hand-written and no installer creates it, so
  an empty graph is the **default** state of every universe: "nothing adjacent depends
  on this" must never read like "nobody ever wrote the file".

### Fixed

- **The MCP scope menu recorded a choice it never applied (#73).** Only `[1]`
  acted, so choosing **project** left user scope effective and masking it. Both
  switch directions now take effect, installed projects are corrected
  automatically, and the menu is a real binary — `[3] Skip` is gone, a typed `3` is
  handled, and a legacy recorded `skip` is honoured rather than silently reinterpreted.
  Uninstall now also scrubs the project MCP approval from
  `.claude/settings.local.json` by value, dropping the key when the array empties and
  the file only when nothing else remains — previously the approval survived,
  un-ignored, and silently re-granted on the next install.

- **A `§0` bootstrap report described state the call had just written (#53).** The
  marker is now **evaluated before it is stamped**, so the report describes the
  session on entry. `rsct_phase_abandon` and the `§0` stamp no longer discard
  unrelated state — **on the bootstrap stamp path**; four other writers in
  `phase-scope.ts` still rebuild an empty object from an unreadable state and are
  tracked in [#77](https://github.com/raphaelfnds/rsct-framework/issues/77).
  A consequence worth knowing: a project with a corrupt `phase-state.json` now
  **stops refreshing** `bootstrap_at` until the file is repaired or deleted, and the
  hint names the file and says deleting it is a safe recovery.

- **The V phase reported a blast radius without saying what it could not analyse
  (#54, stage 1).** The reverse-dependency walk now reports what it failed to
  resolve. The remaining accuracy gaps — the NodeNext resolver, and a partial
  under-report emitting no hint at all — are tracked in
  [#77](https://github.com/raphaelfnds/rsct-framework/issues/77).

- **One test file never adopted the suite's timeout convention**, so a varying
  subset of it failed under load while every other bash-spawning file annotated
  `60_000`. Measured: `T8` at **5,091 ms on an idle box inside a full suite** and
  **11,018 ms under load**, against a 5,000 ms budget — the file did not need
  contention to fail, only to run inside a suite. `testTimeout` is now suite-wide at
  `60_000`, with `hookTimeout: 30_000` because hooks are budgeted separately and a
  suite-wide `testTimeout` never reached them. Separately, both bash harnesses called
  `execFileSync` with **no timeout at all**: a synchronous body is never interrupted,
  only failed retroactively, so a child that never exits hung the run rather than
  failing it — no value of `testTimeout` could have helped.

- **The plan metadata table had two rows nothing parsed (#57).** `Slug` and
  `Last update` were written by the template and read by no one. They now reach
  `listPlans()` as `declared_slug` and `last_update`. The name is the guard: a plan's
  real `slug` comes from its filename and is what the plan-authorization token
  validates against, so a developer-written table row can never reach that path.
  Recency has exactly one source — the file's mtime — and the output says so
  (`plans_ordered_by: 'plan_file_mtime'`).

- **A tool could be added and silently omitted from the server.** `TOOLS` and
  `HANDLERS` moved out of `src/index.ts` into `src/catalog.ts`, because importing
  `index.ts` boots a stdio server and no test could therefore read the real catalog.
  A new `tool-count.test.ts` now pins the six documentation sites, the arithmetic
  line and the boot-log name list against it, so a stale count fails CI by name
  instead of rotting quietly across releases.

- **Six statements an agent acts on inside a user's project were wrong.** The
  installer wrote an absolute `mkdir -p "$(pwd)/.claude"`, undoing a documented fix
  for UNC project roots (`//wsl.localhost/...`), where walking the mount root is
  hostile. The knowledge-graph template promised **seven `rsct_capture_*` tools that
  never existed** — shipped into every project since v1.0.0. `§D` claimed one
  cross-checked ack item and contradicted itself four lines later. The `files_swept`
  recipe omitted `--diff-filter=d` and never said the range differs per operation.
  And uninstall showed the developer a consent table that never named
  `.claude/settings.local.json`, a file it removes.

## [2.7.5] - 2026-08-21

Four things that were quietly wrong on every run. Patch: no new tool, no new phase,
tool count unchanged at **39**, marker schema id still `v=1.0.0`.

What changes for a user: re-installing no longer resets the MCP scope you chose.
Press Enter — or run `RSCT_ASSUME_YES=1` — and a recorded `project` or `skip` now
survives, where it previously became `user` with nothing on screen and nothing in
`git status`, because the state lives in `~/.rsct/`. Reset deliberately with
`rm -f ~/.rsct/mcp-scope`.

The other three are smaller and equally silent: the installer stopped calling
`docs/` an unfamiliar directory on every run, the test suite can now run from a
linked git worktree (the workflow `rules/` recommends for parallel work), and the
one populated example stopped teaching an inverted documentation layout.

### Fixed

- **A re-install silently reset a recorded MCP scope to `user` (#71).**
  `scripts/install.sh` wrote `~/.rsct/mcp-scope` in three branches and never read
  it back — the menu default was the literal `1`. Pressing Enter, or any
  `RSCT_ASSUME_YES=1` run, rewrote a recorded `project`/`skip` to `user`, with no
  warning and nothing in `git status` to notice: the state lives in `~/.rsct/`.
  A repo could then sit for weeks with its committable `.mcp.json` unmaintained
  by `/rsct-setup` while everything reported healthy.

  The menu now derives its default from the recorded value, an empty reply
  resolves to that default instead of falling through to `user`, and the
  branch verdicts say "kept" rather than "selected" when nothing was chosen this
  run. A marker the mapping does not recognize (a stray space, a different case,
  a UTF-8 BOM — the #29 class) is announced as unrecognized instead of being
  offered for "keep", and a mistyped reply that replaces a recorded scope now
  says so instead of overwriting in silence. Reset with
  `rm -f ~/.rsct/mcp-scope`.

- **The test suite could not run green from a linked git worktree.**
  `status.test.ts` asserted a literal `is_worktree === false` over a fixture that
  lives inside the repo, so the assertion inverted as soon as the suite ran from
  a worktree — which `rules/C-reauthorize.md` and `rules/B-architect-plan.md`
  actively recommend for parallel work. The hint is now tied to the actual state,
  which is also strictly stronger: it catches a hint firing outside a worktree
  and one failing to fire inside one.

- **`install.sh` warned that `docs/` was "unfamiliar" on every install**, asking
  the dev to edit the installer. `docs/` is read on GitHub, not shipped to
  `~/.rsct/`, so it joins the known non-runtime list.

- **The `java-spring` example had its `auth` module and impact docs swapped** —
  `modules/auth.md` held `# Impact: auth` and vice versa, and the cross-link
  pointed at itself. The `tenant` pair beside it was already correct. It is the
  only populated example, so it was teaching the inverted layout.

## [2.7.4] - 2026-08-16

The onboarding detector's verdict on a project that is not set up yet. Patch: no new tool,
no new phase, tool count unchanged at **39**, marker schema id still `v=1.0.0`.

What changes for a user: installing RSCT in a project that sits next to its organization's
universe now offers to **link** it, where it previously offered to create a second universe
over applications the first already governed.

### Fixed

- **A fresh project sitting beside its org's universe was told to create a second one (#65).**
  `getUniverse` early-returns on a null config, so before `/rsct-setup` writes `.rsct.json`
  there is nothing for the resolver to key on and `universe.available` is false by
  construction — which made `offer-link-existing` unreachable exactly when it was needed.
  The detector inferred the org correctly and listed the sibling apps, then walked past the
  universe next to them and recommended creating another one over apps the first already
  governed.

  `resolveUniverseRoot`'s candidate list is now shared with a new discovery primitive, so
  the name-derived paths have one definition instead of two that can drift. The result is
  reported on `discovered_universe_path`; `universe.available` and `universe.local_path`
  keep meaning strictly "what the resolver returned", so no existing field changes meaning.

  Two things the review changed: the org-blind `../universe` is excluded from discovery,
  because claiming it for a project whose identity is only inferred would adopt another
  org's directory; and discovery keeps the resolver's raw-org basename, without which an
  `acme-23` org beside `acme-23-universe` was still missed — the reported bug, unfixed.

## [2.7.3] - 2026-08-15

A slot the installer reserved and the linker never filled, and the two excisions that
could delete the rest of the file while reporting success. Patch: no new tool, no new
phase, tool count unchanged at **39**, marker schema id still `v=1.0.0`.

What changes for a user: linking a project to a universe now fills the section
`/rsct-setup` reserved, instead of adding a second one above the document's own title;
uninstalling removes the placeholder instead of leaving it behind with an instruction to
run a command that no longer exists; and no excision can truncate a `CLAUDE.md` whose
markers were hand-edited.

### Fixed

- **`/rsct-setup` reserved a slot in `CLAUDE.md` that `/rsct-universe` never filled (#66).**
  The template wrote a `## 0. Canonical architectural source` placeholder; the link step
  anchored its insertion on the `RSCT_APP` header line — which lands the block **above the
  document's own H1** — and emitted the heading *unnumbered*, so its CREATE/UPDATE probe
  could never match the slot it was supposed to replace. A linked project ended up with two
  headings and a surviving `<TODO>`. The reporter had to run the prompt against its own
  instructions to get a correct file.

  The placeholder now carries its own marker pair, `RSCT-CANONICAL-SOURCE-SLOT-BEGIN`/`-END`,
  and linking **replaces it in place**. The name is deliberately not a substring of the real
  marker: `06-universe.md` decides "is this project linked?" with a byte match on
  `RSCT-CANONICAL-SOURCE-BEGIN`, so reusing the real pair made every freshly installed
  project read as *already linked* and put the "universe exists, project not linked" state
  permanently out of reach. Measured before it shipped.

  Linking resolves four states rather than two, so a project installed **before** this
  release — whose placeholder carries no markers — is migrated instead of having a second
  section appended to it.

- **`/rsct-uninstall` left the placeholder behind, dead command included (#66).** On a
  project that was never linked, neither the section loop nor the canonical-source excision
  matched the placeholder, and the "delete `CLAUDE.md` if only the header remains" branch
  could not fire *because the placeholder was still in it*. Both the marked slot and the
  older unmarked form are now removed with the sections — not behind the canonical-source
  scope question, which a dev who never linked a universe would rightly decline.

- **Two excisions could destroy a developer's `CLAUDE.md` (#66).** `sed '/BEGIN/,/END/d'`
  with an unmatched closing address deletes to **end of file**, and the check that followed
  asked only whether the markers were gone — which a truncation makes trivially true.
  Counting the markers is not enough either: a file whose `END` precedes its `BEGIN` counts
  one of each. Both sites now validate pairing in a single `awk` pass and refuse to touch a
  file whose markers are unpaired, while correctly handling more than one well-formed pair.

- **Five shipped templates named commands `install.sh` deletes (#66).**
  `doc-templates/CLAUDE.md.template` pointed at `/rsct-canonical-source`, landing it in every
  freshly installed project; three `universe-templates/` files pointed at
  `/rsct-init-universe`, and those are rendered into every universe repo. The v2.6.1 sweep of
  27 legacy references reached the prompts and the docs but not the text the framework writes
  **into** a project. A guard now walks every shipped directory, `universe-templates/`
  included.

No new tool (catalog unchanged at **39**), no new phase, marker schema id still `v=1.0.0`.

## [2.7.2] - 2026-08-08

One parser left behind by an earlier fix, and the contract it disagreed with. Patch:
no new tool, no new phase, tool count unchanged at **39**, marker schema id still
`v=1.0.0`. What changes is that the framework now states **one** shape to write where
it previously gave three answers, and that a corpus which cannot be read is reported
as unknown rather than counted as empty.

### Fixed

- **The anti-decisions parser was the pre-#49 regex, character for character (#58).**
  `AD_HEADING` still demanded `###`, an em dash or hyphen, and whitespace on both
  sides of the separator — months after its sibling was widened for exactly that
  defect. The two now share one separator definition in `lib/markdown.ts`, so they
  cannot drift apart again.

  The root cause was the contract, not the regex. The framework instructed one shape
  and parsed another: `feedback_adr-autolearning.md` called the format **"free-form"**,
  the template prescribed `### AD-NNN — <title>`, and §H — the surface always in
  context — said nothing at all. §H now states the heading, and only the heading; the
  template keeps sole ownership of the entry schema, because §H has already drifted
  from it once on the ADR side (it omits `**Status**`/`**Tags**`, which
  `rsct_get_decisions` filters on). A guard test binds the rule and its memory entry
  together, the way the §D pair was bound after the same kind of drift.

  Two silent zeros close with it, and they mattered more here than for `decisions.md`:
  nothing upstream reads anti-decisions — `rsct_load_context` covers the sibling and
  not this file — so an unreported miss was the last word anyone got. A corpus that
  exists but cannot be read, or that mentions ids yet yields no entry, is now reported
  by `rsct_check_premise` and by the V-phase checklist. That checklist used to close
  the phase with "found no findings to surface against the available corpus" over a
  file it had never opened.

- **A `rsct_check_premise` hint claimed the answer "defaulted to proceed" when it had
  not.** The recommendation is computed from both corpora, and an anti-decision hit
  returns `conflict` with no `decisions.md` present at all — so on that input the hint
  contradicted the field beside it and the anti-decision warning below it, in the same
  array.

## [2.7.1] - 2026-08-08

Four inconsistencies a field test found in the text the framework ships, and in the
one parser that reads a project's decision history. Patch rather than minor: no new
tool and no new phase — `/rsct-setup` gains a single targeted line removal inside an
existing `.gitignore` block, and three rule sections plus two memory entries stop
contradicting the code that enforces them. Marker schema id stays `v=1.0.0`; tool
count unchanged at **39**.

### Fixed

- **§B pointed at a template path that does not exist inside a project (#52).**
  `rules/B-architect-plan.md` and the plan-tracking memory entry told the agent to
  build `plan_<slug>.md` from `doc-templates/plan_slug.md.template`, written as if it
  were project-relative. `scripts/install.sh` copies the templates to `~/.rsct/`, and
  `/rsct-setup` never places `doc-templates/` in the target repo, so the path resolved
  to nothing — while `plan_<slug>.md` is a hard gate for `standard`/`complex` work.
  Every template reference in `rules/` and `memory-templates/` now carries the install
  root, with the source-clone form spelled out in §B and in the plan-tracking memory
  entry, and a unit guard fails if a bare project-relative reference to a template
  file reappears in `rules/` or `memory-templates/`.

- **§B taught the one command that defeats its own default (#51).** The retention
  paragraph gitignored `plan_`/`progress_` and then handed the dev
  `git add --force`, guarded only by prose plus a post-hoc push/merge advisory — no
  code path inspects the index. §B now states the model once: `plan_`/`progress_` are
  never committed, and `spec_<slug>.md` is the durable artifact under
  `plan_file_retention: documented`. The instruction is gone from all eight surfaces
  that ship into a project, including the comment inside the generated `.gitignore`
  block. That block is write-once — the update path backfills individual lines and
  never rewrites the body — so `/rsct-setup` now also **removes** the three stale
  comment lines from an existing block when they are still verbatim as shipped. A
  dev-edited comment does not match and is left untouched.

- **§D named two protected branches while `.rsct.json` shipped four (#50).** The rule
  text said `main` and `test`; a second passage in the same file said `main`, `test`,
  `dev`; and the config setup writes declares `main`, `master`, `test`, `dev` — three
  lists for one concept, with `master` named nowhere in the rule a dev actually reads.
  §D now defers to `protected_branches[]` (plus `protected_patterns_extra`) rather than
  naming branches. `rsct_status` and `rsct_load_context` had the matching defect on the
  code side: both reported the raw config key while every §C gate used
  `effectiveProtectedList()`, so an installed project that omits the key reported *no*
  protected branches while four were being enforced. Both now report the enforced list;
  a project with no `.rsct.json` still reports none. The branch-protection **memory
  entry** carried the same two superseded enumerations and was corrected with §D —
  it is the copy that reaches installed projects and is re-read at every session
  start, so fixing only the rule would have left the contradiction where it is
  actually applied. A guard test now pins both files against naming a fixed pair.

- **The decisions parser accepted exactly one heading shape, and reported zero in
  silence (#49).** `rsct_load_context` returned `adrs_count: 0` on projects holding
  dozens of ADRs: the regex demanded `###`, an em dash or hyphen, and whitespace on
  *both* sides of the separator. A file using `##`, a colon or an en dash parsed to
  nothing — indistinguishable in the output from a project that has no decisions,
  while §B mandates reading that file before formulating options. Headings now parse
  at `##` or `###` with `—`, `–`, `-` or `:` as the separator, premises included, and
  a file that has content but yields no entry is **reported** by `rsct_get_decisions`
  and `rsct_load_context` instead of returning a clean zero. The section terminator is
  deliberately unchanged: both heading branches already `continue`, so a `##` entry
  cannot terminate itself, and relaxing it would stop a trailing `## Out of scope`
  from closing the last entry in any file written without `---` separators.

  Widening the parser rather than migrating the files was the deliberate choice:
  `rules/H-adr-learning.md` makes decision history **append-only** ("Never rewrite an
  existing ADR"), so rewriting dozens of headings in every field project would have
  been exactly the rewrite the rule forbids — and would not have stopped the next
  project from adopting a different shape.

  Two related silent zeros close with it: a `decisions.md` that exists but **cannot be
  read** (a directory at the path, a permissions or lock error) is now reported instead
  of returning zero entries, and the "could not parse" warning is raised only when the
  file actually mentions something id-shaped, so a scaffold holding nothing but section
  headings stays quiet rather than warning on every bootstrap.

### Known issues

- `/rsct-setup`'s `documented` → `ephemeral` switch does not self-heal. The CAP-16
  backfill that would restore the `spec_*.md` ignore line is gated on an unanchored
  `grep -qF "spec_*.md"`, and a comment the block itself emits carries that literal, so
  the guard never lets the backfill run. Found while removing the `--force` advice from
  the same block; the misleading comment claiming otherwise was corrected, the defect
  itself is untouched.

## [2.7.0] - 2026-08-05

Two silent failures, both in mechanisms built to make drift visible — and both of
which had been quietly reporting that everything was fine. Minor rather than patch
because `/rsct-setup` gains a behaviour it did not have: it can now refresh the
governance sections of your `CLAUDE.md`. Marker schema id stays `v=1.0.0` (the new
field is additive); tool count unchanged at **39**.

### Fixed

- **The installer wrote a docstring where the version belonged (#44).** `version.ts`
  opens with a docstring that *mentions* `RSCT_MCP_VERSION`, so the unanchored grep let
  `head -1` take the prose line — which has no single quotes, so the `sed` substituted
  nothing and the whole sentence went into `~/.rsct/VERSION-CODE`. Both sides of the
  drift comparison read that file, so they matched byte for byte on every run and the
  code axis reported `same` forever. That axis exists precisely so a code-only change
  cannot hide, and it was the thing hiding it.

  The capture is now anchored on the declaration and uses `sed -n …p`, which prints
  only lines that actually carry a quoted value — two independent defences; reverting
  either alone still yields the right version, reverting both reproduces the bug.
  **Both** sides of the comparison gained `tr -d '\r'`: a CRLF marker, reachable by
  copying `~/.rsct` between machines, made `"2.6.1\r" != "2.6.1"` and reported drift on
  every run — the same bug inverted, and invisible on Git Bash, which strips the CR in
  command substitution. The code axis also gained the numeric guard the protocol axis
  already had, and a pre-fix marker now reports `unreadable` rather than announcing
  drift to a dev whose code never moved.

- **`CLAUDE.md` rule sections stopped being frozen forever (#45).** Phase 2 said
  "never overwrite `present-en` content", so once a section was in English its body
  never changed again — a rule edit in `rules/X-*.md` reached no installed project.
  Measured taking a real 2.3.0 install to 2.6.1: three rule files had changed and none
  propagated, leaving a `CLAUDE.md` that actively contradicted the binary enforcing it
  (§C documented a fixed 15-line commit cap while the MCP read
  `commit_message_max_lines` from `.rsct.json`). It was silent, too: Phase 4.4
  restamps `.rsct.json rsct_version` on every run, so the one field a dev would check
  reported "current" while the bodies stayed old.

  New Phase **4.3b** reconciles the nine sections, under one invariant: **a body is
  rewritten only when its authorship is provable** — its hash matches the marker, or
  it already matches the shipped rule. Anything unproved is preserved and reported.
  Authorship is never inferred from `source=`, from `rsct_version`, from `v=`, or from
  the absence of a hash.

  Section markers gain `sha256-body=`. This is additive: the marker schema id stays
  `v=1.0.0`, and the uninstall excision — which matches by prefix and never anchors on
  `-->` — is unaffected (now pinned by a test rather than reasoned about).

  Migration needed no release history, which the issue assumed impossible. `~/.rsct/`
  holds exactly one generation (`install.sh` does `rm -rf` then `cp -r`), so no
  previous rule bodies exist on the machine — but `body == currently shipped rule` is
  provable with zero history, and on a real upgrade that holds for most sections. The
  hash is stamped at that moment, free and silent. Measured against a real 2.3.0
  install, a classifier carrying no historical data resolves 9 of 9 sections
  correctly.

  Two guards, both mutation-verified:
  - `SECTIONS_TO_ADOPT="__all__"` is a bulk shortcut for legacy hashless sections and
    **cannot** overwrite a body the hash proves the dev edited; that costs an explicit
    section id.
  - `source=` is a whitelist (`inserted`, `migrated-from-ptbr`). Step A option 2b
    wraps the dev's OWN prose in markers, so its body never matches canonical — a
    classifier without the whitelist would auto-UPDATE and destroy it.

  One measurement worth recording: three sections on that real install differed from
  their rule by **exactly one trailing blank line**, an artifact of the agent pasting
  the body. The canonical form therefore drops trailing blank lines on both sides;
  without it those three read as drifted and raise false alarms.

  Cross-OS note for future work: `§` is U+00A7, **two bytes**. Inside a bracket
  expression `[§]` decomposes into "one byte, c2 or a7" and matches nothing, silently,
  on grep 3.0, sed 4.9 and gawk 5.0. Every match in 4.3b is byte-literal (`grep -F`,
  awk `index()`); the splice runs through `node` with `String.fromCharCode(167)`,
  which also removes the Darwin/GNU `sed -i` branch.

## [2.6.1] - 2026-08-05

### Fixed

- **`/rsct-universe` stopped halfway.** It replaced `/rsct-init-universe` and
  `/rsct-canonical-source` with one entry point, but state B — no universe found —
  only ran the create engine. The dev ended up with a universe and an **unlinked**
  project, and had to run the command a second time to reach state C and link. One
  command doing one of the two things it unified is the thing it was meant to fix.

  State B is now the chain `01-setup` already used for its guided flow: create,
  verify `.universe.json` is actually on disk at the reported path, then link. A
  creation that aborted or was declined stops the chain rather than writing a
  `universe.local` that points at nothing.

- **The framework told the dev to run two slash commands it deletes.**
  `scripts/install.sh` removes `rsct-init-universe.md` and
  `rsct-canonical-source.md` — `/rsct-universe` replaced both — but 27 places
  still pointed at them. Nine were runtime hints in the MCP server:
  `rsct_get_universe`, the topology check and the onboarding detector all
  answered "no universe is linked" with "run `/rsct-canonical-source`". That is
  the text an agent acts on, so it mattered more than the prompt prose did.

  The replacement is not uniform, which is why it was not a search-and-replace.
  Where a prompt EXECUTES another prompt, pointing at `/rsct-universe` would
  substitute a decision already made for a fresh probe of the environment — the
  dispatcher picks between four routes, and `01-setup`'s guided chain already
  knows which one it wants. Those now name the file (`prompts/04-init-universe.md`),
  the way `06-universe.md` always did. Dev-facing text gets `/rsct-universe`;
  field-ownership notes name the prompt that owns the field.

  Untouched: `06-universe.md`, `README.md` and `docs/commands.md`, which name the
  old commands to say they were replaced, and `install.sh` /
  `uninstall-framework.sh`, which name them to remove them.

## [2.6.0] - 2026-08-04

Two things stop being silent. The update check consults by **default**, and declining
a release is per version instead of permanent silence (#38). And the V and REVIEW
phases stop being completable by answering nothing — every finding they raise now
needs a decision (#40).

Marker schema id stays `v=1.0.0`; tool count unchanged at **39** — the decline
channel is two parameters on `rsct_status`, and REVIEW's baseline is a parameter on
the phase tool it already had, so neither addition is a new tool.

### Changed

- **The update check is now opt-OUT.** It used to fuse two unrelated decisions into
  one flag: *may I ask GitHub* and *do you want this release*. `consent` defaulted to
  `"no"`, and `/rsct-setup` wrote that literal `"no"` whenever the question went
  unanswered — so a dev who never answered never heard that a release shipped,
  security patches included. Consent absent now means consult; only a recorded choice
  turns it off. Nothing about the request changed: unauthenticated GET, 24h cache,
  fail-silent, suggestion-only, no download.
- **A decline is per release.** `rsct_status` accepts `decline_update:"v2.6.0"` — that
  release is never raised again, a newer one asks once more, declines accumulate.
  Only the release currently on offer can be declined; any other tag is rejected and
  nothing is written, so a mistyped or pre-emptive decline cannot silently swallow a
  future patch.
- **`update_check:"on"|"off"` is the opt-out switch**, plus `RSCT_UPDATE_CHECK=off`
  for the environment — the only form that applies before a session exists (CI,
  headless, a machine that must never emit the request). A recorded `"no"` is never
  overwritten; the framework says in up to three sessions that the setting exists and
  is reversible, in wording true both for a deliberate refusal and for an unanswered
  prompt. A machine that never decided gets the same bounded treatment for the
  posture itself: what the check sends, and how to switch it off.
- **`/rsct-setup` Phase 4.9 no longer asks and no longer writes** — it prints what the
  check does and how to turn it off. Reading the cache from bash could not be made
  portable (BSD `grep` reads `\s` as a literal `s`; `grep` is line-oriented while the
  value may sit on the next line), and `rsct_status` already reads it properly.

### Fixed

Two defects that were live in v2.5.1 for anyone who had consented, both found while
auditing this change:

- **A failing network retried on every call.** A non-2xx or a throw never advanced
  `last_checked`, so the cache stayed stale forever: an offline machine, or one behind
  a rate-limited shared IP, attempted one 2s-timeout request per `rsct_status` instead
  of one a day. Attempts are now stamped separately from successes, and an in-process
  memo bounds them even when the cache cannot be written at all.
- **A clock in the future froze the check permanently.** `now - last > TTL` is false
  when `last > now`, so one timestamp written under a wrong clock (VM restore, dual
  boot) silenced every subsequent release, security patches included. A future stamp
  now counts as stale.

Four more were risks this redesign would have introduced, closed before it shipped
rather than after — recorded because the reasoning is load-bearing for the module:

- **A refresh could have erased a decline.** `backgroundRefresh` rewrote the file from
  a snapshot captured before its `await`. Harmless while the file held nothing worth
  losing; with declines and consent in it, a decline recorded during the request would
  vanish moments after the dev was told it was saved. It re-reads after the await and
  merges by spread, so fields written by a concurrent session — or by a different
  rsct-mcp version sharing the machine-global cache — survive.
- **An unreadable cache would have become consent.** Absent, corrupt and `EACCES` all
  collapsed to `null`, which was fail-safe under opt-in and would have meant "consult"
  under opt-out: a transient file lock could have fired a request the dev forbade and
  then overwritten their recorded choice. The read is tri-state and fails closed.
- **`consent !== 'yes'` had to stay the test, not `=== 'no'`.** Hand-editing the file
  is the only opt-out shipped versions have, so `"No"`, `false`, `0` and `null` must
  all keep meaning off. Only an *absent* setting consults.
- **The notice could have nagged forever or vanished unread.** It travels as a
  `hints[]` string the agent may never relay, and a flag written on generation is
  spendable with nobody having read it; on a read-only `$HOME` the write fails
  silently and "shown once" fires on every call. It is a bounded counter, emitted only
  when the increment actually persisted.

### Fixed — the V and REVIEW phases can no longer be closed by answering nothing (#40)

Both phases took `findings_actions[]` and nothing checked it. `phase-verification-complete`
counted the entries and wrote one audit line each; it never compared them against the
findings the checklist had stored one step earlier — even though those findings are
right there in phase state at that moment. So a V phase that raised five problems
closed cleanly on `findings_actions: []`, and closed just as cleanly on five invented
ids, which then landed in `.rsct/audit.log` as decisions about findings that never
existed. That log anchors the free-commit ceiling.

- **Coverage.** Every finding the phase raised needs an action, or completion is
  rejected. This is what makes the phase bind.
- **Id validation.** An id that is not in the stored baseline is rejected rather than
  logged. Duplicates too — two actions for one finding is not a decision. A declared
  set that reuses an id is refused at `_start`, before it is stored: coverage counts
  distinct ids, so one action would otherwise close several findings and leave the log
  recording a single decision for all of them.
- **Cross-spec.** A stored baseline whose `spec_ref` differs from the phase being
  completed is refused. Without it, a re-plan could be completed by answering the
  previous spec's findings — which then pruned them, losing the work they tracked.
- **Run identity.** `_start` returns a `findings_run_id`; echo it at `_complete`. Ids
  are sequential, so re-running `_start` over changed inputs renumbers them, and an
  answer set prepared from the earlier run could otherwise be re-applied to whatever
  now shares an id. (Content-derived ids were tried first and abandoned: the finding
  type has no `path`, all three `gap` findings share one `affected_paths` with a title
  taken from the matched entry rather than the claim — so two claims hitting one
  anti-decision would collide into a single id — and `breakage` titles embed live
  importer counts, so they move whenever the graph does.)
- **REVIEW gets a baseline.** `rsct_phase_review_start` accepts `findings[]` — what
  the review actually surfaced — and the same rules then apply. It closes "I raised
  five problems and completed the phase answering none". It does **not** close an
  agent that declares nothing; nothing can, absent a mechanical producer, and #33
  measured why building one is not viable today. The docs say so rather than implying
  a stronger guarantee.
- **Rejections are recoverable.** A findings-gate rejection returns `open_findings`,
  and `rsct_phase_status` now lists them too. Nothing in the framework used to expose
  the stored ids — only a count — so a resumed session's sole route back was
  re-running `_start`, which rewrites the very baseline it is being measured against.
  Both `_start` tools now also return the `findings_run_id` they tell you to echo, and
  return `null` for it when nothing was persisted — a receipt for a baseline that does
  not exist would have the agent answer against nothing.
- **Discarding a declared set is audited.** Re-running `rsct_phase_review_start`
  without `findings[]` clears the previous set, which is the one move that makes the
  gate fail open again. It now emits `review.findings_replaced` with the discarded
  ids, so the log can tell "a review that found nothing" from "a review that erased
  five findings".
- **Fail-open, deliberately.** No usable baseline — absent, empty, `null`, not an
  array, or elements without ids — skips every check. An unreadable baseline must
  never make a phase uncompletable, and these handlers have no try/catch around their
  state reads.
- **The test gate learned the invariant.** A completed review has no pending findings,
  because `_complete` prunes them. Findings sitting alongside a `completed_at` mean an
  older binary stamped it (the global `rsct-mcp` is a symlink to a worktree, so
  checking out an older branch swaps it in) — the gate now rejects instead of passing.

Two traps found while implementing, both avoided rather than shipped: routing
`review_start` through `stampReviewDecision` would have fabricated `decision: 'no'`,
which `evaluateReviewGate` reads as `bypassed_declined` — starting the review phase
would have disarmed the review gate. And hand-rolling the transition to get a second
write would have copied `verification_start`'s guard, which omits the stale-label
exception and would have regressed #15. `startPhaseGeneric` takes an optional state
patch instead: one write, no duplication, guard untouched.

### Added

- `RSCT_UPDATE_CHECK=off` kill switch, honoured before the cache is even read — also
  what keeps the test suite off the network and out of the contributor's real
  `~/.rsct`. The two `rsct_status` switches still record to disk while it is set, and
  report that the environment overrides them rather than claiming an effect.
- An agent-side protocol for the hint, in three places because one is not enough:
  the `rsct_status` tool description (reaches every install with no reinstall),
  `memory-templates/feedback_session-bootstrap.md` (reaches already-installed
  projects on the next `/rsct-setup`), and `rules/0-session-bootstrap.md` (new
  installs). Without it the hint was something an agent could read and drop, spending
  a bounded notice nobody ever saw.
- A zod ↔ exposed-`inputSchema` parity test for `rsct_status`. There was none, and the
  hand-written schema is what MCP actually exposes: a parameter added to zod and
  forgotten there ships green and completely inert.
- `README.md` and `docs/commands.md` now state what the check sends, when, where it is
  cached and the three ways to turn it off. They did not mention it at all before —
  including the fact that the `User-Agent` carries the running version, which is why
  the wording is "no project data, no code, no telemetry" rather than "nothing".

## [2.5.1] - 2026-08-04

Security patch. No behaviour change to the framework itself; the marker schema id
stays `v=1.0.0` and the tool count is unchanged at **39**.

### Fixed

- **Five `git` bypass forms escaped the poison-pill detector** (#32), including
  the wildcard `Bash(git -C:*)` which authorises every subcommand. Every pattern
  assumed `commit|push|merge` sat immediately after `git`, but git accepts global
  options first — and `git -C <path> commit` commits in ANOTHER repository, which
  escapes both §C and the project-scoped reasoning the rest of the framework
  relies on. The patterns now allow a run of global options (`-C`, `-c`,
  `--git-dir=`, `--work-tree=`, `--exec-path=`, `--namespace=`, and the flag-only
  ones) between `git` and the subcommand, with quoted arguments so a Windows path
  with spaces cannot slip past.
- A pre-existing false positive found while fixing the above: `commit` also
  matched `commit-graph`, since a hyphen is not a word character. `git
  commit-graph`, `git merge-base` and `git merge-tree` are read-only and were
  being stripped. The subcommand anchor is now `(?![w-])`.
- All four open Dependabot advisories cleared (2 HIGH, 2 MEDIUM) — `fast-uri`
  3.1.5, `ip-address` 10.4.0, plus `@hono/node-server` 2.1.0, `hono` 4.13.0 and
  `body-parser` 2.3.0 via `npm audit fix`. Lockfile only; no `package.json`
  change. Done by hand rather than by merging the Dependabot PRs because
  `fast-uri` is BUNDLED into the tracked `dist/`, so a lockfile-only change
  leaves the vulnerable code in the artifact users install — which is exactly
  why CI rejected PR #35.

## [2.5.0] - 2026-08-01

Eight backlog issues closed in one pass. Backward-compatible except for one
deliberate behaviour change (the free-commit lane, below); the marker **schema id
stays `v=1.0.0`** (frozen) and the tool count is unchanged at **39**.

### Added

- **The versioned `.claude/settings.json` finally has an owner** (#17). Claude
  Code appends approved permissions to that file on its own: the agent did not
  write them and truthfully says so, the dev did not either, so nobody stages
  them and the file sits permanently dirty — while RSCT, which governs it, had
  nothing to say about its most frequent mutation. The SessionStart sanitizer now
  records a post-scrub baseline (a `settings.baseline` audit event, not a new
  file under `.rsct/`), and `rsct_request_commit` reports any later unstaged
  divergence, listing the new `allow[]` entries verbatim with three ways out:
  stage it, move it to `settings.local.json`, or discard it. It picks none of
  them — auto-committing entries nobody reviewed would be worse than the state it
  fixes — and it stays silent about a file you already staged, because staging IS
  the ownership the check exists to establish.
- **REVIEW has somewhere to record what it found** (#19).
  `rsct_phase_review_complete` takes `findings_actions[]` and returns an
  `actions_summary`; `action="block"` rejects with `block_actions_present` BEFORE
  the §C dialog, and one `review.action` audit entry is written per finding —
  only on an approved completion, since the log records decisions, not attempts.
- **The enforcement-down advisory reaches push, merge and the OS dialog** (#25).
  It previously travelled only through `hints[]` on `rsct_request_commit`, which
  the agent relays at its discretion. `rsct_request_push` and
  `rsct_request_merge` now carry it on every return path including the pre-gate
  rejects that pop no dialog — the paths where a degraded enforcement surface
  matters most, since both are outward-facing and hard to reverse.
- **`/rsct-setup` asks for the commit-message cap** instead of imposing 15 (#26).
  Recorded in `.rsct.json`, present in the template, backfilled into existing
  installs by text-splice, asked once. Range 1–500; "unlimited" is not
  expressible and the question says so.
- **The sanitizer relocates machine paths out of `permissions.allow[]`** (#12),
  not just out of `additionalDirectories[]`. Matches home shapes (`C:\Users\`,
  `/home/`, `/Users/`, `/mnt/<d>/Users/`, and both spellings of
  `//wsl.localhost/`) embedded anywhere in a command string, and moves the entry
  verbatim — the command text is never rewritten. Runs BEFORE the poison-pill
  strip so an entry that is both gets relocated and then stripped in one pass.
- **CI runs `verify:dist`** on one matrix cell (#28), so a `src/` change shipped
  without rebuilding the tracked `dist/` can no longer pass green.

### Changed

- **Behaviour change — the dialog-free free-commit lane is suspended while
  enforcement is not running** (#25). The lane is a privilege granted on the
  premise that the mechanical layer is trustworthy; a `security` install drift
  says verbatim that it is not. Projects that got dialog-free `trivial`/`small`
  commits will see a dialog until `/rsct-setup` + an IDE restart. Self-clearing,
  nothing to reset. Be clear on what it buys: **reach, not enforcement** —
  suspending the lane does not stop a poison-pill bypass, it just makes sure the
  warning reaches a channel the agent cannot summarize away.
- **Every shared-JSON parse site tolerates a UTF-8 BOM** (#12). Notepad and
  PowerShell 5.1 emit one by default, and it used to abort `/rsct-setup` with a
  "malformed JSON" error, make every uninstall scrub silently skip while
  reporting success, and — worst — make the sanitizer refuse the file so a
  poison-pill `Bash(git commit:*)` survived while every surface reported healthy.
  Eleven sites, all or none: a subset is what made 2.4.0 revert its own BOM
  handling, because a reader more permissive than the component it reports on
  will call enforcement live while nothing runs.
- `rsct_phase_verification_start` refuses to overwrite a DIFFERENT active phase
  (#27), with `phase_already_active` and an audited attempt. It used to write its
  label over whatever was there with no gate and no record, so an agent mid-Code
  could reach Test without ever calling `code_complete`.
- Internal consolidation with no behaviour change (#10, #19): `makeExcerpt`
  parameterised, `filterSectionsByQuery` extracted, the five-value finding
  vocabulary centralised in `lib/findings.ts` (it was hand-written in four
  places), `DiscoveredImporterRef` aliased to the producer's type. The
  anti-decisions excerpt keeps its wider 4-line/320-char window — preserved as
  configuration rather than normalised away, because that window is what keeps a
  rationale from being cut mid-sentence.
- The SessionStart hook bundle grew ~9 KB → ~11 KB. It still imports node
  builtins only; that is the invariant, not the number.

### Fixed

- `verify:dist` was blind to a **newly added** `dist/` artifact — `git diff`
  ignores untracked files — so a new build entry could ship missing while CI
  stayed green. Its stated rationale was also false: the bundle **is**
  byte-reproducible across OSes, verified by a native Linux build matching the
  Windows-built artifacts byte for byte. One matrix cell is right for cost, not
  correctness.
- `rules/C-reauthorize.md` hardcoded "15 non-empty lines", false the moment setup
  elicits anything else. `memory-templates/feedback_commit-reauthorize.md` said
  the same, and it is the file the agent actually reads at runtime.

### Known limitations

- Five `git` bypass forms still escape the poison-pill detector, including the
  wildcard `Bash(git -C:*)` — every pattern assumes the subcommand sits
  immediately after `git`, but global options may precede it. Tracked in #32,
  with a test pinning the current behaviour.
- The REVIEW phase records findings but does not yet produce them mechanically.
  The checklist needs a context-carrying diff reader that does not exist —
  `getStagedDiff` passes `-U0`. Tracked in #33.

## [2.4.0] - 2026-08-01

Closes the hole `2.3.0` left open: enforcement can be *installed* and still not
be *running*. Backward-compatible; the marker **schema id stays `v=1.0.0`**
(frozen). Tool count unchanged at **39**.

### Added

- **Install drift now checks whether the hooks are REGISTERED, not just whether
  the scripts are current** (#24). A script under `.rsct/scripts/` only does
  anything if a hook in `.claude/settings.json` runs it. `2.3.0` compared file
  bytes and nothing else, so a byte-perfect `sanitize-permissions.js` whose
  `SessionStart` entry had been lost produced a clean `rsct_status` and zero
  enforcement — arguably worse than the state `2.3.0` was built to catch, since
  the file sitting on disk reads as installed.
  A present-but-unregistered enforcement script now escalates to the `security`
  tier alongside an absent one: both mean the same thing, and the tier makes
  exactly that claim. `stale` is untouched at the normal tier — a byte difference
  still cannot prove a fix is missing.
  Reachable without doing anything exotic: a `.claude/settings.json` reset, a
  merge conflict resolved by taking one side, a fresh clone where the file was
  never committed, or a hand-edit. In one observed field session that file gained
  six unrelated `permissions.allow[]` entries — it is not a file that sits still.

### Changed

- `InstallDriftNotice.stale_components` → **`affected_components`**, and each
  entry carries a `registration` state. The field now holds components whose own
  `state` reads `current` (present, unwired), so the old name would have been
  self-contradictory in a payload that is written verbatim to the audit log.
  A `.rsct/audit.log` that spans the upgrade will carry `stale_components` on
  `install.drift_detected` entries written before 2.4.0 and `affected_components`
  after. Nothing in the codebase reads either key back; the log is append-only
  and is not migrated.
- Registration is decided on whether the evidence is **complete**, not on whether
  any one file parsed. A settings file that is absent counts as evidence (it
  holds no hook — this is the issue's "fresh clone that never committed
  `.claude/`" case). A file that exists but cannot be read or parsed makes the
  answer `unknown` and stays silent: the hook is most likely inside the file that
  could not be read, and a message whose whole value is naming what was searched
  must not name a file it never opened.
- The `security` hint reads *"RSCT enforcement is not running in this project"*
  and names **every** component that is not running — a project can have one
  script missing and another merely unwired, and the previous message described
  only the first.
- Registration is read from this project's `.claude/settings.json` and
  `.claude/settings.local.json` only. A user-level `~/.claude/settings.json` is
  deliberately NOT consulted: it exists on nearly every machine and usually has
  no `hooks` key, so admitting it would flag every hookless project; and since
  detection is a path substring, a user-level entry registering a hook for a
  *different* project would read as registered for all of them. Documented in
  `docs/troubleshooting.md` as a known blind spot.

### Fixed

- `README.md`, `docs/commands.md`, `docs/getting-started.md` and
  `mcp-server/README.md` claimed the SessionStart hook lives in
  `.claude/settings.local.json`. `/rsct-setup` writes it to
  `.claude/settings.json`. The `README` also promised that `rsct_status` reported
  hook wiring, which no code backed until now, and `mcp-server/README.md` still
  described the advisory as firing when a script "differs" — it never did.

### Known limitation

- A `.claude/settings.json` carrying a UTF-8 BOM reads as unparseable, so
  registration reports `unknown` and this check stays silent. That matches every
  other RSCT surface — `/rsct-setup`, the uninstall scrub and the sanitizer all
  reject a BOM'd file — and making only this reader lenient would have it report
  enforcement as live while the sanitizer refuses the same file. Tolerating a BOM
  everywhere is tracked separately.

## [2.3.0] - 2026-07-31

Repairs from the first extended field test. Backward-compatible; the marker
**schema id stays `v=1.0.0`** (frozen). Tool count unchanged at **39**.

### Added

- **Install drift is now ranked, and the ranking is evidence-based** (#16).
  Drift was detected but delivered as one unranked suggestion, so "your prompts
  lag a version" and "an enforcement script is not installed here" read
  identically — and a project could run for weeks with no permission sanitizer
  while every surface reported healthy. `getInstallDriftNotice` now returns a
  `severity` and names the components involved.
  Two tiers, split by what can actually be proven locally. **`security`** fires
  only when a script under `.rsct/scripts/` is **absent** — unambiguous, and it
  means that enforcement is simply not running. A script whose body merely
  **differs** from the one the binary ships is reported at the normal tier
  instead: those scripts are bundles that embed the config layer, so an
  unrelated `.rsct.json` key changes their bytes, and ranking that as a security
  event would fire for every project on nearly every release — a signal that is
  always on is a signal nobody reads. RSCT reports that they differ, which is
  what it can prove, and does not claim a fix is missing.
  Comparison is by content, not version: the line-2 stamp carries the *release*
  version and `.rsct.json` `rsct_version` comes from the same axis, so a version
  rule could not tell the two tiers apart at all. Surfaced in `rsct_status` /
  `rsct_load_context`, prepended in `rsct_request_commit`, and recorded as
  `install.drift_detected`. Always suggestion-only; never blocks. Fail-safe
  throughout: an unreadable file, an unresolvable reference, a directory that
  cannot be listed, or a `v=unknown` stamp never escalate.
- `docs/troubleshooting.md` documents both drift messages and the new commit
  rejection, with the IDE-restart step the update flow depends on. Install drift
  had no user-facing documentation at all.
- **Commit messages are capped at 15 non-empty lines** (#20). Everything else
  about a commit was gated — authorization, branch protection, secrets, contract
  surface — except its message, so bodies grew to re-narrate the diff file by
  file and `git log` stopped being scannable. `rsct_request_commit` now rejects
  with `message_too_long` **before** the §C dialog, so nothing is approved, and
  no plan-token action or free-commit slot is spent, on a commit already destined
  to be rejected. Blank lines are not counted; `commit_message_max_lines` in
  `.rsct.json` (top level) raises the cap and is clamped rather than validated,
  since nulling the whole config over a cosmetic limit would be disproportionate.
  Length only — no opinion on Conventional Commits or subject grammar.
  The reject hint states the count, the limit and the config key, because the
  `rules/` prose explaining it never reaches an already-installed project.

### Changed

- `rsct_request_commit` gained an internal **advisory channel**. Hints were
  previously assembled only on the success path, after the commit ran; each of
  the seven reject envelopes built its own. Advisories are now drained through
  every return path, so a report is not swallowed by a rejected commit.
- CI runs `npm run typecheck`. `vitest` transpiles without type checking, so a
  signature change previously had no compile-time net in CI.
- A compile-time parity guard now ties the `RsctConfig` interface to the Zod
  schema that validates `.rsct.json`. They are written separately and joined by
  an unchecked cast, so a key added to only one of them failed in the worst
  possible way: `.strip()` dropped it at runtime while the cast told TypeScript
  it was there, leaving the feature reading it permanently dead.
- `mcp-server/README.md` bounds table corrected: `trust_allowed_for[]` lists 11
  tools (not 3), and `approval_modes` has been `.strip()`, not `.strict()`, since
  2.2.0.
- The line-2 version stamp written by `/rsct-setup` (Phases 4.V.b / 4.V.d) is now
  a documented format contract with `mcp-server/src/lib/version-drift.ts`, pinned
  by `block-smoke` anchors on both blocks.


### Deprecated

- **`clear_phase` on `rsct_phase_verification_complete` is ignored** (#15).
  Completing V now always clears the active phase label. The parameter stays in
  the schema so an older client passing it is not rejected, and passing `false`
  returns a hint saying it was ignored; it will be removed in the next major.
  Its documented contract ("when false, only the verification sub-block is
  cleared") stopped being true at CAP-28, when the sub-block became the evidence
  `rsct_phase_code_start` reads and was deliberately preserved.

### Fixed

- **`rsct_capture_issue` fits the host repository's vocabulary** (#18). It
  defaulted to the labels `auto-captured` / `rsct`, which exist in no repository
  unless someone created them by hand — and `gh issue create` errors on an
  unknown label, so the create path failed by default in exactly the situation
  the tool was built for. It now reads the repo's own labels (and its issue
  types, where the organization has them), picks by severity from what is
  actually there, and creates the issue **unlabeled** rather than failing when
  nothing matches. Caller-supplied labels are still honored verbatim; one that
  does not exist produces a warning rather than a silent drop. Discovery failure
  (no `gh`, unauthenticated, no remote) degrades to unlabeled. The framework
  never creates a label or an issue type in someone else's repository.
  Discovery runs only **after** the §C gate is satisfied — it shells out,
  including two authenticated API reads, and no §C-gated tool may produce an
  external effect before its gate; `mode="draft"` never discovers at all.
  `--type` is retried without the flag when the installed `gh` is too old to
  know it.
- **A completed V phase could strand an unresolvable `verification` label** (#15).
  With `clear_phase: false` the label survived, `rsct_phase_code_start` then
  rejected with `phase_already_active`, and every documented way out —
  `rsct_phase_abandon`, or the "wipe `.rsct/phase-state.json`" the reject hint
  itself suggested — also destroyed the V record that the same gate requires.
  A closed loop whose only exit was hand-editing the enforcement file.
  `startPhaseGeneric` now accepts a phase start over a `verification` label whose
  block carries `completed_at`, emitting `phase.stale_label_cleared` to the audit
  log. The condition is exactly that; a phase without completion evidence still
  rejects, and the test suite pins each rejected widening.
- Reject hints no longer advise wiping `.rsct/phase-state.json` — the framework
  must not recommend editing its own enforcement state. They now point at the
  phase's `_complete` or at `rsct_phase_abandon`, which records a reason.
- The V-completion success hint claimed "verification block cleared" while CAP-28
  had made that false for two releases.
- `auditFields` had been redeclared identically in **15** files, and the one
  exported from `lib/phase-machine` had no importers. Collapsed into
  `lib/audit-log` beside the type it projects (partially addresses #10).

## [2.2.0] - 2026-07-13

The **plan-lifecycle-v2** track — reshapes the commit→integrate→re-plan lifecycle
around five dev demands: make routine commits low-friction while moving the rigid
gate to the *definitive* integration boundary, mechanize plan-completion at that
boundary, and stop long-session context loss. Backward-compatible; the marker
**schema id stays `v=1.0.0`** (frozen). **37 → 39 tools** (+`rsct_request_rebase`,
+`rsct_plan_dispose`).

> **Honest boundary (stated up front).** The new re-bootstrap guard and the
> free-commit anti-rollback ceiling are **soft ceilings**, not tamper-proof locks:
> the guard covers the four editor tools only, and the ungated Bash tool — or
> deleting `.rsct.json` / `.rsct/phase-state.json` — defeats them. No purely-local
> anchor is tamper-proof against a same-user agent with a shell; these raise the
> attack cost (a silent one-file delete becomes a truncate-and-forge) and fail
> **closed** (drop to strict per-action §C), but they do not claim impossibility.

### Added

- **Dialog-free free-commit lane (demand 1).** For `trivial`/`small` tasks,
  `rsct_request_commit` no longer needs a per-commit OS dialog — it commits freely
  within a mechanical, audit-log-anchored ceiling (default ~5 commits per plan,
  plus cumulative file/line caps). The ceiling is derived from the **append-only
  `.rsct/audit.log`** so deleting `phase-state.json` cannot silently reset it
  (fail-closed). Branch protection (INV-5) and the secret scan (INV-6) still apply
  — the free path carries no overrides. `standard`/`complex` keep the one-approval
  batch token. New `lib/health.ts` (`evaluateMcpHealth`, fail-closed) and
  `lib/free-commit.ts`.
- **`rsct_request_rebase` (§C-gated).** The history-rewriting integration paths,
  always per-action: `mode:'rebase'` runs `git rebase <ref>`; `mode:'squash'` runs
  `git merge --squash` (stages, does not commit). Requires a `pre_merge_ack`; runs
  INV-5 on the current branch (rewriting a protected branch needs
  `override_protected_branch`). Never token/free-covered.
- **`rsct_plan_dispose`.** Records a plan's keep|delete disposition (once, slug-
  guarded) and prints an **advisory** artifact-cleanup report. Flow-independent —
  covers the GitHub PR merge/squash/rebase terminal that runs neither
  `rsct_request_merge` nor `_push`.
- **Re-bootstrap gate (demand 5).** Closing a plan's terminal phase arms a
  `context_stale` flag; a new **PreToolUse hook** (`.rsct/scripts/edit-scope-guard.js`,
  matcher `Edit|Write|MultiEdit|NotebookEdit`) then **blocks edits** until
  `rsct_load_context` re-reads plan/decisions/knowledge and clears it (a cheap
  `rsct_status` does **not** clear it). `rsct_check_edit_scope` gained a
  `stale_context` status. Fail-open on infra faults; installed at 4.V.d, scrubbed
  at 4.V.a1.
- **`plan_file_retention` toggle (`.rsct.json`).** `ephemeral` (default — today's
  behavior: `spec_`/`plan_`/`progress_` gitignored, cleaned at integration) vs
  `documented` (`spec_<slug>.md` tracked at the project root as durable design
  docs, excluded from the `.gitignore` block; `progress_` stays branch-local).

### Changed

- **Integration gate hardening (demand 3).** `pre_merge_ack.plan_complete` is now
  **mechanically cross-checked** against open `- [ ]` items in
  `progress_<slug>.md` (resolved by the plan whose `Branch` matches the branch
  being integrated, not the mtime-winner) — a `plan_complete:true` attestation
  that contradicts visible open items is **rejected before the OS dialog**.
  Post-integration artifact cleanup is **advisory-only** (never auto-deletes;
  `rsct_plan_dispose` records the decision). `rsct_load_context` adds a retroactive
  reconciliation hint when a left-behind branch looks merged.
- **Plan-token TTL → sliding window.** A batch token now **re-arms** its expiry on
  each successful commit (default ~8h) under an immutable **absolute cap** (~24h),
  so an actively-worked plan never expires mid-flight while a stale grant still
  self-expires. New `approval_modes` fields `plan_token_ttl_slide_minutes` /
  `_abs_minutes`.
- **settings.json hygiene (demand 2).** The SessionStart sanitizer now migrates
  **machine-absolute `additionalDirectories`** out of the versioned
  `.claude/settings.json` into the per-user, auto-gitignored `settings.local.json`
  (local-write-first — never loses entries on a failed migration).
- **Unified `/rsct-universe` (demand 4).** One idempotent command replaces
  `/rsct-init-universe` and `/rsct-canonical-source` (removed on upgrade): it
  detects state and creates/adjusts the org universe and/or links the project. The
  engine prompts (`02`/`04`) stay in the repo, reused by the new
  `prompts/06-universe.md` dispatcher.
- **`approval_modes` schema relaxed `.strict()` → `.strip()`.** An unknown/typo'd
  key now drops to its safe default (fail-closed) instead of nulling the whole
  config; per-field bounds keep the HIGH-4 dangerous-value defense. Forward-compat
  for downgrades. (Release note: downgrading below 2.2.0 still requires stripping
  the new `approval_modes` keys first.)

## [2.1.1] - 2026-07-05

Patch: surface a version drift that was previously silent.

### Added
- **Install-drift hint.** `rsct_status` and `rsct_load_context` now emit a
  suggest-only hint when a project's stamped `.rsct.json` `rsct_version` is older
  than the running `rsct-mcp` (`RSCT_MCP_VERSION`) — e.g. a project set up under
  v2.0.0 while the installed framework has moved to v2.1.x — pointing you to
  re-run `/rsct-setup` to apply the current version's rules/prompts. It is a
  **local, always-on comparison** (no network, no consent) and is distinct from
  and complementary to the opt-in remote update check (binary vs the latest
  GitHub release), whose opt-in/network logic is untouched. Fail-safe and
  suggestion-only: a missing/unparseable version, an equal version, or a project
  newer than the binary all stay silent. New helper `lib/version-drift.ts`
  (`getInstallDriftNotice`, reusing `isNewer`). 37 tools unchanged.

## [2.1.0] - 2026-07-05

Flow-hardening release (the `flow-lock` track): promotes several prose-only
disciplines into mechanical MCP gates and adds a clean-code command — without new
OS popups and without new tools (**37 tools, unchanged**). The product version
moves to **2.1.0**; the marker **schema id stays at `v=1.0.0`** (frozen — format
unchanged). Backward-compatible.

### Added

- **Pre-integration hygiene gate — `pre_merge_ack` (PH-5).** `rsct_request_merge`
  (always) and `rsct_request_push` (only to a protected branch) now require a
  self-attested hygiene checklist (`plan_complete` / `adr_confirmed` /
  `issues_resolved`, with a `note` when ADRs/issues are attested), checked
  **before** the OS dialog — a missing/incomplete ack rejects **in chat, no new
  popup**. Honest by design: presence is a forcing function, not a substantive
  lock; the one behavioral lock is honoring a declared `false`. New reject kinds
  `pre_merge_ack_missing` / `pre_merge_ack_incomplete`.
- **Plan-tracking gate on the Code phase (PH-1).** `rsct_phase_code_start` refuses
  the Code phase for `standard`/`complex` tasks unless the plan is on disk
  (`plan_<slug>.md` + `progress_<slug>.md`, plus per-phase `spec_<slug>.md` for a
  multi-phase plan). New inputs `plan_slug` + `override_plan_tracking` (bypass is
  audit-logged); `trivial`/`small` skip it.
- **`/rsct-clean-code` command (PH-7).** A read-only, advisory sweep through three
  lenses — duplication/centralization, scalability, dependency hygiene (offline
  only) — that debates findings with the dev and never mutates on its own. The
  same duplication/centralization lens is folded into `/rsct-setup`'s §B Research.
- **Worktree-orchestration nudge (PH-3).** `rsct_classify_task` suggests, for a
  `complex` tier, running disjoint file-group phases in parallel via isolated
  `git worktree`s; the plan template gains a "Phases & parallelization" section
  and §B a worktree question for 3+-phase plans. Advisory — never auto-creates.
- **`/VERSION` single-source of the product version (PH-6, closes #7).** The repo
  root `/VERSION` file is the one hand-edited version; `mcp-server/src/lib/version.ts`,
  `package.json`, and `package-lock.json` are derived via `npm run sync-version`.

### Changed

- **Batch-commit token is now OFFERED at planning (PH-4).** After a **multi-phase**
  plan is approved, RSCT proactively suggests `rsct_plan_authorize` (marked
  Recommended for multi-phase runs); single-phase plans are not offered it. Clarified
  that the token auto-resets via branch scope / plan completion / TTL / budget.
- **Name-mismatch warnings broadened (PH-2).** `rsct_get_topology` now validates every
  contract **`consumer`** and this repo's own **`app.name`** against the registered
  apps (not just the `producer`), flagging case-only drift as a likely typo. Only the
  `producer` gates; the extra checks are warn-only.
- **`§C`/`§D`/`§H` prose** updated for the `pre_merge_ack` checklist (mechanics, the
  pre-integration hygiene checklist, and the ADR-confirmed rollup).
- **User docs synced** (README, `docs/`, `mcp-server/README.md`, CONTRIBUTING) to the
  above behaviors ahead of the release.

### Fixed

- **Cross-OS edit-scope matching (PH-1).** `rsct_check_edit_scope` now matches an
  absolute `file_path` against relative scope globs via normalized prefix-strip
  (was anchored `^…$` and silently never matched an absolute path).

## [2.0.0] - 2026-06-25

Multi-repo governance + a guided onboarding orchestrator + the mechanical REVIEW
phase. The product (release) version moves to **2.0.0**; the embedded marker
**schema id stays at `v=1.0.0`** (its format is unchanged, so existing installs
keep marker idempotency). The tool catalog grows **30 → 37**.

### Added

- **Repo topology detection (T2).** `lib/topology.ts` classifies a project as
  `mono` / `monorepo` / `multi-repo` — inferred from signals (nested app markers;
  registered-app count in an external universe) and **confirmed** by the dev at
  `/rsct-setup` (persisted to `.rsct.json` `topology.mode`). `rsct_get_topology`
  exposes the mode plus the org-level **contract graph**.
- **Contract-surface gate (T2 / INV-7).** In a confirmed **multi-repo** setup,
  `rsct_request_commit` blocks a commit in the **producer** repo that touches a
  declared surface (path globs in `contracts.json` at the universe root), listing
  the affected consumers, unless a per-action `override_contract_surface: { reason }`
  is given. Producer matching is exact and case-sensitive; consumer repos are never
  blocked by the gate; a plan-authorization token never bypasses it (hard block).
- **New MCP tools** for the universe/topology/onboarding surface:
  `rsct_get_universe`, `rsct_get_topology`, and `rsct_detect_onboarding` (the
  `/rsct-setup` onboarding orchestrator).
- **End-user documentation** under [`docs/`](docs/): a per-command manual, a
  getting-started/onboarding guide, a multi-repo & contracts guide, and a
  troubleshooting guide.
- **Mechanical REVIEW phase (DX-4).** A code review of the diff is now a
  first-class phase between Code and Test — the recommended cycle is
  **R→S→V→C→REVIEW→T**. It is opt-in and asked ONCE: pass `include_review` to
  `rsct_phase_spec_complete` to record the decision (keyed by `spec_ref`). For
  `spec_tier ∈ {standard, complex}`, `rsct_phase_test_start` enforces it —
  `decision=no` proceeds (review skipped), `decision=yes` requires a completed
  `rsct_phase_review_{start,complete}`, and no decision rejects; pass
  `override_review_skip=true` to bypass (audit-logged). trivial/small bypass the
  gate. Mirrors how the V audit sits between Spec and Code. New tools:
  `rsct_phase_review_start`, `rsct_phase_review_complete`.
- **Org-universe governance reads (T1c).** `rsct_get_universe` surfaces the linked
  universe's governance docs (`docs/governance/*.md`, `docs/INDEX.md`); a governance
  index also appears in `rsct_status` / `rsct_load_context`.
- **Plan-authorization batch tokens (T3).** `rsct_plan_authorize` / `rsct_plan_revoke`:
  one approval mints a plan- and branch-scoped token covering up to N commits
  (default 20) for a time window (default 120 min), so commits within an approved plan
  don't each stop for an OK. Commit-only (push/merge keep per-action §C); never bypasses
  branch protection, the secrets scan, or the contract gate; auto-revokes on branch
  switch / plan completion / expiry / exhaustion; per-git-worktree state.
- **Guided onboarding orchestrator (DX-1).** `/rsct-setup` becomes the single guided
  front door: a deterministic universe≠app guard (it stops if run inside a universe
  repo), same-org sibling-repo detection (`rsct_detect_onboarding`), and a guided offer
  to create or link an org universe.
- **Guided contract authoring (DX-1b).** In a confirmed multi-repo setup with ≥2
  registered apps, `/rsct-setup` can walk the producer through declaring a contract
  (producer, surface globs, consumers) and write it into the universe's `contracts.json`
  via an injection-safe additive splice. The create-universe decline is remembered
  (ask-once, persisted in `.rsct.json`).
- **Producer-name-mismatch warning (DX-5).** `rsct_get_topology` warns when a
  `contracts.json` `producer` matches no registered app — or matches only by case (a
  case-only typo the gate silently treats as unregistered, with the correctly-cased
  name suggested) — so a dead contract gate is caught proactively instead of silently
  never firing.

### Changed

- **Plain-language user-facing copy (DX-2 / DX-2b).** De-jargoned the MCP and prompt
  strings the developer actually sees: gate and decline reasons reworded (e.g.
  "§C rejected" → "Approval rejected"), and section-symbol (`§C`) + lock-state jargon
  removed from OS-dialog titles and hints. The project's user-facing language standard
  is English; `/rsct-setup` migrates legacy pt-BR `CLAUDE.md` sections on update.
- **Version model clarified (DX-5b).** The `v=1.0.0` carried by every RSCT marker is a
  **marker schema id** (frozen — it keys idempotency), distinct from the product
  release version; labels, docs, and install/uninstall comments reworded accordingly.
  The `v=1.0.0` token stays byte-identical.
- **Tool catalog grew to 37** (30 → 37 across the post-1.1.0 train: T1c universe reads,
  T2 topology + contract gate, T3 plan tokens, DX-1 onboarding detector, DX-4 REVIEW
  phase).

## [1.1.0] - 2026-06-18

Universe-aware runtime + a cross-OS **test foundation** for the prompt/install
bash. Protocol and code versions bump together to `1.1.0` (per the v1.0.0
versioning policy). The embedded RSCT **marker schema stays at `v=1.0.0`** — its
format is unchanged, so existing installs keep marker idempotency (a marker-version
bump would make `/rsct-setup` re-runs duplicate blocks in already-configured
projects).

### Added

- **Universe-aware `rsct_status` / `rsct_load_context` (T1.a).** The org-level
  universe (universe repo, `.universe.json`, `applications/` registry) was populated
  by `/rsct-canonical-source` but never read at runtime. A new `lib/universe.ts` —
  the single source both tools call, so they cannot drift — resolves the universe
  (configured path → candidate paths → none), reads it (dirs are the registry ground
  truth, JSON is the index), and surfaces an always-present `universe` block
  (`available`, `name`, `registered_apps_count`, `this_app_registered`, `note`) plus
  a registration hint. Fail-graceful: any universe problem degrades to
  `available:false` and never throws into session bootstrap. Three states
  distinguished — ok / configured-but-missing / degraded — with registry
  reconciliation notes. `rules/0-session-bootstrap.md` §0.1 documents consulting the
  universe governance when available.
- **Consent-gated app registration in `/rsct-setup` (T1.b).** A new Phase 4.8 acts
  on the "this app is not registered" hint: on an explicit opt-in (`[y/N]`), it
  renders `applications/<app>/README.md` from the universe template and appends the
  app to `.universe.json` `registered_apps[]` by **text-splice** (never a whole-file
  `JSON.parse`→`stringify`). It writes into the universe's **own** repo as working
  files only and **never** runs git there (the dev reviews and commits in the
  universe themselves); it never overwrites an existing app dir (reconciles the index
  instead). Self-contained: identity + universe path are read from the project's
  `.rsct.json`.
- **Test foundation for the bash surface (T0).** The prompt/install bash — where
  every historical CAP bug lived — had zero automated coverage. Three layers, all in
  the cross-OS CI matrix: (1) a **static bash lint** — `bash -n` over every prompt
  block + script, plus AP1–AP7 detectors for the CLAUDE.md anti-patterns, each with
  known-bad/known-good self-tests; (2) a **script-level sandbox smoke** — real
  install/uninstall into a throwaway `$HOME` (layout, idempotency, scrub); (3) a
  **curated prompt-block smoke** — runs self-contained mutation blocks (gitignore
  backfill, `.rsct.json` secrets merge, `.mcp.json` scrub, app registration) against
  fixtures, extracted by anchor so they never drift from the prompt. CI sets
  `RSCT_REQUIRE_BASH=1` so a runner without bash FAILS rather than silently skipping.
- **Non-interactive install mode.** `install.sh` / `uninstall-framework.sh` accept
  `RSCT_ASSUME_YES=1` / `--yes` / `-y` (answer prompts with defaults) and
  `RSCT_SKIP_MCP=1` / `--skip-mcp` (framework files only — no global `npm install -g`
  / `claude mcp add`). Interactive behavior is unchanged.
- **`.github/dependabot.yml`** — security-updates only (`open-pull-requests-limit: 0`);
  `esbuild` ignored (a build-time-only transitive dep that never ships — `dist/` is
  prebuilt).

### Fixed

- Apostrophes inside `node -e '...'` blocks in `01-setup.md` (Phase 4.4) and
  `03-uninstall.md` (Phase 4.V.a2) closed the single-quoted string and broke the
  command at runtime — surfaced by the new bash lint's `bash -n` gate. Reworded the
  offending comments/strings (no logic change). A new anti-pattern vector beyond the
  documented `\b`/escape case (CAP-20): apostrophes in JS comments/strings inside a
  single-quoted `node -e`.

## [1.0.0] - 2026-06-15

**First stable release.** Consolidates the entire pre-1.0 development effort
into a minimum-viable, dogfood-validated governance framework for AI-assisted
engineering: **M1 Recall**, **M2 Enforcement**, the **M3 R→S→V→C→T phase
machine**, **L3 personas**, the **Tutor**, **issue capture**, the bilingual
EN+pt-BR vocabulary, the content-SHA memory classifier, the prebuilt-`dist/`
toolchain-free install, and the full cross-OS correctness sweep (Windows /
WSL / Linux / macOS). The CAP-by-CAP record of how it was built follows below.

### Changed (v0.7.23 — CAP-57: ship prebuilt `dist/` + prebuilt-aware install (no build toolchain on user machines, `npm audit` clean))

`npm audit` flagged 2 high-severity advisories on `esbuild` during every
`install.sh` run. Both are **dev-only** (esbuild reaches the machine purely as a
transitive build dependency of `tsup`/`vitest`, never at runtime) and neither
vector applies here — but they appeared because the installer **built the MCP
server on the user's machine**, dragging the whole build toolchain (and its
audit noise) onto every install. CAP-57 moves the build to the maintainer side
and ships the compiled artifact, so users install only the 3 runtime deps.

- `mcp-server/dist/` is now **tracked** (`dist/index.js` +
  `dist/scripts/sanitize-permissions.js`). Sourcemaps (`dist/**/*.map`) stay
  gitignored — not used at runtime, ~620KB/release of avoidable git bloat.
- `scripts/install.sh` — the rsct-mcp install is now **prebuilt-aware**: when the
  shipped `dist/index.js` is present it runs `npm install -g .` only (runtime
  deps; the global install honors `package.json` `"files":["dist"]` and there is
  no `prepare` script, so it never builds) — `tsup`/`esbuild`/`vitest` never land
  on the user machine and `npm audit` stays clean. The **source-build fallback**
  (`npm install && npm run build && npm install -g .`) is preserved verbatim for
  dev checkouts with no prebuilt `dist/`. All three manual-command hints (skip /
  retry / no-Node) updated to the prebuilt-first form.
- `mcp-server/package.json` — new `verify:dist` script
  (`tsup && git diff --exit-code -- dist`): a maintainer-side guard that rebuilds
  and fails if the tracked artifact is stale. It runs in the **same environment**
  that produces the commit, so it is deterministic — sidestepping the cross-OS
  build-reproducibility false-positives that a CI-side compare would suffer.
- The shipped artifact is byte-identical to what users built locally before —
  only the **build location** changes (maintainer vs user). No runtime/behavioral
  change to the server; build + full test suite remain green.

#### Migration for existing contributor clones

End users are unaffected. A **contributor** whose clone predates CAP-57 has a
locally-built, previously **untracked** `mcp-server/dist/` on disk; because
`dist/` is now tracked, `git pull` may refuse with *"untracked working tree files
would be overwritten by merge"*. Resolve once, before pulling, with either:

```bash
# Option A — drop the local build; the pull brings the tracked one.
rm -rf mcp-server/dist && git pull

# Option B — if the pull already landed, reset dist/ to the tracked version.
git checkout -- mcp-server/dist
```

The sourcemaps (`mcp-server/dist/**/*.map`) remain gitignored, so they stay as
local untracked files and never conflict.

### Added (v0.7.22 — CAP-56: CLAUDE.md → CONVENTIONS.md top-level pointer + UPDATE backfill)

Closes the CAP-54 orphan gap: a project `CONVENTIONS.md` (CAP-54's Phase 4.7
scaffold) was reachable only via the in-section §B/§H references, which the
Phase 4.2 per-section classifier never re-syncs on a `present-en` CLAUDE.md — so
on an UPDATE install nothing at the **top** of CLAUDE.md pointed at it (CAP-56
incident, 2026-06-13). A managed top-level pointer block now makes the reference
first-class and self-healing on re-run.

- `doc-templates/CLAUDE.md.template` — new top-level `<!-- RSCT-CONVENTIONS-REF
  v=1.0.0 -->` block (between the intro and the first `---`): "if `CONVENTIONS.md`
  exists at the project root, consult it before writing new code", with the
  *how* vs *why/when* distinction and a §B/§H cross-reference. CREATE installs
  get it verbatim.
- `prompts/01-setup.md` Phase 4.2 **Step E** — idempotent additive backfill for
  UPDATE installs that predate the pointer. Node text-splice (not sed/awk) so the
  multi-line block inserts cleanly cross-OS and the existing file's EOL (CRLF/LF)
  is detected and preserved (anti-pattern #4); anchored on the RSCT_APP header
  line (managed by Step D, reliably present in UPDATE), with a `# CLAUDE.md`
  heading fallback. Marker-guarded → true no-op when the pointer is already there
  (so CREATE installs never double-insert) and on every subsequent re-run.
  Post-mutation sanity grep (regra-mãe #3; fixed-string, no `-i`+`-F`).
- `prompts/01-setup.md` Phase 4.7 — the scaffold offer is refined to a
  **single-line, opt-in** prompt with **no brainstorming/pre-fill**; the default
  is an empty skeleton the dev populates later (per the dogfood decision). Still
  non-destructive (never overwrites an existing `CONVENTIONS.md`).
- Smoke-tested (16 assertions): insertion after RSCT_APP (LF + CRLF), CRLF
  preservation, `# CLAUDE.md` fallback when no RSCT_APP, byte-identical no-op when
  the marker is present, and safe skip when no anchor exists.
- No `mcp-server` code change — prompt/template/docs only; build + suite remain
  green from CAP-55.

### Added (v0.7.21 — CAP-55: post-merge cleanup reminder (working branch + plan files), all GitHub merge methods)

Extends CAP-53. The post-completion cleanup reminder now also covers the
**working branch**, and the framework's notion of "merge" is made explicit:
it covers **all three GitHub PR methods** — merge commit, squash and merge,
rebase and merge.

- `rsct_request_merge` — the CAP-53 completion hint now suggests (optional, the
  dev's OK, never automated) **both** deleting the merged working branch
  (`input.source_branch`, local + remote) **and** the
  `plan_/progress_/spec_<slug>.md` files, gated on `isPlanComplete`. The hint and
  the tool description note the cleanup is identical after a GitHub PR merge by
  any strategy.
- **Architecture note:** squash/rebase PR merges run via `gh pr merge` / the web
  UI, **not** `rsct_request_merge`, so there is no tool hook at PR-merge time —
  the reminder for that path lives in the **plan-tracking memory** and **§D**:
  - `memory-templates/feedback_plan-tracking.md` — new "after a completed merge
    or PR" section: suggest deleting the working branch (local + remote) + the
    plan/progress/spec files, for **every** strategy (merge commit / squash /
    rebase, plus local `git merge`), only once the task is complete.
  - `rules/D-branch-protection.md` (§D) — clarifies that "merge" = any of
    GitHub's three PR methods (there is no fourth) and restates the
    completion-gated, optional, dev-OK cleanup of branch + tracking files.
- Tests: `request-merge.test.ts` +2 (branch-cleanup hint present when the plan is
  complete; absent otherwise). mcp-server build + full suite green.

### Added (v0.7.20 — CAP-53/54: §C plan-tracking reminders + project CONVENTIONS.md)

Two behavioral gaps observed across long dogfood sessions: the agent forgets to
keep plan-tracking current / clean it up, and there is no prescriptive home for
project coding conventions.

#### CAP-53 — plan-tracking reminders at the §C gate

The guidance to update `progress_*.md` and to keep `plan_*.md`/`spec_*.md` off
protected branches existed only in prose (rules/B §B item 6 + the
plan-tracking feedback memory) — nothing reinforced it mechanically, so it
depended on the agent's memory. Now the §C tools emit advisory **hints** (the
same channel as `bootstrap_warning`; never blocking):
- `rsct_request_commit` — when a branch-local plan/spec exists, reminds the
  agent to update `progress_<slug>.md` (and `plan_/spec_` if the plan changed).
- `rsct_request_push` / `_merge` — when the plan's `Status` is **complete**,
  SUGGESTS (optional, dev's OK, never automated) deleting
  `plan_/progress_/spec_<slug>.md` so they never land on a protected branch.
- `lib/plan.ts`: `findActivePlan` now detects the `spec_` alias too (was
  `plan_` only); new exported `isPlanComplete(status)` (EN + pt-BR completion
  words, `\b`-anchored so "incomplete" does not match).
- Tests: `plan.test.ts` (+7), request-commit hint coverage (+2).

#### CAP-54 — project CONVENTIONS.md (the prescriptive "how")

Clarifies a 3-way taxonomy and fills a real gap: there was no project-scope home
for **prescriptive coding conventions** (naming, schema/migration patterns,
identifier language, the mold for a new module) — only universe-scope
`naming-standards.md`, `decisions.md` firm premises, and the Senior Dev persona's
"code style" lens. So a fresh session naturally invented a root `CONVENTIONS.md`.
The framework now recognizes it as a first-class artifact:
- **Taxonomy (§H):** `decisions.md` = adopted choices (*why/when*, supersedable)
  × `anti-decisions.md` = tried-and-abandoned × **`CONVENTIONS.md`** = standing
  prescriptive rules (*how*, consulted before writing code; a convention often
  *derives* from an ADR).
- `doc-templates/CONVENTIONS.md.template` — generic skeleton (sections are
  prompts the dev fills); shipped to `~/.rsct/doc-templates/` by install.sh.
- `01-setup.md` **Phase 4.7** — **opt-in, non-destructive** scaffold: if
  `./CONVENTIONS.md` is absent, ASK the dev; only on yes, render the template
  (`[APP_NAME]`). Never overwrites an existing one. **Root-level, committable**
  (NOT gitignored, NO RSCT marker — dev-owned).
- Rules: §B item 5 ("consult `CONVENTIONS.md` before writing code; new code MUST
  conform; propose creating one if conventions emerge"), §0 step 4 (consult
  before code-phase edits).
- Uninstall: dev-owned — never touched.

#### Tested

- mcp-server: build clean + full suite (plan.test +7, request-commit +2).
- Smoke (Git Bash): Phase 4.7 scaffold (absent→render with `[APP_NAME]`,
  exists→skip, committable/not-gitignored); `findActivePlan` detects `spec_`;
  `isPlanComplete` for EN/pt-BR words and rejects "incomplete".

### Fixed (v0.7.19 — CAP-52: dogfood follow-up — Phase 4.6 loopified, sanitizer re-run churn, leak-scan noise, scope_mismatch guidance)

Two fresh-install dogfood reports (separate sessions) converged on the same
root cause for the memory phase, plus a few smaller items. Mostly
`prompts/01-setup.md`; one `mcp-server` tool-description change.

#### G1 (medium) — Phase 4.6 was not loopified like 4.5/4.5b

Phases 4.5/4.5b ship complete `while`/`for` loops ready to run literally, but
4.6 shipped only a **single-entry classifier** (`feedback_<name>.md` literal
placeholder) plus a prose action table. With no canonical loop over the 11
memory templates, the agent had to **hand-write the iteration** — which collides
with the prompt's own "execute literally / do NOT reimplement" mandate and is
exactly how the earlier `feedback_*.md.template` zero-match footgun arose (the
feedback templates carry **no** `.template` suffix; only `MEMORY.md.template`
does).

**Fix**: 4.6 now embeds a **canonical loop** that iterates
`~/.rsct/memory-templates/feedback_*.md`, classifies each entry (CREATE /
UPDATE / SKIP / PRESERVE by content-SHA) and **executes it inline** — same
writer/marker shape as 4.5. Null-glob-safe (`[ -f ]`), CRLF-normalized, and it
prints a summary. The prose action table is replaced by a one-paragraph
reference. Node-tested across all four states + idempotency + null-glob; the
loop never creates `MEMORY.md` (handled by its own additive-merge block).

#### G2 (low-medium) — sanitizer churned on every re-run

The `.rsct/scripts/sanitize-permissions.js` copy stamped a per-run `INSTALL_TS`
timestamp and rewrote **unconditionally**, so every re-run dirtied the file (a
1-line diff + a CRLF flip on autocrlf=true Windows) even when the rsct-mcp
version was identical (the F2 CAP-51 fix had missed this writer).

**Fix**: drop the per-run timestamp (drift detection keys off the `v=` version,
which stays; install time is already in git history / the audit log) and write
**only when the content differs** (CRLF-normalized compare). Smoke: same-version
re-run is byte-stable / skipped, a CRLF-on-disk copy is not rewritten, a version
bump rewrites.

#### #3 (low/cosmetic) — leak-scan false positives on framework artifacts

Phase 5's human-review leak scan flagged the framework's OWN generated content
(the §E/§H rules literally name "secret/token/jwt/cpf"; `.rsct.json` carries
`secrets_extra_patterns` var names by design), adding noise to review.

**Fix**: the untracked-file pass now skips files carrying the `RSCT-GENERATED`
marker and `.rsct.json`. Dev-authored files are NOT skipped, and the definitive
gate (`rsct_request_commit`'s INV-6 on the staged diff) still scans everything.

#### G3 (info) — `scope_mismatch` soft signal

A commit logged `fabrication_signals: ["scope_mismatch"]` (soft, non-blocking)
because the free-text `action_scope` did not reconcile with the staged diff.
Documented in the `rsct_request_commit` `dev_approval` description that
`action_scope`/`reason` should mirror the actual staged diff (files + branch) to
keep the signal clear.

#### Deferred

Standardizing the `memory-templates/` suffix (`feedback_*.md` vs
`MEMORY.md.template`) — flagged low by both reports — is left as-is: renaming
would touch install-copy, the loop glob, and uninstall, risking install-state
breakage for no functional gain. The convention is now documented inline in the
4.6 loop, and the loopification removes the footgun that the inconsistency fed.

### Fixed (v0.7.18 — CAP-51: field-report follow-up — secrets migration convergence, no-op write guards, discovery-spec tightening)

A second field report (Windows Git Bash + WSL UNC root + `core.autocrlf=true`)
flagged five real issues. All in `prompts/01-setup.md` (no mcp-server change;
version bumped for lockstep). Each fix is smoke-tested; the secrets change is
node-tested with the reporter's exact repro.

#### F1 (medium) — secrets migration never converged

CAP-50 migrated `secrets_extra_patterns[]` legacy shapes (`\bVAR\b`,
`VAR\s*[=:]\s*\S+`) to the canonical `=` form **only for vars rediscovered in
the current run** (`for (const v of vars)`). An entry whose var was not
re-derived that run — e.g. `VITE_PUSHER_APP_KEY` lives in `.rsct.json` but not in
`.env.example` — stayed in its old shape **forever**, leaving a permanently mixed
array that never converges across re-runs.

**Fix**: migrate **by shape**, independent of the run's `SENSITIVE_VARS`. A new
`legacyVarOf(pattern)` recognizes the two framework-generated shapes and returns
the var name to rewrite to `=`; dev-authored regexes (`^custom.*$`, `\.env`, …)
match neither shape and are preserved verbatim. The run's vars are then unioned
as before. Structured for **future scalability**: a later canonical change is one
more clause in `legacyVarOf`, not a rewrite. Node test (reporter's repro): a
`VITE_PUSHER_APP_KEY` orphan **not** in the run's vars migrates to `=` and the
array converges on the second run; dev custom + idempotency preserved.

#### F2 (low-medium) — no-op writes flipped CRLF→LF (phantom `M` in git status)

Two writes ran unconditionally even when the result was byte-identical: the
Phase 4.2 Step D `sed -i` on `CLAUDE.md` (when the header date was already today)
and the Phase 4.V.b `.rsct/scripts/package.json` write. On a Windows checkout
with `core.autocrlf=true` and no `.gitattributes`, rewriting flips CRLF→LF on
disk, so the file shows as **modified with an empty diff** — polluting review and
risking an accidental EOL-flip commit via `git add -A`.

**Fix**: guard both behind a content check. Step D skips the `sed` when the
header already carries `APPLIED_AT_DATE`; the `package.json` write fires only when
the file is absent or its CRLF-normalized content differs. Smoke: identical
(LF and CRLF) → skip, absent/differing → write.

#### F3 (low) — `SENSITIVE_VARS` selection was under-specified

Phase 1.8's "aggregate findings into a deduplicated list" left the secret/not-secret
call to agent judgment; a literal reading of the universal `^[A-Z_]+=` probe would
dump non-secret keys (`APP_NAME`, `APP_URL`, pagination/locale flags, …) into
`secrets_extra_patterns[]` (which then re-derive inconsistently — feeds F1). Added
an explicit **selection criterion**: include only names matching a credential
token (`secret|password|token|api[_-]?key|private|credential|cert|dsn|auth|…`) or
a dev-flagged name; exclude obviously non-secret uppercase config keys; ask when
unsure.

#### F4 (info) — single-shell assumption vs. tool-per-call harness

The prompt assumed a persistent shell, but Claude Code's Bash tool starts a fresh
shell per call, so the "single `APPLIED_AT` for the whole run" guarantee (and the
discovery vars) can diverge across phases on a fresh CREATE. Added a note to
capture `APPLIED_AT`/`APPLIED_AT_DATE` **once** and thread the literal value
forward (and to re-declare/forward every discovery var rather than relying on
shell persistence).

#### F5 (info) — Phase 5 bootstrap stamp with a freshly-migrated `.mcp.json`

The session's MCP server still runs the pre-migration config, so on WSL-from-Windows
a bare `rsct_status` in Phase 5 step 3 may resolve `C:\Windows` /
`rsct_installed: false`. Documented that `project_root` must be passed explicitly
to that call until Claude Code is restarted and the server reloads the `.mcp.json`.

### Fixed (v0.7.17 — CAP-50: audit follow-up — macOS BRE grep, secrets prose false-positive, uninstall/scope-switch orphans, path hardening, doc accuracy)

An audit-level multi-agent sweep (7 dimensions, adversarially verified) of the
CAP-36..49 work surfaced a batch of real issues. Each fix below is smoke-tested
cross-OS / unit-tested; mcp-server stays green.

#### High

- **macOS silent failure in the RSCT_APP header rotation** ([01-setup.md:773,785]).
  The Phase 4.2 Step D guard greps used BRE `[[:space:]]\+` — but `\+` is a GNU
  extension that BSD grep (macOS) treats as a literal `+`, so the guard never
  matched and the header date rotation was skipped silently on macOS
  (anti-pattern #2). Fixed to POSIX `[[:space:]][[:space:]]*`. `-E` is **not** an
  option here — the marker's literal `|` would become ERE alternation. A class
  sweep confirmed these were the only two `grep \+` occurrences in the prompts.
- **Secrets pattern still matched documentation prose** (audit F5). CAP-42's
  `<VAR>\s*[=:]\s*\S+` still fired on `APP_KEY: a chave` (the `:` form is
  ambiguous — YAML assignment vs a doc label). CAP-50 narrows to **`=` only**
  (`<VAR>\s*=\s*\S+`): unambiguous, and `.env`/`*.properties` (the files
  SENSITIVE_VARS is discovered from) use `=`. Real secret VALUES in `:`/YAML are
  still caught by `lib/secrets.ts` value-shape + generic key-name patterns. The
  Phase 4.4 generator now migrates **both** legacy forms (`\bVAR\b` and
  `VAR\s*[=:]\s*\S+`) to the `=` form so re-runs converge. Smoke: `APP_KEY=v`
  matches, `APP_KEY: a chave` does NOT, migration + idempotency verified.

#### Medium

- **Uninstall left `.claude/settings.json` as `{}`** (audit F2). The SessionStart
  hook scrub (03-uninstall.md Phase 4.V.a) always rewrote the file even when it
  became empty. Now it deletes the file when nothing remains — mirroring the
  `.mcp.json` scrub (4.V.a2). Only fires when install created it solely for the
  hook.
- **Orphan `.mcp.json` on a scope switch** (audit #3). When a dev who set up
  project-scope later re-runs `/rsct-setup` with user/skip scope, Phase 4.V.c2
  now **warns** that a committed `.mcp.json` registers rsct — without touching it
  (it is shared via git; removing it would break the team — use `/rsct-uninstall`).
- **`resolveProjectRoot` path hardening** (audit F4/F6/F14). `sanitizeRoot` now
  rejects whitespace-only values (`trim()`) and **relative paths** (the schema
  promises an absolute path; a relative one would silently resolve against the
  server cwd, e.g. `C:\Windows` on WSL), each with a one-time stderr warning.
  +3 unit tests (relative rejected, whitespace rejected, diagnostic once).
- **CLAUDE_PROJECT_DIR observability** (audit F13). The server now emits a
  one-time stderr diagnostic when it resolves the root from `CLAUDE_PROJECT_DIR`,
  so a WSL developer can confirm which detection path fired.
- **CHANGELOG CAP-48 entry was misleading after CAP-49** (audit F4/F8/F9/F17 —
  one issue, four finder hits). The CAP-48 entry called the
  `["--project-root", "${workspaceFolder}"]` form "corrected" / "portable" and
  `args: []` "not safe" — the opposite of what CAP-49 proved. Added a prominent
  *Superseded by CAP-49* banner + fixed the "corrected `args`" line.
- **README falsely called the version a git "tag"** (audit F3). The `v0.7.x`
  versions are committed/merged to `main` but **not git-tagged** (last real tag:
  `v0.7.12-cap35`). Reworded "latest tag" / "current shipped state" to say
  "current `main` state … not yet git-tagged". (Per owner: tags are created only
  on explicit request.)

#### Deferred (needs owner decision)

- **CLAUDE.md anti-pattern #5** only lists `.claude/settings.json` as the
  `JSON.parse→stringify` structured-merge exception; the `.mcp.json` CAP-48/49/50
  operations are the same approved exception but not yet listed there. Editing
  CLAUDE.md requires explicit owner authorization (per its own edit rule), so
  this is pending an OK.

#### Re-triaged out (audit noise)

The sweep confirmed 17 raw findings (0 rejected by its own verifiers), but
re-triage dropped: extracting the prompt node-blocks into tested TS modules (a
large refactor against the bash-in-markdown design), a CAP-8 numbering-gap note
(normal), and a stale-detection miss for `--project-root=value` (a form the
framework never generates; `${` is already caught).

#### Tested

- Smoke (Git Bash): portable RSCT_APP grep matches + rotates; secrets `=`-only
  matches assignments, not prose, with dual-form migration + idempotency.
- mcp-server: `project-root.test.ts` +3 (23 in file); full suite green; build clean.

### Fixed (v0.7.16 — CAP-49: `${workspaceFolder}` in the generated `.mcp.json` broke project-root detection)

A field report on WSL-from-Windows: `rsct_status` / `rsct_load_context` returned
`rsct_installed: false` with `project.root: "C:\\Windows\\${workspaceFolder}"`,
and an explicit `project_root` tool argument was ignored. Two symptoms, **one
cause — introduced by CAP-48**: the `.mcp.json` it generated carried
`args: ["--project-root", "${workspaceFolder}"]`.

**Root cause.** Claude Code does **not** expand `${workspaceFolder}` in
`.mcp.json` args — the server received the literal string. `readOverrideRoot()`
returned it, `resolveProjectRoot` ran `path.resolve("${workspaceFolder}")`
against the process cwd (`C:\Windows`, because Windows rejects a UNC cwd when the
Node server is launched against a `//wsl.localhost/...` project) → the bogus
`C:\Windows\${workspaceFolder}` with no `.rsct.json`. And because the launch
override is evaluated **before** the `startDir`, the explicit `project_root`
argument was discarded. This broke the CAP-48 `.mcp.json` for **every** user
(any project, not only WSL): `resolve("${workspaceFolder}")` never lands on a
real root.

#### Part A — `.mcp.json` uses `args: []` (the form `claude mcp add` actually writes)

- Phase 4.V.c2 now writes `{ "command": "rsct-mcp", "args": [] }` — no path, no
  placeholder. The server auto-detects the root. It also **migrates** a stale
  CAP-48 entry whose args still carry `${...}` / `--project-root` back to
  `args: []` (idempotency was by key, so a re-run would otherwise never fix the
  committed file). `README` + `mcp-server/README` corrected (the README example
  was the original source of the wrong `args`), plus a **Team onboarding** note
  (the committed `.mcp.json` shares the *registration*, not the *binary* —
  every teammate still installs `rsct-mcp`; only the owner runs `/rsct-setup`).

#### Part B — `resolveProjectRoot` hardening (`mcp-server/src/lib/project-root.ts`)

New precedence, highest first, with a placeholder guard at every source:

1. `input.project_root` (explicit tool arg) — now wins over the launch override
   (the schema promised "overrides detection"; previously the launch arg won → Bug 2).
2. launch override (`--project-root` / `RSCT_PROJECT_ROOT`).
3. **`CLAUDE_PROJECT_DIR`** (set by Claude Code) — the walk start; this is what
   lets the server find the project on WSL-from-Windows despite the `C:\Windows` cwd.
4. `process.cwd()`.

`sanitizeRoot()` rejects any source value containing an unsubstituted `${...}`
(one-time stderr warning per source) instead of resolving it against the cwd —
so even a not-yet-migrated `.mcp.json` no longer yields a false negative.

#### Tested

- `project-root.test.ts`: +5 cases (explicit-over-override precedence,
  placeholder override ignored → `CLAUDE_PROJECT_DIR` fallback, placeholder
  explicit ignored → override, `CLAUDE_PROJECT_DIR` as walk start, warn-once).
  **20/20** in the file; full suite **504/504**. The 499 prior tests are
  unchanged — they exercise the override-as-direct-root contract, which is preserved.
- `.mcp.json` merge/migration smoke (5 scenarios): create `args:[]`, idempotent,
  migrate a `${workspaceFolder}` entry to `args:[]` while preserving a dev's
  other server and the `command`, re-run no-op.

**Boundary.** B2 resolves WSL auto-detection only if Claude Code exposes
`CLAUDE_PROJECT_DIR` to the MCP server process (it does for hooks; unverified for
MCP servers). If it does not, the reliable path on WSL remains passing
`project_root` explicitly — which Part A re-enables.

### Added (v0.7.15 — CAP-48: project-scope MCP registration materialized as a committable `.mcp.json`)

> **⚠ Superseded in part by CAP-49 (v0.7.16) and audit F5 (CAP-50).** The text
> below documents the `.mcp.json` `args: ["--project-root", "${workspaceFolder}"]`
> form and argues `args: []` is "not safe". That reasoning was **wrong**: Claude
> Code does not expand `${workspaceFolder}`, so the form broke project-root
> detection for every user. CAP-49 reverted it to `args: []`. Read the CAP-49
> entry above for the correct behavior; the text below is kept as the historical
> record of what CAP-48 shipped.

Closes the field-report E1 gap end-to-end. Until now, choosing **[2] Project
scope** in `scripts/install.sh` only printed instructions — the dev had to run
`claude mcp add rsct rsct-mcp --scope project` by hand in every project. CAP-47
added warnings; CAP-48 makes it actually happen, versioned in the project for
team sharing.

**Design.** `install.sh` runs in the framework dir (it does not know the target
project), so it cannot create the project `.mcp.json` itself. Instead the
installer **records the choice** and `/rsct-setup` (which runs in the project)
**materializes** it:

```
install.sh [2]  ──>  ~/.rsct/mcp-scope = "project"
/rsct-setup     ──>  creates/merges ./.mcp.json  (mcpServers.rsct)
/rsct-uninstall ──>  scrubs the rsct key from ./.mcp.json
```

**install.sh** — each scope branch now writes `~/.rsct/mcp-scope`
(`project` / `user` / `skip`). The [2] branch's message changed: `/rsct-setup`
will auto-create the committable `.mcp.json`; manual `claude mcp add` is now
optional. The CAP-47 user-scope-conflict warning and effective-scope report stay.

**01-setup.md — new Phase 4.V.c2.** Gated on `[ -n "$SANITIZER_SRC" ]` (rsct-mcp
available) AND `mcp-scope = project`. Structured merge (the documented exception,
like the settings.json hook) writes:

```json
{ "mcpServers": { "rsct": { "command": "rsct-mcp",
  "args": ["--project-root", "${workspaceFolder}"] } } }
```

`${workspaceFolder}` is **literal** (resolved by Claude Code per clone), so the
committed file is portable across every teammate's checkout path — confirmed
needed by the `resolveProjectRoot` precedence (cwd at MCP startup is
unreliable; `args: []` is not safe). Idempotent by the `rsct` key (JSON has no
comments — the server name IS the marker). Preserves any other `mcpServers` the
dev added. Created even when a user-scope registration exists locally (the
`.mcp.json` is for teammates who clone). The flag read is `[ -f ]`-guarded and
CRLF-tolerant (`tr -d '\r'`). The forward-looking `.mcp.json` marker note in
Phase 4.4b is updated to reflect that setup now edits the file.

**03-uninstall.md — new Phase 4.V.a2.** Inside the Category-E-gated Phase 4.V,
scrubs `mcpServers.rsct` **by key**, preserving the dev's other servers; removes
`.mcp.json` if it held only rsct; no-op when absent / malformed / already clean.

**Not gitignored.** The RSCT `.gitignore` block (Phase 4.4b) does not list
`.mcp.json`, so it stays trackable/committable (the framework repo's own
`.gitignore` ignores its dev `.mcp.json` — that is the repo, not a target project).

**README** "Project scope detail" rewritten for the auto-create flow and the
`args` form `["--project-root", "${workspaceFolder}"]` — **later reverted to
`[]` by CAP-49** (see the banner at the top of this entry).

#### Tested

- **Merge/scrub prototype** (8 scenarios, exact-byte seeds): create-when-absent,
  idempotent re-run, preserve a dev server `foo` while adding rsct, scrub removes
  rsct keeping foo, scrub removes the file when only rsct, no-op on absent,
  no-op on malformed, keep file when other top-level keys remain.
- **Flag gate** (6 scenarios): `project`+sanitizer → create; re-run → no-op;
  `user`/absent → skip; no sanitizer → skip; CRLF flag → still create; output is
  valid JSON.
- `bash -n scripts/install.sh`; mcp-server build + 499/499 tests (version bump
  lockstep — no TS logic change).

**Boundary.** Setup does NOT invoke `claude mcp add` during the session (direct
structured write is deterministic and CLI-independent). Each teammate still needs
`rsct-mcp` installed (binary on PATH) for the committed `.mcp.json` to connect.

### Fixed (v0.7.14 — CAP-42..47: WSL2-from-Windows field-report follow-up — secrets-pattern false positives, destructive CLAUDE.md UPDATE, bootstrap marker, untracked leak-scan, autocrlf doc, MCP scope)

The C/D/E categories of the same field report (v0.7.13 shipped A+B). These
are robustness, UX, and one design fix. Touches `prompts/01-setup.md`,
`scripts/install.sh`, and `README.md` — no mcp-server TypeScript change
(version bumped for lockstep only). Each bash/logic change smoke-tested in
MINGW64 Git Bash; mcp-server 499/499 still pass.

#### CAP-42 (C1) — `secrets_extra_patterns` fired on prose mentions of the var name

Phase 4.4 generated one regex per `SENSITIVE_VARS` entry as a bare
word-boundary `\b<VAR>\b`. Applied by `scanDiffForSecrets` as an
extra-pattern, that matches the variable NAME **anywhere** in an added
line — including the §E security note that merely *lists* which vars to
watch. Committing the framework's own security doc then tripped
`rsct_request_commit`'s INV-6 and forced the dev to override the block.

**Fix**: generate an assignment-context regex `<VAR>\s*[=:]\s*\S+` (fires
only on an actual `VAR=value` / `VAR: value`, not a prose mention).
Backslashes built via `String.fromCharCode(92)` (anti-pattern #4 / CAP-20).
Re-runs **migrate** any legacy `\b<VAR>\b` entry this run regenerates to the
assignment form (so the array converges instead of carrying both), while
leaving dev-authored patterns — and the CAP-20 corruption cure — untouched.
Smoke (self-contained, exact-byte seed): `APP_KEY=base64:...` matches, the
prose `monitore a variavel APP_KEY` does NOT, custom `^custom-.*$` survives,
a corrupted `\\bOLDVAR\\b` is cured, and the second run is a byte-stable no-op.

#### CAP-43 (C2) — "bootstrap not detected" warned on the first commit after setup

`/rsct-setup` never called `rsct_status`/`rsct_load_context`, so
`.rsct/phase-state.json` landed without a `bootstrap_at` stamp
(`stampBootstrapMarker`, CAP-31). The very first `rsct_request_commit` /
`_push` / `_merge` then warned "bootstrap not detected" even though setup
had just run.

**Fix**: Phase 5 now instructs the agent to call `rsct_status` once at the
end of setup (when `rsct-mcp` is installed), stamping the marker and
silencing the spurious warning.

#### CAP-44 (C3) — Phase 5 leak-scan missed untracked (just-created) files

The review used `git diff | grep`, which never sees files setup just
**created** (`documentation/`, `.rsct.json`, memory entries, the sanitizer)
— they are untracked until `git add`. In practice only
`rsct_request_commit`'s staged-diff INV-6 caught those at commit time.

**Fix**: scan tracked diff **and** untracked files
(`git ls-files --others --exclude-standard`, `grep -I` to skip binaries).
`-iE` is used (not the `-i`+`-F` combo that SIGABRTs on Git Bash grep 3.0 —
CLAUDE.md anti-pattern #7). Smoke: catches a tracked `DB_PASSWORD` and an
untracked `API_KEY`, ignores a clean file.

#### CAP-45 (C4) — `LF will be replaced by CRLF` warnings undocumented

On Windows `autocrlf=true`, git warns on every generated artifact. It is
harmless (every framework SHA strips `\r` first, so idempotency holds), but
was undocumented.

**Fix**: README section explaining the warning is benign and offering an
optional project-root `.gitattributes` (`eol=lf` for the RSCT artifacts) to
silence it. `/rsct-setup` does NOT write it — it won't touch a dev-owned file.

#### CAP-46 (D1) — destructive CLAUDE.md UPDATE replaced rich PT-BR sections silently

Phase 4.2 Step A replaced each `present-ptbr` section wholesale with the
canonical `rules/` content. Those sections are the dev's ORIGINAL prose
(no RSCT marker, no SHA), so — unlike the documentation/memory classifiers
that PRESERVE dev edits — project-specific rules were discarded silently.

**Fix**: Step A now classifies each section as *equivalent* (safe to
replace) or *diverges* (carries project-specific clauses). On divergence the
agent **stops, shows a focused diff, and asks** — offering replace / keep-as-is
(wrap-only) / hand-merge — and defaults to NOT replacing. Recovery via
`git checkout $SETUP_COMMIT_SHA_BEFORE -- CLAUDE.md` is still documented.

#### CAP-47 (E1) — `install.sh` project-scope choice masked by a user-scope registration

Choosing `[2] Project scope` only printed instructions. If rsct was already
registered at **user** scope, it resolved in every project regardless — so
`claude mcp list` showed ✓ Connected and masked the chosen scope (the report:
"chose project but stayed global, no warning").

**Fix**: `[2]` now detects an existing user-scope registration (parse
`~/.claude.json` `mcpServers.rsct`, same method as the default branch) and
warns, pointing at `claude mcp remove rsct --scope user`. The install
summary also reports the **effective** user-level scope so the dev knows what
actually resolves.

### Fixed (v0.7.13 — CAP-36..41: WSL2-from-Windows field-report — `.rsct.json` render, write-failure guards, UNC paths, ESM sanitizer, encoded-path resolution)

A field report from a real install on **WSL2-accessed-from-Windows** (Claude
Code + framework + memory on the Windows side; the Laravel/Pest repo living in
the Ubuntu distro, reached over the UNC share `//wsl.localhost/Ubuntu/...`)
surfaced two confirmed output bugs and four portability gaps specific to that
split-filesystem topology. All six are in `prompts/01-setup.md` bash (no
TypeScript/mcp-server change); each was smoke-tested in the same MINGW64 Git
Bash that produced the report. The unifying cause across the gaps: the prompts
assume the project, `~/.rsct`, and `~/.claude` share one `$HOME`/filesystem —
which WSL2-from-Windows splits.

#### CAP-36 (A1) — `protected_branches` rendered invalid JSON

The `rsct.json.template` line carried the placeholder with **literal brackets**
(`"protected_branches": [PROTECTED_BRANCHES_JSON_ARRAY],`), and the Phase 4.4
render `sed -e "s|\[PROTECTED_BRANCHES_JSON_ARRAY\]|${PROTECTED_JSON}|g"`
matched (and consumed) those brackets — but `PROTECTED_JSON` was built without
any. Result: `"protected_branches": "main", "master",` — invalid JSON that
broke every downstream `JSON.parse`. The existing placeholder-sweep check did
not catch it (no `[PLACEHOLDER]` token survives — the values are just
malformed).

**Fix**: build the CSV inner first, then wrap once (`PROTECTED_JSON="[${INNER}]"`),
so the replacement supplies the brackets the sed consumed. Empty branch list →
`[]` (valid). Added a structural `node -e 'JSON.parse(...)'` sanity gate after
the placeholder sweep (skipped silently when no node runtime — rsct-mcp already
requires one). Smoke: `["main","master","test","dev"]`, single-branch, and
empty all render VALID; the pre-fix form reproduces INVALID.

#### CAP-37 (A2) — CREATE logged/counted even when the write failed

In Phases 4.5 / 4.5b / 4.V.b the pattern was
`mkdir -p ...; { printf ...; } > "$TARGET"; grep ...; echo CREATE; COUNT++`.
When `mkdir`/redirect failed (e.g. the CAP-38 UNC EROFS below), the post-write
`grep` returned non-zero on the missing file — the only `exit 1` guarded
placeholder leaks, not write failure — so `CREATE` was still printed and the
counter bumped. The report saw `CREATE=5` with 2 nonexistent files.

**Fix**: `|| { echo ERROR; exit 1; }` on both `mkdir` and the redirect, plus a
`[ -f "$TARGET" ]` existence gate before logging/counting. Applied to both CREATE
paths and the sanitizer copy; UPDATE redirects got the `||`-guard too. Smoke:
redirect into a directory path → guard fires, exit 7 (no false CREATE).

#### CAP-38 (B1) — `mkdir -p` aborts on the UNC root `//wsl.localhost`

`mkdir -p "$(pwd)/documentation/impact"` with `pwd=//wsl.localhost/Ubuntu/...`
makes `mkdir` walk components from `//wsl.localhost` (a read-only network mount)
and abort: `cannot create directory '//wsl.localhost': Read-only file system`.
This silently skipped creation of `documentation/{impact,tests,knowledge}/`,
`.rsct/scripts/`, and `.claude/`. Note the split from file writes: an *absolute*
UNC `> "$TARGET"` redirect works (MSYS maps it to the Windows `\\wsl.localhost\`
backend) — **only `mkdir -p` is UNC-hostile** because it tries to recreate the
mount root.

**Fix**: make only the `mkdir` calls relative (the cwd is already the project
root). Phases 4.5/4.5b use `mkdir -p "$(dirname "$TARGET_REL")"` (TARGET_REL is
already relative); the sanitizer/settings phases use `mkdir -p ".rsct/scripts"`
/ `mkdir -p ".claude"`. The absolute `TARGET`/`SETTINGS_PATH` used for the
write itself stays absolute (works over UNC). Smoke: relative nested `mkdir -p`
of `documentation/impact` succeeds.

#### CAP-39 (B3) — `npm root -g` returns a native Windows path used inside bash

In Phase 4.V.a, `npm root -g` on Windows returns `C:\Users\...\node_modules`
(backslashes), yielding mixed separators
(`C:\...\node_modules/rsct-mcp/dist/...`) downstream. It worked only by Git
Bash tolerance.

**Fix**: normalize with `cygpath -u` when present (`command -v cygpath`). On
Linux/macOS cygpath is absent, so the value is preserved unchanged — portable.
Smoke: `C:\Users\...\npm\node_modules` → `/c/Users/.../npm/node_modules`.

#### CAP-40 (B4) — ESM sanitizer copied into a possibly-CommonJS project

`dist/scripts/sanitize-permissions.js` is ESM (`import ... from 'fs'`). Copied
as a bare `.js` into `.rsct/scripts/`, Node resolves the module type from the
nearest `package.json` walking up — in a CommonJS project (Laravel/Vite root
with `"type":"commonjs"`, or no package.json), `.js` defaults to CommonJS and
the SessionStart hook throws *"Cannot use import statement outside a module"*.
The report saw exit 0 only because **Node 22.7+ auto-detects ESM syntax when
the type is *ambiguous*** — latent, version- and project-dependent.

**Fix**: write `.rsct/scripts/package.json` `{ "type": "module" }` alongside the
copy, pinning ESM regardless of host project module system or Node version.
Removed by the existing uninstall `rm -rf .rsct/scripts`. Smoke (forced root
`"type":"commonjs"`): without the local package.json → `import` fails; with it →
runs.

#### CAP-41 (B2) — `PROJECT_ENCODED` resolution for UNC/WSL + `grep -iF` crash

On WSL2-from-Windows the project root is a driveless UNC path, and the Phase 1.7
encoding (built around `pwd -W`/`cygpath -w`) is not guaranteed to reproduce the
on-disk dir name Claude Code created — risking memory written to a fresh dir
beside the real one. The pre-existing fuzzy fallback was diagnostic-only.

**Fix**: when the computed `MEMORY_DIR` is absent, resolve from disk — adopt an
existing `projects/` entry **only** when the match is unambiguous (exactly one
dir whose name contains the basename AND has a `memory/` subdir). Zero/many
matches → keep the computed value and defer to Phase 3 (never write two encoded
dirs). A final `effective value` echo is the authoritative one for Phase 4.6.

**Cross-OS bug found while validating this fix**: the GNU **grep 3.0** bundled
with Git Bash **SIGABRTs** (`Aborted — core dumped`, rc=134) on the `-i`+`-F`
flag combination *regardless of input* (`-iF`, `-Fi`, `-qiF` all crash; `-iE`,
`-qiE`, `-qF`, `-qxF` are fine). The Phase 1.7 fuzzy line already used
`ls | grep -iF "$BASENAME"` — it crashed on every Windows run, silently (tail of
the block). The resolver now matches with a case-folded `tr`+`case` glob (POSIX,
crash-free on all three OSes), eliminating the only `-iF` in the codebase. Smoke:
unique-resolve, ambiguous-defer, no-match-create, empty/absent `projects/`
null-safety, and case-insensitive match all pass.

#### Scope of this ship

WSL2-specific **bugs and portability gaps (categories A + B)** only. The field
report's later categories are NOT in this ship: secrets-pattern false positives
(C1), bootstrap-marker on setup (C2), untracked leak-scan (C3), autocrlf note
(C4), destructive CLAUDE.md UPDATE default (D1), and `install.sh` MCP-scope
reporting (E1) remain open for a follow-up.

### Improved (v0.7.12 — CAP-35: `last_capture` preservation across re-runs)

**Bug class**: `[CREATED_AT]` placeholder, fixed by CAP-23 to no longer
leak verbatim, was substituted with `${APPLIED_AT_DATE}` (the date of
the current `/rsct-setup` run) on EVERY re-run. Result: every file
containing `last_capture: [CREATED_AT]` in its template body (1
`infrastructure.md` + 10 knowledge categories with a `last_capture`
frontmatter line) flipped to a spurious **UPDATE** on every re-run —
even when zero real template content had changed. The acme-api
2026-06-10 dogfood reported exactly this pattern: 10 files marked
UPDATE with the only diff being `last_capture: 2026-06-08` →
`last_capture: 2026-06-10`. Functionally correct, semantically wrong:
"last_capture" should reflect when the dev last meaningfully captured
into the section, not when the framework last re-ran setup.

#### Fix — preserve existing `last_capture` value on UPDATE

Phase 4.5 and Phase 4.5b sed pipelines now read the TARGET body before
resolving the template, extract any existing
`last_capture: YYYY-MM-DD` line, and pass that value as
`EFFECTIVE_CREATED_AT` to the substitution. The fallback to
`${APPLIED_AT_DATE}` (today) only fires when:
- The TARGET file does not exist (CREATE path — fresh stamp is
  correct).
- The TARGET has no `last_capture` line at all (older template that
  didn't carry the metadata).
- The existing value is a non-date sentinel (e.g., `<TODO>`, `unknown`,
  empty) — regex requires a strict `[0-9]{4}-[0-9]{2}-[0-9]{2}`.

Reader fragment:

```bash
EFFECTIVE_CREATED_AT="${APPLIED_AT_DATE}"
if [ -f "$TARGET" ]; then
  EXISTING_LAST_CAPTURE=$(tr -d '\r' < "$TARGET" 2>/dev/null \
    | grep -E '^last_capture:[[:space:]]+[0-9]{4}-[0-9]{2}-[0-9]{2}[[:space:]]*$' \
    | head -1 \
    | sed -E 's/^last_capture:[[:space:]]+([0-9]{4}-[0-9]{2}-[0-9]{2}).*$/\1/')
  if [ -n "$EXISTING_LAST_CAPTURE" ]; then
    EFFECTIVE_CREATED_AT="$EXISTING_LAST_CAPTURE"
  fi
fi
```

CRLF tolerant (`tr -d '\r'` before grep — same CAP-10/16 idiom).
POSIX ERE (`-E`) for cross-OS BSD/GNU portability (CAP-21 idiom).

#### Effect on the 4-state classifier

Idempotency restored:

- **First run** on a fresh file → CREATE with `last_capture: <today>`.
  Stored marker SHA = SHA of body containing today's date.
- **Subsequent run** with no template change → `EXISTING_LAST_CAPTURE`
  matches the marker's body date → TEMPLATE_BODY_SHA equals
  USER_BODY_SHA → **SKIP**. No spurious UPDATE.
- **Subsequent run with real template change** (different non-date
  content) → SHAs still differ → UPDATE legitimately, with
  `last_capture` preserved across the rewrite (not reset to today).

#### Anti-regression check (CAP-23) unaffected

The post-write `grep -qE '\[(APP_NAME|CREATED_AT|...)\]'` check
continues to fail loud if any framework placeholder survived
substitution. CAP-35 only changes the value substituted into
`[CREATED_AT]`, not whether substitution occurs.

#### Tested

- **7-scenario smoke** (`cap35-smoke.sh`):
  1. CREATE (target absent) → uses today's date ✓
  2. UPDATE with existing 2026-06-08 → preserves 2026-06-08 ✓
  3. Target with `<TODO>` sentinel → falls back to today ✓
  4. Target with very old date (2025-01-15) → preserved ✓
  5. Idempotency — RUN1 body byte-identical to RUN2 ✓
  6. Target without any `last_capture` line → fallback today ✓
  7. CRLF Windows-style target → date preserved (tr -d \r works) ✓
- mcp-server: 499/499 tests PASS (no impact — change is in the
  prompts/01-setup.md bash, not in the TypeScript source), typecheck
  clean, build clean.

#### What this cures in the acme-api dogfood

On the next `/rsct-setup` re-run after upgrading to v0.7.12+,
infrastructure.md and the 9 affected knowledge files (anti-decisions
is PRESERVE_WITH_WARNING regardless) will SKIP instead of UPDATE,
because their bodies already carry `last_capture: 2026-06-10` from the
v0.7.11 install — and CAP-35 will read that value back instead of
re-resolving to whatever today's date happens to be.

#### Boundary

Only `[CREATED_AT]` gets the preservation treatment, and only for the
`last_capture: YYYY-MM-DD` line shape. Other placeholders
(`[APP_NAME]`, `[ORG_SLUG]`, etc.) continue to substitute uniformly —
their values are derived from configuration, not from disk state, so
preservation logic does not apply.

### Improved (v0.7.11 — CAP-33 + CAP-34: bootstrap visibility extended to §C-gated mutations + docs/rules sweep)

Closes the visibility gap noted in v0.7.10's CHANGELOG: CAP-31
surfaced bootstrap state only in `rsct_phase_code_start`. The §C
mutating family (`rsct_request_commit`, `_push`, `_merge`) sat downstream
of the same §0 contract but did not check it. CAP-33 extends the
visibility, CAP-34 sweeps docs/rules to reflect the consolidated state.

#### CAP-33 — bootstrap visibility on `request_commit`, `request_push`, `request_merge`

**Refactor**: `evaluateBootstrapMarker` (and its `BootstrapMarker` type)
moved from `tools/phase-code-start.ts` to `lib/phase-scope.ts` so all
mutating tools can share the same evaluator without duplicating the
threshold logic or the hint text.

**Fix — applied uniformly across the three request tools**:

In the success (post-mutation) path of each tool:
1. Call `evaluateBootstrapMarker({ projectRoot, now })`.
2. If `status !== 'fresh'`:
   - Append `bootstrap.hint` to `hints[]` (visible to the agent and
     surfaced in the response).
   - Emit a `<tool>.bootstrap_warning` audit entry with
     `bootstrap_status`, `bootstrap_at`, `age_ms`, and tool-relevant
     metadata (branch, remote, sha, etc.) — never blocks the mutation.
3. Add `bootstrap_marker` to the output payload so callers can branch
   programmatically instead of grepping hint strings.

**Audit events added**:
- `request_commit.bootstrap_warning`
- `request_push.bootstrap_warning`
- `request_merge.bootstrap_warning`

**Why soft enforcement**: the mutation already passed §C
(`dev_approval` consumed, OS dialog confirmed). Rejecting after that
point would invalidate the consumed approval and corrupt the
`approvals-seen.json` accounting. Warn + audit is the right severity
for "§0 was probably skipped but commit/push/merge happened anyway"
— makes drift visible without breaking workflows.

#### CAP-34 — docs/rules sweep

- `rules/C-reauthorize.md` — new paragraph documenting CAP-33: when
  bootstrap is missing/stale on a mutation, hint + audit are emitted;
  always soft, never reject.
- `README.md` — current shipped state advanced to
  `v0.7.11-cap33-cap34` with the bootstrap-visibility-extended
  description.
- `examples/README.md` — version reference advanced to match.
- Audit-level sweep confirmed: no other prompts / templates / rules
  surfaces the previous "v0.7.10" tag string; no orphan references.

#### Tested

- **4 new unit tests** across the three request-tool test files:
  - `request-commit.test.ts` — missing bootstrap emits warning + audit
  - `request-commit.test.ts` — fresh bootstrap (no hint, no audit)
  - `request-push.test.ts` — missing bootstrap on push
  - `request-merge.test.ts` — missing bootstrap on merge
- **All 495 existing tests** continue to pass — `evaluateBootstrapMarker`
  is a pure read of `phase-state.json`; no side effects on legacy
  paths.
- **mcp-server**: 499/499 tests PASS (up from 495), typecheck clean,
  build clean.

#### Boundary state

Full gate / visibility chain now reaches every §C-gated mutation
endpoint:

```
rsct_status / rsct_load_context → stamps bootstrap_at
   ↓
rsct_classify_task → records tier_max
   ↓
rsct_phase_code_start checks:
   1. classify_gate (CAP-30) — rejects downgrade
   2. verification_gate (CAP-28) — rejects without completed V
   3. bootstrap_marker (CAP-31) — warns if §0 stale/missing
   ↓
rsct_request_commit / _push / _merge checks:
   1. §C gate (dev_approval + OS dialog)
   2. INV-5 branch protection
   3. INV-6 secrets scan (commit only)
   4. bootstrap_marker (CAP-33) — warns if §0 stale/missing
```

Every mechanical gate that exists in the framework is now reachable at
the appropriate entry point, with override flags audit-logged where
overrides are allowed and warnings audit-logged where enforcement is
soft.

### Added (v0.7.10 — CAP-30 + CAP-31 + CAP-32: classify→code-start mechanical link, bootstrap visibility, decisions/anti-decisions clarity)

Trio that closes the remaining architectural gaps from the bug report
that motivated CAP-28/29:
- **CAP-28** (v0.7.8) closed self-authorized V skip mechanically.
- **CAP-29** (v0.7.9) strengthened the upstream signal so tier=complex
  fires more often.
- **CAP-30** persists the classifier verdict and rejects code_start
  when the agent passes a *lower* tier than the recorded max
  (closes the "lie about tier" residual vector).
- **CAP-31** stamps §0 bootstrap timestamps so downstream mutating
  tools can see whether bootstrap was performed in the current session
  window (closes Bug #3 from the audit — pulou §0 bootstrap).
- **CAP-32** clarifies the documental confusion between
  `decisions.md` (positive adopted decisions) and
  `anti-decisions.md` (rejected/abandoned approaches) — Bug #5 from
  the audit.

#### CAP-30 — mechanical link `classify_task` → `code_start`

**Schema additions** on `PhaseState`:
```ts
last_classify?: {
  tier: string         // most recent verdict
  tier_max: string     // highest ever recorded (ratchet — cannot lower)
  classified_at: string
  signals_summary?: string
}
```

**`rsct_classify_task`** now writes this block on every call via
`stampClassifyVerdict` (lib/phase-scope). The ratchet: a later weaker
classify call CANNOT lower `tier_max` — only `tier` reflects the
latest. This defends against the downgrade attack where the agent
re-runs classify with a softer description after first getting
`complex`.

**`rsct_phase_code_start`** new gate (`evaluateClassifyGate`):
1. No `last_classify` block → `no_record` (gate inactive, fall through)
2. `spec_tier` rank ≥ `tier_max` rank → `satisfied`
3. `spec_tier` rank < `tier_max` rank:
   - `override_classify_downgrade=true` → `overridden` (audit-logged
     as `code.start.classify_downgrade_override`)
   - else → `rejected_downgrade` (audit-logged as
     `code.start.rejected` with `reject_kind: 'classify_downgrade'`)

Output now carries `classify_gate` alongside `verification_gate`.
Reject envelope uses new top-level status `classify_gate_rejected`.

Tier rank (`tierRank` in `lib/phase-scope`): trivial=0 < small=1 <
standard=2 < complex=3. Unknown tier → 0 (most permissive — never
false-rejects on a malformed state).

#### CAP-31 — bootstrap visibility (soft enforcement)

**Schema addition** on `PhaseState`:
```ts
bootstrap_at?: string  // ISO timestamp of last rsct_status / rsct_load_context call
```

**`rsct_status`** and **`rsct_load_context`** stamp `bootstrap_at`
via `stampBootstrapMarker` (lib/phase-scope). Best-effort write —
failures swallowed (these are read-only diagnostic tools at the API
contract).

**`rsct_phase_code_start`** new evaluator (`evaluateBootstrapMarker`):
- `bootstrap_at` absent → `missing` (loud hint + audit
  `code.start.bootstrap_warning` with `bootstrap_status: missing`)
- `bootstrap_at` older than `BOOTSTRAP_STALE_MS` (4 hours) → `stale`
  (warn hint + audit with `bootstrap_status: stale` + `age_ms`)
- `bootstrap_at` ≤ 4h → `fresh` (no hint, no audit)

Soft enforcement intentional — bootstrap is a recommendation, not a
hard gate (a fresh project install legitimately has no stamp; agent
that bootstraps mid-session should not fail). The warning + audit
trail makes drift visible without breaking workflows.

Output now carries `bootstrap_marker` alongside other gate diagnostics.

#### CAP-32 — `decisions.md` vs `anti-decisions.md` clarity

**Issue**: the acme-api dev correction surfaced that the
agent put a *rejected approach* into `decisions.md` (which is for
adopted decisions). The current rule H mentioned only `decisions.md`;
`anti-decisions.md` was documented under
`doc-templates/knowledge/anti-decisions.md.template` but not
distinguished in the §H ADR-learning rule or in the auto-learning
memory entry. Agents lacked clear guidance on which file to use.

**Fix**:
- `rules/H-adr-learning.md` — new table mapping each file to its
  purpose + concrete examples ("we do X" → decisions.md; "we tried
  Y and dropped it" → anti-decisions.md) + criteria block for
  anti-decisions in parallel with criteria for decisions.
- `memory-templates/feedback_adr-autolearning.md` — mirrors the
  rule H distinction so the memory entry agents recall in-session
  also carries the choosing rubric.

#### Tests

- **7 new unit tests** in `phase-code-start.test.ts`:
  - CAP-30 reject downgrade (complex → trivial)
  - CAP-30 satisfied (>= tier_max)
  - CAP-30 override with audit
  - CAP-30 no_record fall-through
  - CAP-31 missing bootstrap warning + audit
  - CAP-31 stale bootstrap warning
  - CAP-31 fresh bootstrap (no hint)
- **All 488 existing tests** continue to pass — `classify_gate.status='no_record'` makes the gate inactive when no classify is recorded, preserving backward compat across existing test scenarios.
- **mcp-server**: 495/495 tests PASS (up from 488), typecheck clean,
  build clean (bundle 265.95 KB, +7.63 KB vs v0.7.9 for the new
  schema fields + writers + readers + gate logic).

#### Test isolation fix (CAP-31 side effect)

`rsct_status` and `rsct_load_context` tests pass `project_root:
SAMPLE_RSCT` to exercise fixture loading. The CAP-31 stamp now writes
`phase-state.json` into that fixture's `.rsct/` directory, dirtying
the working tree on every test run. Added gitignore patterns under
`mcp-server/tests/fixtures/**/.rsct/` for runtime artifacts
(`phase-state.json`, `phase-state.lock`, `audit.log`,
`approvals-seen.json`) so the fixture's tracked `.rsct.json` stays
clean while runtime stamps are local-only.

#### Boundary closed

The full chain is now mechanically enforced:

```
rsct_classify_task → records tier_max in phase-state
   ↓
rsct_phase_code_start checks:
   1. classify_gate (CAP-30) — reject if spec_tier < tier_max
   2. verification_gate (CAP-28) — reject if V not completed (≥ standard)
   3. bootstrap_marker (CAP-31) — warn if §0 not done in 4h window
```

An agent that wants to bypass any of these gates must pass the
matching explicit override flag (`override_classify_downgrade`,
`override_verification_skip`), each audit-logged. No soft "skip
because it feels optional" path remains.

#### Remaining open items (not closed in this ship)

- **`rsct_request_*` family** (commit/push/merge) does not yet warn
  on missing bootstrap. CAP-31 currently surfaces only in
  `phase_code_start`. If the dev wants bootstrap visibility on commit
  gates too, that's a CAP-33+ follow-up (sound design but increasing
  scope of the writer touchpoints).
- **Tier hard-link**: agent can still pass an incorrect
  `spec_tier='complex'` (upgrade) when the classifier said
  `'standard'` — CAP-30 only blocks downgrade. Upgrades are
  considered safe (agent voluntarily entering more rigor).

### Improved (v0.7.9 — CAP-29: `rsct_classify_task` multi-concern + step-count detection)

**Bug class**: heuristic-induced under-classification. The pre-v0.7.9
classifier scanned for architecture / multi-file / trivial / mutation
keywords only. Multi-concern tasks (DTO + service + listener + template +
test) collapsed to `tier='standard'` because no single keyword group
hit hard enough, and the agent then chose to skip V — exactly the
acme-api 2026-06-09 case CAP-28 closed mechanically at the
gate. CAP-29 closes it upstream by making the classifier itself
recognize multi-concern shape, so the agent receives `tier='complex'`
with the correct hint chain ("V phase MANDATORY") instead of a soft
"standard" that invited the skip in the first place.

#### Fix — two new signal families layered into the cascade

**1. `CONCERN_LEXICONS`** — 7 independent technical-concern categories:
- `dto` (dto, record, schema, entity, value object, payload)
- `service` (service, business logic, use case, regra de negócio)
- `listener` (listener, event handler, event-driven, subscriber, ...)
- `template` (template, render, html, view, ui, email template)
- `test` (unit test, junit, vitest, mock, mockito, assertj, ...)
- `persistence` (query, sql, repository, jpa, hibernate, migration, ...)
- `api` (endpoint, controller, rest, route, http, webhook)

Each category has multilingual entries (EN + pt-BR) with narrow,
non-overlapping vocabulary. Substring match is case-insensitive and
order-independent. `detectConcerns()` returns the set of category
keys that hit — cardinality drives the cascade.

**2. `countSteps()`** — multi-step plan detector. Matches `\b(passo|step)\s+\d+\b` AND numbered-list lines `(?:^|\n|\s)(\d+)\.\s+\S`.
Returns the count of distinct step markers. 4+ steps signals an
explicit multi-step plan that needs the full cycle.

#### New cascade branches (inserted between trivial and small)

```
1. archHits > 0                                 → complex (unchanged)
2. multiHits > 0                                → standard (unchanged)
3. trivialHits + concerns=0 + steps<4 + <12w    → trivial (tightened)
4. NEW: stepCount ≥ 4                           → complex
5. NEW: concerns.size ≥ 3                       → complex
6. NEW: concerns.size === 2                     → standard
7. mutationHits + ≤20w + concerns.size ≤ 1      → small (tightened)
8. default                                      → standard (unchanged)
```

Trivial branch (3) now also requires `concerns=0` and `steps<4` —
prevents a "fix typo" + 4 concerns mention from collapsing to trivial.
Small branch (7) now also requires `concerns.size ≤ 1` — a 2+ concern
task escalates to standard or complex regardless of mutation verb
shortness.

#### New `signals[]` entries

Output `signals[]` now surfaces `concerns:[X,Y,Z]` (sorted) and
`steps:N` alongside the existing `architecture / multi-file /
trivial-shape / mutation-verbs / word_count`. The dev (and the next
LLM session) sees exactly which signals fired in the decision —
explains the upgrade without grepping reasoning text.

#### Hint refresh for CAP-28 alignment

Hints for `standard` and `complex` tiers now reference CAP-28 by
name and call out the mechanical gate behavior of
`rsct_phase_code_start`:

> Standard tier — CAP-28: rsct_phase_code_start REJECTS with
> reject_kind=verification_required unless V phase completed (or
> override_verification_skip=true passed).

Previously the standard hint said V was "optional" — exactly the
soft-language vector that led to the acme-api skip. Closed.

#### Tested

- **6 new unit tests** in `classify-task.test.ts`:
  - 3+ concerns → complex
  - 2 concerns → standard
  - 4+ numbered steps → complex
  - single concern + short mutation → small (no regression)
  - acme-api-like task (DTO + service + listener + template
    + test) → complex (real dogfood case from 2026-06-09)
  - trivial doc-fix unaffected (no concerns) → trivial
- **17 existing tests** pass unchanged (no regression in trivial /
  small / standard / complex / pt-BR / CAP-6 expanded vocabulary
  paths).
- **mcp-server**: 488/488 tests PASS (up from 482), typecheck clean,
  build clean.

#### Boundary

The classifier is still **advisory** at this layer — `phase_code_start`
remains the mechanical gate (CAP-28). An agent that chooses to pass
`spec_tier='trivial'` to `code_start` despite a complex
classify result still bypasses the gate. Closing that final vector
(mechanical link between classify_task and code_start tier) is a
candidate CAP-30+ — would require persisting the classify_task
verdict and reading it back at code_start.

### Added (v0.7.8 — CAP-28: hard verification gate on `rsct_phase_code_start`)

**Bug class addressed**: agent self-authorization to skip the V phase
between spec and code. Per `acme-api` 2026-06-09 session log,
the agent received `next_recommended_phase: 'verification'` from
`rsct_phase_spec_complete`, classified the task as `standard` via
`rsct_classify_task`, and decided "verification is optional, going
straight to code" — invoking `rsct_phase_code_start` without ever
calling `rsct_phase_verification_start`. The dev had to intercept and
revert. Identical class to CAP-15 execution mandate (canonical bash
literally executed) but at the phase-flow layer.

**Why earlier mitigations did not catch it**: `spec_complete` only
emits a soft hint string (`"Next recommended phase: 'verification'"`)
and `rsct_classify_task` heuristic surfaces tier=standard from
word-count + mutation-verb signals without any mechanical link to the
phase machine. Pure agent-compliance contract, no enforcement —
exactly the brittleness `rsct-mcp` exists to close (see
project_mcp-consciousness "mechanical layer must block behavioural
shortcuts").

#### Fix — hard gate at code-start entry point

`rsct_phase_code_start` gains two new input fields and a mechanical
gate evaluator:

| Field | Type | Default | Behaviour |
|---|---|---|---|
| `spec_tier` | `'trivial' \| 'small' \| 'standard' \| 'complex'` | `'standard'` | Canonical RSCT tier; tier ∈ {trivial, small} bypasses the gate automatically per the tier table in `prompts/B-architect-plan.md`. tier ∈ {standard, complex} requires V completion or explicit override. |
| `override_verification_skip` | `boolean` | `false` | Explicit acknowledgment of skipping V for tier ∈ {standard, complex}. When `true`, the override is recorded in `.rsct/audit.log` as `code.start.verification_override`. Use only when the dev has explicitly chosen to bypass V. |

Gate decision tree (`evaluateVerificationGate`):

1. `tier ∈ {trivial, small}` → `bypassed_tier`, proceed
2. `tier ∈ {standard, complex}`:
   - V block in `phase-state.json` matches `spec_ref` AND has `completed_at` → `satisfied`, proceed
   - V block matches `spec_ref` but no `completed_at` → `rejected_incomplete`, fail with hint to call `rsct_phase_verification_complete` first
   - V block absent OR `spec_ref` mismatch:
     - `override_verification_skip=true` → `overridden`, proceed (audit-logged)
     - else → `rejected_required`, fail with hint to run V or pass override

Rejected paths emit `code.start.rejected` audit entries with
`reject_kind ∈ {verification_required, verification_incomplete}`.
Success paths surface `verification_gate.status` in the tool output for
in-conversation transparency.

#### Supporting change — preserve V block as audit trail

`rsct_phase_verification_complete` previously **deleted** the
`verification` sub-block from `phase-state.json` on success. This made
"did V actually complete for this spec?" impossible to answer
post-hoc. The complete handler now:

- Preserves the verification block instead of deleting it
- Sets `completed_at` to the completion timestamp
- Prunes large arrays (`findings`, `discovered_importers`,
  `declared_paths`) — their content already lives in
  `.rsct/audit.log` as per-finding `verification.finding` /
  `verification.action` entries, so the state file stays bounded
- Retains `spec_ref`, `spec_tier`, `started_at`, `completed_at`,
  `persona` as durable metadata for the CAP-28 gate

`cleared_verification: true` semantics unchanged (workload is cleared;
metadata is the trail).

#### Schema additions to `phase_code_start` output

New top-level field `verification_gate: VerificationGate` on both
success and reject paths. The reject path uses a new status value
`verification_gate_rejected` (alongside the existing `started` /
`phase_already_active` / `state_write_failed`) so callers can branch
mechanically instead of grepping the hint string.

#### Tested

- **8 new unit tests** in `phase-code-start.test.ts` covering:
  trivial bypass / small bypass / standard + V completed (satisfied)
  / standard + V incomplete (rejected) / standard + no V no override
  (rejected) / standard + no V with override (proceed + audit) /
  complex + no V (rejected) / V completed for a different spec_ref
  (rejected) / default tier=standard active when omitted.
- **2 updated tests** in `phase-verification-complete.test.ts`:
  happy-path + clear_phase=false now assert the V block is preserved
  with `completed_at` instead of `undefined`.
- **1 updated test** in `phase-pairs-smoke.test.ts`: code-start smoke
  now passes `spec_tier='trivial'` to bypass the gate (focus is
  phase-state write + scope_globs, not V semantics — V gate has
  dedicated coverage).
- mcp-server: 482/482 tests PASS (up from 473 — 8 new + 1 updated),
  typecheck clean, build clean (bundle 255.34 KB, +5.66 KB vs v0.7.7
  for the gate logic + audit + schema).

#### Backward compat

- Old projects whose `phase-state.json` was written by a pre-v0.7.8
  `verification_complete` (V block already deleted) reach
  `rejected_required` on subsequent `code_start`. The dev passes
  `override_verification_skip=true` once to bypass; future V runs
  populate the new shape and the gate works mechanically thereafter.
- Trivial/small workflows are unaffected — they bypass the gate by
  tier.

### Fixed (v0.7.7 — CAP-25 + CAP-26 + CAP-27: M3 phase-state hygiene sweep)

Trio of related bugs/gaps centered on `.rsct/phase-state.json` —
the artifact the M3 phase machine writes on every
`rsct_phase_*_start/_complete` call. The file never got first-class
treatment across the framework's install/uninstall path despite
shipping in v0.3.0 (M3 release). All three close the same surface.

#### CAP-25 — `.rsct/phase-state.json` missing from gitignore block

**Bug**: the `.gitignore` RSCT block written by Phase 4.4b of
`prompts/01-setup.md` listed `.rsct/audit.log` and
`.rsct/approvals-seen.json` but NOT `.rsct/phase-state.json`. Every
project with M3 phase tools used showed `.rsct/phase-state.json` as
untracked in `git status` forever, polluting the working tree on
every run. Bug existed since M3 phase machine shipped (v0.3.0+).

**Captured by**: `acme-api` dev session running a spec→code
cycle that noticed the orphan file in `git status` after task
completion. Never tracked in any branch — pure untracked litter.

**Fix**:
1. Add `.rsct/phase-state.json` AND `.rsct/phase-state.lock` to
   `PATTERN_BLOCK` (canonical block written on fresh install). The
   `.lock` file is the advisory lock the M3 writer uses to serialize
   writes — normally released, but can persist briefly if a process
   crashes mid-write.
2. Add two backfill cases mirroring CAP-16 (`spec_*.md` alias backfill
   from v0.7.1): scans marker-wrapped blocks for each line and appends
   it in canonical position when missing
   (`.json` after `approvals-seen.json`; `.lock` after `.json`).
   POSIX-portable, CRLF-tolerant (`tr -d '\r'` idiom mirror).

**Backward compat**: projects with pre-v0.7.7 `.gitignore` RSCT block
get the new line appended on next `/rsct-setup` run via backfill —
same idempotent pattern as CAP-16. No marker rewrite, no duplicates,
dev-custom lines outside the block preserved. No manual intervention.

#### CAP-26 — `prompts/03-uninstall.md` left `.rsct/phase-state.json` orphan

**Bug**: the uninstall path did not delete `.rsct/phase-state.json`.
Seven adjacent inconsistencies, all rooted in the same omission (the
file was treated as "M3 artifact, future-proof, currently absent on
M2 installs" when in fact M3 was the live phase machine writing it
on every phase tool invocation):

| Site | Before | After |
|---|---|---|
| Line 165 (Phase 1.6 catalogue intro) | "four M2-installed artifacts" | "framework-installed artifacts ... phase-state on the fly by M3" |
| Line 173 (artifact table) | "M3 artifact, future-proof / Currently absent on M2 installs" | "M3 phase machine on every phase_*_start/_complete call / remove (analogous to approvals-seen)" |
| Line 179 (inventory example) | `phase-state:absent` | `phase-state:present` |
| Lines 282-283 (Category E table) | no row for phase-state | new row: default-remove, silent (mirror of approvals-seen) |
| Lines 332-336 (display block) | three .rsct lines | four .rsct lines including phase-state |
| Line 358 (silent-removal parens) | `(scripts/ and approvals-seen.json removed silently)` | `(scripts/, approvals-seen.json, and phase-state.json removed silently)` |
| Line 660 (Phase 4.V.c canonical bash) | only `rm -f .rsct/approvals-seen.json` | adds `rm -f .rsct/phase-state.json` + `rm -f .rsct/phase-state.lock` (defensive against stale lock) |
| Line 716 (Phase 6 final report) | no phase-state in "Removed" list | adds line for phase-state under M3 |

**Result**: `/rsct-uninstall` now removes `.rsct/phase-state.json`
silently when Category E is in scope. Mirror of how approvals-seen
is handled — internal state, no post-uninstall value, no dev
question needed.

#### CAP-27 — README outdated (`v0.7.0-cap15` referenced as "current shipped state")

**Bug**: `README.md` lines 358-368 and line 409 still pointed at
`v0.7.0-cap15-execution-mandate` as the current shipped state.
Repo had drifted seven patch releases ahead
(v0.7.1 → v0.7.7) without README sync. Each CAP ship widened the drift.

**Fix**: README now references `v0.7.7-cap25-cap26-cap27` and lists
the three v0.7.x sweep arcs explicitly:
- cross-OS correctness (CAP-20/21/22)
- placeholder-leak cure (CAP-23/24)
- M3 phase-state hygiene (CAP-25/26/27)

`examples/README.md:14` carried the same `v0.7.0-cap15-execution-mandate`
reference and was synced in the same ship (caught by audit-level sweep
post-commit). Refreshed in the same ship so future readers see the
actual head.

#### Smoke coverage

- **CAP-25** (gitignore): 5 scenarios — fresh install / idempotent
  re-run / backfill from v0.7.6 block / re-run on backfilled / CRLF
  Windows input. All PASS.
- **CAP-26** (uninstall): 4 scenarios — full Category E uninstall
  removes phase-state / idempotent on already-clean .rsct/ / rmdir
  succeeds after granular cleanup / .rsct/ preserved when audit.log
  kept. All PASS.
- **Regression**: CAP-23 (3 scenarios) + CAP-20 LIVE end-to-end
  (4 scenarios) re-ran — all PASS, no regression from CAP-25/26/27.
- **mcp-server**: typecheck clean, build clean (bundle 249.68 KB),
  473/473 tests PASS.

### Fixed (v0.7.6 — CAP-23 + CAP-24: placeholder-leak in template writers + preventive `| while` removal)

Pair of historical bugs caught in `acme-api` Phase 5 review on
v0.7.5 install. The dev had restored `.rsct.json` pre-CAP-20 and
re-run `/rsct-setup`; the diff review surfaced the visible placeholder
leak (CAP-23) and a wide sweep then found the dormant `| while`
anti-pattern (CAP-24) that the v0.7.5 sweep missed because it focused
on cross-OS (BRE / sed -i / CRLF) rather than placeholder hygiene.

#### CAP-23 — `[CREATED_AT]` placeholder leaks through template writers

**Bug**: Phase 4.5 and Phase 4.5b sed pipelines in
`prompts/01-setup.md` substituted only `[APP_NAME]` when resolving
template bodies. Every other framework placeholder shipped to disk
verbatim. The 11 templates with `last_capture: [CREATED_AT]` in body
(1 doc + 10 knowledge categories) produced files containing the
literal string `last_capture: [CREATED_AT]` — visible, ugly, and
the file's own marker SHA was computed over the leaked body so the
re-run classifier silently re-shipped the leak forever (SKIP or
UPDATE both wrote the same leaked content). Bug existed since
template inception — affected CREATE and every UPDATE in every
install of every project ever to run `/rsct-setup`.

**Captured by**: `acme-api` Phase 5 review on v0.7.5 — dev
noticed `[CREATED_AT]` in the knowledge UPDATEs and surfaced it as
"framework upstream nao trata esse placeholder em 4.5b". Confirmed
in the prompt source.

**Why v0.7.5 missed it**: the v0.7.5 wide sweep ran against the 6
anti-patterns in `CLAUDE.md` (BRE, sed delimiter, CRLF, JSON.parse,
phantom vars, `| while` with counters). Placeholder-leak in template
writers was not in that list — gap in the audit catalogue.

**Fix — 4 writers unified**:
1. **Phase 4.5** (`documentation/` canonicals): `sed` chain now
   substitutes `[APP_NAME]` AND `[CREATED_AT]` (`${APPLIED_AT_DATE}`
   `YYYY-MM-DD`).
2. **Phase 4.5b** (`documentation/knowledge/`): same chain.
3. **Phase 4.3** (`CLAUDE.md` writer): defensive — template currently
   only has `[APP_NAME]` in body, but the chain now stays consistent
   so the next template addition cannot silently leak.
4. **Phase 4.6** (memory writer): defensive — memory templates
   currently have no `[CREATED_AT]` body placeholder, but the chain
   is mirrored across all 4 writers for uniformity.

**Anti-regression — every Phase 4.3/4.5/4.5b CREATE and UPDATE now
runs a post-write `grep -qE '\[(APP_NAME|CREATED_AT|ORG_SLUG|...
TEST_FRAMEWORK)\]'` check on the rendered file**. If any framework
placeholder survives substitution, setup fails loud with a vocal
ERROR pointing at the offending template. Future template additions
that add a new placeholder will trip this check on first CREATE
instead of silently shipping leaked content.

**Tested**: 3-scenario CAP-23 smoke (clean substitution / leaked
placeholder trips anti-regression / clean output silent) + the full
CAP-20 smoke harness re-ran (LIVE prompt body + embedded — 4/4 + 14/14
asserts still PASS), confirming the sed chain change did not regress
the secrets writer.

**04-init-universe.md verified clean**: lines 239-244 already
substitute `[ORG_SLUG]`, `[CREATED_AT]`, `[GITHUB_REMOTE]` uniformly.
No fix needed there.

**plan/progress writers (`plan_slug.md.template`,
`progress_slug.md.template`) are out of scope**: those are written by
the IA when starting a spec/plan (claude-interpreted substitution),
not by a canonical writer in `prompts/`. Any leak there is a
session-level concern, not a framework bug.

#### CAP-24 — `| while` in `03-uninstall.md` Phase 1.4 / 1.5 (preventive)

**Bug**: `find documentation/ ... | while read -r f` (Phase 1.4) and
`ls "$MEMORY_DIR"/... | while read -r f` (Phase 1.5) both use
pipeline-while — `cmd | while`, which runs the loop body in a
subshell. The loops today only `echo` (no counter / external variable
mutation), so the bug is **dormant, not active**. But the pattern is
exactly the trap CLAUDE.md root anti-pattern #1 warns against
(CAP-13 incident on Phase 4.6 additive-merge, CAP-19 incident on
Phase 4.5/4.5b OUT_OF_SCOPE scan).

**Captured by**: CAP-23 post-fix wide sweep against anti-pattern #1.

**Fix**: convert both to `done < <(...)` process substitution. Loop
body unchanged. Behavior identical for the current echo-only loop;
prevents the next edit that introduces a counter from silently
regressing into all-zero summaries.

### Fixed (v0.7.5 — CAP-20 + CAP-21 + CAP-22: cross-OS correctness sweep)

Three related cross-OS correctness bugs caught in a single ship after
the v0.7.4 dogfood loop on `acme-api` surfaced CAP-20 in
runtime. CAP-21 and CAP-22 were discovered during the post-fix wide
sweep prescribed by the new **Portabilidade cross-OS** rule added to
`CLAUDE.md` (root) — the rule mandates that any change to the project
must work on Windows (Git Bash / MSYS2), Linux (GNU coreutils) and
macOS (BSD coreutils) without regression.

#### CAP-20 — `secrets_extra_patterns` escape-level mismatch (`prompts/01-setup.md` Phase 4.4)

**Bug**: the `node -e` block that merges `SENSITIVE_VARS` into
`.rsct.json` `secrets_extra_patterns[]` captured existing entries via
regex over the raw bytes between quotes (so `"\\bX\\b"` on disk
yielded `\\bX\\b` — a 4-byte escape) but built the comparator key in
decoded-byte space (`\bX\b` — a 2-byte escape). Every known VAR
mis-compared as "new"; the subsequent `JSON.stringify(p)` then
double-escaped the existing entries before writing, so on each UPDATE
re-run the array grew (8 → 16 → 24) with half the entries corrupted
into shape `"\\\\bX\\\\b"` (literal backslash + `b`, NOT a word
boundary). The secret classifier silently stopped matching those
patterns because `new RegExp("\\bX\\b")` does not test as a word
boundary.

**Captured by**: `acme-api` v0.7.4 dogfood run on 2026-06-08
— the reading agent froze on the bug (CAP-15 Execution Mandate) and
escalated. By the time it was caught, `.rsct.json` had 16 entries
(8 corrupted + 8 correct).

**Fix**:
1. Add `decodeJsonStringBody(s)` helper that `JSON.parse`-s a single
   string literal body (NOT the whole file — anti-pattern #5 is
   respected; text-splice remains).
2. Decode every captured entry into `decoded[]` so the in-memory
   representation is uniformly raw bytes.
3. Auto-cure corrupted entries: filter out anything whose raw bytes
   exactly match `\\b<WORD>\\b` (3-byte prefix `\,\,b` + word body +
   3-byte suffix). Detector is strict — custom dev-authored patterns
   like `^[a-z]+$`, `\.json`, or `\bCUSTOM\b` (word-boundary
   word-boundary intent) are NEVER matched and preserved verbatim.
4. Short-circuit no-op only when `added === 0 AND curedCount === 0`
   (so cure paths still write).
5. Vocal log: `cured N corrupted entries (CAP-20)` when curing,
   `added N secrets_extra_patterns entries: ...` when adding; both
   joined with `; ` when both happen.

Projects with pre-v0.7.5 corrupted `.rsct.json` are auto-cured on
next setup run; no manual intervention required.

**Tested**: 5-scenario smoke harness (fresh install / idempotent
re-run / v0.7.4-corrupted cure / custom regex preservation / mixed
corrupt+custom+correct), plus end-to-end run against the LIVE prompt
body extracted via awk (proves the smoke is in sync with the actual
shipped block).

#### CAP-21 — BRE `\|` alternation in Phase 1.8 sensitive-vars probe

**Bug**: 3 `grep` invocations in `prompts/01-setup.md` Phase 1.8
(lines 330 / 334 / 338, Java/Spring + .NET + Node probes) used
`grep "pat1\|pat2\|pat3"` — GNU BRE alternation. BSD `grep` (macOS
default) does NOT support `\|` in BRE and falls back to literal
matching, returning empty results. `SENSITIVE_VARS` would come back
empty on macOS → `secrets_extra_patterns[]` populated with nothing →
secret classifier loses coverage of project-specific names.

**Captured by**: CAP-20 post-fix wide sweep against anti-pattern #2
(CLAUDE.md root). Sibling regression to CAP-17 AUDIT-C (v0.7.3) which
caught the same pattern in Phase 4.2 — Phase 1.8 survived that pass.

**Fix**: convert the 3 `grep "..."` to `grep -E "..."` and replace
each `\|` with `|`. POSIX-portable across all three OS.

**Tested**: smoke against a Java/Spring fixture confirmed 5 expected
matches in the ERE form.

#### CAP-22 — `sed -i` without empty suffix breaks on BSD/macOS

**Bug**: 3 `sed -i` invocations omitted the empty-suffix argument
required by BSD `sed`:
- `prompts/02-canonical-source.md:244` — excise existing CANONICAL
  SOURCE block in UPDATE mode
- `prompts/03-uninstall.md:426` — excise `<!-- RSCT-§X-... -->`
  sections during uninstall
- `prompts/03-uninstall.md:446` — excise CANONICAL SOURCE block
  during uninstall

GNU `sed` (Git Bash / Linux) treats `sed -i 'expr' file` as in-place
with no backup. BSD `sed` (macOS) requires `sed -i SUFFIX expr file`
— `SUFFIX=''` for no backup. Without it, macOS `sed` consumes the
next arg (`'expr'`) as the suffix and then treats `file` as the
expression, producing a syntax error or accidentally writing a
backup with a garbage suffix.

**Captured by**: CAP-21 post-fix wide sweep against `sed -i\b`. The
same `case "$(uname -s)" in Darwin) sed -i ''; *) sed -i ;; esac`
branching was already in `prompts/01-setup.md` lines 694-701 and
923-931 (Phase 4.2 RSCT_APP header rotation and Phase 4.4 applied_at
rotation — CAP-17 / pre-CAP-17 fix), so the pattern was internally
inconsistent across the framework's prompts.

**Fix**: wrap each of the 3 sites in the same `case "$(uname -s)"`
branch, mirroring the existing pattern in `01-setup.md`. Cross-OS
parity across all `sed -i` invocations restored.

**Tested**: smoke on Git Bash (MINGW64) confirmed the GNU path
excises both the markers and inter-marker content while preserving
surrounding bytes.

#### CLAUDE.md (root) — new section: Portabilidade cross-OS

A dedicated section was added to `CLAUDE.md` (root) **with explicit
dev authorization** elevating the cross-OS portability requirement
to a project-level principle (not just a bash anti-pattern subitem).
Includes a table of historically-bitten Windows/Linux/macOS
divergences (`grep` alternation, `sed -i` suffix, CRLF, `\b` in
`node -e`, default tool ergonomics) and a 5-step checklist for
authors. Tied back to CAP-10/16/17/18/20/21.

### Fixed (v0.7.4 — CAP-19: architectural anti-scope-creep contract for Phase 4.5 / 4.5b / 4.6)

**This is an architectural fix, not a point fix.** The prior v0.7.x
train cured one drift surface at a time (CAP-9 through CAP-18: prose
→ canonical bash for specific writers). Phase 4.5 / 4.5b / 4.6 were
left with the wrong **shape** of contract — they listed canonical
files in prose ("Files to create if missing") and said "Never delete
or overwrite existing files", but the **decision of what is canonical
vs dev-custom was Claude-interpreted**, not mechanical. That created
a recurring class of regression where the reading agent decided a
dev-custom file was "completable" and proposed marker / frontmatter /
category integration on top of it.

#### Origin (v0.7.3 dogfood, 2026-06-08)

Reading agent on `acme-api` ran v0.7.3 `/rsct-setup` and
proposed **mutating three dev-custom files** under
`documentation/deployment/` (`runbook.md`, `environments.md`,
`spec-deploy.md`):

> "OPTION B (RECOMENDADO) — marker + frontmatter YAML por categoria.
>  Categorias propostas: environments.md → rsct_category: environments;
>  runbook.md → rsct_category: runbook; spec-deploy.md →
>  rsct_category: deploy-spec. Corpo (do # Titulo em diante) inalterado."

The agent invented three category labels (`environments`, `runbook`,
`deploy-spec`) that exist in **no** template under `doc-templates/`,
proposed adding RSCT markers to files that are NOT canonical, and
framed it as "preserving the body byte-for-byte" — even though
adding a marker + frontmatter changes the file's structure. The
dev's prior request ("manter ou update preservando conteúdo") meant
**don't touch**, but the prose contract was ambiguous enough that
the agent took it as "integrate while preserving body".

This is exactly the failure mode the CAP-15 execution mandate exists
to prevent. CAP-9 through CAP-18 closed it for specific writers
(applied_at rotation, secrets_extra_patterns merge, .gitignore
backfill, RSCT_APP header rotation, RSCT-§X excision, canonical-source
insertion). Phase 4.5 / 4.5b / 4.6 still had a "Claude decides what
is canonical" decision point and that point drifted again.

#### Architectural fix — closed-set contract

Phase 4.5, 4.5b, and 4.6 now carry the same architectural shape:

1. **`CANONICAL_X` array** explicitly enumerates the closed set of
   files the framework owns under the relevant directory. Format:
   one line per file, `target_relpath|template_relpath`. Adding or
   removing a canonical file requires editing this prompt AND the
   matching template — no path adds a file to the set at runtime.

2. **Classifier loop iterates ONLY over `CANONICAL_X`.** Each entry
   runs through the 4-state SHA classifier (CREATE / UPDATE / SKIP /
   PRESERVE) and produces a vocal log line. The loop has no
   awareness of files outside `CANONICAL_X` — there is no
   "fallthrough to a fifth state" that touches them.

3. **OUT_OF_SCOPE scan** runs in a separate, **read-only** branch
   after the classifier loop. It `find`s every file under the
   relevant directory, subtracts `CANONICAL_X`, and **logs each
   dev-custom path as `OUT_OF_SCOPE  <path> (dev-custom — intacto,
   never touched)`**. The scan never reads file bodies, never
   computes SHAs over them, never opens them for write, never adds
   markers, never adds frontmatter.

4. **Anti-drift contract paragraph** in each phase explicitly lists
   the forbidden moves: "add marker to dev-custom file", "add
   frontmatter to dev-custom file", "integrate dev-custom path
   into the RSCT marker system", "invent category for dev-custom
   files". Each move is named in prose so the next reading agent
   has zero ambiguity.

5. **Phase 5 summary** includes the OUT_OF_SCOPE counts so the dev
   sees the dev-custom inventory before approving the commit.

Phase 4.5 (documentation/): 7-entry closed set spanning the
canonical project docs (README, architecture, decisions,
setupdeveloper, infrastructure, impact/README, tests/README).

Phase 4.5b (documentation/knowledge/): 11-entry closed set
spanning the knowledge graph categories shipped under
`doc-templates/knowledge/`.

Phase 4.6 (memory): `CANONICAL_MEMORY` is built dynamically from
`~/.rsct/memory-templates/*.template` (mirroring the classifier's
existing iteration source). OUT_OF_SCOPE scan reports dev-custom
memory entries (`project_*.md`, `feedback_<custom>.md`) intact.

#### Smoke-tested against the acme-api scenario

Reproduced the exact failure case: project with the 7 canonical
docs **plus** `documentation/deployment/{runbook,environments,
spec-deploy}.md`, `documentation/api/{endpoints,error-codes}.md`,
`documentation/architecture/module-map.md`,
`documentation/business/permissions.md` — all dev-custom.

```
=== Phase 4.5 classifier (canonical loop only) ===
  PRESERVE documentation/README.md: dev-edited
  PRESERVE documentation/architecture.md: dev-edited
  PRESERVE documentation/decisions.md: dev-edited
  PRESERVE documentation/setupdeveloper.md: dev-edited
  CREATE  documentation/impact/README.md
  CREATE  documentation/tests/README.md
  PRESERVE documentation/infrastructure.md: dev-edited

=== Phase 4.5 OUT_OF_SCOPE scan ===
  OUT_OF_SCOPE  documentation/api/endpoints.md
  OUT_OF_SCOPE  documentation/api/error-codes.md
  OUT_OF_SCOPE  documentation/architecture/module-map.md
  OUT_OF_SCOPE  documentation/business/permissions.md
  OUT_OF_SCOPE  documentation/deployment/environments.md
  OUT_OF_SCOPE  documentation/deployment/runbook.md
  OUT_OF_SCOPE  documentation/deployment/spec-deploy.md

=== Verify dev-custom files byte-identical to pre-run state ===
  ✓ deployment/runbook.md untouched
  ✓ deployment/environments.md untouched
  ✓ deployment/spec-deploy.md untouched
  ✓ api/endpoints.md untouched
  ✓ api/error-codes.md untouched
```

The three deployment files the v0.7.3 reading agent proposed to
mutate are **byte-identical** to pre-run state. The classifier
**physically cannot reach them** — they are not in `CANONICAL_DOCS`,
the loop never sees them, and the OUT_OF_SCOPE branch is read-only
by construction.

#### Why this matters beyond the specific dogfood

Prior CAPs cured the "agent invents the wrong sed" failure mode for
specific writers. CAP-19 cures the "agent invents what's in scope"
failure mode for whole phases. The contract is no longer "Claude
reads the prose list and infers what's canonical" — it is "the
prompt enumerates the canonical set in a bash array; nothing
outside that array is reachable from any mutating path." This
removes a class of drift, not just an instance.

#### Backward compat

Zero on-disk changes for v0.7.0 / v0.7.1 / v0.7.2 / v0.7.3 install
state. The new classifier output adds explicit `OUT_OF_SCOPE` log
lines that did not exist before — dev sees their dev-custom
inventory on every re-run as part of the Phase 4.5 / 4.5b / 4.6
report. No marker shape change, no migration required.

#### Pre-commit audit caught a regression in CAP-19 itself

The first draft of CAP-19 (5 new bash loops in Phase 4.5 / 4.5b /
4.6) was written with the `printf '%s\n' "$CANONICAL_X" | while read`
shape. That is the SAME anti-pattern CAP-13 (v0.6.7) had to cure for
Phase 4.6 additive-merge: `| while` runs the loop body in a
**subshell**, so `CREATE_COUNT=$((CREATE_COUNT + 1))` inside the
body is discarded when the subshell exits. The summary print at the
end of each phase would have always shown `CREATE: 0, UPDATE: 0,
OUT_OF_SCOPE: 0` regardless of what the classifier actually did —
shipping a fake "all-zero" report that would erode dev trust in the
output.

Caught in pre-commit `grep` for `| while` across `prompts/*.md`
before push. All 5 loops rewritten to use process substitution
(`done < <(...)`), counters smoke-tested in the acme-api
scenario and confirmed to report the actual values
(`CREATE=5, SKIP=1, PRESERVE=1, OUT_OF_SCOPE=2`).

The recurring nature of this bug (CAP-13 cured one instance, CAP-19
reintroduced it during a major rewrite, audit caught it before
ship) prompted a new file: `CLAUDE.md` at the repo root now carries
an explicit **"Padrões a evitar nos prompts bash"** section
documenting this and four other recurring anti-patterns
(BRE `\|` alternation, sed `|` delimiter with literal pipe in
pattern, CRLF in regex-`$`-anchored matches, JSON.parse +
JSON.stringify on managed files, ghost variables without
fallback). Any future contributor or reading agent editing
`prompts/*.md` must re-check against this list. Removing a class
of recurring bug requires more than fixing the instance — it
requires writing down the failure mode where future maintainers
will see it.

### Fixed (v0.7.3 — CAP-17: Phase 4.2 Step D + Phase 4.3 CREATE writer canonical bash)

#### Origin (dogfood run, 2026-06-08)

The v0.7.2 dogfood re-run on a Java/Windows project captured a bug
in Phase 4.2's UPDATE-mode header rotation. The reading agent took
the prose instruction "Add or update at the very top of `CLAUDE.md`"
literally, wrote its own `sed` on the fly, and mis-escaped the
literal pipe in the marker shape:

```bash
sed -i -E 's|(<!-- RSCT_APP: acmeApi \| updated: )[0-9]{4}-[0-9]{2}-[0-9]{2}( -->)|\12026-06-08\2|' CLAUDE.md
```

The `\|` inside an ERE pattern is interpreted as **alternation**,
not as a literal pipe. The pattern split into "match-A OR match-B"
where match-B (`updated: [date]`) also fits the adjacent
`<!-- RSCT_UNIVERSE: acme-universe | updated: 2026-06-06 -->`
line. The agent's `sed` rotated **both** dates — the second
collaterally — and the dev had to revert manually before commit.

#### Root cause

Phase 4.2 Step D was **prose-only**: "Add or update at the very
top of CLAUDE.md ... `<!-- RSCT_APP: [APP_NAME] | updated: [YYYY-MM-DD] -->`".
No canonical bash block. CAP-15 added an execution mandate, but
the mandate only forces literal execution of code blocks that
**exist**; prose still required the agent to invent the writer.

Phase 4.3 (CREATE mode) referenced "Apply Step D version header"
— same issue, no canonical bash. Step C beside it was also
prose ("replace [TEST_FRAMEWORK_PLACEHOLDER] ... replace
[PROTECTED_BRANCHES_PLACEHOLDER] ... list sensitive variables in
§E") but all three placeholders had been removed from the
canonical `rules/` files in earlier sweeps — Step C was 100%
dead-code instruction for years.

#### Fix — Phase 4.2 Step D (UPDATE mode rotation)

Replaces prose with a canonical bash block:

- `#` sed delimiter (not `|`) so the literal pipe in the marker
  shape needs no escape and cannot be misread.
- Literal pipe inside the pattern is expressed as `[|]` (POSIX
  character class) — no `\|` (GNU/BSD extension with conflicting
  semantics).
- Whitespace is `[[:space:]]+` so dev whitespace edits do not
  break the match.
- Pattern anchors on `RSCT_APP:[[:space:]]+${APP_NAME}` exactly —
  it will NEVER match `RSCT_UNIVERSE`, `RSCT_VERSION`, or any
  other marker shape sharing ` | updated: `.
- Post-write sanity check: `grep -q ... ${APPLIED_AT_DATE}`
  confirms the rotation landed. Any failure surfaces vocally
  on stderr (same idiom as Phase 4.4 applied_at, Phase 4.4b
  spec_*.md backfill).
- Portable across GNU sed (Linux + Git Bash) and BSD sed (macOS)
  via `case "$(uname -s)"`.

#### Fix — Phase 4.3 CREATE writer canonical bash

The Phase 4.2 Step D bash is UPDATE-mode only (header must
already exist). To keep the **first install** flow working, Phase
4.3 needs an explicit writer that **inserts** the `RSCT_APP`
header line into the rendered template. v0.7.3 adds it:

- `tr -d '\r' < template | sed -E "s#\[APP_NAME\]#...#g"`
  renders the template with placeholder substitution + CRLF
  normalization (mirror of the CAP-10 SHA pipeline fix).
- `awk -v line="<!-- RSCT_APP: ... | updated: ... -->"
  '{print} /^<!-- RSCT_VERSION:/{print line}'` inserts the
  RSCT_APP line right after the RSCT_VERSION line. POSIX awk,
  portable.
- Tempfile + atomic `mv` survives mid-stream awk failure.
- Post-write sanity check confirms the line landed.

The CLAUDE.md template (`doc-templates/CLAUDE.md.template`)
**intentionally does not** carry a `RSCT_APP` line — the date
rotates per-run and Phase 4.2 Step D rotates it in-place via
canonical sed. Keeping the template date-free preserves the
file's content-SHA marker stability across re-runs.

#### Step C removed (was dead-code for years)

Earlier versions of Phase 4.2 instructed Claude to substitute
three placeholders in the just-inserted rule sections:
- `[TEST_FRAMEWORK_PLACEHOLDER]` (in §G) — removed from
  `rules/G-testing.md` during CAP-15 audit (rewritten to point
  at `.rsct.json → test_framework`).
- `[PROTECTED_BRANCHES_PLACEHOLDER]` (in §D) — never made it
  into `rules/D-branch-protection.md`.
- "Project-specific variables" subsection in §E — never made it
  into `rules/E-secrets-leak.md`.

Step C had zero concrete placeholders to substitute since at
least CAP-15. v0.7.3 removes the prose entirely and documents
the historical context in a one-paragraph note (so future
readers don't go looking for "Step C" in git history). Future
template-side additions of similar placeholders should ship
with the canonical bash writer alongside, not as prose
instruction.

#### Smoke-tested both flows

```
=== CREATE: render template + insert RSCT_APP header ===
<!-- RSCT_VERSION: 1.0.0 -->
<!-- RSCT_APP: MyApp | updated: 2026-06-08 -->     ← inserted
<!-- Generated by RSCT Framework v1.0.0 -->

# CLAUDE.md — MyApp                                ← [APP_NAME] substituted

=== UPDATE 1 day later with coexisting RSCT_UNIVERSE ===
<!-- RSCT_VERSION: 1.0.0 -->
<!-- RSCT_APP: MyApp | updated: 2026-06-09 -->     ← rotated
<!-- Generated by RSCT Framework v1.0.0 -->
<!-- RSCT_UNIVERSE: my-universe | updated: 2026-01-01 -->  ← UNTOUCHED ✓
```

The exact bug from the dogfood run (RSCT_UNIVERSE collaterally
modified) is no longer reachable: the new sed pattern cannot
match `RSCT_UNIVERSE` because it anchors on the literal
`RSCT_APP:` prefix + the exact `${APP_NAME}` value.

#### Backward compat

Zero on-disk changes for v0.7.0 / v0.7.1 / v0.7.2 install state.
Projects installed before v0.7.3 already have the correct
`<!-- RSCT_APP: ... -->` header (the prose path worked when the
agent escaped correctly; the bug only fired when the agent
chose `|` as the sed delimiter — narrow window). v0.7.3 just
makes the writer explicit so the same agent cannot make the
same escape mistake on the next re-run.

#### CAP-18 hardening — two additional prose-interpretation surfaces
#### closed in the same ship

The CAP-17 post-fix audit surfaced two adjacent prose-only
surfaces that carried the same class of risk (agent inventing
its own writer on the fly). Both were classified as "non-blocking
medium" in the audit summary but shipped in v0.7.3 anyway because
keeping prose-interpretation risk in the framework after the CAP-15
mandate is exactly the failure mode the mandate was written to prevent.

**AUDIT-A — `prompts/03-uninstall.md` Phase 4.2 `<§X>` excision:**

Previously, Phase 4.2 showed a single example `sed -i '/<!-- RSCT-§F-BEGIN/,/<!-- RSCT-§F-END/d'`
and instructed the agent to "adapt for each section in scope". The
example was correct (single `/` sed delimiter, no `|` alternation
risk), but every re-run required the agent to interpret "in scope"
into a list, then write one sed per section. Prose-interpretation.

v0.7.3 replaces that with an explicit canonical bash loop that
iterates over a `SECTIONS_TO_REMOVE` variable. The variable defaults
to `"0 A B C D E F G H"` (full uninstall) when unset — the most
common case — and is overridable for selective uninstalls
(`SECTIONS_TO_REMOVE="F G"`). Each iteration verifies the marker
pair is present before the sed runs, runs the sed, then verifies
the BEGIN marker is gone before logging success. Smoke-tested:

```
CASE 1: SECTIONS_TO_REMOVE unset (fallback default) → excises every
        present §X, no-ops absent ones, canonical-source intact ✓
CASE 2: SECTIONS_TO_REMOVE="F G" → excises only §F + §G, leaves
        §0 + §A + canonical-source intact ✓
CASE 3: SECTIONS_TO_REMOVE="Z" (non-existent) → file unchanged ✓
```

**AUDIT-B — `prompts/02-canonical-source.md` Phase 4 UPDATE-mode preamble:**

Phase 4 of `/rsct-canonical-source` writes a multi-line markdown
block into `CLAUDE.md`. The block carries placeholders Claude must
resolve from Phase 3 dev answers (hosts, roles, paths) — that part
is legitimately Claude-decided and stays prose. But the **mechanical
prerequisite** (detect existing canonical-source block and excise
it before re-insertion) was also prose-only. An agent that
forgets the excision on re-run would write a second canonical-source
block alongside the old one, breaking `/rsct-uninstall`'s
marker-pair detection contract.

v0.7.3 adds a canonical bash **preamble** in Phase 4 that handles
the excision mechanically — same `sed` range-delete pattern as
`03-uninstall.md` Phase 4.3, with a post-excise sanity check that
both markers are gone. The markdown block below the preamble is
unchanged (single source of truth for the section's shape and
Claude-decided fields). Smoke-tested:

```
CASE 1: UPDATE mode (existing block present) → block excised,
        coexisting §0 intact ✓
CASE 2: CREATE mode (no existing block) → file unchanged, prose
        path proceeds normally ✓
CASE 3: Mixed RSCT-§F + RSCT-§G + canonical-source → canonical
        excised, §F + §G untouched ✓
```

**AUDIT-C — `prompts/01-setup.md` Phase 4.4 BRE alternation portability:**

The Phase 4.4 `.rsct.json` placeholder sanity check was using GNU
BRE alternation:

```bash
grep -q '\[\(APP_NAME\|ORG_SLUG\|...\)\]' "$RSCT_JSON"
```

POSIX BRE does **not** include alternation — `\|` is a GNU extension
that BSD `grep` (the default on macOS) does not honor in BRE mode.
On macOS, the sanity check would have silently failed to detect
unsubstituted placeholders, leaving the malformed `.rsct.json` in
place after a botched render.

Replaced with POSIX ERE (`-E` flag, no escaping), which honors
alternation across every grep implementation:

```bash
grep -qE '\[(APP_NAME|ORG_SLUG|...|PROTECTED_BRANCHES_JSON_ARRAY)\]' "$RSCT_JSON"
```

Same semantics, portable everywhere. Smoke-tested in GNU grep
(Git Bash): matches placeholder, rejects non-placeholder, no
false positive on real values.

#### Why CAP-18 ships in v0.7.3 (not as a separate v0.7.4)

The CAP-17 audit explicitly framed AUDIT-A and AUDIT-B as
non-blocking medium priority. Decision to consolidate into the
same ship: (a) both surfaces are exactly the kind of
prose-interpretation surface the CAP-15 execution mandate
exists to prevent, so deferring them weakens the mandate's
implicit contract with the agent; (b) shipping them separately
forces every consumer through two version bumps and two
install.sh runs; (c) smoke coverage is complete in all 6
test cases, and neither change touches code that ran in v0.7.2
production (the canonical bash blocks are net-new, not rewrites
of pre-existing behavior). Backward compat: zero on-disk
changes for any v0.7.x install state.

### Fixed (v0.7.2 — CAP-16 follow-up: CRLF tolerance + post-backfill sanity in Phase 4.4b)

A post-merge audit of v0.7.1 against the CAP-16 backfill block surfaced
two issues — one medium-severity functional bug specific to Windows
(the primary target platform), one defense-in-depth gap. Both shipped
in v0.7.2 as a same-day follow-up because the entire feature surface
of v0.7.1 (the backfill itself) was vulnerable.

#### Issue A — `$` anchor over a CRLF-terminated `.gitignore`

The v0.7.1 backfill used:

```bash
awk '/^progress_\*\.md$/{print; print "spec_*.md"; next} 1' "$GITIGNORE" ...
```

When `.gitignore` lands on disk as `progress_*.md\r\n` (real
CRLF — e.g., committed with `.gitattributes` `* text eol=crlf`,
edited in a Windows editor that writes CRLF, or pulled from a
remote that normalized the file that way), the awk `$` anchor
refuses to match: the trailing `\r` falls between `.md` and the
end-of-record, and `^progress_\*\.md$` no longer fits the
record. awk processes every line through the trailing `1`
(catch-all print rule), producing a byte-identical copy of
the input. `spec_*.md` is never inserted.

The failure would be **silent**: the `! grep -qF "spec_*.md"`
pre-check passes (grep without `-x` is tolerant to trailing
CR), the awk pipeline exits 0, the `mv` succeeds, and the
`echo "  CAP-16 backfill: added ..."` line prints. A dev
watching the run sees a success message that does not match
disk state.

Smoke-tested on Git Bash on Windows: in that specific
combination, the shell `>` redirect normalized CRLF → LF
before the file landed on disk, masking the bug. The fix is
still applied because (a) other write paths (editors, CI
pipelines, `git checkout` with eol=crlf attribute) deliver
real CRLF; (b) the `tr -d '\r'` cost is one extra syscall;
(c) the failure mode it removes is silent and confusing to
debug after the fact.

#### Fix A — prepend `tr -d '\r'` and add a post-write sanity check

```bash
tr -d '\r' < "$GITIGNORE" \
  | awk '/^progress_\*\.md$/{print; print "spec_*.md"; next} 1' \
  > "${GITIGNORE}.tmp" && mv "${GITIGNORE}.tmp" "$GITIGNORE"

if grep -qF "spec_*.md" "$GITIGNORE"; then
  echo "  CAP-16 backfill: added spec_*.md alias to existing RSCT .gitignore block"
else
  echo "  ⚠ CAP-16 backfill: spec_*.md insertion did not land — inspect $GITIGNORE manually" >&2
fi
```

`tr -d '\r'` normalizes CRLF → LF in the awk input, so the
pattern match works regardless of how git's autocrlf setting
materialized the file. The output is written in LF; if the dev's
git config wants CRLF in the working tree, the next checkout
will re-apply it. Round-trip is invisible to the dev's diff.

#### Issue B — silent no-op was indistinguishable from success

Even with the CRLF cause fixed, the v0.7.1 shape would still
fall into silent no-op for any future failure mode (a missing
`progress_*.md` line in a hand-edited block, an unusual EOL
variant, etc.).

#### Fix B — vocal sanity check after every backfill attempt

The new `if grep -qF "spec_*.md" "$GITIGNORE"; then ... else
echo "⚠ ... insertion did not land" >&2; fi` post-write check
**verifies the line is actually in the file** before logging
success. Any failure surfaces vocally on stderr ("inspect
manually") instead of silently printing a misleading success
line. Same defense-in-depth idiom used in Phase 4.4 applied_at
rotation (`grep -q ... || exit 1`).

#### Backward compat

Zero on-disk changes for v0.7.0 or v0.7.1 install state. The
v0.7.2 patch only changes the awk pipeline shape; the inserted
line, marker shape, and idempotency contract are unchanged.

### Fixed (v0.7.1 — CAP-16: Phase 4.4b backfills `spec_*.md` into pre-v0.7.0 `.gitignore` blocks)

#### Symptom

The v0.7.0 dogfood re-run (acme-api) surfaced a gap in
Phase 4.4b's idempotency: the `.gitignore` RSCT block was managed
by BEGIN/END markers, but the idempotency check was scoped to
"is the BEGIN marker present?" only. Re-runs on projects set up
before v0.7.0 therefore took the **no-op branch** even though
the canonical block had gained a new pattern line (`spec_*.md`,
shipped in v0.7.0 as the defensive alias of `plan_*.md`). The
new pattern never landed on existing projects — the alias rule
was inert for the entire pre-v0.7.0 install base.

The dogfood instance flagged it correctly in its discovery
report (`⚠ Conteúdo legado: NÃO inclui spec_*.md … o bloco
NÃO será atualizado automaticamente`) but had no path forward
short of manual edit by the dev.

#### Root cause

`prompts/01-setup.md` Phase 4.4b expanded the
`$PATTERN_BLOCK` heredoc in v0.7.0 to include
`spec_*.md` between `progress_*.md` and the runtime-state
comment. The downstream conditional, however, was unchanged:

```bash
if [ "$HAS_NEW_BLOCK" = "yes" ]; then
  : # already managed by markers, no-op
elif ...
```

`HAS_NEW_BLOCK=yes` resolves on a v0.6.x marker just as it
does on a v0.7.0 marker. There was no per-pattern check.

#### Fix

Replace the `:` no-op with a per-pattern backfill that scans for
each pattern line individually and inserts the ones missing,
without rewriting the BEGIN/END markers (so idempotency tracking
stays intact). v0.7.1 backfills only `spec_*.md` (the single
v0.7.0 addition); future additions follow the same pattern.

```bash
if [ "$HAS_NEW_BLOCK" = "yes" ]; then
  if ! grep -qF "spec_*.md" "$GITIGNORE"; then
    awk '/^progress_\*\.md$/{print; print "spec_*.md"; next} 1' \
      "$GITIGNORE" > "${GITIGNORE}.tmp" && mv "${GITIGNORE}.tmp" "$GITIGNORE"
    echo "  CAP-16 backfill: added spec_*.md alias to existing RSCT .gitignore block"
  fi
elif ...
```

Why `awk` instead of `sed -i`:
- POSIX awk is portable across GNU (Git Bash / Linux) and BSD
  (macOS) without per-OS dispatch — `sed -i` requires `-i ''`
  on BSD and `-i` on GNU.
- Tempfile + atomic `mv` survives a mid-stream awk failure
  (the `.gitignore` is not left half-written).
- `awk` handles the "append after match" pattern cleanly
  without quoting newlines in the replacement.

Why `grep -qF "spec_*.md"` (literal, no regex):
- The `*` inside `spec_*.md` is a literal glob character, not
  a regex metacharacter; `-F` (fixed string) skips regex
  interpretation entirely.
- Re-running setup after the backfill is a clean no-op: the
  next `grep` finds the line and the awk pass never runs.

#### Backward compat

Zero on-disk changes for v0.7.0-installed projects (`spec_*.md`
is already in their block from the canonical write). v0.7.1 only
acts on **pre-v0.7.0** projects on their next `/rsct-setup` run,
and only inserts the single line. No marker shape change, no
re-run side effects.

### Changed (v0.7.0 — CAP-15: execution mandate + reformat-safe canonical writers)

**Why this is a minor bump (0.6.x → 0.7.0):** CAP-15 changes the
**execution contract** of the framework prompts, not a single
mechanism. Every Claude instance reading `prompts/01-setup.md` now
operates under explicit constraints about how to handle the canonical
code blocks. Existing projects are unaffected (no on-disk shape change);
the change is visible in re-runs through new `CHECKPOINT:` log lines
and in the absence of cosmetic JSON reformats.

#### Origin: dogfood run on v0.6.7 (2026-06-08)

A re-run of `/rsct-setup` against a third real dogfood project (after
two earlier rounds against a Java/Windows project) surfaced a new
failure mode: the Claude instance executing the prompt **wrote its
own classifier in Node** (`rsct-apply.js` in `/tmp`) instead of
executing the canonical bash from `prompts/01-setup.md` Phase 4.5 /
4.5b / 4.6. The Node port was correct in its content-SHA logic — but
it also wrote `.rsct.json` via `JSON.stringify(json, null, 2)`,
reformatting the `protected_branches` array from single-line to
multi-line. That reformat surfaced in the dev's commit diff as a
non-functional change the dev now had to review and approve, alongside
the legitimate `applied_at` rotation.

Root cause: the prompt **already used Node** in Phase 4.4
(`secrets_extra_patterns` merge) and Phase 4.V.c (SessionStart hook
install). The reading instance generalised "Node is fine for state
writes" from those two blocks to the whole prompt — and that
generalisation broke idempotency by introducing reformat.

#### Fixes shipped in this release

**P0 #1 — `applied_at` rotation now uses `sed -i` in-place**
(`prompts/01-setup.md` Phase 4.4). Replaces the prior prose-only
direction "update install.applied_at" (which the dogfood instance
interpreted as "JSON.parse → modify → JSON.stringify") with an
explicit, canonical bash block that swaps **only** the value between
the existing quotes. Every other byte of `.rsct.json` (whitespace,
key order, array shape) stays byte-stable. Portable across GNU sed
(Linux + Git Bash) and BSD sed (macOS); sanity check confirms the
field was found and updated. Cures the reformat observed in the
2026-06-08 dogfood run.

**P0 #4 — `secrets_extra_patterns` merge no longer round-trips
through JSON.parse / JSON.stringify** (`prompts/01-setup.md` Phase 4.4).
The previous Node block parsed the whole file, modified the array, and
re-serialised — that re-serialisation was the second reformat surface
in `.rsct.json`. The new block keeps `node -e` (regex-array boundary
detection is hard in POSIX BRE) but operates as **read+regex+text-splice
only**: locates the `secrets_extra_patterns` array in the raw file text,
splices the new entries into the matched region, and writes the file
back. The rest of `.rsct.json` keeps its formatting byte-for-byte.

**P0 #2 / #3 — `.claude/settings.json` install + scrub marked as
documented EXCEPTION**. The hook install (`01-setup.md` Phase 4.V.c)
and the hook scrub (`03-uninstall.md` Phase 4.V.a-uninstall) still
use `JSON.parse → JSON.stringify` because the hook entry is nested
(`hooks.SessionStart[].hooks[]`) and a text-based regex insertion
cannot guarantee correct array boundary handling across the legitimate
variability of dev-customized settings.json shapes. Both blocks now
carry an explicit `EXCEPTION: structured merge required` comment so
future readers know this is **the only** reformat surface in the
framework, and is intentional. Symmetric prose on both sides.

**P1 #5 — Execution mandate**: new section near the top of
`prompts/01-setup.md` (immediately after "Absolute rules") states the
contract explicitly:
1. Execute every code block **literally**; no translation to Node /
   Python / PowerShell.
2. Do NOT consolidate multiple Phase blocks into a single helper script.
3. Do NOT reformat managed files (the `.claude/settings.json` blocks
   are the only documented exception).
4. Reaching for an external script bypasses the framework — STOP.
5. CHECKPOINT lines surface obedience in the dev's terminal.

**P1 #6 — Phase 4.6 UPDATE wording** changed from "Same as CREATE
(overwrites the file with the new resolved body + fresh marker)" to
an explicit instruction to execute the **same bash pipeline** as
CREATE — same `tr -d '\r'` normalization, same `printf '%s\n' "$BODY"`
writer, same marker shape. Closes the prose-vagueness CAP-14 fix had
left behind.

**P3 #11 — CHECKPOINT echoes** added at the top of every mutating
bash block: Phase 4.1 (branch creation), 4.4 (applied_at + secrets),
4.4b (.gitignore), 4.5 (documentation CREATE), 4.6 (memory classifier),
4.V.c (SessionStart install), 4.V.a-uninstall (SessionStart scrub).
Each line reads `echo "  CHECKPOINT: Phase X.Y executing canonical
bash"`. Devs now have a positive signal in the terminal that the
canonical path ran; absence of the line is a red flag that the prompt
was bypassed.

**P2 #8 — `mcp-server/package.json` "version" synced from "0.2.1" to
"0.7.0"** (lockstep with `version.ts`). The dessynced package.json was
the reason the dogfood install.sh re-run reported "up to date" from
npm even after the binary had changed across CAP-9 → CAP-14: npm sees
package.json's "0.2.1" and considers any global install at "0.2.1"
already current. CAP-15 also adds a docstring at the top of
`version.ts` reminding future maintainers to bump both files together,
since the symptom (silent skip of the new binary) is invisible without
inspecting `npm list -g` against `version.ts` runtime output.

#### Backward compatibility

Zero on-disk changes for existing projects. The first re-run of
`/rsct-setup` after v0.7.0 will:
- Print new CHECKPOINT lines (informational only).
- Rotate `applied_at` via the new `sed -i` path (single-line edit
  instead of full-file reformat — diff is now exactly 1 line).
- Merge `secrets_extra_patterns` via text splice instead of
  JSON.stringify — `.rsct.json` formatting now stable across re-runs.

No marker shape change, no migration needed. Projects already
installed on v0.6.7 with reformatted `.rsct.json` from
dogfood-style runs will keep their reformat — v0.7.0 only stops creating **new**
reformats; it does not unwind past ones (low cost, dev can manually
revert if they care).

#### Audit sweep expansion (added 2026-06-08)

After the initial CAP-15 fixes landed, the dev requested an end-to-end
**audit-level sweep** of every file that could affect a client install
(framework + documentation + templates), with the stated rationale
that *"most users will click yes blindly trusting the framework so there
can be no errors or gaps"*. The sweep uncovered 11 additional issues
that were grouped and fixed in the same CAP-15 ship:

**Leak fixes (L1–L5)** — identity / IP exposure that would propagate
to every client install:

- **L1**: `LICENSE` copyright line shortened from a personal-brand
  attribution to `RSCT Framework Contributors` (open-source convention).
- **L2**: `mcp-server/LICENSE` was missing entirely despite
  `package.json` declaring MIT — created with the same MIT text.
- **L3**: `doc-templates/knowledge/team-capabilities.md.template`
  carried real-team examples (named individuals, company names,
  load-level commentary, deadlines). Examples replaced with neutral
  placeholders (alice, bob, carol, Acme Corp, Project Atlas, generic
  dates). Same template ships to every client install — the leak was
  high-blast-radius.
- **L4**: `doc-templates/knowledge/stakeholder-map.md.template`
  carried `CFO (Acme)` in the example. Sanitized to `Acme Corp`.
- **L5**: Nine other knowledge templates carried `Captured: 2026-06-03
  by raphael`-style stamps in their example sections (the canonical
  "good example" inside every schema file). Stamps and authoring
  attribution sanitized to `2025-10-15 by alice`. Same fix applied
  in `doc-templates/infrastructure.md.template`, the matching
  `sample-rsct` test fixture, and the `anti-decisions.test.ts`
  vitest fixture.

**Structural bugs (B1–B6)** — defects in templates / prompts that
would surface during real install / re-run:

- **B1**: `doc-templates/rsct.json.template` had
  `"protected_branches": ["main", "test"]` hard-coded. On a real
  install, Phase 1.4 of `01-setup.md` detects the actual protected
  set (typically adding `master` and `dev`) but the render path
  ignored it — the rendered `.rsct.json` would say `["main", "test"]`
  while the project actually had four. Replaced the hard-coded array
  with a `[PROTECTED_BRANCHES_JSON_ARRAY]` placeholder; added a
  canonical bash CREATE-mode renderer in `01-setup.md` Phase 4.4
  that converts the space-separated `PROTECTED_BRANCHES` (Phase 1.4
  capture) to a JSON array via `tr | sed | paste -sd, -` and
  substitutes it through.
- **B2**: `universe-templates/CLAUDE.md.template` line 2 had
  `Generated by RSCT Framework — https://github.com/<your-org>/rsct-framework`
  with the literal `<your-org>` placeholder. `/rsct-init-universe`
  Phase 3.2 only substitutes `[ORG_SLUG]`, `[CREATED_AT]`,
  `[GITHUB_REMOTE]` — `<your-org>` was never resolved, so the
  link landed on every client universe as a dead link. Removed
  the dead URL and replaced the marker with the canonical
  `RSCT-GENERATED v=1.0.0 created=[CREATED_AT]` shape so Phase 3.2
  substitution catches the timestamp.
- **B3 + B4**: `prompts/04-init-universe.md` had none of the CAP-15
  hardening that `01-setup.md` got. Added a parallel execution
  mandate at the top, `CHECKPOINT:` echoes at the start of each
  mutating bash block (Phase 3.1, 3.2, 3.3), and rewrote the
  template-render block in Phase 3.2 to (a) use `|` as the sed
  delimiter (was mixed `/` and `|` — `/` would break on a
  `GITHUB_REMOTE` URL) and (b) prepend `tr -d '\r'` to normalize
  Windows CRLF before substitution (matching the CAP-10 fix
  applied in `01-setup.md`).
- **B5**: `universe-templates/README.md.template` had no marker at
  all, so a re-run of `/rsct-init-universe` could not distinguish
  the framework-rendered file from a fresh dev-authored one.
  Added the canonical `RSCT-GENERATED v=1.0.0 created=[CREATED_AT]
  kind=universe-readme` marker line at the top.
- **B6**: `universe-templates/CLAUDE.md.template` carried a third
  marker shape (`RSCT-UNIVERSE-VERSION: 1.0.0`) distinct from the
  `RSCT-GENERATED` shape on every doc/memory template AND the
  `RSCT_VERSION` shape on the project's `CLAUDE.md.template`. Unified
  to `RSCT-GENERATED v=1.0.0 created=[CREATED_AT] kind=universe-claude-md`
  — same prefix as the rest, with a `kind=` discriminator for
  files that don't carry a body SHA. Two shapes total now: the
  hashed body marker (`RSCT-GENERATED ... sha256-body=...`) on
  files where CAP-10 / CAP-12 SHA semantics apply, and the unhashed
  marker (`RSCT-GENERATED ... kind=...`) on files where Phase 3.2
  idempotency relies on file-presence instead of body SHA.

**Repo hygiene**:
- 6 orphan `plan_*.md` / `progress_*.md` files at repo root (left over
  from an aborted dogfood-bootstrap attempt — see
  `project_rsct-framework-estado-a` memory) were already gitignored,
  so they never reached the published repo. No action needed in this
  ship beyond confirming they are not tracked.
- `mcp-server/README.md` line 183 had a personal-name reference
  ("Windows for Raphael") in a sign-off checklist. Generalised to
  "primary maintainer platform".

**`README.md` Medium link kept** at line 3 (`medium.com/@raphael.fnds`)
as legitimate attribution to the original conceptual paper — same
convention as a research paper citation; not classified as a leak.

#### `spec_*.md` accepted as a naming alias of `plan_*.md`

Devs reading the prompts may name a plan-tracking artefact `spec_<slug>.md`
instead of `plan_<slug>.md` — the M3 phase machine already uses "spec"
terminology (`rsct_phase_spec_start`, `spec_ref`), so the alias arises
naturally. Until v0.7.0 this name was unrecognised: the file would be
**tracked by git** (no gitignore match) and the dev could accidentally
push a working spec to `main` / `test`.

v0.7.0 treats `spec_*.md` as a **defensive alias** of `plan_*.md` with
the same semantics — same gitignore rule, same NEVER-on-protected
guarantee, same template (`doc-templates/plan_slug.md.template`). The
canonical name remains `plan_<slug>.md`; the alias is only used when
the dev explicitly asks for "spec" wording.

Sites updated (7):
- `.gitignore` (framework root): added `spec_*.md` + matching
  `!mcp-server/tests/fixtures/**/spec_*.md` exception line.
- `prompts/01-setup.md` Phase 4.4b: `.gitignore` block now writes
  three gitignore patterns (`plan_*.md`, `progress_*.md`, `spec_*.md`).
  Inline comment notes the alias semantics.
- `prompts/03-uninstall.md` legacy-block warning: cleanup hint now
  mentions `spec_*.md` so dev knows to remove it when scrubbing
  a pre-marker (legacy) RSCT block.
- `rules/B-architect-plan.md` item 6: explicit "Accepted alias"
  paragraph documenting the rule.
- `memory-templates/feedback_plan-tracking.md`: pre-merge check now
  scans `spec_*.md` too; alias paragraph at the end.
- `memory-templates/MEMORY.md.template`: index entry mentions
  the alias.
- `README.md` "Done" section: prose mentions alias.

**NOT changed in v0.7.0** (defer to a future CAP if real friction
surfaces):
- `mcp-server/src/lib/plan.ts`, `mcp-server/src/resources.ts`, and the
  M3 phase tools still look up `plan_<slug>.md` only. The MCP recall
  surface (`rsct://plan` resource, `rsct_load_context` active-plan
  field) continues to scan for `plan_<slug>.md` specifically. A dev
  that names the artefact `spec_<slug>.md` will get an empty result
  from `rsct_load_context`'s active-plan field — a minor
  observability gap, not a correctness gap. If this surfaces during
  dogfood, the fix is one regex broaden in `plan.ts`'s glob.
- `examples/java-spring/CLAUDE.md` keeps the canonical-only wording
  to model the recommended naming convention.

#### Final audit pass — 3 last-mile fixes (added 2026-06-08, before commit)

A second "audit-level" sweep before the CAP-15 commit landed surfaced
three items the previous passes had missed. All three would have
shipped to clients otherwise.

- **`doc-templates/progress_slug.md.template:6`** — the inline link
  `Plan: [plan_[TASK_SLUG].md](plan_[TASK_SLUG].md)` was malformed
  markdown: the `[` / `]` inside the link **text** close the link
  prematurely, leaving the renderer with broken syntax even after
  `[TASK_SLUG]` substitution (Phase 4.5 of `01-setup.md` copies
  templates as-is, no link rewriting). Replaced with inline-code
  `Plan: \`plan_[TASK_SLUG].md\`` — robust at any rendering stage,
  plus a parenthetical noting the `spec_<slug>.md` alias.
- **`doc-templates/plan_slug.md.template` warning** — the "branch-local
  file" warning told the dev `git add --force plan_[TASK_SLUG].md`
  without mentioning the `spec_<slug>.md` alias from §B item 6. A dev
  who picked the spec alias would see the wrong filename in the
  warning and either ignore it or rename. Updated to mention both
  canonical and alias forms (`progress_slug.md.template` got the
  same change in the same pass).
- **`prompts/02-canonical-source.md`** — the third prompt in the
  framework was the only one without the CAP-15 execution mandate or
  `CHECKPOINT:` echoes. Added a parallel **execution mandate** block
  right after Absolute rules (same 5-clause structure as `01-setup.md`
  and `04-init-universe.md`) PLUS the explicit guarantee that the
  Phase 4 **markdown content** is also canonical and must be inserted
  byte-for-byte — the `<!-- RSCT-CANONICAL-SOURCE-BEGIN -->` / `END`
  markers are the contract `/rsct-uninstall` depends on for detection
  and removal. Added `echo "  CHECKPOINT: Phase X.Y executing canonical
  ..."` lines to all five Phase 1 bash blocks (1.1 identity, 1.2 local
  path, 1.3 section detection, 1.4 URL normalization, 1.5 read-only
  `.rsct.json` inspection). Phase 5's `.rsct.json` mutation is explicitly
  pointed at the canonical `sed -i -E` pattern from `01-setup.md` Phase
  4.4 — closing the JSON-stringify reformat surface for the third
  prompt too.

#### `scripts/uninstall-framework.sh` simetria de versão

`install.sh` was updated in this release to write **both**
`~/.rsct/VERSION` (protocol) and `~/.rsct/VERSION-CODE` (code). The
uninstall script was reading only the legacy `VERSION` file and
displaying `(v1.0.0)` regardless of which code release was actually
installed — confusing for the dev clicking yes on a "Will remove"
prompt that hides the real release identity. v0.7.0 reads both files
and emits a three-state tag:

- `(protocol=1.0.0, code=0.7.0)` — post-v0.7.0 install (both files
  present).
- `(v1.0.0)` — pre-v0.7.0 install (legacy VERSION only).
- `(no version metadata)` — directory exists but no version markers
  (manually-created `~/.rsct/` or a broken install).

The `rm -rf "$RSCT_HOME"` line already removed both files in one
shot; this fix is purely about *display* before the dev confirms.
Audit reviewed for prose-only paths / JSON.stringify on managed
files / leaks of identity / asymmetries with `install.sh` — none
remaining.

### Fixed (v0.6.7 — CAP-13/14: Phase 4.6 additive-merge becomes executable + auto-detects MEMORY.md entry style)

#### CAP-13 — Additive merge for PRESERVE_WITH_WARNING was prose, not bash

- **Symptom:** when `Phase 4.6` classified a project's MEMORY.md as
  `PRESERVE_WITH_WARNING` (user customized the index), the additive
  merge that should append template entries missing from the user's
  file was described only as prose ("Append only lines from the new
  template that are not present in the current MEMORY.md"). The
  Claude executing the prompt had to interpret that into action; in
  practice on the v0.6.6 dogfood run against the first dogfood project (Java + Windows)
  (2026-06-07), the merge was silently skipped — the new
  `feedback_session-bootstrap.md` entry shipped in CAP-11 was
  CREATEd in the memory directory, but the MEMORY.md index never
  picked up the matching line. The dev had to insert it manually
  via `sed`.

- **Root cause:** every other Phase 4.6 action (CREATE / UPDATE /
  SKIP / PRESERVE classification + marker write) ships as executable
  bash inside a fenced code block. Only the PRESERVE additive merge
  path was prose-only — easy for an LLM to read and shrug off as
  "no-op" when the file is already there.

- **Fix:** replaced the prose paragraph with an explicit bash block
  inside `prompts/01-setup.md` Phase 4.6. The block walks every
  `feedback_*.md` referenced in the incoming template, checks
  presence in the user file with `grep -qF`, and appends the
  matching template line when absent. Uses process substitution
  (`done < <(...)`) instead of `| while` so the `APPENDED` and
  `UNKNOWN_STYLE` counters survive the loop body (the latter would
  vanish in a subshell). POSIX-BRE only — portable across Git Bash
  / Linux / macOS sed.

#### CAP-14 — MEMORY.md entry-style detection (templates vs markdown link)

- **Symptom:** the the first dogfood project (Java + Windows) MEMORY.md is customized to use
  markdown links (`- [Title](feedback_*.md) — description`) rather
  than the framework template style
  (`- **Title** — description → \`feedback_*.md\``). The CAP-13 fix
  appended the new entry verbatim from the template — visually
  inconsistent next to the customized ones, and not clickable in
  IDE preview. The dev normalized manually with a second `sed`.

- **Fix:** the new additive-merge bash now detects the user's entry
  style from the first existing `feedback_*.md` reference in their
  MEMORY.md and converts each appended line accordingly:
  - `USER_STYLE=template` — template line copied verbatim.
  - `USER_STYLE=link` — template line parsed (`sed -n` extracts
    `TITLE` from `**...**` and `BODY` from between `— ` and ` → \`...\``),
    then rewrapped as `- [TITLE](FB_FILE) — BODY`.
  - `USER_STYLE=unknown` (neither pattern matched) — falls back to
    template style and increments `UNKNOWN_STYLE` so the Phase 5
    WARN fires for the dev to review.
  - `USER_STYLE=template` is also the default for an empty MEMORY.md.

- **Why two styles, not more:** the variant space (bold + arrow,
  markdown link, plain item, emoji prefix, indentation, …) is
  open-ended. We support the two we have observed in real use
  (framework default + the most common dev customization) and emit
  a WARN for everything else, so the framework stays predictable
  and the dev keeps full control over presentation quirks.

- **Smoke-tested 2026-06-07:** ran the new sed extraction + the
  template→link conversion against the actual
  `memory-templates/MEMORY.md.template` and the
  `feedback_session-bootstrap.md` entry. Generated line matches
  byte-for-byte what the dev produced manually in the the first dogfood project (Java + Windows)
  session (`- [Session bootstrap — rsct-mcp entry point before §B](feedback_session-bootstrap.md) — at session start ...`).

#### Phase 5 report — three new advisories

After the additive-merge runs, Phase 5 emits one of:
- nothing (no entries appended);
- `INFO: MEMORY.md additive merge appended N entr(y|ies), auto-converted to your [title](file.md) link style.` (when `USER_STYLE=link`);
- `WARN: MEMORY.md additive merge appended N entr(y|ies) using template style because your existing entry shape did not match the two supported styles. Review the appended line(s) and normalize manually if needed.` (when `USER_STYLE=unknown` or any per-line fallback).

#### Backward compat

No marker shape change, no migration needed. Projects that already had
their MEMORY.md additive-merged manually (the first dogfood project (Java + Windows)) get a
no-op next re-run — the `grep -qF "$FB_FILE"` short-circuits when the
filename is already referenced. Projects on v0.6.5 / v0.6.6 with a
PRESERVED MEMORY.md and missing entries will pick the merge up
automatically on the next `/rsct-setup`.

### Fixed (v0.6.6 — CAP-10/11/12: EOL normalization + Phase 4.6 SHA symmetry + MEMORY.md.template index)

Three defects surfaced when the CAP-9 content-SHA classifier from v0.6.5
ran for the first time on the first dogfood project (Java + Windows) (Windows + Java repo with
`core.autocrlf` active). Bundled into a single fix branch because all
three touch the same SHA / template-index machinery and all three
require the same one-time "UPDATE storm" on existing projects.

#### CAP-10 — CRLF false positive across all SHA sites

- **Symptom:** on the first dogfood project (Java + Windows), every one of the 11
  `documentation/knowledge/*.md` files came back as
  `PRESERVE_WITH_WARNING` ("dev edited; body_sha != marker_sha") on the
  v0.6.5 re-run, even though the dev had not edited any of them. The
  same false positive would surface on every Windows project that lets
  git convert line endings between install and re-run, and would also
  classify those files as `MODIFIED` during `/rsct-uninstall`.

- **Root cause:** all three SHA-comparison sites read the body via
  `tail -n +2 "$f" | sha256_compute` and the marker was written from a
  body in LF. When `git autocrlf=true` (or `core.autocrlf=true`, or any
  `.gitattributes` rule that normalizes line endings) converts the
  working tree to CRLF after install, every byte after column 1 of
  every line shifts and the body SHA never matches the marker SHA
  again.

- **Fix:** insert `tr -d '\r'` into the pipeline at every SHA-compute
  site so the digest is invariant to line-ending normalization. Three
  sites changed:
  - `prompts/01-setup.md` Phase 4.5 CREATE example (line ~858) —
    `BODY=$(tail -n +2 ... | tr -d '\r' | sed ...)`
  - `prompts/01-setup.md` Phase 4.6 template + user body (lines
    ~954-964) — `tail -n +2 ... | tr -d '\r' | ...`
  - `prompts/03-uninstall.md` Phase 1.4 / 1.5 (line ~131) —
    `CURRENT_SHA=$(tail -n +2 "$f" | tr -d '\r' | sha256_compute)`

#### CAP-12 — Phase 4.6 SHA symmetry (discovered during CAP-10 sweep)

- **Symptom:** Phase 4.6 of v0.6.5 would never emit `SKIP` even when
  the user file body and the template body were byte-identical — the
  classifier would always fall through to `UPDATE` on every re-run.
  Hidden in the the first dogfood project (Java + Windows) session because the 9 UPDATEs there
  were genuine (the v0.6.4 body changes were real); the next re-run on
  the same project would have re-emitted 9 UPDATEs anyway.

- **Root cause:** asymmetric trailing-newline handling between the
  marker SHA and the new template SHA.
  - Phase 4.5 CREATE: writes the file via
    `{ printf '%s\n' "$MARKER"; printf '%s\n' "$BODY"; } > target`
    and the marker stores `SHA(printf '%s\n' "$BODY")`, i.e. body + 1
    trailing `\n`.
  - Phase 4.6 user-side: `tail -n +2 "$TARGET" | sha256_compute` reads
    body + trailing `\n` from disk. Matches the marker — correct.
  - Phase 4.6 template-side (v0.6.5): `printf '%s' "$TEMPLATE_BODY_RESOLVED" | sha256_compute`
    — no trailing newline. Never matches the user-side hash. SKIP
    path unreachable.

- **Fix:** change the Phase 4.6 template SHA line to
  `printf '%s\n' "$TEMPLATE_BODY_RESOLVED" | sha256_compute`. The
  inline comment in `01-setup.md` now documents the alignment with
  Phase 4.5 CREATE behavior so future edits don't reintroduce the
  asymmetry.

#### CAP-11 — `MEMORY.md.template` missing entry for `feedback_session-bootstrap.md`

- **Symptom:** v0.6.4 shipped `feedback_session-bootstrap.md` as a new
  memory entry (Phase 4.6 creates it on every fresh / updated install)
  but `memory-templates/MEMORY.md.template` was never updated with the
  matching index line. Result: even when Phase 4.6 successfully CREATEs
  the feedback file, the MEMORY.md additive-merge has nothing new to
  add, and the dev has to hand-edit MEMORY.md to surface the new entry
  in the index.

- **Fix:** added one line in `memory-templates/MEMORY.md.template`
  after the `feedback_plan-tracking.md` entry, matching the structure
  of the 9 existing entries.

#### Backward-compat — one-time "UPDATE storm" on existing projects

The CAP-10 and CAP-12 fixes change the SHA reported by every existing
file that carries an `<!-- RSCT-GENERATED ... sha256-body=... -->`
marker. On the **first** re-run of `/rsct-setup` after upgrading to
v0.6.6, existing projects will see:

- Windows with `autocrlf=true`: every previously-PRESERVE knowledge
  file flips to UPDATE (cured), then stabilizes.
- Linux/Mac (no CRLF): only memory files feel CAP-12 — one UPDATE
  per feedback file, then stabilize.

Second re-run onwards is clean. No migration script ships because the
"storm" is self-correcting (the UPDATE writes a fresh marker with the
new normalized SHA) and the cost of a migration that detects "v0.6.5-
style SHA" is higher than the one-time noise. This warning is
explicitly surfaced in the Phase 5 report so the dev recognizes the
benign churn.

### Fixed (v0.6.5 — CAP-9: content-SHA detection in Phase 4.6)

- **`prompts/01-setup.md` Phase 4.6 rewritten to detect template body
  changes by SHA256, not by protocol-version string.** The previous
  classifier compared `EXISTING_VERSION` (extracted from the user
  file's marker) with `RSCT_TEMPLATE_VERSION` (the framework's
  declared version) — both stable at `v=1.0.0` across the entire
  pre-release `v0.x` train. Result: any edit to a template body that
  did not also bump the protocol version was silently skipped on
  re-runs of `/rsct-setup`.

  Concrete drift observed and motivating this fix: v0.6.4 added new
  paragraphs about the M3 phase machine to
  `memory-templates/feedback_architect-code-changes.md` and
  `memory-templates/feedback_branch-protection.md`. A re-run of
  `/rsct-setup` on the first dogfood project (Java + Windows) correctly detected the missing §0
  rule but emitted `SKIP all other feedback_*.md (markers match
  templates)` — leaving the two updated bodies stale on disk.

  The new classifier (Option B, single code path):
  1. Reads the source template body (`tail -n +2`), applies the same
     placeholder substitutions setup would apply on CREATE
     (`[APP_NAME]` for `MEMORY.md.template`; no-op for `feedback_*.md`),
     and computes `TEMPLATE_BODY_SHA`.
  2. Reads the user file's marker SHA and computes the current body
     SHA on disk.
  3. If user body == user marker (dev did not edit) and user body !=
     template SHA → **UPDATE** (template body changed since install).
  4. If user body == user marker and user body == template SHA →
     **SKIP** (already at latest template content).
  5. If user body != user marker → **PRESERVE_WITH_WARNING** (dev
     edited; same as before).
  6. If file missing → **CREATE** (same as before).

  No marker shape change (`<!-- RSCT-GENERATED v=X created=Y
  sha256-body=Z -->` unchanged). No migration required — projects set
  up before v0.6.5 already carry `sha256-body=...` on line 1 and work
  transparently with the new classifier on the next re-run.

- **Side effect to expect:** the detector is now strictly more
  sensitive. Any body change in a source template (with the protocol
  version held stable) will surface as UPDATE on next setup. This is
  the intended behavior and matches the true semantics "is the user
  file the latest template?". The PRESERVE_WITH_WARNING flow continues
  to protect dev-edited files from being overwritten.

- **Roadmap moved:** the "Priority before tagging v1.0.0 release"
  section in [README.md](README.md) listed exactly one item
  (content-based update detection in Phase 4.6) — that section is
  now removed and the corresponding "Done" entry under "Done (in
  current dev cycle, pending first release)" was rewritten to describe
  the content-SHA mechanism.

### Added (v0.6.4 — §0 Session bootstrap rule)

- **New `rules/0-session-bootstrap.md` (§0)** — the missing bridge
  between the prose contract (§A–§H) and the M3 rsct-mcp tools.
  Discovered during runtime testing on the first dogfood project (Java + Windows)
  (2026-06-07): a task "add password-change confirmation email" was
  implemented without `rsct_status` / `rsct_classify_task` / any
  phase tool, leading to direct `Edit` on a protected branch with no
  scope contract and no auditable approval. Root cause: §A–§H were
  written in M1/M2 (before M3 phase machine existed) and never
  referenced the new tools. CLAUDE.md instructed Claude WHAT to do
  but not HOW with the new tools.

  §0 mandates the bootstrap chain at session start (and on every new
  task above `tier: trivial`):
  1. `mcp__rsct__rsct_status` — branch + protected_branches + hints
  2. `mcp__rsct__rsct_load_context` — plan + decisions + active_phase
  3. `mcp__rsct__rsct_classify_task` — tier + recommended_phases[]

  Then branches on tier: trivial skips the phase machine; small runs
  spec → code → test; standard runs research → spec → (V?) → code →
  test; complex mandates V phase. §0 also documents the persona
  pick (`rsct_auto_persona`) for `standard`+, the scope-gated edit
  flow (`rsct_check_edit_scope` before each `Edit`), the issue
  capture pattern (`rsct_capture_issue` for non-blocking findings
  during analysis), and the fallback when rsct-mcp is not installed.

- **`memory-templates/feedback_session-bootstrap.md`** — the matching
  feedback memory that lands in `~/.claude/projects/.../memory/`
  alongside the existing `feedback_*.md` entries. Cites the
  the first dogfood project (Java + Windows) drift incident as a concrete example.

### Changed (v0.6.4 — §B and §D point at the M3 phase machine)

- **`rules/B-architect-plan.md` updated** with a pre-§B note pointing
  to `rsct_phase_spec_start` / `_complete` (when rsct-mcp is
  installed) and a closing paragraph clarifying that the §B prose
  rules (2 options + reuse + Recommended) still apply — the phase
  tools BRACKET §B with state + audit + the §C OS dialog, they do
  not REPLACE it. `tier: trivial` from `rsct_classify_task` is the
  canonical detector of "§B exception" cases.

- **`rules/D-branch-protection.md` updated** with a pre-§D note
  pointing to `rsct_status` (whose hint flags protected-branch state
  explicitly) and a closing paragraph on the Code-phase wrapping:
  `rsct_phase_code_start` declares `scope_globs[]`,
  `rsct_check_edit_scope` gates each Edit, `rsct_phase_code_complete`
  closes via §C. The branch-derivation step PRECEDES the phase
  machine — derive `feat/<slug>` first, then open the code phase on
  the derived branch.

- **`memory-templates/feedback_architect-code-changes.md` updated**
  with a leading paragraph naming the §0 bootstrap chain and the
  spec-phase tools that wrap §B.

- **`memory-templates/feedback_branch-protection.md` updated**
  similarly: §0 bootstrap mandates `rsct_status` first, then
  Code-phase wrapping via `rsct_phase_code_start` /
  `rsct_check_edit_scope`.

- **`prompts/01-setup.md` updated** in three spots:
  - Phase 4.2 migration map gains a row for §0
    (`Bootstrap de sessão` / `Inicialização de sessão` / `Entry
    point` → `rules/0-session-bootstrap.md`).
  - Insertion order grows from 8 sections to 9: §0 lands as
    `section 1` (before §B), AFTER section 0 "Canonical
    architectural source" if present.
  - Phase 4.3 CREATE mode says "9 rule sections (§0 + §A–§H)"
    instead of "8 rules (§A–§H)".

- **`doc-templates/CLAUDE.md.template` updated** with a `[§0 —
  Session bootstrap content inserted here]` placeholder before
  `[§B — Mandatory plan content inserted here]`.

### Migration for existing projects

Projects set up before v0.6.4 do not have §0 in their `CLAUDE.md`.
Re-running `/rsct-setup` on those projects will detect the missing
§0 (UPDATE mode, Phase 4.2 migration map) and append it with
`source=inserted` marker, leaving the existing §A–§H sections
untouched. No breaking change — the §0 rule is additive prose.

### Why this matters

The framework's enforcement layer is sociotechnical: the §C OS
dialog is a hard gate on git mutations, but `Edit` / `Write` /
`Read` are native Claude Code tools that the framework does NOT
intercept. Compliance with the phase machine flow relies on Claude
following the CLAUDE.md prose contract. Before v0.6.4, that prose
did not mention the M3 tools at all. Adding §0 closes the most
common drift path observed in real-world usage.



M3 work + post-audit polish + docs coherence. v0.2.3 → v0.2.4 →
v0.3.0 → v0.4.0 → v0.5.0 → v0.5.1 → v0.5.2 → v0.6.0 → v0.6.1 →
v0.6.2 → v0.6.3 shipped sequentially 2026-06-06 → 2026-06-07.
**M3 is feature-complete** per the design memory plus the 3 additions
captured 2026-06-06; v0.6.2 is post-M3 i18n polish; v0.6.3 is
post-M3 docs coherence sweep + the CAP-7 "Project scope detail"
documentation fix from runtime testing.

### Changed (v0.6.3 — docs coherence audit + CAP-7 project scope detail)

- **Comprehensive sweep of all framework-owned documentation against
  the v0.6.x state.** Discovered during runtime testing on
  the first dogfood project (Java + Windows) (2026-06-07): the root README, mcp-server/README,
  examples/README, prompts/01-setup, and scripts/install.sh all
  carried v0.2.x-era references — "13 tools", "v0.2.1-track1-safety",
  "M3 — Personas + Tutor + Issue capture | ⏳ remaining", boot smoke
  example with `version=0.2.1`, etc. The framework had shipped 8
  milestone tags since the docs were last refreshed; the gap
  surfaced when a user comparing v0.6.1 in their IDE to the README's
  "v0.2.1-track1-safety" claim asked which was correct.
- **Surfaces updated:**
  - **`README.md` (root)** — phase line extended to
    `R → S → V → C → T` with a sentence describing the V phase tier
    behavior; versioning section updated to the `v0.6.x` train and
    `v0.6.2-i18n-pt-br-en` shipped state; "Done" section rewritten
    to cover all 9 M3 work items (V phase, CAPs batch 1, L4 phase
    machine, CAPs batch 2, issue capture, F3 personas, Tutor, i18n,
    docs audit) with per-tag detail; "13 tools + 5 resources"
    replaced with "30 tools + 5 resources"; "Trying rsct-mcp
    locally" section updated to mention the M3 entry point
    (`rsct_classify_task`) and the scope-choice flow.
  - **`mcp-server/README.md`** — intro paragraph: M3 status from
    "in progress" / "remaining" to "complete"; status table
    expanded with all M3 tags (v0.3.0 through v0.6.2);
    headline stats updated: 26 tools → **30 tools**, 400/400 →
    **473/473**, ~200 KB → **~250 KB**; boot smoke example bumped
    to `version=0.6.3` with the full 30-tool array; PowerShell
    fallback (`cmd /c "node dist\index.js < NUL"`) documented
    alongside the Unix `< /dev/null` form.
  - **`examples/README.md`** — tool count and tag updated; "M1 and
    M2 validation guides" expanded to mention M3 surfaces.
  - **`prompts/01-setup.md`** — dangling reference to the deleted
    `feat/rsct-mcp-v1` branch (line 876) replaced with a link to
    `mcp-server/README.md` and the canonical M1 Recall tool names.
  - **`scripts/install.sh`** — Project scope (option 2) output
    expanded from a 4-line snippet to a richer explanation
    covering: what `.mcp.json` is created, the `claude mcp list`
    verify step, the commit-or-gitignore decision for the team
    workflow, and a pointer to the "Project scope detail" section
    in the root README.
- **New section: "Project scope detail (when to use option 2)" in
  root README.md** — closes CAP-7. Covers what file gets created
  (`.mcp.json` with the rsct-mcp server entry), should-you-commit
  guidance for team workflows, the `claude mcp list` verify step,
  coexistence rules with user-scope registration (project scope
  wins for that specific project; user scope still applies
  elsewhere), removal via `claude mcp remove rsct --scope project`,
  and a 4-bullet troubleshooting checklist for "rsct_* tools do
  not appear after IDE restart".
- **Sweep silently confirmed clean** (no stale tokens found):
  `rules/A-H.md`, `memory-templates/feedback_*.md`,
  `prompts/02-canonical-source.md`, `prompts/04-init-universe.md`,
  `scripts/uninstall-framework.sh`, `doc-templates/*` (modulo
  intentional `v=1.0.0` protocol markers), `examples/java-spring/`.
- **Server version bumped 0.6.2 → 0.6.3** (`lib/version.ts`). All
  473 tests still pass; bundle size unchanged at 249.68 KB (docs-
  only change touches no code beyond the version constant).
- Tag: `v0.6.3-docs-audit`.

### Changed (v0.6.2 — CAP-6 i18n: pt-BR + EN vocabulary expansion)

- **`tools/classify-task.ts` keyword sets and `lib/personas.ts`
  persona keywords expanded with both pt-BR (Brazilian Portuguese)
  AND English domain-specific terminology that the original v0.6.0
  heuristic missed.** Discovered during the v0.6.1 runtime test on
  the the first dogfood project (Java + Windows) project (2026-06-07): the task
  "adicionar validação de CPF no cadastro de cliente" was
  classified as `tier=standard` (default) because the heuristic
  was English-only AND the English coverage itself was narrow —
  "adicionar" does not contain "add" as a substring (a-d-i vs
  a-d-d), and the original English vocabulary lacked common
  modern dev jargon (CQRS, terraform, OWASP, p99, hexagonal
  architecture, etc.). After this fix, the same task correctly
  classifies as `tier=small` with `mutation-verbs:[adicionar]` in
  signals — and English tasks using contemporary tech vocabulary
  are also captured precisely.
- **pt-BR additions (7 categories — formal + jargon):**
  - `MUTATION_VERBS`: adicionar, acrescentar, implementar,
    corrigir, consertar, alterar, mudar, atualizar, modificar,
    criar, remover, excluir, deletar, apagar, renomear, ajustar,
    substituir, refatorar + Brazilian dev jargon (pushar, comitar,
    deployar, dropar, bugar, crashar, logar, mockar, stubbar,
    lintar) + curated spec verbs (validar, verificar, tratar,
    calcular, listar, filtrar, ordenar, salvar, carregar, enviar,
    receber, processar, exibir, bloquear). Generic verbs
    "permitir" and "garantir" were deliberately skipped to avoid
    false positives.
  - `ARCHITECTURE_KEYWORDS`: +arquitetura, redesenhar, reformular,
    reestruturar, migração, migrar, refatorar em, autenticação,
    autorização, segurança, criptografia, multi-tenant,
    multi-região, camadas, DDD, domain-driven, bounded context,
    contexto delimitado, SOLID, clean architecture, arquitetura
    hexagonal, arquitetura limpa, inversão de dependência, baixo
    acoplamento, alta coesão.
  - `MULTI_FILE_KEYWORDS`: +renomear em todos / em todo, em todos
    os arquivos, em todo o projeto, em todo o codebase, em todos
    os módulos, em vários módulos, em vários arquivos, todos os
    chamadores, em todos os pacotes.
  - `TRIVIAL_KEYWORDS`: +corrigir typo, corrigir erro de
    digitação, atualizar comentário(s), documentação, renomear
    comentário.
  - Personas — pt-BR keywords per lens: architect (arquitetura,
    fronteira, contrato, acoplamento, agregado, adaptador, porta,
    SOLID, contexto delimitado, ...); security (autenticação,
    criptografia, vulnerabilidade, hash, hashear, OWASP, brute
    force, força bruta, refresh token, access token, ...); devops
    (implantação, monitoramento, métrica, subir/derrubar serviço,
    rolar deploy, hotfix, esteira CI/CD, cluster, pod, helm
    chart, balanceador, cache hit, TTL, circuit breaker, ...); qa
    (teste, regressão, cobertura, cenário de teste, caso de uso,
    critério de aceitação, DoD, smoke test, fixture, stub, happy
    path, ...); senior-dev (refatorar, legibilidade, padrão,
    clean code, código limpo, débito técnico, antipadrão, design
    pattern, ...); tutor (me ensine, passo a passo, me guie,
    debug ao vivo, tutorial, ...).
- **EN expansion (CAP-6 EN mirror — 7 same categories):**
  - `MUTATION_VERBS`: +refactor, adjust, replace, substitute,
    enable, disable, handle, process, calculate, list, filter,
    sort, save, load, send, receive, display, show, restart,
    patch, push, pull, sync, spin up, tear down, roll out, roll
    back, restore, rebuild, regenerate, bump, upgrade, downgrade,
    validate, verify, treat.
  - `ARCHITECTURE_KEYWORDS`: +decouple, decoupling, clean
    architecture, hexagonal architecture, onion architecture,
    aggregate, adapter, microservices, monolith, gateway,
    service mesh, CQRS, event sourcing, event-driven, breaking
    change, API contract, ports and adapters.
  - `MULTI_FILE_KEYWORDS`: +repository-wide, project-wide,
    system-wide, throughout the codebase, in all modules, in
    every module, in all packages, in every package.
  - `TRIVIAL_KEYWORDS`: +one-liner, comment fix, formatting fix,
    whitespace, spelling, spell check.
  - Personas — EN keywords per lens: architect (decouple, clean
    architecture, hexagonal, microservices, monolith, gateway,
    service mesh, CQRS, event sourcing, aggregate, adapter,
    port, ports and adapters, breaking change, API contract);
    senior-dev (clean code, tech debt, code smell, antipattern,
    DRY, KISS, YAGNI, design pattern, best practices, rewrite,
    simplify, generalize, encapsulate, abstract); qa (E2E test,
    end-to-end test, BDD, TDD, contract test, mutation testing,
    fuzz test, chaos test, chaos engineering, load test, stress
    test, soak test, A/B test, acceptance criteria, code
    coverage, branch coverage, line coverage, fake, spy); devops
    (spin up, tear down, spin down, roll out, roll back, canary,
    blue-green, blue/green, shadow traffic, staging, prod,
    production, IaC, terraform, ansible, puppet, chef, argocd,
    fluxcd, prometheus, grafana, kibana, elastic, splunk,
    pagerduty, opsgenie, runbook, postmortem, on-call, SRE,
    error budget, latency, p99, p95, p50, throughput, rps, qps);
    security (threat model, threat modeling, attack surface,
    privilege escalation, privesc, RCE, remote code execution,
    SSRF, server-side request forgery, OWASP top 10, CSP, HSTS,
    HTTPS, TLS, mTLS, zero trust, least privilege, defense in
    depth, input validation, output encoding, command injection,
    path traversal, session fixation, session hijacking, replay
    attack); tutor (mentor, mentoring, pair programming, pair,
    explain).
- **Why not translate-on-the-fly:** the framework's
  `feedback_design-zero-deps-hooks` premise forbids external deps
  (LLM call or translation lib). Substring scan against bilingual
  arrays is deterministic, dependency-free, and adds zero latency.
  Other languages (es, ru, fr, ...) follow the same pattern when
  added — just append entries to the existing arrays. Multi-locale
  typed structure (`{ en: [...], pt_BR: [...] }`) was considered
  and rejected as over-engineering for v1.
- +17 tests (9 pt-BR + 8 EN) validating the canonical real-world
  cases. Bundle: 232 → 250 KB (+18 KB for ~300 keyword entries).
  Tag: `v0.6.2-i18n-pt-br-en`.

### Added (v0.6.1 — M3 Tutor persona, closes M3)

- **Tutor as 6th persona** in `lib/personas.ts` — interactive
  step-by-step facilitator. Focus areas, questions, anti-patterns,
  and keywords curated for the "one step at a time" interaction
  style: human-in-the-loop pacing, explicit consent per action,
  observation before next step.
- **`Persona.auto_pickable` field** — new optional `boolean` (default
  `true`) on the `Persona` type. Tutor sets it to `false`, and
  `scorePersonas` skips personas with `auto_pickable === false`. This
  means `rsct_auto_persona` will NEVER recommend Tutor — the dev
  must opt in deliberately via `rsct_persona_review` with
  `persona='tutor'`, matching the memory's "must be opt-in" contract.
- **`rsct_tutor_step` tool** — audit-only logger for one step of a
  Tutor session. Inputs: `spec_ref` (correlates the session),
  `step_description`, `step_kind` (`propose|execute|read-batch|
  observe|complete`), optional `result` + `batch_commands[]`. Each
  call appends a `tutor.step` event to `.rsct/audit.log` and counts
  prior steps for the same `spec_ref` to return the 1-indexed
  `step_number`. Output includes a `resume_block` — a markdown
  snippet the dev can paste in a new chat after `/clear` to continue
  the session from the last step. `is_complete` flips when
  `step_kind="complete"`. Not §C-gated (audit append only). Hints
  when `batch_commands` exceeds 5 entries (suggests splitting so the
  dev keeps tracking).
- +13 tests covering step counting, kinds, batch warnings,
  resume_block truncation, audit shape, and validation.

### Added (v0.6.0 — M3 F3 personas)

- **L3 personas layer shipped.** 5 personas (Architect, Senior Dev,
  QA, DevOps, Security) defined as static data in `lib/personas.ts`:
  each carries `focus_areas[]`, `questions_to_ask[]`,
  `anti_patterns_to_check[]`, `knowledge_categories_to_consult[]`,
  and a `keywords[]` set used by the auto-picker. The `persona?`
  parameter that phase tools have accepted as no-op since v0.3.0 now
  resolves to one of these 5 slugs.
- **`rsct_persona_review` tool** — pure-query lens. Takes
  `subject` (≥10 chars) + `persona` (enum). Returns the full lens
  structured (focus / questions / anti-patterns / knowledge
  categories) plus `subject_signals[]` — the subset of the persona's
  keywords that hit the subject. When zero signals match, the tool
  emits a hint suggesting the better-fit persona based on a quick
  cross-score.
- **`rsct_auto_persona` tool** — heuristic recommender. Takes
  `task_description` (≥10 chars), scores all 5 personas via
  case-insensitive substring match against their keyword sets,
  returns the top match + ranked alternatives + `all_persona_slugs[]`.
  Returns `recommended_persona=null` when nothing matches and hints
  the dev to default to `senior-dev` as a generalist.
- **Out of scope (parked per memory):** persistent active-persona
  state, `rsct_persona_activate`, auto-injection of persona prompt
  into phase tools (Claude orchestrates instead). PM / CTO / Data
  Analyst personas (F3.5).
- **Reuse:** the auto-persona scorer lives in `lib/personas.ts`
  (`scorePersonas`) and is called from both `auto-persona.ts` and
  `persona-review.ts` (for the "no signal" hint). The lens output
  is read-only — no §C-gate, no INV-2.2 registry extension, no
  audit events.
- +28 tests (12 lib + 7 persona_review + 9 auto_persona).

### Added (v0.5.2 — M3 issue capture)

- **`rsct_capture_issue` tool** — captures a non-blocking finding as
  a GitHub issue, either as a draft body for manual creation or as
  an actual issue via `gh issue create`. Two modes:
  - `mode="draft"` (default): returns a formatted markdown body
    (severity badge + body + affected paths + captured footer) plus
    a suggested `gh issue create` command. No external mutation, no
    §C-gate. Use during scans / verification sweeps to log "we should
    fix this later" items without scope-creep.
  - `mode="create"`: requires `dev_approval` (action_scope starting
    with `capture_issue:`), invokes `gateRequest` (OS dialog),
    detects gh CLI availability, runs `gh issue create --title X
    --body Y --label l1 --label l2`, parses the URL from stdout,
    returns it. Distinguishes `gh_not_installed` /
    `gh_not_authenticated` / `gh_no_remote` / `gh_other` failure
    reasons so the dev gets a specific next step.
- **`lib/gh.ts`** — thin wrapper around the GitHub CLI. Exports
  `isGhAvailable()` and `createIssue()`. Uses `execFileSync` (same
  pattern as `lib/git.ts`) for consistency. Multi-provider
  (GitLab / Bitbucket) is deferred — the planned extension point is
  a `provider` field in `.rsct.json` schema.
- **Audit events:** `capture_issue.drafted`, `capture_issue.gh_unavailable`,
  `capture_issue.create.rejected`, `capture_issue.create_failed`,
  `capture_issue.created` — all carry `title`, `severity`,
  `affected_paths_count`, and `labels`.
- **INV-2.2 extension:** `rsct_capture_issue` added to
  `EXPECTED_SCOPE_TOKEN` registry with token `capture_issue` and to
  `TRUST_ALLOWED_TOOL_NAMES` (so it can appear in
  `approval_modes.trust_allowed_for[]` for headless flows).
- **Default labels** when `labels` is omitted in `create` mode:
  `["auto-captured", "rsct"]`. Override with any explicit labels[]
  the dev wants (must exist in the repo).
- +14 tests covering draft + create paths + gh failure modes + input
  validation.

### Added (v0.5.1 — CAP-4 phase_abandon + CAP-5 doc polish)

- **`rsct_phase_abandon` tool** (CAP-4) — §C-gated phase discard.
  Reads `.rsct/phase-state.json`, requires a human-readable `reason`
  (≥10 chars) + `dev_approval` with `action_scope` starting with
  `phase_abandon:`, pops the OS dialog, and on approval clears the
  active phase AND any verification sub-block (without advancing the
  RSCT cycle). Use when a phase was started against the wrong
  `spec_ref`, the task pivoted, or the spec was rejected after
  research. NOT a substitute for `rsct_phase_<phase>_complete` —
  abandon discards work; complete advances it. The `reason` lands in
  the `phase_abandon.complete` audit event so a future reader knows
  why work was discarded. `rsct_phase_abandon` also added to
  `lib/project-root.ts` `TRUST_ALLOWED_TOOL_NAMES` (Zod enum) and
  `lib/dev-approval.ts` `EXPECTED_SCOPE_TOKEN` (INV-2.2 scope_mismatch
  detection) for consistency with the rest of the §C-gated tools.
  +9 tests.
- **`mcp-server/README.md` updated to reflect the M3 phase machine**
  (CAP-5, partial) — header milestone summary expanded to mention M3,
  intro paragraph adds the entry-point guidance ("call
  `rsct_classify_task` for non-trivial tasks"), milestone status
  table refreshed with v0.2.4 → v0.5.1 tags, and the headline
  "tools/tests/KB" stats line bumped to 26 / 400 / ~200 KB. Out of
  scope for this batch: `prompts/01-setup.md` mentions of phase tools
  (huge surface; deserves its own batch), and `examples/*/CLAUDE.md`
  templates (currently empty directory).

### Added (v0.5.0 — M3 phase machine: classify_task + R/S/C/T pairs + status)

- **L4 phase machine closed.** The RSCT cycle (R→S→V→C→T) now has all
  phase tools. 10 new MCP tools:
  - `rsct_classify_task` — heuristic-only task classifier. Scans the
    task description for keyword signals (architecture / security /
    multi-file / mutation / docs / typo) and returns a tier
    (trivial|small|standard|complex) + the recommended RSCT phase
    sequence. Tier is advisory: phase tools do NOT enforce based on
    tier. Optional `use_active_plan_slug` lifts the most-recent
    `plan_<slug>.md` slug + status into the response. +9 tests.
  - `rsct_phase_status` — pure query returning the current state of
    the phase machine: active_phase, spec_slug, scope_globs,
    verification summary (when active), next_recommended_phase per
    the canonical R→S→V→C→T order. +6 tests.
  - `rsct_phase_{research,spec,code,test}_start` — symmetric `_start`
    tools for the 4 non-V phases. Write phase + spec_slug +
    started_at + scope_globs into `.rsct/phase-state.json`. Emit
    `<phase>.start` audit. Refuse with `phase_already_active` if a
    different phase is open.
  - `rsct_phase_{research,spec,code,test}_complete` — §C-gated `_complete`
    tools. Read phase-state, guard on phase + spec_slug match,
    `gateRequest` through the OS dialog, clear active phase on
    success, emit `<phase>.complete` audit. Suggested action_scope
    format: `<phase>_complete:spec_ref=<X>` (also detected by INV-2.2
    `scope_mismatch`). Next recommended phase auto-suggested in
    output + hint.
  - +4 phase-research integration tests + 6 spec/code/test smoke
    tests + 14 phase-machine unit tests = 39 new tests total.
- **`lib/phase-machine.ts`** — shared helpers backing the R/S/C/T pairs:
  `startPhaseGeneric` (state write + audit), `gatePhaseComplete`
  (§C-gate via `gateRequest` + clear + audit), `nextPhase` (canonical
  RSCT order). V phase tools own their own checklist/findings plumbing
  and do NOT route through this lib. Total ~410 lines.
- **`lib/version.ts`** — single source of truth for `RSCT_MCP_VERSION`,
  imported by `index.ts` (boot log), `tools/status.ts`, and
  `tools/load-context.ts`. Replaces the previously-duplicated
  `MCP_VERSION = '0.2.1'` literals that desync'd at every minor bump
  (caught load-context out of sync at v0.4.0; caught status.ts out of
  sync at v0.5.0).

### Changed (v0.5.0 — pre-existing CAP fixes opportunistically caught)

- **`lib/project-root.ts` `TRUST_ALLOWED_TOOL_NAMES` extended** with
  the 5 phase complete tools (`rsct_phase_verification_complete` +
  4 new `_research/_spec/_code/_test_complete`). Pre-existing gap from
  v0.3.0 V phase ship: the V phase complete tool could not be listed
  in `.rsct.json` `approval_modes.trust_allowed_for[]` because the
  Zod enum on this field rejected names outside the original 3
  `request_*` tools. Now any phase complete tool can legitimately
  appear there for headless / CI flows. Caught during this batch's
  pre-impl verification sweep.
- **`lib/dev-approval.ts` `EXPECTED_SCOPE_TOKEN` extended** with the 4
  new phase complete prefixes (`research_complete`, `spec_complete`,
  `code_complete`, `test_complete`). INV-2.2 `scope_mismatch` now
  fires correctly when a phase complete tool is called with an
  action_scope that does not match its phase token (e.g.,
  `rsct_phase_code_complete` invoked with `action_scope='spec:...'`).

### Security (v0.4.0 — CAP-1)

- **`lib/dev-approval.ts` INV-2.2 fabrication detection completed
  (5/5 signals shipped)** — `scope_mismatch` and `burst_pattern` added
  to the `FabricationSignal` union. `scope_mismatch` fires when the
  §C-gated tool name does not match the leading token of
  `dev_approval.action_scope` (e.g., tool=`rsct_request_commit` but
  action_scope=`push:origin:main`); per-tool prefix registry maintained
  in `dev-approval.ts`. `burst_pattern` fires when ≥3 prior approvals
  consumed within the last 10 seconds (this approval would be the 4th
  or later in the window). Both signals raise `must_force_dialog=true`
  so the OS dialog is mandatory regardless of project
  `approval_modes.trust_allowed_for[]`. `lib/request-gate.ts`
  `gateRequest` now forwards `toolName` to `validateDevApproval` via
  the new `ValidateOptions.toolName` field. Closes the original INV-2.2
  design that previously shipped at 3/5 signals
  (`reason_too_short`/`implausibly_fast`/`approvals_store_corrupt`).
  +9 tests (5 scope_mismatch + 4 burst_pattern).

### Added (v0.4.0 — CAP-2)

- **`rsct_load_context` now surfaces the active phase state** — new
  output field `active_phase: ActivePhaseInfo | null` carries
  `{ phase, spec_slug, started_at, scope_globs[], verification }` read
  from `.rsct/phase-state.json`. The `verification` sub-object is
  populated when the V phase is active and carries
  `{ spec_ref, spec_tier, findings_count, started_at }` —
  `findings_count` only (the full findings array is reachable via the
  phase-state file or by re-running `rsct_phase_verification_start` with
  the same spec_ref). New `next_action_hints` entry fires when the
  verification phase is active, naming the spec and finding count so
  Claude does not start editing code while V phase is incomplete.
  Closes the cross-cutting gap surfaced during the V phase §B
  verification sweep. +6 tests.

### Changed (v0.4.0 — CAP-3)

- **`lib/phase-scope.ts` `writePhaseState` is now guarded by an
  advisory file lock** at `.rsct/phase-state.lock`. The new lock semantics:
  exclusive-create on acquire (`flag: 'wx'`); on `EEXIST`, peek at the
  existing lock and overwrite if its `locked_at` is older than 30s
  (stale); otherwise return
  `{ ok: false, reason: 'locked', lock_age_ms, held_by_session }` so the
  caller can surface a wait-and-retry hint without clobbering a peer
  session's in-flight write. Lock is always released in `finally` so a
  failed write still unlocks. `WritePhaseStateResult` becomes a
  three-arm discriminated union (`ok: true` / `reason: 'write_failed'` /
  `reason: 'locked'`); both consumers (`rsct_phase_verification_start`
  and `rsct_phase_verification_complete`) updated to emit
  category-specific hints. Mitigates the single-writer assumption
  flagged for the M3 phase machine without requiring an OS cleanup
  loop. Per-process session ID generated via `crypto.randomUUID()` so
  diagnostics can attribute a stale lock to a dead session. +6 tests.

### Added (v0.4.0 — version)

- **`SERVER_VERSION` bumped from `0.3.0` to `0.4.0`** (SemVer minor —
  feature additions without breaking changes). `load-context.ts`
  `MCP_VERSION` constant also bumped to `0.4.0` to keep the
  load-context output in sync with the actual boot version.

### Added (v0.3.0 — M3 V phase)

- **M3 V phase: `rsct_phase_verification_start` and
  `rsct_phase_verification_complete` MCP tools** — RSCT acronym extends
  from R→S→C→T to R→S→V→C→T. The V phase runs between dev-approves-spec
  and Claude-edits-code: it walks reverse dependencies from the
  declared affected_paths, runs a categorized checklist (gap / breakage
  / redundancy / forgotten) against the project's decisions.md,
  anti-decisions.md, knowledge categories, architecture.md, and
  documentation/impact/*.md docs, and surfaces findings with suggested
  severities. `_complete` is §C-gated (validates dev_approval via
  lib/dev-approval, calls lib/request-gate which spawns the OS dialog,
  records consumed approval, writes verification.complete to audit
  log). Any finding with `action="block"` aborts completion before the
  §C dialog. Tier table: trivial+small skip the V phase; standard runs
  + finds; complex runs + mandates _complete before code-phase write.
  `spec_tier` is an input parameter today (defaults to "standard");
  forward-compatible with `rsct_classify_task` when that tool lands.
  `persona?` accepted and logged into audit as `requested_persona`,
  no-op until F3 personas ship.
- **`lib/reverse-dep-walk.ts`** — static-import-only reverse dependency
  walker for JS/TS (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`).
  Detects ES module imports, CJS requires, dynamic imports, and
  export-from re-exports via regex (no AST). Resolves relative + index
  + extension-elided imports; ignores bare package specifiers and
  tsconfig path aliases (v1 limitation, hinted on no-match). Default
  excludes node_modules, dist, build, .git, coverage. Default max
  depth 2 (configurable). +19 tests.
- **`lib/verification-checklist.ts`** — four-category finding catalog:
  `gap` calls `lib/premise-check` per spec claim against
  decisions+anti-decisions; `breakage` consumes the reverse-dep walk
  output + cross-references `documentation/impact/<name>.md` per
  declared path; `redundancy` flags basename overlap against
  optional `existing_project_files[]` (skips short names + common
  basenames index/utils/helpers/types); `forgotten` emits per-domain
  prompts for each present knowledge category + architecture overview.
  Tier-aware (skips on trivial/small; up to 5 prompts for standard, 10
  for complex). +18 tests.
- **`lib/phase-scope.ts` extended** — `PhaseVerificationBlock` typed
  sub-block on `PhaseState`; new `writePhaseState(projectRoot, state)`
  helper (atomic-ish writeFileSync, auto-creates `.rsct/`, pretty-prints
  2-space + trailing newline). Reader unchanged; verification block is
  opaque to the M2 `check_edit_scope` reader by design.
- **Audit log event types added:** `verification.start`,
  `verification.finding` (one per finding), `verification.action`
  (one per finding action chosen by dev), `verification.complete`,
  `verification.complete.rejected`, `verification.skip`. All carry
  `spec_ref` for correlation.
- **`SERVER_VERSION` bumped from `0.2.1` to `0.2.5-dev`** (boot log
  now reports the dev version). Per the §B decision, this bumps to
  `0.3.0` at the M3 V phase ship tag.
- **Bundle grew from 125.17 KB to 160.74 KB (+35.57 KB)** — the V
  phase additions (reverse-dep walker + checklist + two tools)
  expanded the surface beyond the original 130 KB target flagged in
  §B. Acceptable for a SemVer minor feature add to the phase machine;
  to be revisited if the next M3 phases (R/S/C/T tools) push further.

### Changed

- **install.sh + uninstall-framework.sh + root README now consolidate
  the "Manual Claude Code steps" disclosure** (post-v0.2.3 follow-up,
  not in the original 20-finding audit). The Claude Code CLI is the
  only path to write `.mcp.json` per project (`claude mcp add rsct
  rsct-mcp --scope project`) and to remove it (`claude mcp remove
  rsct`); the framework cannot run those for the dev. Each script
  now ends with an explicit `⚠ MANUAL STEPS STILL REQUIRED` block
  naming the commands, and the root README gains a small table that
  is the single source of truth for the full picture (install +
  uninstall + restart cadence).
- **Both install.sh and uninstall-framework.sh now refuse to run
  under WSL on Windows, and the root README mandates Git Bash for
  Windows installs** (real-world dev UX gap discovered during v0.2.3
  smoke test). Both scripts detect WSL via `/proc/sys/kernel/osrelease`
  containing `microsoft|wsl` and exit 1 with a clear message: WSL
  writes to `/home/<user>/.rsct/`, Claude Code on Windows reads
  `C:/Users/<user>/.rsct/`, the two never meet. The README gains a
  prominent block before the install code fence telling Windows users
  to open Git Bash from the Start menu — the `MINGW64` prompt is the
  signal that the install will land in the right place.
- **install.sh now asks where to register rsct-mcp with Claude Code
  during the install run** (real-world UX win discovered when a project
  with `.mcp.json` but no `claude mcp add` registration silently
  failed to load tools). Three options: `[1] User scope` (recommended;
  installer runs `claude mcp add rsct rsct-mcp --scope user` for you
  — one-time per machine), `[2] Project scope` (prints instructions
  for `cd <project> && claude mcp add … --scope project` per team
  workflow), `[3] Skip` (full manual control). User scope is the
  default so the solo-dev path is `bash install.sh → restart →
  /rsct-setup` — three steps, one restart. Previously this required
  per-project `claude mcp add` + a second restart and silently failed
  if the dev only had `.mcp.json` without the `add` step.
- **uninstall-framework.sh now detects and offers to remove the
  user-scope rsct registration symmetrically**. Project-scope
  registrations remain manual (we can't enumerate every project the
  dev opted in for) but are documented in the closing instructions.
- **README.md "Manual Claude Code steps" section restructured** into
  two tables: (a) the choice the install script offers for MCP
  registration, (b) the remaining manual steps the framework
  fundamentally cannot automate (restart + `/rsct-setup` per project).
- **install.sh + uninstall-framework.sh MCP detection now uses
  `claude mcp list | grep -qE "^rsct:"` instead of `claude mcp get
  rsct`** (immediate bugfix to the previous patch). The `claude mcp
  get` exit code differs across the Windows wrapper variants — in
  real-world testing on 2026-06-06 the PowerShell `.ps1` wrapper
  returned 1 on "not found" but the Git Bash no-extension stub
  returned 0, causing `install.sh` to false-positive
  "already registered" and never call `claude mcp add`. Grepping
  the `claude mcp list` output is deterministic regardless of shell:
  the line format `rsct: rsct-mcp - ✓ Connected` either appears or
  it doesn't. Discovered while smoke-testing the user-scope auto-
  register prompt on the second dogfood project (Vite + React).
- **install.sh + uninstall-framework.sh MCP detection now parses
  `~/.claude.json` directly** (second bugfix layer to the previous
  patch). Real-world testing surfaced that `claude mcp list` in
  non-TTY (pipe) mode INCLUDES project-scope `.mcp.json` entries
  in its output, while the TTY (direct terminal) mode only shows
  user-scope. The previous `claude mcp list | grep -qE "^rsct:"`
  check therefore false-positived "already registered" whenever the
  cwd had a project `.mcp.json` referencing rsct (the rsct-framework
  dev repo itself has one pointing at the sample fixture). Now we
  read `~/.claude.json` and inspect the top-level `mcpServers.rsct`
  key — that's exactly where `claude mcp add --scope user` writes,
  and project-scope `.mcp.json` files never touch it. Same fix
  applied symmetrically in uninstall-framework.sh so the
  "offer to unregister" prompt only fires when there's an actual
  user-scope registration to remove.
- **`prompts/01-setup.md` Phase 4.4 now omits the `universe` block
  from `.rsct.json` when no universe is configured** (bug discovered
  during v0.2.3 end-to-end smoke test on the second dogfood project (Vite + React)). When the dev
  answered "no universe / leave placeholders" in Phase 3, the prior
  prompt wrote `"universe": { "name": "", "local": "", "remote": "" }`.
  The strict Zod schema introduced for HIGH-4 (post-M2 audit) requires
  `min(1)` on those fields, so every subsequent rsct-mcp load
  emitted a `rsct_json.bounds_violation` event into the audit log.
  The schema treats the whole block as `.optional()` — omitting it is
  the correct null state. `02-canonical-source.md` is the path that
  adds the block later when the dev adopts a universe.
  `doc-templates/rsct.json.template` updated to match (no universe
  block at all; canonical source adds it).
- **`prompts/01-setup.md` Phase 4.4b now adds `.rsct/audit.log`
  and `.rsct/approvals-seen.json` to the `.gitignore` marker block**
  (bug discovered during the same smoke test). The two files are
  runtime state — every `mcp__rsct__rsct_request_commit/_push/_merge`
  call appends to audit and records the consumed approval, so
  tracking them in git means every commit dirties the very files
  that record the commit (an infinite loop). Each developer's clone
  keeps its own audit / anti-replay state per machine; they were
  never meant to ship across clones. The new entries live inside the
  existing RSCT-BEGIN/END marker block so `/rsct-uninstall` excises
  them with the same awk pass that handles `plan_*.md` /
  `progress_*.md`.
- **Provenance comments and docs now drop the dangling SHA + "parked
  branch" framing** (post-v0.2.3 polish, ref: this cleanup PR). When
  the early hook-based prototype branch (`chore/dogfood-init-and-hooks
  @ a1974f0`) was deleted on 2026-06-07 — its architectural approach
  had been superseded by the MCP-first design adopted in M1/M2 — four
  files still carried provenance references to the now-unreachable
  SHA. `mcp-server/src/lib/secrets.ts` and
  `mcp-server/src/lib/branch-protection.ts` doc-block headers, the
  runtime hint string in `mcp-server/src/tools/get-environments.ts`,
  and the `rsct_check_secrets` description in `mcp-server/README.md`
  all rewritten to say the canonical home is the TypeScript file
  itself (with a brief mention that the regex / branch logic was
  originally drafted in a Bash-hook prototype, where useful for
  context — but no SHA, no "parked branch" anchor). One additional
  in-body reference in `branch-protection.ts:36` ("matches the parked
  hook's behavior") dropped — the parenthetical no longer carries
  information now that the hook is gone. The historical CHANGELOG
  entry that records the original port (v0.2.0-m2 era) is left
  intact as immutable history. Same patterns, same logic, same
  behavior — only the dead references go.

### Security

- **`mcp-server/package.json` `devDependencies.vitest` bumped from
  `^2.1.0` to `^4.1.8`** (semver major-major jump, post-v0.2.3 polish).
  Closes 5 CVEs visible at every `npm install` in `mcp-server/` — 1
  critical (CVSS 9.8) and 4 moderate, all transitive dev dependencies:
  `vitest` (GHSA-5xrq-8626-4rwp: Vitest UI server arbitrary file
  read+execute), `vite` (GHSA-4w7w-66w2-5vf9: Path Traversal in
  Optimized Deps `.map` handling), `esbuild` (GHSA-67mh-4wv8-2f99: dev
  server lets any site read/forward responses), `@vitest/mocker` and
  `vite-node` (transitive). None touch the production runtime
  (`@modelcontextprotocol/sdk`, `pino`, `zod` are clean per
  `npm audit --production`) and none are exploitable in current
  usage — we don't run Vitest UI, we use `tsup` (not esbuild dev) for
  builds, and we don't run Vite dev server. Bumping anyway because the
  noise at every `npm install` was a UX gap for new contributors and
  vitest 2.x will not get backports. Migration cost was zero: 276/276
  tests still pass under vitest 4.1.8 with no syntax or config
  changes. `npm audit` now reports 0 vulnerabilities. Bundle size
  unchanged (125.22 KB). Captured during the v0.2.3 end-to-end smoke
  on the second dogfood project (Vite + React) per the M3 "GitHub issue capture for non-blocking bugs"
  pattern.

### Changed

- **`mcp-server/src/scripts/sanitize-permissions.ts` POISON_PILL_PATTERNS
  broadened** (post-M2 audit MED-12). Three new shapes are now stripped
  from `permissions.allow[]`:
  - Path-prefixed git mutations: `Bash(/usr/bin/git commit)`,
    `Bash(./bin/git push)`, `Bash(C:/Program Files/Git/bin/git merge)`.
    Lazy regex allows spaces inside the path (Windows installs).
    Word-boundary on the basename ensures `Bash(/usr/bin/git-credential-store ...)`
    (a different binary) is NOT caught.
  - Shell-wrapped git mutations: `Bash(sh -c "git commit ...")`,
    `Bash(bash -c 'git push ...')`, and the other POSIX shell
    variants (`zsh`, `dash`, `fish`, `ksh`, `csh`).
  - Wildcard-around-git blankets: `Bash(*git*)` and similar — the
    bash matcher would catch commit/push/merge inside the wildcard
    envelope, so the whole shape is treated as a bypass.
  Read-only forms (`Bash(git status)`, `Bash(/usr/bin/git log)`) are
  unaffected. +4 new test groups, 22/22 sanitizer tests still green.
- **`prompts/01-setup.md` Phase 1.8 now also feeds discovered
  sensitive var names into `.rsct.json` `secrets_extra_patterns[]`**
  (post-M2 audit MED-16). Phase 4.4 gains a `node -e` script that
  reads the project's existing `secrets_extra_patterns[]`, generates a
  word-boundary regex (`\b<VAR>\b`) for each entry in `SENSITIVE_VARS`
  (Phase 1.8), and **unions** with the existing list (never replaces).
  Var names with regex-unsafe characters are skipped with a comment so
  the dev knows to add the escaped form manually. Idempotent on re-run:
  prints `no-op` if the regex set already covers everything.
  `doc-templates/rsct.json.template` gains a `"secrets_extra_patterns": []`
  field so fresh installs start with the right shape.
- **`rules/C-reauthorize.md` + `memory-templates/feedback_commit-reauthorize.md`
  now point devs at the §C-gated MCP tools** (post-M2 audit MED-14).
  Both files gain a "mechanical enforcement" paragraph naming
  `mcp__rsct__rsct_request_commit` / `_push` / `_merge` as the tools
  that back the §C contract when `rsct-mcp` is installed. Without the
  MCP, the prose contract remains the only enforcement. Closes the
  adoption gap where Claude could use plain `Bash(git commit ...)`
  with only the sanitizer hook catching trust-forever bypass.
- **`prompts/01-setup.md` Phase 4.5b documents its uninstall
  counterpart** (post-M2 audit LOW-20). Knowledge-graph files created
  by 4.5b are removed by the generic `documentation/` scrub in
  `03-uninstall.md` Phase 4.4 — same SHA256-protection, same
  classification, same dev-choice flow. The note prevents the
  "missing phase" reading.
- **`mcp-server/src/lib/secrets.ts` is now the canonical home for
  `compileExtraPatterns`** (post-M2 audit LOW-19). The same compile
  loop used to live duplicated in `tools/check-secrets.ts` and
  `tools/request-commit.ts`; both call sites now import from
  `lib/secrets.ts` (request-commit reads `.compiled` and ignores
  `.invalid` since it surfaces nothing about regex compile errors).
- **`mcp-server/src/lib/io-utils.ts` extracts the `ensureParentDir`
  helper** (post-M2 audit LOW-18). `audit-log.ts` and `dev-approval.ts`
  both needed `mkdirSync(dirname(path), { recursive: true })` before
  their first write; both now call `ensureParentDir(path)` instead.
  audit-log also drops the redundant `existsSync` precheck (recursive
  mkdir is already idempotent). Bundle 125.41 → 125.22 KB.

## [v0.2.2-track2-complete] — 2026-06-06

Post-M2 audit Track 2 (adoption + install + setup hardening). Closes
9 audit findings (HIGH-1, HIGH-6, HIGH-7, HIGH-8, HIGH-9, MED-10,
MED-11, MED-13, MED-15) across three sub-PRs.

### Changed

- **`scripts/install.sh` now offers to install `rsct-mcp` interactively
  after the framework copy** (post-M2 audit HIGH-9). Detects Node 20+
  (and npm) at start, shows result in the summary, and after copying
  the framework runs `cd mcp-server && npm install && npm run build &&
  npm install -g .` if the dev confirms `[Y/n]`. Default-yes when Node
  is OK; default-skip with explicit instructions when Node is missing
  or too old. Failure of the npm install does NOT roll back the
  framework install (they're independent) — clear retry instructions
  are printed instead.
- **`scripts/install.sh` runtime-dir copy is now resilient to repo
  drift** (post-M2 audit MED-10). Top-level directories are still
  copied from an explicit `RUNTIME_DIRS` list (conservative default),
  but anything at the source root that is in neither `RUNTIME_DIRS`
  nor `KNOWN_NON_RUNTIME` now triggers a `⚠ WARN` so a new top-level
  directory can't silently skip the install on re-run.
- **`scripts/uninstall-framework.sh` now detects and optionally
  removes the global `rsct-mcp` install** (post-M2 audit HIGH-6).
  Symmetric to install.sh's MCP prompt: detects via `command -v
  rsct-mcp`, asks `[Y/n]` separately from the main framework removal
  prompt so a dev who wants to keep the MCP active for projects with
  `rsct` in their `.mcp.json` can do so.
- **`prompts/01-setup.md` Phase 4.V now stamps the copied sanitizer
  script with the `rsct-mcp` version that produced it** (post-M2 audit
  MED-11). Version is extracted from the adjacent `package.json` of the
  source bundle (global npm install or in-repo `mcp-server/`). On
  re-run, the installer reads the existing stamp on line 2 and prints
  one of: `installing` (fresh), `refreshing` (same version), or
  `⚠ updating sanitizer: vX → vY` (drift). The script is still
  overwritten unconditionally — the stamp adds visibility, not gating.
- **`prompts/01-setup.md` Phase 4.4b now wraps the `.gitignore`
  plan-tracking block in `# RSCT-BEGIN` / `# RSCT-END` markers**
  (post-M2 audit MED-13). Idempotency switches from grepping for the
  `plan_*.md` literal to grepping for the BEGIN marker. Legacy
  (pre-marker) blocks from older installs are detected and warned —
  not duplicated, not auto-converted. A new comment block documents the
  forward-looking `.mcp.json` marker convention (identify the rsct
  entry by its `"rsct"` key under `"mcpServers"`, since JSON has no
  inline comment marker).
- **`prompts/03-uninstall.md` Phase 4.4b excises the `.gitignore`
  marker block on uninstall** (paired with MED-13). awk-based scrub
  preserves every other line in `.gitignore`, drops a single empty
  line that preceded the block (the install side inserts one for
  readability), and removes the file outright if it becomes empty.
  Legacy pre-marker blocks emit a manual-cleanup hint.
- **Root README + CHANGELOG + per-README count refreshes** for the
  current v0.2.x train (HIGH-1 + HIGH-7). The "Trying rsct-mcp locally"
  section now describes M1 + M2 + Track 1 + sanitizer hook + audit log;
  per-readme test counts updated to 272/272, ESM bundle to ~125 KB.
  HIGH-8 sync: `mcp-server/package.json` `1.0.0` → `0.2.1` and three
  hardcoded SERVER_VERSION/MCP_VERSION literals in `src/` aligned. New
  "First project walkthrough (5 minutes)" tutorial section closes
  MED-15.

**Track 2 totals:** 9 audit findings closed (4 HIGH + 5 MED) across
three sub-PRs. ~291 LOC docs, ~200 LOC install/uninstall bash,
~174 LOC prompts. mcp-server: only the version literal sync; bundle
unchanged at 125.41 KB. 272/272 tests still green throughout.

## [v0.2.1-track1-safety] — 2026-06-06

Post-M2 audit-driven safety hardening. Closes 4 HIGH-severity audit
findings (HIGH-2, HIGH-3, HIGH-4, HIGH-5) surfaced by an exploration
audit run immediately after the M2 gate signed off.

### Added

- **`audit_error`, `anti_replay_persisted`, `anti_replay_error` output
  fields** on `rsct_request_commit` / `_push` / `_merge`
  (commit `1499d11`, HIGH-2/3). Audit append failure and approval-store
  write failure are now surfaced post-mutation via the tool output (with
  ⚠ warning hint) instead of silently passing through. Two new test
  seams (`auditWriter`, `approvalRecorder`) make these paths testable
  without monkey-patching the filesystem. 7 new tests.
- **`.rsct.json` Zod schema with hard bounds** in `lib/project-root.ts`
  (commit `739d5b2`, HIGH-4). Defends against config-side bypass vectors
  (`audit.enabled: false`, `timestamp_skew_seconds: ∞`,
  `protected_branches: []`, `trust_allowed_for: [<wildcard>]`).
  Out-of-bounds configs are rejected wholesale and a
  `rsct_json.bounds_violation` event is **force-written** to the audit
  log even when the attack vector was `audit.enabled: false`. Strict
  on the security-critical sub-objects (`audit`, `approval_modes`),
  `.strip()` at top-level for forward-compat. 15 new tests.

### Fixed

- **`trust_allowed_for[]` semantics documented honestly** in
  `mcp-server/README.md` (commit `a62b0a7`, HIGH-5). The list matches
  by **tool name** (`rsct_request_commit` / `_push` / `_merge`), not by
  `dev_approval.action_scope`. Code behavior unchanged; the prior README
  claim was stale.

**Track 1 totals:** +22 unit tests (250 → 272), +4 audit event types
(`audit_error`, `anti_replay_error`, `rsct_json.bounds_violation`,
`rsct_json.malformed`), +3 MCP output fields, Zod schema for
`.rsct.json`. ESM bundle 118.83 → 125.41 KB (+6.58 KB).

## [v0.2.0-m2] — 2026-06-06

### Added — rsct-mcp v1 M2 (Enforcement MVP)

Implementation tracked in `plan_rsct-mcp-v2.md` (branch-local on
`feat/rsct-mcp-v2`). M2 materializes §C/§D/§E from the governance
rules as enforceable contracts: an "always allow" entry in
`permissions.allow[]` no longer bypasses commit/push/merge on a
protected branch or with secrets in the diff.

- **F2.5.0 — `.rsct.json` schema extension + lib foundation (`a277578`)** —
  added `approval_modes`, `audit`, `protected_patterns_extra`, and
  `secrets_extra_patterns` fields to `RsctConfig`. New `lib/dev-approval.ts`
  (zod schema + anti-reuse store `.rsct/approvals-seen.json` + INV-2.2
  fabrication signals: `reason_too_short`, `implausibly_fast`,
  `approvals_store_corrupt`). New `lib/audit-log.ts` (single-source JSONL
  append writer for `.rsct/audit.log`).
- **F2.5.1 — `rsct_check_branch` (`223487b`)** — pure query reporting
  whether a branch is protected. `effectiveProtectedList(config)` honors
  `protected_branches[]` (replaces default) and
  `protected_patterns_extra[]` (appends regardless). `source` field
  attributes the match to default / config / config+extras.
- **F2.5.2 — `rsct_check_secrets` (`b33c96e`)** — scans `git diff --cached`
  against `LINE_VALUE_PATTERNS` (word-boundary variants of the INV-6
  regex) + `secrets_extra_patterns[]`. Defensive compile skips invalid
  regexes; returned in `invalid_extra_patterns[]` for diagnostics.
- **F2.5.3 — `rsct_check_edit_scope` (`f1cb828`)** — compares a file
  path against the active spec phase's scope globs in
  `.rsct/phase-state.json`. Glob support v1: `*`, `**`, `?` plus regex
  metachar escape. Schema intentionally forgiving — M3 owns the
  canonical phase-state shape.
- **F2.5.4 — `lib/os-dialog.ts` cross-platform Yes/No (`de10b4c`)** —
  Windows MessageBox via PowerShell, macOS `osascript display dialog`,
  Linux `zenity --question`. Three injection seams for testability
  (`platform`, `executor`, `env`). `RSCT_TEST_DIALOG_RESPONSE=yes|no`
  is the documented test/CI escape valve.
- **F2.5.5a — `rsct_request_commit` (`82507e4`)** — §C-gated; orchestrated
  by new `lib/request-gate.ts` (the single §C handler). Validate → dialog
  → mutate → record. Approval consumption rule: never burn on
  pre-mutation rejects. Internally calls `rsct_check_branch` (INV-5) and
  `rsct_check_secrets` (INV-6) before commit.
- **F2.5.5b — `rsct_request_push` (`845cfb4`)** — §C-gated push; INV-5
  + audit. `override_protected_branch.reason` is logged to audit on
  override invocation (INV-9 attribution).
- **F2.5.5c — `rsct_request_merge` (`fa78783`)** — §C-gated merge,
  extra-strict by default. `override_protected_branch` is dual-purpose:
  it also acks the force-like risk of `allow_unrelated_histories=true`.
- **F2.5.6 — SessionStart sanitizer hook + `01-setup.md` Phase 4.V (`5d51e37`)** —
  INV-2.3 poison-pill closer. New standalone Node CLI at
  `src/scripts/sanitize-permissions.ts` (bundled to `dist/scripts/`,
  ~4.6 KB, zero external deps). New `prompts/01-setup.md` Phase 4.V
  (4.V.a discover via `npm root -g` / source-clone fallback / 4.V.b
  copy idempotently / 4.V.c register hook entry via inline node -e /
  4.V.d verify). Patterns stripped: `Bash(git commit*)`,
  `Bash(git push*)`, `Bash(git merge*)`, blanket `Bash(git*)` /
  `Bash(*)` and their `:*` variants. Benign permissions preserved.
- **F2.5.7a — anti-decisions cross-check + fixture defects (`ec35fee`)** —
  new `lib/anti-decisions.ts` parsing `### AD-NNN —` entries from
  `documentation/knowledge/anti-decisions.md`. `rsct_check_premise` now
  reads anti-decisions alongside ADRs/premises and lets anti-decision
  hits dominate the recommendation (`conflict` even when only a
  premise also matches). Also fixed two M1 audit defects: phantom
  ADR-007 cross-reference in the sample fixture (added the missing
  entry); `plan_sample-task.md` test fixture was silently gitignored by
  the global `plan_*.md` rule (`.gitignore` gained `!mcp-server/tests/fixtures/**`
  negation; the previously-untracked plan plus a new pairing
  `progress_sample-task.md` fixture are now tracked).

**M2 totals (at v0.2.0-m2 close):** 13 tools (7 from M1 + 6 new),
5 resources unchanged, 250/250 unit tests (+158 from M1), ESM bundle
~119 KB (server) + ~4.6 KB (sanitize-permissions CLI). Gate signed off
by the dev on 2026-06-06 (5/5 sign-off items). Merged
`feat/rsct-mcp-v1` + `feat/rsct-mcp-v2` → `main` as `1e3646b` and
tagged `v0.2.0-m2`. F2.5.8b symmetric uninstall side shipped before
gate sign-off; only carry-over is F2.5.7b (YAML profile parser),
queued for M3.

### Added — rsct-mcp v1 M1 (Recall MVP)

Companion MCP server at [`mcp-server/`](mcp-server/README.md) — the
institutional consciousness layer for Claude Code. Implementation tracked
in `plan_rsct-mcp-v1.md` (branch-local on `feat/rsct-mcp-v1`).

- **F0 — Knowledge graph scaffolding (`91ad8fa`)** — 10 category templates +
  README + `infrastructure.md.template` and Phase 4.5b in
  `prompts/01-setup.md` to scaffold them at setup time.
- **F1 — MCP server skeleton (`b6d2dcb`)** — Node + TypeScript MCP server
  with `rsct_status` and `rsct_load_context` bootstrap tools, zod-strict
  input validation, pino stderr logger, tsup ESM build, vitest suite.
- **F2.1 — `rsct_get_decisions` (`f99297f`)** — premises + ADRs with
  `kind`/`tag`/`status` filtering. Parser also recognises optional
  `**Status**:` / `**Tags**:` lines within entries.
- **F2.2 — `rsct_get_knowledge` (`d5404aa`)** — read any
  `documentation/knowledge/<category>.md`, split by `## / ###` sections,
  optional case-insensitive substring query.
- **F2.3 — `rsct_get_environments` (`0493ae7`)** — `.properties` + `.env`
  parser with per-profile delta vs base; INV-6 secret masking
  (single-sourced in `lib/secrets.ts`, ported from the parked
  `sectionE-secrets-leak.sh` hook regex); structured
  `documentation/infrastructure.md` reader. YAML detected but not parsed
  in v1.
- **F2.4 — `rsct_get_architecture` (`306baa2`)** — read
  `documentation/architecture.md` and the `modules/` / `impact/`
  directories; scope enum + optional `module_name` filter. Shared markdown
  section parser extracted to `lib/markdown.ts`.
- **F2.5 — `rsct_check_premise` (`519559b`)** — heuristic check of a
  proposed claim against premises/ADRs; returns
  `proceed | conflict | requires_revision` with ranked matches
  (token overlap + negation-pattern detection in EN + pt-BR).
- **F2.6 — 5 MCP resources (`afe6eef`)** — passive endpoints:
  `rsct://decisions`, `rsct://architecture`, `rsct://plan`,
  `rsct://progress`, and the templated `rsct://knowledge/{category}`
  (category constrained to `[A-Za-z0-9_-]+` to block path traversal).

**M1 totals:** 7 tools, 5 resources, 92 unit tests, ~54 KB ESM bundle,
cross-platform (Windows / macOS / Linux). M1 implementation complete;
the dev-owned **M1 validation guide** in
[`mcp-server/README.md`](mcp-server/README.md#m1-validation-guide)
is the gate before starting M2 (enforcement + phase machine + personas).

### Added

- **8 governance rules (§A–§H)** covering bug-mode, mandatory plan,
  commit reauthorization, branch protection, secrets leak prevention,
  state reversibility, testing, ADR auto-learning.
- **4 prompt scripts**: `01-setup.md`, `02-canonical-source.md`,
  `03-uninstall.md`, `04-init-universe.md`.
- **Marker convention** (`<!-- RSCT-§X-BEGIN v=1.0.0 source=... -->`,
  `<!-- RSCT-GENERATED v=1.0.0 created=... sha256-body=... -->`) for
  reversibility tracking.
- **Auto-discovery for 7 language stacks** — Java, Node, Rust, Go,
  Python, Ruby, PHP, .NET.
- **Portable SHA256 helper** supporting Linux, macOS, Windows (Git Bash).
- **Version-aware memory entries update** with 4 states (CREATE,
  UPDATE, SKIP, PRESERVE_WITH_WARNING) — protects developer
  customizations from framework upgrades.
- **Universe templates and `04-init-universe.md`** for bootstrapping
  organization-wide canonical source repositories.
- **Install/uninstall scripts** (`scripts/install.sh`,
  `scripts/uninstall-framework.sh`).
- **Filled example for Java/Spring stack** at `examples/java-spring/`.
- **§B item 1 — Recommended option mandatory.** Plans with multiple
  options must explicitly mark one as **Recommended** with a 1-2
  sentence reason.
- **§B item 5 — Mandatory read of `documentation/decisions.md`** before
  formulating plan options (firm premises, ADRs, out-of-scope check).
- **§B item 6 — Plan tracking files.** After plan approval, generate
  `plan_<slug>.md` and `progress_<slug>.md` at project root from
  templates. Branch-local via `.gitignore` patterns added by
  `/rsct-setup`. AI must remind dev about `git add --force` requirement
  and never let these files reach `main`/`test`.
- **§D — Active branch verification at task boundaries.** AI runs
  `git rev-parse --abbrev-ref HEAD` at start of every task and after
  pauses. If branch differs from prior plan, asks dev which to continue
  in. Always recommends derived branch over main/test/dev.
- **`doc-templates/plan_slug.md.template`** — standardized structure
  for approved plans.
- **`doc-templates/progress_slug.md.template`** — execution log
  template.
- **`memory-templates/feedback_plan-tracking.md`** — reminder for AI
  about plan/progress file creation and gitignore protocol.
- **MIT license.**

### Fixed in this dev cycle (post-real-use testing)

- **Phase 1.10 + Phase 3 — discrepancy detection between `.rsct.json`
  and discovery values.** When the existing `.rsct.json` has a config
  field whose value diverges from current discovery (e.g.,
  `protected_branches=["main"]` vs git origin having both `main` and
  `test`), the discrepancy is now surfaced as a mandatory question in
  Phase 3 with Recommended option marked. Previously the conservative
  "never overwrite" rule silently preserved the stale value, hiding
  the inconsistency from the developer.
- **Phase 4.4 — explicit integrity-vs-config field categorization.**
  `install.setup_commit_sha_before`, `install.canonical_source_added`,
  and `install.mode` are integrity fields (always preserved).
  `app.*`, `protected_branches`, `test_framework`, and `universe.*`
  are config fields (updatable via Phase 3 discrepancy resolution
  with explicit dev OK). The previous blanket "never overwrite" rule
  applied to config fields too — corrected.
- **§C — universal override path documented.** Any framework
  restriction (§A–§H) can be bypassed by the developer with an explicit,
  single-action OK that follows §C's "authorization does not reuse"
  protocol. Example: "commit direto na main" → AI restates intent, waits
  for OK, applies once. Next similar action requires fresh OK. Override
  is logged in `progress_<slug>.md` if a plan is active. Principle:
  framework guides, developer decides.
- **§G — QA Tester Execution Mode added** alongside the existing QA
  Planner Mode. Planner designs the suite; Tester executes it. Tester
  activities: requirements analysis from `documentation/decisions.md`
  and `plan_<slug>.md`, manual testing including edge/error cases,
  detailed bug reports (numbered repro steps, expected vs actual,
  severity, suspected cause), activation of §A (bug mode) if dev
  approves investigation, identification of test automation gaps with
  proposals via §B. Tester does NOT auto-fix — documents and escalates.
- **§B item 6 — proactive session resume with context-pressure
  detection.** AI cannot directly introspect its context window, so
  the framework watches THREE observable signals: (1) platform
  reminders about auto-compaction; (2) operation-count heuristic
  (4+ commits, 6+ edits, 30+ dev messages, multi-agent runs);
  (3) plan milestone (section completed, commit landed, blocker hit).
  On any signal, AI updates `progress_<slug>.md` with a fresh "Session
  resume" block AND proactively asks the dev whether to continue in
  this session (risk: compaction loses nuance) or generate a final
  resume to start a new session. AI does NOT wait for the dev to
  bring it up. Always-fresh state is the safety net even when
  detection fails.

### Reverted in this dev cycle

- **Language preference field in `.rsct.json`** — added experimentally,
  reverted because Claude auto-detects language from the developer's
  first message; the explicit field added bureaucracy without value.

### Known limitations carried to future release

- **Version-based update detection in Phase 4.6** — pre-v1.0.0 limitation.
  During dev cycle the framework version stays static at `1.0.0-dev`,
  so content updates to templates do NOT propagate to existing user
  installations on re-run of `/rsct-setup`. Workaround: developer
  manually deletes the affected memory file before re-running setup.
  Permanent fix planned before v1.0.0 release: switch to content-SHA
  comparison ("Option B") — see README Roadmap. Implementation note
  inline in `prompts/01-setup.md` Phase 4.6.
- **Memory write protocol** (Feedback 1 from real-use testing) — AI may
  write to `MEMORY.md` and add memory entries without explicit dev OK.
  Will require new rule or expansion of §C, with proposal at end of
  planning and surfaced storage management.
- **Two-pass audit before proposing plans** (Feedback 2) — currently
  the plan template has a "Pass 2 — cross-check" section but the rule
  §B does not yet enforce a re-read step.
