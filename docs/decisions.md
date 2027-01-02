# Architectural decisions — RSCT Framework

Decisions, measured facts and anti-decisions for the framework's own source. The
framework is deliberately not installed in its own repository, so this file plays the
role `documentation/decisions.md` plays in a managed project.

**Why it exists.** Source code here carries no comments (see ADR-001). Everything a
comment used to explain that is still load-bearing lives here instead, keyed by the
symbol it constrains, so it can be found and — unlike a comment — cannot silently drift
out of step with a line of code it no longer sits beside.

**What belongs here.** A decision someone could reasonably reverse without knowing why it
was made; a fact that was measured and cost something to learn; an alternative that was
tried and rejected. Not a restatement of what the code says.

---

## Firm premises (non-negotiable)

### #1 — The config loader fails closed on any dangerous value

`.rsct.json` is attacker-reachable: Claude itself, a malicious dependency or a
supply-chain hook can edit it. The loader therefore treats an out-of-bounds value as a
rejection of the **entire** config (`rsct_installed: false`, the same surface as a
missing config) and forces an `rsct_json.bounds_violation` event into the audit log so the
developer can see what happened.

Bounded fields and their ranges live in `mcp-server/src/lib/project-root.ts`:
`plan_token_ttl_minutes` 5–480, `plan_token_max_actions` 1–100 (`plan_token_ttl_slide_minutes` and
`plan_token_ttl_abs_minutes` were removed in 2.17.0, ADR-030: `approval_modes` is `.strip()`, so a
config that still has them loads and they drop). `sql_dialect`
is a closed enum (`postgresql`, `mysql`, `none`): an unknown dialect would have the REVIEW
sweep read SQL with the wrong comment syntax.

The vectors this closes: audit off, skew set to infinity, `protected_branches: []`,
`trust_allowed_for: *`.

### #2 — A phase bypass is a per-call decision, never a pre-authorised tool

Anything that removes the V phase or plan tracking must reach the developer through the
OS dialog on the call that does it. REVIEW cannot be removed at all (ADR-011). `trust_allowed_for` is ignored
on those paths. Recording a bypass in the audit log is not a substitute: the developer
learns only afterwards, and only if they think to look.

### #3 — A tier that skips phases needs evidence, not a declaration

`trivial` and `small` skip V and the plan-tracking check of `rsct_phase_code_start` by design (never
REVIEW, ADR-011; and a small task still writes `plan_<slug>.md`, ADR-054). Because `spec_tier` is
declared by the caller at `rsct_phase_code_start` (the only gate that still reads it —
`rsct_phase_test_start` rejects it as a removed option), that declaration is refused unless
an `rsct_classify_task` verdict is on record for the project.

---

## Durable architectural decisions (ADRs)

### ADR-001 — Source code carries no comments (2026-09-12)
**Status**: active
**Tags**: style, documentation
**Context**: A comment sits beside code and is not checked against it, so it drifts and
becomes a confident false statement — the same failure class the framework exists to
prevent in an agent. Measured on 2026-09-12: `mcp-server/src` held 5,291 comment lines
against 18,802 code lines (22%) across 92 files.
**Alternatives considered**: Detecting comments that disagree with the code. Rejected —
issue #33 measured that approach at 163 findings and **zero** true positives over four
real commits, because it needs diff context that `-U0` does not produce and a heuristic
for "disagrees".
**Decision**: No comment is written into source. Decisions, ADRs, anti-decisions and
conventions live in their own files. Files are cleaned as they are touched, in the REVIEW
phase, and a comment carrying a measured fact migrates here rather than being deleted.
**Consequences**: Detection becomes a lexical sweep instead of a heuristic — any comment
in a touched file is a finding, with no false positives. The cost is that this file must
be kept honest; an entry that stops being true is worse here than in a comment, because
this file is where people will look.

### ADR-002 — Tier `trivial`/`small` bypasses ceremony; `standard`/`complex` does not (ref: CAP-28, PH-1, DX-4)
**Status**: active for V and plan tracking; the REVIEW part is superseded by ADR-011 (2.11.0), and the free-commit-lane part by ADR-023 (#80, 2.13.4)
**Tags**: gates, tiers
**Context**: The canonical RSCT tier table (`rules/B-architect-plan.md`) makes ceremony
proportional to risk.
**Decision**: One shared set, `TIERS_BYPASSING_CEREMONY`, drives the verification gate and
the plan-tracking gate in `phase-code-start.ts`; `TIERS_BYPASSING_REVIEW_GATE` mirrors it
in `phase-test-start.ts`. Standard and complex must run V (or override it) and must have
`plan_<slug>.md` + `progress_<slug>.md` (or override it), each with an audit trail.
**Consequences**: The tier is the single lever that controls three gates, which is why
premise #3 requires evidence for it.

### ADR-003 — The plan-tracking gate keys on the PLAN slug, never the phase slug (ref: PH-1)
**Status**: active
**Tags**: gates, plan-tracking
**Context**: A multi-phase plan has both `plan_<slug>.md` and per-phase `spec_<slug>.md`
files.
**Decision**: `plan_slug` is required for standard/complex and the gate reads it, so a
per-phase `spec_` file can never masquerade as the plan. The only self-attested choices
left are declaring single-phase (omitting `spec_slug`, or setting it equal to `plan_slug`)
and the tier; `plan_` and `progress_` stay mechanically enforced.
**Consequences**: `is_multi_phase` implies `plan_slug` is present, including on the
override path — the invariant telemetry depends on.

### ADR-004 — The REVIEW gate matches `spec_ref` strictly (ref: #40)
**Status**: superseded by ADR-011 (2.11.0) — the test-start review gate, its decision block and its override no longer exist
**Tags**: gates, review
**Context**: A re-planned task produces a new `spec_ref` while an old review block is
still in phase-state.
**Decision**: A review block for a different `spec_ref` neither satisfies nor poisons the
gate, mirroring the V gate's `vMatchesSpec`.
**Consequences**: Additionally, findings still present alongside a `completed_at` mean the
completion did not pass this binary's gate — an older `rsct-mcp` stamped it (the global
binary is a symlink to a worktree, so switching branches swaps it) or the prune failed.
Either way the findings were never answered, so `passed` is suppressed; the suppression
does not return, because the override must stay reachable.

### ADR-005 — `approval_modes` is `.strip()`, not `.strict()` (ref: plan-lifecycle-v2 Fork 3/A)
**Status**: active
**Tags**: config, compatibility
**Context**: `.strict()` rejected the entire config on any unknown key inside
`approval_modes`.
**Alternatives considered**: Keeping `.strict()`. Rejected on two measured harms: a config
written by a newer server and read by an older one nulled out, silently dropping the
developer's custom `protected_branches` and `secrets_extra_patterns` back to defaults; and
it created a hard downgrade cliff.
**Decision**: `.strip()` drops an unknown or misspelled key to its safe default
(fail-closed) while the per-field bounds in premise #1 keep the dangerous-value defense
intact. `.strip()` is at least as strict as `.strict()` in every unknown-key case.
**Consequences**: Downgrading below plan-lifecycle-v2 still requires stripping the new
keys first — an already-shipped `.strict()` server cannot be patched retroactively.

### ADR-006 — `topology` and `audit` stay `.strict()`, `commit_message_max_lines` stays unbounded
**Status**: active
**Tags**: config
**Context**: The `.strip()` decision in ADR-005 is not uniform, and the exceptions are
deliberate.
**Decision**: `topology` keeps `.strict()` because a silently dropped `mode` would turn
contract enforcement off with no signal — rejecting loudly is the better failure.
`audit.enabled` is `z.literal(true).optional()` because `false` is the documented bypass
vector. `protected_branches` is `.min(1)` because an empty array disables protection
wholesale; a project that genuinely wants none should uninstall `.rsct.json`.
`commit_message_max_lines` is deliberately unbounded and type-forgiving
(`.catch(undefined)`): for a cosmetic cap, a JSON typo such as `"20"` instead of `20`
would otherwise disarm the edit guard and drop `secrets_extra_patterns`; the resolver
clamps the range at the point of use.
**Consequences**: `plan_file_retention` is named that way, not `plan_tracking`, because the
latter is the PH-1 code-start gate vocabulary and would collide.

### ADR-007 — `commit_message_max_lines` is top-level, not under `approval_modes` (ref: #20)
**Status**: active
**Tags**: config, compatibility
**Decision**: `approval_modes` only became `.strip()` in 2.2.0, so a key placed inside it
would null the entire config on any downgrade below that version. It stays top-level.

### ADR-008 — `RsctConfig` and the Zod schema are compared by key set at compile time
**Status**: active
**Tags**: config, types
**Context**: The hand-written interface and the schema that validates the file are
maintained separately and joined by an unchecked `as RsctConfig` cast in `readRsctConfig`.
**Decision**: A compile-time key-set comparison, because assignability alone does not
catch the failure: every field is optional, so both directions pass.
**Consequences**: Without it, a key added to only one side fails in the worst direction —
`.strip()` drops it at runtime while the cast tells TypeScript it is there, and the feature
reading it is dead forever.

### ADR-009 — Project-root resolution order, and why `${...}` is rejected (ref: CAP-49, CAP-50)
**Status**: active
**Tags**: project-root, windows, wsl
**Decision**: Precedence is (1) the `project_root` tool argument, (2) the
`--project-root` CLI arg or `RSCT_PROJECT_ROOT` env var, both taken as the root directly,
(3) `CLAUDE_PROJECT_DIR` as the start of an upward walk, (4) `process.cwd()` as the final
fallback.
**Context**: `CLAUDE_PROJECT_DIR` is what lets the server find the project under
WSL-from-Windows, where the MCP server's cwd is `C:\Windows` (Windows rejects a UNC cwd)
so a plain cwd walk could never reach a `//wsl.localhost/...` project.
**Consequences**: A value still carrying an unsubstituted `${...}` placeholder — for
example `args: ["--project-root", "${workspaceFolder}"]` that the launcher never expanded —
is rejected with a one-time stderr warning rather than resolved against the cwd. Silent
resolution produced the `C:\Windows\${workspaceFolder}` false negative in the CAP-49 field
report. Resolution returns a root even when `.rsct.json` is absent, so the tool surface
degrades to `rsct_installed: false` instead of failing.

### ADR-010 — Every gated `_complete` tool belongs in `TRUST_ALLOWED_TOOL_NAMES` (2026-09-12)
**Status**: active; since 2.17.0 (ADR-030) the enum still accepts `rsct_request_commit`, `rsct_request_push`, `rsct_request_merge` and `rsct_plan_authorize`, so a config that lists them still loads, but listing them has no effect: those tools always force the dialog
**Tags**: config, gates, headless
**Context**: `rsct_phase_review_complete` shipped with DX-4 and was never added to the
enum, while `rsct_plan_authorize` was added when it shipped — so the list is maintained and
this was drift, not design. Measured: a config listing the missing name is rejected whole
(`rsct_installed: false`, `bounds_violation`), so a developer on a machine with no dialog,
trying to make the REVIEW phase completable, turns the entire framework off and gets one
stderr line for it.
**Decision**: The enum carries every gated `_complete` tool. Adding a gated tool means
adding it here in the same change.
**Consequences**: The fail-closed posture for genuinely unknown names is unchanged and is
pinned by a test — widening the enum by one known name must not become widening it to
`z.string()`.

### ADR-011 — REVIEW is mandatory, runs after the tests, and is anchored at the commit gate (#62, 2.11.0)
**Status**: active; the free-lane consequence ("the free lane carries only reviewed bytes") is superseded by ADR-023 (#80, 2.13.4)
**Tags**: gates, review, comments
**Context**: REVIEW was opt-in end to end. MEASURED on `ed648d9`: `rsct_request_commit`,
`_push`, `_merge` and `lib/request-gate.ts` never read review state, and a trivial task
never entered the phase machine, so no REVIEW ran unless the agent chose to and ADR-001 was
enforced by nothing. The earlier placement failed in the field: a hygiene ack at the
integration boundary (`pre_merge_ack`) passes without a file being opened, because it can
only check that paths were claimed.
**Alternatives considered**: (1) keep REVIEW between Code and Test — rejected: tests are
written after it, so every commit carrying tests would need a second REVIEW; code review is
normally done on a green suite, tests included. (2) a push/merge backstop over the commit
range — rejected for this release: it blocks the first push of every new branch (the range
base does not exist yet, the reason push already fails open), can never be re-stamped for
code committed on another machine, and adds nothing for commits that already passed the
commit gate. (3) a project-level list of excluded paths for generated code — rejected: an
agent-editable list is a hiding place.
**Decision**: The cycle is R→S→V→C→T→REVIEW. `include_review` and `override_review_skip`
are removed (and `spec_tier` / `dev_approval` from `rsct_phase_test_start`, which no
longer gates anything); old callers get `review_option_removed`. `rsct_phase_review_complete`
sweeps every touched code file for comments, requires a disposition per removed comment,
checks each migration against the lines added to a decisions file, sends unverifiable and
exempt files to a developer-only dialog and stamps a ledger of git blob ids.
`rsct_request_commit` refuses any staged code file that is not in that ledger or still has a
comment, on every authorization path, before any dialog and again right before `git commit`.
**Consequences**:
- The free lane survives, but carries only reviewed bytes. A ledger entry with channel
  `trust` means no dialog was shown anywhere: a clean sweep with nothing removed can be
  trust-approved (ADR-010), so the claim is "the bytes were swept", not "the developer saw
  them".
- Residual, not closed: phase-state and the audit log are writable by a same-user agent.
  Always re-scanning the staged blob makes a forged `clean` entry useless for supported
  languages; a forged `unverified_authorized` entry plus a forged audit line still passes.
  Same Fork 1/A limit as `deriveAuditCeiling`: this raises the cost, there is no privilege
  boundary to close it.
- Residual, not closed: a commit made outside `rsct_request_commit` (a developer-accepted
  permission prompt, or the developer's own terminal) is not checked. The SessionStart
  sanitizer keeps the agent from holding a standing allow for `git commit`.
- A pre-commit hook can change the index after the check. The committed blobs are compared
  after `git commit`: a clean reformat is re-stamped (`review.commit_hook_rewrite`),
  anything else returns `committed_with_drift` and blocks further commits (`review_drift`)
  until those paths are covered again (see the drift rule below).
- Outside a git repository the commit check is skipped (the commit itself needs a
  repository); `rsct_phase_review_complete` rejects with `not_git_repo`.
- A behaviour fix made during the REVIEW changes stamped blobs: the commit gate forces a new
  REVIEW, re-running the tests is instruction.
- The sweep ledger survives `rsct_phase_abandon` and ignores the `spec_ref` carry guard:
  it is bound to bytes, not to a task.
- `review_findings` are pruned only after `completed_at` is stamped — if the stamp fails the
  findings stay, which is the recoverable direction.
- Every REVIEW rejection (findings gate, block actions, sweep) happens before any dialog, so
  a rejected completion never spends an approval; phase/spec checks run first.
- The approval dialog detail is set after the caller's `internal` options, so a test
  injecting `internal` cannot shadow the production text it asserts on.
- `review.evidence_mix` stays its own audit line rather than extending the generic
  `review.complete` event, which four other phases share; per-finding `review.action`
  entries are written only after the gate approves.
- HEAD moving between declaring findings and completing is marked (`head_stale`), never
  rejected: non-code changes, or code an earlier REVIEW stamped, can be committed while a
  review is open.
- The commit gate reads the whole repository index, not the `project_root` subdirectory —
  `git commit` commits the whole index (measured: a subdirectory `project_root` let a staged
  comment outside it through). Submodule gitlinks carry no content. A symlink entry (mode
  120000) is skipped only when its blob reads like a link target — on Windows with
  `core.symlinks=false` such an entry is a real file, measured committable with a comment
  before this rule. The same rule runs on the committed paths: without it a symlink the
  commit carries was scanned as code and became `review_drift` that no REVIEW could ever
  clear, because the REVIEW skips symlinks and never stamps one (measured by the test). A staged deletion of a file whose HEAD version has comments needs a
  deletion stamp from a REVIEW, and its HEAD version is scanned without the working-tree
  filter attribute (an untracked `.gitattributes` line otherwise hid it).
- Working-tree blob ids come from `git add` into a temporary copy of the index: measured,
  `git hash-object --path` disagrees with the id `git add` stores for a file whose blob
  already holds CRLF under `text=auto`, which made such files uncommittable forever. The
  copy keeps the real index's mtime (`utimesSync`), because git's racy-file protection keys
  on the index's own mtime: a copy stamped "now" makes a stale stat entry look trustworthy.
  MEASURED 2026-09-17, 20 runs each, bare `cp` + `git add -f` into the copy: the stale blob
  id came back 3/20 on Git Bash (NTFS) with a fresh mtime and 0/20 with `cp -p`; 0/20 both
  ways on WSL (ext4). Through `readWorkingBlobIds` itself the fresh mtime did not reproduce
  it (0/20 on Windows), so this line is insurance against a mechanism that exists, not a
  repaired failure — do not remove it because a test still passes without it.
  The temp-index git runs with
  `core.hooksPath` pointed at an empty directory, `core.splitIndex=false`,
  `core.safecrlf=false` and `core.fsmonitor=false` — measured: the repository's
  `post-index-change` hook fired, `sharedindex.*` files accumulated, and one unaddable file
  (safecrlf, skip-worktree) failed the whole REVIEW. A path `git add` still refuses is
  named in the rejection; anything else falls back to `hash-object --path`.
- Drift is settled against git, never against the working tree: a `review_drift` path is
  covered when the ledger holds its HEAD blob or when HEAD no longer has the path (measured:
  deleting the file in the working tree alone used to clear it). The commit that carries the
  reviewed fix for a drifted path is allowed through and clears the drift; a hook rewrite of
  a file the commit already checked is re-stamped and named in the hints, while a file a hook
  ADDS behind the review stays drift. The post-commit re-stamp never prunes ledger entries,
  and the plan-token re-arm re-reads phase-state before writing
  (measured: writing from the pre-commit snapshot erased a recorded drift).
- The unverified-files dialog appears only after the approval itself validated, names at most
  40 files and always points at the written report (measured: a PowerShell dialog carrying
  ~400 paths fails with `ENAMETOOLONG` and the REVIEW cannot be completed at all). The
  approval dialog lists allowlisted comments added or changed.

### ADR-012 — Comment engines per language (#62, 2.11.0)
**Status**: active
**Tags**: review, comments, packaging, cross-os
**Context**: A text search corrupts source (`'https://x//y'`, a `//` inside a template
literal or a regex). Engines were measured against independent reference lexers on real
code, Windows, 0 extra / 0 missed: TS/JS 5,730 comments (TypeScript scanner, 284 files),
Python 40,769 (`tokenize`, 400), PHP 4,480 (`token_get_all`, 400), Java 2,464 (javac
scanner, 400), CSS 1,162 (css-tree, 232). Dropping one comment per file was reported as a
miss in every language, so the zeros are not a comparator that never ran.
**Decision**:
- tree-sitter 0.25 (`web-tree-sitter` 0.25.10) with the official grammar packages
  (javascript 0.25.0, typescript/tsx 0.23.2, java 0.23.5, python 0.25.0, php 0.24.2,
  css 0.25.0), vendored in `mcp-server/grammars/` and pinned by a sha256 manifest test —
  not installed from npm, because those packages run a native `node-gyp-build` install
  script. `tree-sitter-wasms` is not used (different licence, 0.20-era grammars).
- parse5 7 for HTML; inline `<script>`/`<style>` text goes through the JS/CSS grammars;
  PHP inline HTML goes through parse5; `<?xml … ?>` and CDATA are not comments.
- A dialect-parameterised SQL lexer written here (see AD-005), dialect declared in
  `.rsct.json` `sql_dialect` and never inferred. A dollar-quoted body is lexed as SQL when
  the statement declares `LANGUAGE sql` or `plpgsql` (a quoted `LANGUAGE 'plpgsql'` counts,
  and string literals are blanked before that match so a default value cannot spoof it); a
  body under another declared language that contains `--`, `/*`, `#` or `//` is a
  `parse_error`, because those are comments in PL/Python and PL/Perl; a dollar string with
  no `LANGUAGE` clause is a literal and is left alone.
- Any tree-sitter parse error, a NUL byte, a UTF-16 BOM or invalid UTF-8 → `unverified`:
  a UTF-16 file read as UTF-8 parses with errors and zero comments in every grammar, which
  would otherwise read as clean. Measured cost: TS 9/284 and 2/196 files, CSS 16/232,
  Python/PHP/Java 0. Comments stayed correct in every error file measured (423/423 TS, 5/5
  CSS, 18 synthetic probes) — the rule is a safety margin, paid for with a dialog.
- Engines load lazily; the runtime WASM is read and checked with `WebAssembly.validate`
  first. MEASURED: a missing or corrupt runtime through the default loader aborts the whole
  MCP process uncatchably. Emscripten output goes to stderr (stdout is the MCP stream).
- Unknown extensions go to the developer; `not_code` is a closed list. MEASURED: Node
  executes `require('./payload.txt')` as JavaScript.
- The allowlist is full-body patterns, never prefixes: `// @ts-expect-error <paragraph>`
  would otherwise carry any prose, and a body that reads as prose (four ordinary words in a
  row) is never allowlisted, whatever its shape. A body over 1000 characters is not matched
  at all — measured, the earlier Python `type:` pattern backtracked exponentially (2.2 s at
  150 characters, doubling per union member) and the sweep runs synchronously inside the MCP
  server. Licence headers are kept as a whole group (block or consecutive line comments, at
  most 30 lines, containing a licence marker), because per-line filtering deleted real Apache,
  MIT and SPDX headers. Python docstrings and JS/PHP bare string statements are runtime
  values (`__doc__`, directives), not comments, and are not swept — a residual.
- Git reads run from the repository top level and cover the whole repository: the diffs
  carry no pathspec at all, and the reads that do take paths (the temporary index) pass
  `--literal-pathspecs`.
  MEASURED: `git ls-files -s -- 'app/[id]/page.tsx'` returns three entries (glob);
  `git rev-parse :0:<path>` returns one. With `project_root` below the top level,
  `hash-object --path` resolves the file relative to cwd and `ls-files -s` returns empty
  with rc 0. Working-tree ids come from a temporary index (see ADR-011) rather than
  `hash-object --path`, which disagrees with `git add` on a CRLF blob under `text=auto`.
  A path with a `filter` attribute is `unverified` (LFS pointers, clean filters), except when
  scanning a HEAD blob for a deletion.
**Consequences**: About 5.5 MB of WASM ships in the package. The standalone-dist test runs
the packaged `dist/index.js` beside `grammars/` and sweeps one file per engine, which is what
makes CI exercise Linux and macOS.

### ADR-013 — The scripts setup installs are recognised by exact bytes, not by path (2.11.1)
**Status**: active
**Tags**: review, commit-gate, setup
**Context**: Field test of 2.11.0, two projects: the setup commit was refused. The two
`.rsct/scripts/*.js` copies are bundles with comments (bundled libraries, bundler module
markers, the line-2 version stamp), and the commit gate asks a REVIEW for every staged code
file. They cannot be gitignored: the shared `.claude/settings.json` hooks call them.
**Decision**: a staged or touched `.rsct/scripts/<name>.js` (name in `ENFORCEMENT_SCRIPTS`,
relative to the project root) skips the REVIEW sweep and the staged check, and enters the
checked list, only when its bytes, with CRLF pairs turned into LF and nothing else changed,
equal `#!/usr/bin/env node\n// rsct-mcp v=<this server's version> — installed by
/rsct-setup\n<shipped body>\n`, the shipped body read once per process from the server's own
`dist/scripts/`. A git filter attribute, another version, another path, one changed byte,
or an unresolvable shipped directory keep today's path (REVIEW, exempt_files dialog).
MEASURED in V: comparing line 2 by pattern and splitting on `\n` let code hide after the
stamp — Node ends a `//` comment at U+2028 and at a lone CR, and both payloads executed.
Exact byte equality closes that class.
**Rejected**: exempting the path (any code placed there would skip the gate); shipping
comment-free bundles (a REVIEW would still be required on every setup); gitignoring the
scripts (teammates' hooks break).
**Consequences**: the post-commit check needs no change — the file is in `checked`, so an
unchanged blob passes it. A pre-commit hook that rewrites the script becomes drift, as for any
other file. Deleting the scripts (uninstall) still follows the deletion rule.

### ADR-015 — One glob semantics: a leading `**/` spans whole segments (#76, 2.11.2)
**Status**: active
**Tags**: globs, v-phase, edit-scope, contracts
**Context**: `globToRegex` compiled a leading `**` to `.*` and then swallowed the following `/`,
so `**/build/**` became `^.*build/.*$`. MEASURED as the walk calls it (`dir + "/probe"`):
`webbuild`, `packages/app-build`, `redist`, `test-coverage` and `my_node_modules` were all
excluded from the V walk. Five call sites share the matcher: the walk's language and exclude
globs (`reverse-dep-walk.ts:201,222,225,226`), the edit-scope guard (`edit-guard.ts:66`),
`check-edit-scope.ts:142` and the contract surface (`contracts.ts:124`).
**Decision**: one semantics for all of them — a `**/` at the start of a segment is zero or more
WHOLE segments (`(?:[^/]*/)*`); a trailing `**` (and a trailing `**/`) is everything below; a `**`
glued inside a name keeps today's `.*`, because narrowing that would lose a DECLARED contract
block (`openapi/**.yaml` vs `openapi/v2/b.yaml`). Compiled regexes are memoised per glob.
**Direction of each gate**: walk — sees more, the V answer is more complete; edit-scope — matches
fewer paths, so it refuses more; contract surface — blocks exactly what the surface declares.
The developer weighed the contract case three times and chose to remove the excess: `api/`,
`src/api/` and `any/dir/api/` still block under `**/api/**`; `webapi/` and `openapi/billing.yaml`,
which no declaration asked for, no longer do. A block the declaration never asked for is noise,
and noise is what makes a gate get ignored. The four places that teach the rule were corrected
with it (template `_help`, `docs/multi-repo.md`, `prompts/01-setup.md` Q&A, `mcp-server/README.md`),
and the template already promised these semantics.
**Line terminators, decided in REVIEW**: `[^/]` matches `\n`, so narrowing `**/` changed what a
path containing a line terminator matches — and the direction FLIPS by consumer: for the edit-scope
guard (match = allow) a wider match is weaker, for the walk exclusions and the contract surface
(match = skip / block) a narrower match is weaker. One regex cannot be strict for both, so the
regex keeps `[^/]` — consistent with `*` and `?` — and the two allow-side consumers
(`lib/edit-guard.ts`, `tools/check-edit-scope.ts`) refuse a path carrying `\n`, `\r`, U+2028 or
U+2029 outright. Both ends fail closed.
**Consequences**: the V walk scans directories it used to skip (MEASURED: no change on this repo —
`node_modules`, `dist` and `.git` are still excluded, `files_scanned` unchanged). A project whose
scope glob relied on the wide match now sees `out_of_scope` — the stricter direction.

### ADR-016 — The walk resolves NodeNext specifiers, case-exactly, as a last resort (#77, 2.11.2)
**Status**: active — the `.mjs`/`.cjs` gap named in the Decision was closed in 2.12.0 (#101 Part A, which added `.mts`/`.cts` and the mapping); candidates outside the project root are ADR-020; a case difference on the main resolution path is counted and hinted on every system since 2.27.0 (ADR-049)
**Tags**: v-phase, blast-radius, cross-os
**Context**: under `"module": "NodeNext"` TypeScript source imports `'./x.js'` for a file stored as
`x.ts`. The walk probed `target + ext` only, so the specifier resolved to nothing. MEASURED on this
repository (seed `src/lib/phase-scope.ts`, depth 2): 216 files scanned, **611 unresolved
specifiers, 0 importers** — the blast radius was empty for the framework's own code, and for any
NodeNext project. #54 stage 1 shipped the honest hint for exactly this, and
`reverse-dep-walk.test.ts` pinned the gap as "REPORTED, not fixed"; that decision is superseded
here, and the test now pins a specifier that truly resolves to nothing.
**Decision**: after today's probes fail, map the specifier extension to its source extensions
(`.js` → `.ts`, `.tsx`) and accept a candidate only when `readdirSync` of its directory holds that
exact basename, memoised per walk. The case check is not optional: `existsSync('widget.ts')` is
true for `Widget.ts` on Windows and macOS, so without it one project would get two different import
graphs on two operating systems — the invariant this module's own header states. `.mjs`/`.cjs` are
NOT mapped: `.mts`/`.cts` are not in `DEFAULT_LANG_GLOBS`, so the walk would list importers for a
seed it also calls uncoverable. That gap is its own issue.
**Consequences**: MEASURED after, same repo and seed: **81 importers, 1 unresolved**, 166 ms.
`unresolved_js_specifiers` keeps counting what still fails and the hint keeps firing on a partial
under-report, so the honest-coverage rule of #54 stands. The case check walks EVERY segment from the
project root, not just the basename: REVIEW measured that `readdirSync` of a wrongly-cased directory
succeeds on NTFS, so an import of `'./Sub/widget.js'` resolved on Windows (importer counted, no
hint) and failed on a case-sensitive filesystem (importer missing, hint fired) — the same divergence
this ADR forbids, one level up.

### ADR-017 — A phase-state writer refuses an unreadable file, and the tier ratchet survives an abandon (#77, 2.11.2)
**Status**: active — the four tools named below as "still unguarded" now refuse a file that is unreadable when the call starts (ADR-019, #101)
**Tags**: phase-state, gates
**Context**: `readPhaseState` reports `{exists:true, state:null, parse_error}` on a corrupt file
(`phase-scope.ts:317-324`), and four writers started from `{}` regardless, replacing whatever the
file held — the review ledger, the drift record, the plan authorization — with their own block.
#53 closed the bootstrap path the same way in 2.8.0, through the `readThenStampBootstrap` wrapper.
**Decision**: `stampContextStale`, `stampClassifyVerdict`, `stampReviewCompleted` and
`stampPlanDisposition` return `reason: 'unreadable_state'` and write nothing; the result carries
the same `error` string shape the existing hints print, so every caller reports it without a new
branch. An ABSENT file is not an unreadable one and is still created. `last_classify` is decided
explicitly, as the issue demands: it is PRESERVED — added to `PHASE_STATE_PRESERVED_ON_ABANDON`,
so abandoning a phase no longer resets `tier_max`, the ratchet `rsct_phase_code_start` reads to
refuse a downgraded tier. That closes the abandon route only; the other ways to reset the verdict
are #89.
**Extended after REVIEW (2026-09-19, dev decisions)**: the guard also covers the sweep-ledger write
in `rsct_phase_review_complete` — insurance, not a hole that was measured open: a reviewer reported
that write as overwriting the corrupt file, and re-measuring the TOOL (corrupt state, valid
approval, guard present and then removed) returned `no_active_phase` both times with the file
byte-identical, because the phase precheck rejects first. The claim held only for raw
`writePhaseState`, which reads nothing by design; the guard stays for the race where the file is
corrupted mid-call. Also `startPhaseGeneric`, which covers the five
`rsct_phase_*_start` tools that route through it, and `rsct_phase_verification_start`, which has
its own plumbing and was measured still replacing the file. An ABSENT, empty or whitespace-only
file is not corruption — `writePhaseState` writes with `writeFileSync`, so an interrupted write
leaves exactly an empty file and blocking on it would strand the project; a UTF-8 BOM is stripped
before parsing, and an array at the top level is corruption, not state. `rsct_classify_task` reports a refusal instead of answering as if it had
stamped, and its audit line carries `recorded`. Reason the starts had to follow: with the stamps
refusing, `last_classify` was never written, and `rsct_phase_code_start` reads a missing record as
"no ratchet", so the tier gate silently turned OFF — a fix that made a gate more permissive, which
this repo does not accept. Still unguarded, and named rather than implied: `rsct_plan_authorize`,
`rsct_plan_revoke`, `rsct_request_commit`'s bookkeeping writes and `rsct_phase_abandon`.
**Not covered by a test, recorded rather than claimed**: the two "could not be written" hints inside
`phase-review-complete.ts` fire only if the state becomes unwritable BETWEEN the phase precheck and
the stamp; a held lock or a corrupt file is caught earlier and reports through a different message,
which is the one the new test pins. `stampContextStale` has no production caller
(`grep stampContextStale dist/index.js` → 0) — its guard is insurance for the next caller.
**Consequences**: a project with a corrupt `phase-state.json` stops recording these stamps until
the file is repaired or deleted, and says so — the same posture #53 chose for the bootstrap marker.
The existing abandon test that pinned `last_classify` as cleared was updated with the developer's
OK; its nine other keys are still asserted, and the allowlist test beside it is untouched.

### ADR-014 — A leftover task name stops the start and asks the developer (2.11.1)
**Status**: active
**Tags**: phases, spec_slug
**Context**: `spec_slug` is carried across phases on purpose (multi-phase plans, ADR-003),
so a `_start` without `spec_slug` inherited whatever name the state held — including a task
finished days earlier. Its `_complete` under the new name then failed `spec_ref_mismatch`.
**Decision**: a `_start` without `spec_slug`, while the state holds a different name and no
phase is active (the stale V label counts as not active), returns `previous_task_pending`,
writes nothing and asks the agent to put the choice to the developer: continue the recorded
task (`spec_slug=<old>`) or start a new one (`spec_slug=<spec_ref>`). Restarting the same
active phase inherits as before. `rsct_phase_verification_start` gained the same optional
`spec_slug`.
**Residual, accepted by the developer**: no OS dialog — the agent could answer on its own.
**Consequences**: every start without `spec_slug`, with no phase active, whose `spec_ref`
differs from the recorded name stops with that question — a multi-phase plan (ADR-003) that starts the phases after
Code under the plan name included, since `_complete` clears `phase`. The hint asks the agent
to keep passing the chosen `spec_slug` on every later start of the task. Known and left as
is: `rsct_phase_code_start` runs its override dialog before this check, as it already did
before `phase_already_active`, so a start that asks shows that dialog again on the retry.

### ADR-018 — Dead code is decided by resolved references in the touched files, and the developer disposes (#62, 2.12.0)
**Status**: active
**Tags**: review, commit-gate, dead-code, cross-os
**Context**: release 2 of #62. The 2026-09-10 decision said validation follows the graph, but the
walk is file-level — `DiscoveredImporter` is `{file, via_paths, depth}` and its regexes capture the
specifier, never the imported names — so a graph verdict cannot settle a symbol question. MEASURED on
this repository: every source file but the entrypoint has importers, so "the graph wins" would have
rejected nothing. A name search was tried and rejected (AD-006).
**Decision**:
- **Scope**: symbols declared in the touched JavaScript/TypeScript files; the rest of the project is
  read as evidence and never edited. A symbol that dies because its last caller was removed in another
  file is caught when that file is touched — the ceiling the comment sweep also has.
- **Predicate**: referenced nowhere, its own file included, the declaration excluded, through resolved
  references — named, aliased, default and namespace imports; named, star and `export * as ns`
  re-exports followed to the end (the walk's depth cap does not apply); local `export { a as b }` and
  `export default a`; a re-export of an imported binding; `import m = require()`. References are
  scope-aware and owned per declarator; values and types are separate namespaces (a type parameter
  hides only types, a parameter only values), a parameter default does not see the body's `var`, and
  a signature's parameters are local to it. A bare use of a binding is told apart from `x.member`.
  Liveness is reachability from a real use, so self and mutual recursion are dead. Types are excluded
  unless asked for.
- **A file that also runs as a plain script** — it checks `typeof module`, `exports` or `define`
  before exporting — is judged like any other module (developer decision 2026-09-23). What it hands
  to `module.exports` or to a `define` factory is a reference, so its public surface stays alive by
  itself; what is left is reported, with a hint saying a page could load the file with a script tag
  and call those names as globals, so the developer can keep them. Leaving every name in such a file
  unknown was tried for a day and REVERTED: MEASURED (Rv4 lens 2), pasting that one guard line into
  any CommonJS file hid every dead symbol in it, which an agent can do at will.
- **Never reported — code that runs at load** (developer decision 2026-09-22): a declaration whose
  initializer runs code when the module loads — a call, `new`, `await`, an assignment, `delete`, a
  decorator, a static block, a call in `extends` — is a root. Its binding may be unused, but removing
  the statement removes the effect. MEASURED: when self-reference stopped counting, `got` went from 0
  to 8 false findings (`const server = app.listen(…, () => server.address())`). The cost is
  detection: an unused `z.object(…)` schema or `new Map()` is not reported.
- **Unknown, never dead** — each reason is a hint naming the files: a file no resolved import reaches
  (an entrypoint); an importer the grammar cannot parse (its imports are read by the walk's regex, so
  the taint stays scoped; `.vue`, `.svelte`, `.astro`, `.html`, `.mdx` importers the same way); a
  target of `import()`, `require()` or a query import (`./w.ts?worker`); files under the static
  prefix of a computed import (`` import(`./locales/${l}`) ``, `import.meta.glob`, `require.context`),
  and EVERY export when an import has no static part at all; a namespace used as a value (passed,
  spread, destructured, read with a computed key); a nested namespace (`ns.inner.x`); an import the
  scan cannot resolve, by the names that import actually uses (a workspace package narrows it to its
  directory — an unused import rescues nothing); a classic script's top-level names (no import,
  export or CommonJS marker at all; `.mjs`/`.cjs`/`.mts`/`.cts` are modules); a target of
  `require('<literal>')` even
  through a parameter named `require` (AMD factories receive it) — but a COMPUTED `require(x)` counts
  only through the real `require`, never through a shadowed one, since otherwise one parameter named
  `require` blankets every export in the project (MEASURED, Rv4 lens 2); a file calling direct `eval`; and
  every verdict when a file cannot be read for a reason other than absence. A private helper used
  only by an unknown symbol is unknown too. A declaration that only a `@jsx` pragma of its own file
  names stays alive (a classic JSX build calls it) but is named in a hint, never silently.
  `const _name: Type = value` — a leading underscore, a declared type and a plain value (a name, a
  member, a literal) — is a compile-time type check, unknown with a hint (developer decision
  2026-09-22; MEASURED: the one "dead" report on `zod` was such a type-test line, `_sameTree`).
- **Resolution** reuses the walk's resolver, never a second one: the file and its extensions before a
  directory index (the TypeScript and Node order — the walk itself now matches, which changes the V
  phase only where both `x.ts` and `x/index.ts` exist), except that `.`, `..` and a trailing `/` mean
  the directory, as in Node; a directory holding a `package.json` also credits its `main`/`module`/
  `source`/`types`/`exports` entries; a `.js` specifier whose `.ts` source sits beside it credits
  both; tsconfig/jsconfig `paths` (most specific pattern), `baseUrl`, relative `extends` and
  `references` (for paths and the JSX settings), read as JSONC. `paths` and `baseUrl` are tried
  BEFORE the Node builtins, as tsc does (MEASURED, Rv3 lens 1: `baseUrl: "src"` plus
  `import 'domain/user'` read as the builtin `domain`, and live code was reported dead); `node:` is
  always external, and so are declared dependencies; a package whose `name` a `package.json` here
  declares is a place in this repository. A specifier is an asset only by a known asset extension
  (`.css`, `.json`, `.png`, …) and only after resolution fails — `./users.service` is code. A
  relative import that matches only when letter case is ignored (`./Utils` for `utils.ts`) resolves
  nowhere, as on Linux, but the names it uses are unknown, on every OS, in exactly the files the
  same resolution names once the case is corrected — one file, or a directory's index or
  `package.json` entry, never everything under a prefix (MEASURED, Rv3 lens 2: `./Utils` beside
  `./utils` made a used `helper` read dead; Rv4 lens 2: a prefix let `import * as z from './'`
  blanket a whole directory). A `/`
  specifier or glob is tried against the importer's package root, then the repository root; a glob
  that matches nothing there has no fixed target. `jsxImportSource` makes every file with JSX an
  importer of `<source>/jsx-runtime` and `/jsx-dev-runtime`.
- **Corpus**: JavaScript/TypeScript plus the importers above (`.md` included: a VitePress or
  Docusaurus page imports components); in `.md`/`.mdx` EVERY import is read from the import/export
  lines and `<script>` blocks alone — fenced code and prose are not code, so neither a fenced
  example nor a sentence reading "callers do import { x } from '…'" reaches the graph (MEASURED,
  Rv4 lens 2: reading the prose let one sentence in any `.md` file blanket a file's exports).
  The shared import reader also matches braces holding a
  comment with a quote in it. Excluded: `node_modules` and `.git`
  anywhere, and `dist/`, `build/`, `coverage/` directly under a package root (the repository root or
  a directory holding `package.json`), so build output never keeps code alive. MEASURED (Rv2 lens 1):
  an unanchored `**/build/**` hid a real `src/commands/build/` and made its uses read dead.
- **Bytes**: the REVIEW reads the files git knows plus the untracked non-ignored ones, as the
  developer sees them: from disk, with the index used only for a file that is not on disk and is
  marked skip-worktree or assume-unchanged (a sparse checkout). Reading every file git calls
  unchanged from the index instead was tried and REVERTED (Rv4 lens 1, MEASURED): `git diff` does
  not compare an `assume-unchanged` path at all, and skips the comparison whenever its stat cache
  matches, so "unchanged" is not "identical" — the REVIEW judged committed bytes while the disk
  held the caller, and reported a live symbol dead. The commit gate reads the INDEX
  (`git ls-files -s` + `git cat-file --batch` in batches bounded by bytes; a blob git cannot hand over
  alone makes every verdict unknown, named; a failing multi-file batch refuses). Line endings are
  normalised at read, so both share parses. A path the pre-read did not cover — a config an
  `extends` names, whatever it is called — is fetched from the index on demand, so the commit gate
  resolves exactly what the REVIEW does (MEASURED, Rv3 lens 3: before that, a `configs/base.json`
  read as absent at the commit gate, the alias stayed unresolved and a dead export passed). MEASURED
  before: reading the disk at commit let an unstaged edit flip the verdict both ways. MEASURED
  (2026-09-22, idle machine, 5,000 files): opening them one by one off the disk took 2.4 s on every
  round, against 1.7 s for the first read through `git cat-file --batch` and 0.3 s for each round
  after — which is why the commit gate, which must read the index anyway, is the cheap one, and why
  replacing the REVIEW's disk reads was tempting. Analysis runs from the repository top level.
- **Size**: a file whose UTF-8 bytes pass 2 MB is not parsed (bytes, not characters: a file of
  accented or CJK text is judged by its real size). Touched, the REVIEW and the commit refuse it, named
  (`dead_code_unreadable` / `dead_code_staged`), until the developer lets it through `exempt_files`
  — refusing rather than skipping keeps a padded file from hiding its dead code; untouched, it is
  read for its imports only, and what it imports is unknown. MEASURED (Rv3 lens 2): one 20 MB
  generated `.ts` made the first REVIEW take 87 s and left the server at 1.5 GB for its lifetime
  (tree-sitter's memory never shrinks).
- **Fails closed**: an exception in the scan rejects the REVIEW (`dead_code_unreadable`) and the commit
  (`dead_code_staged`, every asked path named); after the commit, every hook rewrite becomes drift.
  MEASURED before (Rv2 lens 2): a throw after `git commit` skipped drift, anti-replay and the audit
  line, and an analysis failure re-stamped rewrites as clean — a lock loosened.
- **Disposition**: the developer, per symbol. A keep is bound to the sha256 of the declaration text
  (export keyword included, CRLF normalised) and keyed by path and name. A NEW keep forces the §C
  dialog (`trust_allowed_for` ignored), is written to the REVIEW report the dialog names (the dialog
  itself lists ten) and to the audit log as `review.dead_code_kept`; the commit honours a stored keep
  only when that audit line exists — the bar ADR-011 sets for `unverified_authorized`. Keeps survive
  `rsct_phase_abandon` and are pruned only when their file is gone from the index, HEAD and the
  working tree. A hook that reformats a kept declaration un-keeps it: the commit lands as drift and
  the next REVIEW asks again. A stale keep and an unkept symbol are reported together.
- **Not judged**: files the developer allowed without a mechanical check (`exempt_files`, unscannable
  files, the scripts setup ships) — the dialog says "comment or dead-code check" — and build output.
- **`public_api`** (`.rsct.json`, path globs through `matchesAnyGlob`, relative to the project root or
  the repository root): an exported symbol exposed through a matching file — a barrel included — is
  exempt. The project root is the directory git names (`--show-prefix`), so a root reached through a
  junction or symlink matches too — MEASURED (Rv3 lens 2): a junction made `api` read dead. Every
  exemption is written to the REVIEW report, and the commit gate refuses a staged export the
  exemption covers while the audit log holds no approval for it — the bar a keep already had. Each
  exempted export is put to the developer once
  (developer decision 2026-09-22): the §C dialog is forced while any of them lacks a
  `review.public_api_approved` audit line for that exact declaration sha256 AND that exact
  `public_api` list (sha256 of the sorted globs), and the line is written only after the developer
  answers yes. A new export, a changed declaration or a changed list asks again. Asking on every
  REVIEW instead would leave a library project that has no dialog channel unable to finish one, and
  trains the developer to click yes; the keep rule this mirrors was already decided that way. Setup
  does not ask for `public_api` (developer decision; the uninstall note is on #82).
- **Commit gate**: at both existing sweep points, before authorization and right before `git commit`;
  after the commit, a pre-commit hook's rewrite is re-derived and a dead symbol lands as drift. The
  verdict is reused while the index listing (hashed), the project root and the inputs are unchanged,
  so the two checks of one commit analyse once. A refusal names the code files not staged yet that
  mention a refused name exactly — MEASURED (Rv3 lens 2): committing a library before its consumer
  otherwise loops, since the REVIEW then has nothing left to keep.
- `DEFAULT_LANG_SUFFIXES` is derived from `DEFAULT_LANG_GLOBS`, so the coverage hint cannot drift
  from the scan list (#101 Part A).

**Measured** (2026-09-22, every file a target, idle machine): this repository, 228 files — 0 dead
(`readFullSha`, its one true finding, is deleted in this release); cold 2.0–2.4 s, warm 0.2 s.
`got`, 90 files — 0 dead, 12 unknown; at the previous commit 8 live declarations were reported dead,
`const server = app.listen(…)` among them. `zod`, 549 files — 1 dead, `const _sameTree: T =
userSchema` in a type-test fixture; 397 exports unknown (102 with `public_api` declared, 272 exempted):
three files load a module through a computed path (benchmarks, a tree-shake test), so any export may
be their target, and four files the grammar cannot parse taint what they import. Before this
revision, imports inside MDX code fences, prose reading "import (" and an aliased `.png` blinded it
too. Cold 3.3–3.9 s, warm 0.6 s. A cached parse holds ~21 KB (522 files: 10.8 MB), so the cache
stops at 4000 files (~85 MB). Above that, a check keeps the parses it already holds — an entry an
earlier check put there gives way, one this check has used does not — instead of evicting in a
cycle. MEASURED (2026-09-22, 5,000 generated files, idle machine, through the gate): the first
REVIEW parsed 5,001 files in 4.1 s and every later one 1,001 in 1.1–1.4 s, where before it
re-parsed all 5,000 every time; a commit's second check, with the index unchanged, reuses the
verdict — 0 parses, 0.24 s. The
spec's "scan only the files that can reference the touched symbols" is NOT done: a cheap pre-filter
would read imports from text, and the text reader misses forms the parser sees (template and glob
imports), which would turn into false "dead".
**Stated limit**: the vendored tree-sitter-typescript 0.23.2 cannot parse variance annotations
(`interface X<in T>`, `<out T>`) or `export type * from`; such files are unreadable, taint what they
import, and a touched one is named as not checked. A bundler alias no config declares resolves by
name only. Case-exact resolution (ADR-016) holds on every OS; a case-only match is unknown, never
resolved.
**Not reported, by construction (false negatives, never false "dead")**: a value that only a type
names (`type K = ReturnType<typeof f>`, types being out of scope), only an ambient declaration names
(`declare const k: typeof f`), or only a destructuring initializer names (`const [x] = [f]`) stays
alive; so does anything a JSX pragma names.
**Residuals, not closed**: a forged `phase-state` keep plus a forged audit line passes (as ADR-011);
a commit outside `rsct_request_commit` is not checked (#91); dead code in an untouched file; every
language other than JavaScript/TypeScript is uncovered — and said so in a hint, including when an
export is reported dead in a repository that holds files in other languages.

### ADR-019 — Authorize, revoke, abandon and commit refuse an unreadable phase-state, and no commit is made on one (#101)
**Status**: active. Since 2.17.0 (ADR-030): in named limit (2), "the reserve and refund writes start from the state read before authorization" no longer holds — they read the state again just before writing and write only if the stored token is unchanged (a check before the write, not under the lock), and the re-arm is gone; named limit (4) no longer holds — `rsct_plan_authorize` checks its pre-conditions and an unreadable state before its dialog. Since 2.18.0 (ADR-031), in named limit (1), the refusal text no longer recommends deleting — it says to stop and ask the developer, as `rsct_load_context` and `rsct_status` now do; deleting still drops the drift lock and the tier ratchet.
**Tags**: phase-state, gates, commit-gate
**Context**: ADR-017 named four tools as still unguarded. MEASURED before this change, by driving
the real handlers on a file cut mid-object: only two of the four wrote. `rsct_plan_authorize`
replaced the file with `{ plan_authorization }`; `rsct_request_commit` replaced it with
`{ review_drift }` when a pre-commit hook slipped code into a docs-only commit. `rsct_plan_revoke`
and `rsct_phase_abandon` wrote nothing and answered `no_token` and `no_active_phase` ("the state is
already clean"). And one consequence nobody had listed: `rsct_request_commit` read `review_drift`
from a `null` state, so a docs-only commit with a `dev_approval` LANDED past an armed drift lock
(control, same repository, readable file: rejected, `review_drift`).
**Decision**: each of the four refuses a file that is unreadable when the call starts, leaves it
byte-identical and says so, reusing `refuseUnreadableState`. Authorize refuses through its
`state_write_failed` branch, the approval unconsumed. Revoke and abandon answer
`state_write_failed` — abandon before any dialog — and each writes an audit line, because every
other `state_write_failed` answer does and a refused revoke leaves a token sitting in the file.
The commit gate's sweep check returns `review_unreadable` at both of its check points, so no commit
is made, docs-only included, until the file is repaired or deleted. `review_unreadable` was reused
instead of a new kind: it already means the REVIEW gate could not read what it needs, nothing
branches on it, and the ledger and the drift lock are what the file holds. `rsct_audit` stops
saying "Commits still work" when the fault is `phase_state_corrupt`. An absent, empty or
whitespace-only file stays what ADR-017 says it is: not corruption.
**Consequences**: stricter — a commit that used to land on a corrupt state is refused. Before any
new test existed, a full-suite run with the guards applied gave the same totals as the run without
them (2538 passed, 2 skipped), so no existing test relied on the old answers. The two new audit
lines are written by calls that pass no gate, like the refused starts of ADR-017; they give the
audit-history signal of #80 nothing those did not already give it.
**Left as they are, named rather than implied**: (1) DELETING the file still drops the drift lock
and the tier ratchet, and the refusal text itself recommends deleting — that is #89; this change
closes the silent route, not that one. (2) The post-commit writes of `rsct_request_commit` are
unguarded. They can only meet an unreadable file that was corrupted after the second check, and
MEASURED with a hook that corrupts it mid-commit the sweep write replaces it with
`{ review_sweep }` (hook that only reformats) or `{ review_drift }` (hook that slips code in): the
drift lock survives, `last_classify`, `context_stale` and every other key are reset, and the
response does not say so. Refusing that write would leave a landed drift unrecorded, so the trade
between the two gates was not made inside a fix. The reserve and refund writes start from the state
read before authorization, so they put a good copy back; the token re-arm re-reads the file
(ADR-011) and falls back to that state only when the re-read gives nothing. (3)
`rsct_phase_abandon`'s own write follows its dialog: a file corrupted while the dialog is open is
replaced by the abandon result. (4) `rsct_plan_authorize` still shows its approval dialog before it
refuses — its pre-conditions run after the gate by design; the approval is not consumed. (5) Tools
that only READ still answer "nothing there" about a file they could not read: `rsct_phase_status`
("present but no active phase field"), the `_complete` tools (`no_active_phase`,
`no_active_verification` — measured, they write nothing), the open-phase block of `rsct_audit`, the
active-phase block of `rsct_load_context` (which prints the parse warning elsewhere), and
`rsct_phase_code_start`, whose gates read the same `null` state and answer
`classify_evidence_absent` or `plan_tracking` without naming the file (measured at all four tiers);
the call each of those answers points to refuses and names it.

### ADR-020 — An import candidate outside the project root is matched on its file name only (#101)
**Status**: active — the open consequence below is counted and hinted on every system since 2.27.0 (ADR-049)
**Tags**: v-phase, blast-radius, cross-os
**Context**: ADR-016 made the NodeNext case check walk every segment from the project root.
`hasExactPath` hands a candidate OUTSIDE the root to `hasExactEntry` instead, and that branch had no
test: a `throw` planted in it fired in none of the walk test files.
**Decision**: the branch stays, and is pinned. The per-segment walk cannot be used outside the
root — it would compare the root's own ancestors with whatever spelling the caller passed for the
root. MEASURED on win32 with the branch deleted: a project root passed in another letter case stops
resolving `'../../outside/x.js'` (0 → 1 unresolved), while the exact-case and the wrong-file-name
cases answer the same with and without it. So three tests pin it, and the one that sees the branch
deleted runs only where a respelled path exists (a case-insensitive disk); it is reported as
skipped elsewhere.
**Consequences**: known and left to #54 — an outside DIRECTORY spelled in the wrong case resolves
on a case-insensitive disk and not on a case-sensitive one (MEASURED for `'../../Outside/x.js'`:
0 unresolved on NTFS, 1 on ext4), the divergence ADR-016 forbids, outside the root. The
different-drive arm (`isAbsolute(rel)`) has no portable fixture and stays uncovered.

### ADR-021 — The companion runs from a copy the installer owns, and the global command is a link to it (#74)
**Status**: active
**Tags**: install, npm, cross-os
**Context**: `scripts/install.sh` ran `npm install -g .` inside the clone's `mcp-server/` and printed
"✓ rsct-mcp installed globally". npm LINKS a folder spec (every version measured from 6.14.18 to
11.1.0 except 9.0.0–9.4.1 — see "Measured facts"), so the global command was the clone: the branch
checked out there was the enforcement binary of every project on the machine,
moving or cleaning the clone broke it everywhere, and nothing on screen said so. With the clone on a
network path (`//wsl.localhost/…`) npm for Windows left a link to `C:\wsl.localhost\…`, which does
not exist, and exited 0.
**Decision**: the installer copies `package.json` plus the entries of its `files` field into
`~/.rsct/mcp-server` and runs `npm install -g . --install-links=false` from that copy. The global
entry stays a link — to a folder the installer owns. The flag is explicit because a user config, or
npm 9.0.0–9.4.1, would copy into npm's tree instead (AD-007).
The copy is replaced by a swap: built in `mcp-server.new`, checked for `dist/index.js`, the live
folder renamed to `mcp-server.old`, the new one renamed in, and the old one renamed back if that
fails. MEASURED on a first prototype that wiped and then copied: a `files` entry that did not exist,
a failing npm, or on Windows a native process sitting in the folder left a companion that had been
working broken.
Nothing is claimed without a check. `mcp_command_is_copy` proves by FILE IDENTITY that the
`rsct-mcp` on PATH is the copy: `[ cmd -ef copy/dist/index.js ]` (POSIX — the command is a symlink
chain ending there) or `[ <dir of cmd>/node_modules/rsct-mcp/dist/index.js -ef … ]` (Windows — the
command is a shim beside npm's `node_modules`). A name that resolves proves nothing: inside WSL it
is the Windows shim, and in the test suite it was the developer's own install. Only a command
proven to be the copy is started, with `</dev/null`; the server exits 0 on EOF and writes nothing
(measured in an empty cwd and HOME). Success prints one of three outcomes: it is the copy and
starts; it is the copy and did not start; the command on PATH could not be confirmed as the copy —
named, never run. The check proves "is the copy" and nothing else: behind a version manager's shim
the command may well be the copy, so the message never says it is not.
Failure prints only what two checks establish: whether the copy is this version (`cmp -s` of the
clone's and the copy's `dist/index.js`) and whether the command on PATH runs from it. It names no
cause it did not observe.
The uninstaller keeps `~/.rsct/mcp-server` while the companion is kept (answer "n", `--skip-mcp`,
npm missing or failing). On removal `npm uninstall -g rsct-mcp` runs FIRST — npm reads `bin` through
the link to remove the command — and `rsct-mcp` is then resolved again: still the copy (another npm
prefix) and the folder stays; otherwise the folder goes, and anything still on PATH is named instead
of "Removed".
**Consequences**: `git pull` no longer changes the running server; running the installer again
does. A contributor who wants the command to follow a working tree links it on purpose and passes
`--skip-mcp` afterwards (`CONTRIBUTING.md`). The package has no `dependencies` and no `prepare` or
install script, so linking it downloads nothing and builds nothing — a test pins both, because the
copy holds neither `node_modules` nor `src/`. `~/.rsct/VERSION-CODE` still records the incoming code
version when the companion step is declined or skipped; the copy then stays at the previous version.
A declined step says the installed server was left as it is; `--skip-mcp` says "framework files
only". Limits, each repaired by running the
installer again: an uninstaller older than this change deletes `~/.rsct` first, which on Windows
leaves the three shims behind and, with the companion kept, a link to a deleted folder; `~/.rsct`
deleted by hand leaves npm's link (Linux, invisible to the uninstaller) or the shims (Windows, named
by it). `files` entries must be plain existing names, because they are copied with `cp -R` — a test
pins it. The scripts are bash, not sh: measured with dash, the previous installer already died at
`${BASH_SOURCE[0]}` and the previous uninstaller did not parse. macOS and a `sudo` prefix were not
measured locally; one test drives a real npm on the CI matrix.

### ADR-022 — The hook programs are launchers, and the edit-scope guard judges resolved paths (#114)
**Status**: active; the dialog-free-lane-suspension consequence is superseded by ADR-023 (#80, 2.13.4), and the named limit "each edit there now writes one `rsct_json.*` audit line" is bounded to about one per hour by ADR-024 (#93, 2.13.5), once `/rsct-setup` has refreshed the guard copy; for the PreToolUse guards, ADR-028 (#91, 2.15.0) replaces the edit guard's fail-open on an internal fault (its behaviour before 2.15.0) and supersedes "any other command carrying the marker is … left alone", and the named limits "a command the developer edited by hand is never rewritten" and "the dialog that mints it does not carry the warning line"
**Tags**: hooks, edit-scope, setup, install-drift, cross-os
**Context**: from 2.2.0 to 2.12.3 the installed `edit-scope-guard.js` never refused an edit. Three
causes, each MEASURED. (1) `src/scripts/edit-scope-guard.ts` imported one helper from
`src/scripts/sanitize-permissions.ts`; tsup (`splitting: false`) inlined that whole module, entry
block included, ahead of the guard's code, and inside the bundle `import.meta.url` is the guard's
own file — so the sanitizer's "am I the entry?" check was true, it ran and called `process.exit`.
(2) The registered command `node ${CLAUDE_PROJECT_DIR}/.rsct/scripts/<name>.js` is split by the
shell when the project path has a space; node exits 1, which the client does not treat as a refusal.
(3) A guard that did run would have been wrong: the matcher strips the project root by string
prefix, so a project typed in another letter case or reached through a link had its own files
refused; `src/../README.md` passed a `src/**` list; every path outside the project was refused,
the client's memory folder included; and `progress_<slug>.md` sat outside the declared list in 316
of 421 recorded code phases.
**Decision**:
- **Launchers.** `src/scripts/*.ts` only read their input, call one function from `src/lib/` and
  `process.exit` with its code. They export nothing and nothing imports them, pinned by
  `tests/unit/script-entries.test.ts` on the source and on the compiled files (one module banner
  each, no `process.argv[1]`, no `export` line). There is no "am I the entry?" check left (AD-008).
- **Quoted command.** Setup writes `node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/<name>.js"` and
  rewrites only the exact unquoted command older setups wrote. Any other command carrying the
  marker is the developer's and is left alone.
- **One judgement, resolved paths.** `judgeEditScope` serves the hook and `rsct_check_edit_scope`.
  Order: stale context → no list → line terminator → network-style path on a different host →
  outside the project → plan-tracking file → the declared globs. Root and file go through `canonicalPath`
  (`..`, links, letter case, a tail that does not exist yet) before any comparison. A relative path
  is taken from the directory the client reports (`payload.cwd`) by the hook and from the project
  root by the tool. The hook judges `file_path` and `notebook_path` when both are present and
  refuses if either is refused.
- **The list is matched against the path below the project root, and nothing else.** MEASURED in
  REVIEW: the shared matcher also tries the absolute path, so with the project under a folder named
  `src` a list of `**/src/**` put every file in scope. An entry written as an absolute path
  therefore never matches (2 of 6,131 recorded entries were written that way).
- **Plan-tracking files** (`plan_*.md`, `progress_*.md`, `spec_*.md` at the project root) are
  `in_scope` while a list is active. Decided by the developer; less strict than the written rule.
- **Outside the project is not governed** (`unknown`, the edit goes through). Decided by the
  developer; less strict than the written rule, equal to what happened in the field. A path is
  INSIDE when it resolves under the project root, or when one of its parent folders is the
  project root under another spelling: a path that reads as outside is walked up folder by
  folder, and a folder with the file identity of the root makes it inside, judged by the list.
  MEASURED in REVIEW inside WSL with the project on the Windows disk: `realpath` leaves
  `/mnt/c/USERS/…` as typed, both spellings report one `dev:ino`, and the first used to pass as
  outside. Whatever is not shown to be inside is outside; a `stat` that fails, or an `ino` of 0,
  is no identity. An identity that collides by accident can only turn an allowed outside path
  into a judged one, never the reverse. On Windows the identity is the file number alone, and
  only between folders on the same drive root: MEASURED, `dev` from a path `stat` is 0 for a
  plain local folder and the volume serial for a junction to that very folder, and every NTFS
  drive root carries the same file number. A network-style path (`\\…`) on a different HOST than
  the project is refused, before the disk is asked about it, and again after resolution for a link
  or a mapped drive that lands on one. A different SHARE of the same host is not refused: MEASURED
  with the built hook, `path.win32.relative('\\host\shareA\p', '\\host\shareB\x')` is a relative
  `..\..\shareB\x`, so it reads as outside and is allowed — see the named limit below. On Windows
  a Git-Bash drive path (`/c/…`) is read as `C:\…`, which is what the client does with it before
  it writes.
- **An inert copy is enforcement not running.** `readScriptEvidence` reports `inert` for a file
  named `edit-scope-guard.js` whose normalised text has a line equal to `if (isCliEntry()) {`,
  checked before the shipped-copy comparison and whatever the registration. `isNotRunning` is true
  for it, so the security tier applies: notice, dialog line, one audit line per commit, push,
  merge or `rsct_load_context` call, dialog-free lane withheld. The commit dialog had never
  carried that line — only push and merge read it, while the rules said the dialog a suspended
  lane falls back to shows the warning; it carries it now.
- **The sanitizer runs at session start only.** It ran on every edit only through the defect.
  Decided by the developer; less strict on two points (a grant, or a machine path, that appears in
  the middle of a session waits for the next session start).
**Rejected**: keeping the entry check and comparing real paths (it can go silent again — AD-008);
`splitting: true` (changes the set of shipped files, which setup copies one by one); refusing
everything outside the project (refuses the client's memory folder and temp files in every phase
that declares a list); using file identity for a network path on another root as well (MEASURED
through `\\localhost\C$`: same `ino`, different `dev`, 400–520 ms per `stat` against 0.2–1 ms
locally — it is refused instead); supporting an absolute list entry by stripping the root from it
(two entries in the field; a second place where a spelling would have to be compared).
**Consequences**: every project installed before this change shows the security notice until
`/rsct-setup` runs again. A teammate on an older `rsct-mcp` who re-runs setup puts the inert copy
back. A hook that was already registered starts refusing the moment setup replaces the file.
Named limits:
- a phase with no `scope_globs` leaves nothing to enforce, and a `_start` replaces the list with
  no dialog; the terminal, PowerShell and MCP writers are not watched (#91);
- a rejected `.rsct.json` makes the project unmanaged, which switches the guard off — and each
  edit there now writes one `rsct_json.*` audit line, since the guard reads the config every time;
- plan-tracking files are read back by gates as evidence and stay agent-writable;
- **the stale flag outlives the server.** The guard is a standalone file and only
  `rsct_load_context` clears `context_stale`: where `rsct-mcp` is not connected, or was removed
  from the machine while the project kept its hooks, every edit is refused. The message tells the
  agent to stop and tell the developer; `docs/troubleshooting.md` has the two ways out;
- a command the developer edited by hand is never rewritten, so an unquoted one in a path with a
  space keeps exiting 1 and still reads as `registered` (the check is a marker substring);
- an entry the matcher cannot express never matches and says so only by refusing: `{a,b}`,
  `[abc]`, a leading `./`, a trailing `/`. None occurs in 6,131 recorded entries;
- an entry is compared, case-sensitively, with the resolved spelling — the on-disk one on Windows
  and macOS, the typed one inside WSL on `/mnt/c` (where `realpath` does not fold case): `src/**`
  never covers a folder stored as `Src`, nor `alias/**` a link named `alias` whose target is
  `real/`. The refusal names the path that was judged;
- the hook judges from the project root the client gives it (`CLAUDE_PROJECT_DIR`, else
  `payload.cwd`) without walking up, so pointed at a SUBFOLDER it governs only that subtree, while
  `rsct_check_edit_scope` walks up to the `.rsct.json` — the two then answer differently. Same as
  HEAD, and in the installed layout the hook is not registered in a subfolder;
- a folder that differs from the project folder only in letter case, in a directory Windows
  treats as case-sensitive, is judged as the project (the stricter way);
- a hard link outside the project to a file inside it is outside; making one needs a shell (#91);
- a batch token keeps authorizing commits while the lane is withheld, and the dialog that mints
  it does not carry the warning line;
- a worktree kept inside the project (`.claude/worktrees/…`) is judged by the main checkout's
  list when the client leaves `CLAUDE_PROJECT_DIR` there — not measured;
- `\\?\C:\…` typed for a file inside the project is refused as network-style; a project opened
  through a share of its own machine is not recognised when the file is typed by drive letter;
- a project opened through a network path, whose server exposes the same tree under a SECOND share
  name, has an in-project file reachable through that second share and judged as outside (allowed).
  The refusal only fires for a different HOST. MEASURED: the "allowed" verdict for a different
  share of the same host (built hook). NOT MEASURED: a server actually aliasing the project under
  two shares — it needs a share created with admin rights, so this stays a reasoned gap, in the
  same class as the hard-link and terminal holes (the guard is a soft ceiling, defeated by Bash —
  #91). Closing it would mean refusing every different-share path, which false-blocks a genuinely
  separate share of the same host; left as a limit rather than that.
macOS, Linux and the IDE extension were not measured with a real client; the compiled programs
run on the CI matrix, and by hand on Windows and in the three WSL combinations.

### ADR-023 — The dialog-free free-commit lane is removed (#80, 2.13.4)
**Status**: active. Supersedes the free-lane consequences of ADR-002 (the lane that
`trivial`/`small` tasks used), ADR-011 (the "free lane carries only reviewed bytes"
consequence) and ADR-022 (the "dialog-free lane withheld" install-drift consequence). Those
ADR bodies are left intact as the historical record; only their free-lane clauses no longer hold.

**Context**: plan-lifecycle-v2 Bloco 1 gave `trivial`/`small` tasks a dialog-free "free commit"
path — budget-capped and audit-anchored. MEASURED over 663 field commits: none used it (see
"Measured facts" below). It carried a whole subsystem — eligibility, a per-plan budget, a lock
latch, a health gate in front of it, and the install-drift suspension — for a privilege nobody took.

**Decision**: remove the lane. `rsct_request_commit` without a `dev_approval` now goes straight
to the batch plan token (`rsct_plan_authorize`); no token means a coherent
`plan_token_invalid` (`absent`) refusal. Removed: `evaluateFreeEligibility`, `reserveFreeBudget`,
`resolveFreeBudgetLimits` and the `free_commit.committed`/`free_commit.locked` ledger; the
`free_commit` channel / `authorized_via` / output field; the `free_commit_budget` phase-state
field; the `free_commit_max`/`_files`/`_lines` config keys.

**Kept**: the batch plan token is untouched (33 of 663 commits used it). `deriveAuditCeiling`
stays, trimmed to the tier ratchet and the review decision sets the ceremony evidence gate and
the REVIEW/dead-code gate read. The install-drift SECURITY NOTICE stays (it rides `hints[]` on
every outcome, advisory-only); only the lane-suspension consequence is gone. `rsct_audit` keeps
the mechanical-layer fault diagnostic under `mechanical_health` (torn phase-state / stale lock /
corrupt config, separated from the benign "no audit history yet"); the #101 "a fault is named a
fault" guarantee is preserved — `lib/health.ts` now backs that report instead of the lane.

**Consequences**: a project that set any `free_commit_max*` key is unaffected — `approval_modes`
is `.strip()` (ADR-005), so the keys drop silently. The test suite drops by exactly the removed
lane tests; no shared guarantee was lost (the no-dialog-on-review-refusal assertion moved to the
plan-token test).

### ADR-024 — A rejected `.rsct.json` is recorded once per hour, not once per call (#93, 2.13.5)
**Status**: active. Bounds the ADR-022 named limit "each edit there now writes one `rsct_json.*`
audit line", for guard copies that carry this change; the other half of that limit — a rejected
config switches the guard off — stands. Its decision "do not build a retention policy" is
superseded by ADR-025 (#93, 2.14.0): of its last named limit, the missing retention is closed
there and the whole-file scans remain; "lines the flood already wrote stay where they are" holds
only until the first cut, which keeps the newest of them; and "roughly for how long" now holds for
the last ten days only.
**Tags**: audit-log, config, growth

**Context**: `.rsct/audit.log` is kept out of git (`/rsct-setup` writes the ignore block) — there
is no git history to fall back on — and gates re-derive state from it. MEASURED on `main` after
#80, what reads the log by event name:
`classify.verdict` (as presence and as a MAX — the evidence gate and the tier ratchet);
`review.unverified_decision` / `review.dead_code_kept` / `review.public_api_approved` (the REVIEW
and commit gates); `settings.baseline` (newest only; a report, not a gate); `tutor.step` (a count,
for the step number); and `approval.consumed`, in one pass with two results, both after the skew
check — whether THIS approval was already consumed (one of two witnesses, store ∪ log, and it can
only matter while the approval's own timestamp is inside the skew tolerance, 60–600 s either
side), and whether ANY approval was ever consumed (no time limit; it tells a deleted store from a
fresh project). `lib/health.ts` reads only whether the file is non-empty. One writer fired on
nearly every tool call and on every edit, whatever the call did: `emitConfigViolation` appended an
`rsct_json.malformed` / `rsct_json.bounds_violation` line each time `resolveProjectRoot` met a
rejected `.rsct.json` — in the server, and in the edit-scope guard, which is a fresh process per
edit. Nothing reads that class by name.

**Decision**: bound that writer, do not build a retention policy. The same violation is written
to the log once per hour instead of once per call. Before appending, `emitConfigViolation` reads
the last 64 KB of the log it is about to write to; if any line there is the same entry (everything
but `ts`) with a stamp between one hour ago and now, it appends nothing. Nothing else changes: the
entry carries every failure in full, as before, and the stderr warning still prints on every
rejected load. The check lives in `emitConfigViolation`, not in `appendAuditEntry`, so no other
writer is gated.

**Direction**: for the audit trail this is more permissive than before, in two ways, and was
decided by the maintainer (bound the noise; the hourly window over the last-line check). There are
fewer lines; and the write, unconditional before, now depends on what the log already holds — a
file a same-user process can write (see the planted-line limit below). Firm premise #1 still
holds in this form: after every rejected load the log holds this exact entry with a stamp from the
last hour — appended now, or already there — unless the append itself failed, as before. For every
gate the change is neutral, since none reads the class. The stderr warning is unchanged.

**Alternatives considered**:
- A memo in process memory — rejected: the edit-scope guard is a new process per edit.
- Comparing against the last line only — built first, rejected in REVIEW. MEASURED by simulation,
  1080 calls over 3 hours: 1 line for one violation, but 1080 lines — no bound at all — when two
  violations alternate. That happens with two rejected configs in one repository (the log is one
  per repository) or with a server and a hook on different Node versions (the `malformed` entry
  embeds the engine's parse message). It also kept only the time of the FIRST rejection, and a
  config repaired and then broken the same way left no trace. The hourly window gives 3 and 6
  lines for the same two runs.
- Deduplicating the stderr warning along with the line — built second, rejected in REVIEW: it made
  a warning that nothing could suppress depend on a file a same-user process can write.
- Bounding the entry (the first 10 failures, messages cut at 600 characters) so that it always
  fits in the tail — built third, rejected in REVIEW: zod reports failures in schema order
  (MEASURED, zod 3.25.76), and `approval_modes` and `audit` sit after twelve other keys, so ten
  harmless failures placed first would have pushed the dangerous ones out of the record. The price
  of not bounding it is the oversized-entry limit below.
- Reading the whole log to find the entry — rejected: it would run on nearly every tool call and
  every edit while the config is rejected, on exactly the logs the flood had bloated (see "Measured
  facts": a full scan costs 87.5 ms at 50k lines).
- Compaction or rotation carrying derived state forward — not attempted: an entry carries a
  free-form `event` name and nothing that declares whether a reader depends on it.
- A sidecar marker file — rejected: a second managed file to ignore, migrate and clean up.

**Consequences**: while something keeps calling the loader, a config that stays rejected leaves
about one line per hour instead of one per call. The log still shows that the config was rejected
and roughly for how long — to the hour, not to the call: the last line can precede the last
rejected load by up to an hour, a first line is missing when an identical one was written in the
hour before, and the number of calls or edits made in that state is no longer in the log. Nor do
two lines an hour apart prove the config stayed rejected in between: a repair and an identical
break inside the hour leave the same two lines. The resolution is stated because that state
switches the edit-scope guard off (ADR-022).

A log that cannot be read — absent, or unreadable — falls back to the append, so a read error
never suppresses the record; lines that are not entries, or carry no usable stamp, are skipped. A
directory sitting where the log should be does not throw, by two routes (MEASURED, Node 22, NTFS
and ext4): Windows opens it and reports size 0, so nothing is read; Linux reports 4096 and the
read throws `EISDIR`, which is caught. When the append itself fails — a directory there, a
read-only tree — nothing is recorded, exactly as before this change.

Projects already set up get the guard half only when `/rsct-setup` runs again: the guard is a
copy inside each project (ADR-013, ADR-022), and a copy installed before this release keeps
writing one line per edit. The server half applies as soon as `rsct-mcp` is updated. The notice
that names a stale copy (`install_drift`) is computed only while the config is valid; while it is
rejected, `rsct_status` and `rsct_load_context` suggest `/rsct-setup` as they do for an unmanaged
project, and no tool names the stale guard. A `/rsct-setup` run from an older `rsct-mcp` puts the
old copy back (`docs/troubleshooting.md`).

Named limits:
- within the hour a repeat adds no line: a config repaired and broken again the same way, or a
  new session on a still-rejected config;
- each DISTINCT violation gets its own line, so a config rewritten to fail differently on every
  load still writes on every load. This bounds an accident, not a process that keeps changing the
  file — which could write the log directly anyway (ADR-011);
- a `.rsct.json` that cannot be read at all returns before this writer: no warning and no line,
  before this change or after it;
- an entry must fit whole in the 64 KB tail to be found. One that is larger — MEASURED (zod
  3.25.76) at 100 KB for a single 100,000-character value, because the message repeats it — is
  appended on every call, as before; and more than 64 KB written by other events inside the hour
  lets one more line through;
- an identical line planted in the log with a stamp from the last hour suppresses the real one
  until that hour passes, and one planted with a future stamp does the same once the clock reaches
  it, so a row of them can cover the hours ahead. A same-user process could already rewrite the
  file (ADR-011), and the stderr warning does not depend on the log;
- the hour runs from the stored stamp to the reader's clock: a clock set back makes a recent line
  look future, and one more line goes through;
- the entry carries no root and the log is one per repository, so the same violation in two
  packages, or two linked worktrees, of one repository is recorded once per hour, not once each;
- two values that fail the same key with the same message serialize alike and count as one
  violation (`validation_errors` carries path, code and message, not the value), and so do two
  malformed files that draw the same parse message;
- the entry always goes to the default `.rsct/audit.log`, never to a configured `audit.path`: a
  rejected config is not trusted for where to write, before this change or after it;
- two processes that read before either writes both append (no lock); bounded by the burst;
- lines the flood already wrote stay where they are;
- entries written by real work still accumulate with no retention, and every commit still scans
  the whole file. That is growth proportional to use, left as it was — #93 stays open for it.

### ADR-025 — The audit log keeps ten days of routine history; what gates read and bypass records stay (#93, 2.14.0)
**Status**: active. Supersedes ADR-024's decision "do not build a retention policy". Closes #93. Since 2.17.0 (ADR-030) `plan_authorize.authorized` and `plan_revoke.revoked` are pinned too: the commit gate reads them to decide whether a batch token counts. Since 2.18.0 (ADR-031) an `audit.path` that names a stream is ignored when the path is decided, so the named limit "Only retention refuses such a path; the log is still written there" no longer holds: the log is written to the default path, and retention still cuts nothing while the config names a stream. Since 2.19.0 (ADR-032) a Claude Code inside WSL can be installed with `--wsl`, so the named limit "That combination has no supported install today (#110)" no longer holds: a project on `/mnt/c` is reachable from such an install, and its log is still never cut there.
**Tags**: audit-log, retention, growth, cross-os

**Context**: `.rsct/audit.log` is the only copy of what it holds and had no bound. MEASURED on 19
real logs from one machine (2026-10-10; that machine still ran 2.12.3, so the per-edit
`settings.baseline` fixed in 2.13.0 was still being written): 9.38 MB and 33,072 lines in all;
`settings.baseline` about a third of the lines; the `rsct_json.*` class ADR-024 bounded, 3 lines;
the largest log 3.4 MB and 12k lines, 46.5 ms for one whole read and parse (real entries are
several times longer than the synthetic ones timed under "Measured facts") — and an approved commit
reads the whole file several times (`tools/request-commit.ts`: the baseline, the ceiling at each
sweep and dead-code check, and `consumedInAudit`). Growth on an updated install was not measured.
Six readers consulted the log before this change, and nothing else in `src` compared an `event`
(the cut itself now reads two: its own `audit.pruned` marker and `settings.baseline`):
`deriveAuditCeiling` (`classify.verdict` as presence, and the three `review.*` decision sets),
`readBaselineFromLog` (the LAST `settings.baseline` in file order with a non-empty
`hash`), `countPriorSteps` (`tutor.step` per `spec_ref`), `consumedInAudit` (`approval.consumed`:
this approval, reachable only inside the 60–600 s skew, and "any ever"), `evaluateMcpHealth`
(size), and the hourly check of ADR-024 (last 64 KB). ADR-024's Context calls the MAX over
`classify.verdict` a tier ratchet; MEASURED, no gate reads it — it reaches one output field, and
the downgrade guard reads phase-state. One human reader is documented: `docs/troubleshooting.md`
sends the developer to a `review.commit_drift` entry before deleting a corrupt phase-state. The
maintainer decided the direction: delete what is older than ten days, from the top of the file
down, keeping fixed the entries the gates read and the records of an overridden rule.

**Decision**: a commit that LANDED cuts the log (`lib/audit-retention.ts`, called from
`rsct_request_commit` after the commit, on either authorization path, when the project is
managed). A refused, declined or unapproved call removes nothing. The hints of the call report
every cut, and an `audit.pruned` entry records it.

The approval dialog — the channel an agent cannot summarise away (the #25 precedent) — carries a
forecast, "N lines older than 10 days are due for removal with this commit", only when the cut
reaches an entry more than twenty days old: the first cut after an upgrade, or after weeks without
a commit, not the daily one. With two logs, only one that goes back that far is counted. It is a
forecast: counted before the approval is validated and the commit is made, while the cut reads
the log again. Nobody sees it on a commit under a plan token, or on an approval trusted
with no dialog channel (`trust_allowed_for`) — no dialog is shown there, and the hint and the entry
are all there is. Before it forecasts, once per server process and log, the call tries the hard
link the cut needs — it takes the lock, links, unlinks and releases — so the dialog does not
promise a cut the volume cannot do; an attempt that fails for any other reason forecasts nothing
and is made again on the next such call. That attempt is the only thing retention does to the
project's files on a call that ends up refused, and it leaves none behind; a call rejected at the
validation of its approval has read the log as well.

The scan goes from the top. An entry that cannot be parsed, is not an object, has no string
`event`, or whose `ts` is not a strict `YYYY-MM-DDTHH:MM:SS(.sss)Z` is kept and the scan goes on.
The first entry stamped within the last ten days — or in the future — stops it: that entry and
everything below stay untouched and are not scanned (only the last `audit.pruned` entry is looked
up, for the running total). Above the stop, an entry older than ten days is:
- **kept if it is the last of its kind** above the stop, when its event is a repeating state
  record: `settings.baseline` (only one the reader accepts — that reader uses the last one and
  nothing else), `rsct_json.malformed`, `rsct_json.bounds_violation`, `install.drift_detected`,
  `sanitize.malformed`, `sanitize.migration_skipped`, `settings.drift_detected`, `audit.pruned`.
  This list is consulted first, so `sanitize.migration_skipped` is newest-only although its name
  contains `skip`;
- **kept**, every one, when its event is pinned: `classify.verdict`, `review.unverified_decision`,
  `review.dead_code_kept`, `review.public_api_approved`, `review.commit_drift`,
  `approval.consumed`, `tutor.step`, `free_commit.committed` and `free_commit.locked` (servers up
  to 2.13.3 read them), `sanitize.stripped`, `audit_log.migrated`, and any other event whose name
  contains `override`, `skip`, `degraded` or `bypass`. `approval.consumed` was newest-only in the
  first build — its reader gave the same answers in the equivalence test either way — and was
  pinned in REVIEW: it is an entry a gate reads, and the decision was to keep those;
- **dropped** otherwise — phase starts and completions, findings, commits, pushes, merges,
  plan authorizations, bootstrap warnings, and refusals.

A cut is due only when something droppable is more than eleven days old, so there is about one a
day and a log with nothing old is never written to. Kept entries are never re-serialised: the file
is handled as bytes split at `0x0A`, and order is preserved. Both the configured log and the default
one are cut when they differ, since `rsct_json.*` always goes to the default one. Each cut appends
`audit.pruned` — `dropped`, `kept`, `cutoff`, `source_bytes`, `dropped_total`, `first_cut_at`, `cut`.
There is no config key.

The swap, under `audit-prune.lock` in `<anchor>/.rsct/reports/` — the lock holds the log's path and
a cut id: hard-link the log to `audit-prune-old.log`; read it again and write the survivors to
`audit-prune-new.log` through one descriptor, with the log's mode, never copying bytes past the
last newline; copy what was appended meanwhile (five rounds at most, else give up as busy); append
the `audit.pruned` entry, which carries the cut id and, as `source_bytes`, the offset copied so far;
`fsync`; check that the lock still carries this cut's id — give up as busy if it does not, so a
cut that took long is not swapped under a lock someone else already cleared — and renew its time;
rename the new file over the log; then read the linked old file past that offset and append what
is there to the log, look again after 20 ms, until it stops growing (two looks at least, five at
most, on every platform); unlink. Before the rename a failure removes what this call created — if
the lock still carries its id — and leaves the log untouched. After it, the link and the lock
stay, and a later call, once the lock is a minute old, finishes the job: it rescues from
`source_bytes` only when the newest `audit.pruned` entry carries the lock's cut id, and simply
unlinks when the two names are still one file. If the rescue had completed and only the unlink
failed, the lock goes and the link stays, so the later call unlinks without rescuing twice. A lock
stamped within a minute of the clock, on either side, is a cut in progress. A call that repairs
never cuts.

The hints say so, on every commit where it happens: a cut; an interrupted cut that was finished or
undone; a log over 512 MB; a log path that is not a regular file; an `audit.path` that names one
of the working files or, on Windows, a stream inside a file (nothing is cut then); a session in
which git could not report the repository; a cut that failed, or threw. For a volume without hard
links, and for a 9p share, they say it once per server process and log, which then stops trying. They say nothing when nothing is due, when
another cut holds the lock or took it over, or the log would not settle (busy — a later commit
cuts), and when the project is not managed, a rejected `.rsct.json` included.

**Direction**: neutral for every gate — each event a reader consults is pinned or kept as that
reader needs it. One test compares the ceiling, the baseline, both approval results and the health
verdict before and after a cut that dropped lines, then runs the tutor's own counter; the hourly
check reads the last hour only. A static test fails when `src` compares an `event` to a name the
rule would drop. Firm premise #3 is untouched: `classify.verdict` is pinned.

More permissive for the audit trail, decided by the maintainer: routine history, refusals
included, is gone after ten days, and it was the only copy. Keeping the bypass-shaped names,
`review.commit_drift`, the `free_commit.*` pair and the newest of each state record goes beyond what
was asked, in the stricter direction — and is still less than `main` kept: once ten days have
passed, the log shows THAT a config was rejected, or that enforcement was not running, and when it
last was, not for how long. ADR-024's "roughly for how long" holds for ten days. Firm premise #1
now reads: the newest entry of each `rsct_json.*` event is always in the log, and every one from
the last ten days. A commit from the project whose config is rejected cuts nothing; another
project that shares the repository's log still can. Firm premise #2 is untouched.

**Alternatives considered**:
- Cutting every entry by age — rejected: it drops what the readers above consult.
- Judging each entry wherever it sits — rejected for the top-down form the maintainer described:
  a back-dated entry below a recent one is kept, and nothing below the stop is scanned.
- Cutting at the top of the call, before the gates — built first, rejected in REVIEW: a refused or
  unapproved call deleted history, and the dialog of a call refused early never showed it.
- A forecast line in every approval dialog — built next, narrowed in REVIEW to the cut that reaches
  entries more than twenty days old: a line that shows up on the first commit of every day teaches
  the reader to skip the dialog, and the dialog is the channel the gates depend on. The threshold
  is one constant (`ANNOUNCE_MS`).
- A forecast that only reads the log — built with it; on a volume without hard links it promised
  a cut that never came. The one-off link attempt replaced it.
- Deciding up front, by file identity (same device and inode), that "the log sits on a working
  file" — built in REVIEW and dropped: while a cut runs, the old-file name IS the log, so a second
  process took a cut in progress for a misconfigured path. Adding "and the file has a single name"
  did not save it — the two looks are not one instant — and neither did comparing resolved paths
  with the operating system's resolver (`realpathSync.native`): MEASURED in the stress run on
  NTFS, one to three calls in about 1,400 still reported a misplaced log. The cause was not
  isolated; HYPOTHESIS: Windows names a file by its open handle, so a file opened just before a
  rename answers with the name it was renamed to. What shipped is two plain checks. Up front, the
  spelling: the same path, or the same ignoring case on Windows and macOS. And whenever a working
  file exists, before a cut or a repair goes on: a refusal when that file and a log are one file
  with a single name — looked at before and after the comparison, because the new file does
  become the log at the rename. MEASURED: a version that looked once reported a misplaced log in
  one call of about 1,400, on NTFS and on ext4; the final module, in none of about 8,800 calls
  on NTFS and 7,200 on ext4.
- Read, write a temp, rename — built in a prototype and MEASURED (four writers at about 600
  lines a second each, a rewrite every millisecond, Node 22.14): 5,042 of 10,000 lines lost on
  NTFS, 7,312 lost and 8 torn on ext4.
- The same, copying over what arrived before the rename — MEASURED: 35–45 lines lost per ~500
  rewrites on NTFS, 10–12 per ~340 on ext4. The gap between the last size check and the rename is
  real.
- Keeping a handle on the old file — works on Linux; on Windows `renameSync` over a target any
  process holds open is `EPERM` (MEASURED, Node 22.14, libuv 1.49.2). The hard link gives the old
  file a second name instead, the same code on every platform.
- A lock every writer takes — rejected: installed hook copies of older versions cannot be changed.
- A marker in the tail to limit scans to one a day — replaced: a busy log pushes any marker out of
  a tail, and existing logs would all gain a line. The eleven-day threshold needs no state.
- Cutting in the SessionStart sanitizer, or inside `appendAuditEntry` — rejected: the keep rule
  would live in a per-project copy that goes stale against a newer server's readers, and every
  project would need `/rsct-setup`.
- Truncating by size — rejected: noise would push evidence out; age cannot be flooded.
- Rotating to a second file, or working files beside the log — rejected: a new name under `.rsct/`
  needs an ignore line, a backfill and uninstall handling; `.rsct/reports/` already has the first
  two. Names ending in `.log` and `.lock` are also ones the REVIEW sweep never takes for code.
- A config key — rejected: `audit` is `.strict()`, so every older server would reject the whole
  config, and `.rsct.json` is a file an agent can edit.

**Consequences**: the first commit that lands after an upgrade does the first cut, which can remove
months at once; its hints — and its dialog, in a log that goes back more than twenty days —
`CHANGELOG.md` and `docs/troubleshooting.md` say so. Nothing changes until `rsct-mcp` is updated,
and nothing needs `/rsct-setup` — the cut is server-side and the hook copies are untouched.
Simulated on the 19 logs with the shipped planning function (2026-10-11): 9.38 MB → 2.78 MB,
22,881 of 33,072 lines dropped in 17 logs, two with nothing due; 2,399 pinned lines (661 KB) kept
above the stop — 809 of them `approval.consumed`, 1,112 the `override_invoked` events of commit,
push and merge — and 16 newest-only ones; no entry without a usable stamp, no old entry below a
recent one. `/rsct-uninstall` removes the three working files. `README.md`,
`mcp-server/README.md`, `rules/C-reauthorize.md` and `SECURITY.md` no longer describe the log as
unbounded history.

MEASURED on the shipped module (2026-10-11, Node 22.14; two processes that forecast and then cut,
three writers of pinned lines and one of routine lines at about one line a millisecond each, and a
clock advanced so that every call could cut): NTFS, 884 cuts in three runs, 0 lines lost,
duplicated or torn, 13–18 cuts per run abandoned cleanly on `EPERM`; ext4, everything inside WSL,
245 cuts in five runs, 0 lost — those with one more process reading the whole log in a loop:
254,032 looks, never missing, empty or unreadable; 100 KB lines, 0 lost or torn on both; no
working file left after any run, and none visible to `git status` under the installed ignore
block. The same reader on NTFS — 50,429 looks, same answer — holds the log open and turns most
swaps into `EPERM`: 130 cuts in three runs, 669 abandoned, still 0 lost. In an earlier run of the
same harness one call failed creating the working folder while the other process was removing
it, and said so. Linux Node with the files on `/mnt/c`, before the refusal that now stops it: the
swap is not atomic there — see the named limit — and the shipped module does not cut. Windows
Node with
the files under `//wsl.localhost/`: `linkSync` is `ENOTSUP`, the forecast says nothing, each
process reports the volume once and does not try again, and nothing is cut. Cuts per run vary
with the load on the machine: while one process holds the lock — an `fsync` and a 20 ms look-back
at least — the other is busy. The same harness caught defects that reading had not: a lock
created in the current millisecond read as older than the clock and was torn down by the second
process; and, twice in different builds, a cut in progress was taken for a log placed on a
working file (see the alternatives).

Named limits:
- no cut on a volume without hard links — MEASURED on `//wsl.localhost/` from Windows, the one WSL
  combination the installer reaches — and none for a log that sits on another volume than
  `<anchor>/.rsct/reports/` (`EXDEV`, expected, not measured). FAT and exFAT have no hard links
  either; not measured, and the code the link answers with decides how it is told: one of the
  listed codes, the volume is reported once; any other — libuv's table suggests `EISDIR` on
  Windows — every commit reports a cut that failed and says a later one retries, which it does,
  to fail the same way. None for a log over 512 MB or a path that is not a regular file, a symbolic link
  included, none when git cannot report the repository, and none from a project whose
  `.rsct.json` is rejected. The log keeps growing there;
- a project that never lands a commit through `rsct_request_commit` is never cut;
- no cut on a 9p share — a Windows disk reached from inside WSL (`/mnt/c`) is one — because
  replacing a file is not atomic there. MEASURED with the stress harness before that refusal, in
  six runs: twice a reader found no log (2 of 362 looks, 1 of 406), and in one run 3 of 900 lines
  written by other processes were lost. On Linux the cut asks the volume for its type and stops
  at 9p (`0x01021997`; MEASURED: ext4 answers `0xef53`); the hints say so once per server
  process and log, and the log keeps growing. Other volumes where a rename is not atomic are
  not recognised. That combination has no supported install today (#110);
- the dialog forecast covers only a cut that reaches entries more than twenty days old, and only
  where a dialog is shown: the daily cut, a commit under a plan token and an approval trusted with
  no dialog channel are reported in the hints and the `audit.pruned` entry alone — text the agent
  relays;
- a writer stalled between its open and its write for longer than the look-back, across the swap,
  loses that line — any entry, a pinned one included; for `approval.consumed` the store is the
  other witness;
- recovery is not serialised: two calls repairing at once may append the rescued lines twice. A
  call killed between the rename and the look-back is finished later and may do the same. With an
  unreadable lock, or a newest `audit.pruned` entry from another cut, nothing is rescued — and
  nothing either when the lock names a log the repairing call does not use: in a repository where
  one package moved its log (`audit.path`), a commit from another package undoes that package's
  interrupted cut and drops what had reached the old file after the copy;
- the only proof that a cut died is a lock a minute old, or working files with no lock beside
  them. The lock is renewed once, right before
  the swap, so a cut that takes longer than a minute — hundreds of megabytes on a slow volume — is
  abandoned as busy when another call clears it meanwhile, and the log stays as it was. What
  remains is a window of milliseconds around the rename in which a repair that had already judged
  the lock dead can lose or double the lines that arrived during it, and a volume whose file times
  run a minute off the machine's clock, where a live lock reads as dead (not measured);
- a cut that keeps failing — a log another program holds open on Windows, a full disk during a
  repair — leaves the log uncut and says so in the hints of every commit. A lock file that cannot
  be deleted blocks every cut: each commit reports an interrupted cut and none follows;
- the working files are ignored only where the block lists `.rsct/reports/` (set up or re-set-up
  since 2.11) and the anchor is the project root; in a relocated project (#82) they sit at the
  repository root, where the block and `/rsct-uninstall` do not follow. An interrupted cut leaves
  them there until a commit lands once the lock is a minute old;
- pinned entries are bounded by use, not by construction: `approval.consumed` adds one line per
  approved action for good, and `tutor.step`, `verification.skip` and `classify.verdict` are
  written by calls no dialog gates;
- the cut compares `ts` with the pruner's clock: a clock set forward deletes more — the routine
  history of the last days included — and an idle project cannot be told from a clock that
  jumped; a future-stamped entry at the top blocks every cut, silently, as a planted line could
  (ADR-011);
- the `audit.pruned` entry is a line like any other: a log trimmed by hand cannot be told from a
  cut one, and `dropped_total` is what earlier entries said, not something the cut can check
  (ADR-011);
- the oversized-entry flood of ADR-024 is written only while the config is rejected, when that
  project cuts nothing; a log it pushed past 512 MB is not cut afterwards either;
- every commit still reads the whole — now small — log several times; the forecast adds one read
  to every call that carries an approval and reaches the dialog step, shown or not, and the cut
  one to every commit that lands, two when it cuts;
- the legacy log of a relocated project and `approvals-seen.json` are not cut;
- a kept entry can point at a dropped one — an `approval.consumed` whose
  `request_commit.committed` is gone, an override record whose push is gone;
- an unterminated last line is carried over with a newline added;
- a log with two names (a hard link) is cut once per name the project uses, each as its own file;
- an `audit.path` spelled like a working file — or like one ignoring case, on Windows and macOS —
  is refused up front. Reached another way — through a junction or a symbolic link to the folder,
  tested; an 8.3 short name, or another case on a volume Linux reaches case-blind, not measured —
  it is refused once the file exists, before a cut or a repair touches anything: a working file
  that is a log's only name is never deleted. MEASURED on Windows before that check: the log was
  deleted and the call reported a repair. It protects the project whose config names the file,
  and only where the volume reports a file identity: a commit from a project with another config
  — another package of the repository, or the same project once its `audit.path` is changed back
  — and `/rsct-uninstall` see a leftover and remove it. macOS runs these tests in CI only;
- on Windows an `audit.path` with a colon after the drive names a stream inside a file, and no
  log is cut while it does. MEASURED before that refusal, with `audit.path: .rsct/audit.log:x`:
  cutting the default log replaced the file, the stream that held the configured log went with
  the old one, and the call reported an ordinary cut. Only retention refuses such a path; the
  log is still written there. The resource fork of a file on macOS was not measured;
- a cut replaces the file. Its bytes and, outside Windows, its mode are carried over; anything
  else the old file held — an NTFS stream, extended attributes, permissions set on it by hand —
  is not. So the refusal above lasts only while the config names the stream: entries written to
  `audit.log:x` are gone at the first cut after `audit.path` is changed back, as they would be
  had the file been deleted (ADR-011);
- a default log that `audit.path` reaches through another folder name, or through a symbolic
  link in either direction, is one log, cut under whichever of the two names is the regular
  file, where the volume reports a file identity; elsewhere it counts as two, the second pass
  finds nothing due and the dialog forecast counts its lines twice. Those identities are taken
  to be unique; a volume that does not guarantee it (ReFS, by its documentation — not measured)
  could see a normal cut refused. On a case-sensitive folder of Windows or volume of macOS, a
  path that differs from the default only by case is another file and is taken for the same
  one: only one of the two is cut. A repair looks for the log a lock names by spelling, among both
  names, so a lock written under a third spelling of the same path is undone without a rescue;
- the hints report a cut that completed. One interrupted after the swap — the lines are gone,
  the rescue or the unlink failed — is reported as a cut that did not complete, and the repair
  that follows as an interrupted cut finished: its count is in the `audit.pruned` entry alone;
- the static test matches `event ===` / `!==` against a literal or an upper-case constant, and
  accepts newest-only as known: a reader of another shape, or one that needs every entry of a
  newest-only event, must be added to the rule by hand;
- the stress runs covered NTFS and ext4 on Node 22.14; macOS is covered by the deterministic tests
  in CI only, and the field logs came from a machine that had not been updated.

### ADR-026 — The companion is not published to a package registry (#112, 2.14.0)
**Status**: active. The decision #112 asked for; ADR-021 and AD-007 stand. The line "a Claude Code
that runs inside WSL still has no supported install (#110)" is superseded by ADR-032 (2.19.0).
**Tags**: install, supply-chain, npm

**Context**: a user gets the companion only through `scripts/install.sh`, run from a source tree
(ADR-021); a contributor can also link a working tree (`CONTRIBUTING.md`). #112 asked whether to
publish it. MEASURED 2026-10-10 (npm 11.1.0, registry `https://registry.npmjs.org/`):
`npm view rsct-mcp name version` answers `E404` — the unscoped name is unregistered. A mirror
configured in `npmrc` would answer the same; the error names the default registry. npm's policy,
re-read the same day (<https://docs.npmjs.com/policies/disputes>): "It is against npm's Terms of
Use to publish a package, register a username or an organization name simply for the purposes of
reserving it for future use", and "Package names are considered squatted if the package has no
genuine function". So the name cannot be held with a placeholder; only the real server could be
published.

**Decision**: not published — not under the unscoped name, a scope, or GitHub Packages. The
installer is the only channel for a user. The reasons, each verified in the repository:
- a registry install would deliver the server alone (`files` is `dist`, `grammars`, `README.md`,
  `LICENSE`); the prompts, rules, templates and slash commands come only from the installer. The
  result looks installed and then tells the user to run a `/rsct-setup` that machine does not have;
- a registry install is a copy in npm's tree, replaced by name on `npm update -g` (AD-007), so
  every release would have to be published — and there is no release automation: CI runs on push
  and pull request only, and releases have come several a week;
- it adds a credential to protect and a second trust root: today the only way code reaches a
  machine is a `git pull` plus the installer, and an npm account would be a push channel to every
  registry install at once;
- no request for a registry install is on record (REPORTED: the issue list on the decision date).

**Direction**: neutral for every gate.

**What is given up, by name**:
- the unscoped name stays unregistered. If someone else ever registers it, publishing under this
  name is no longer an option: the fallback is a scope, or renaming a command written in about
  400 lines of about 50 tracked files (lockfile and bundle excluded) and in files projects commit;
- a package of that name on the registry would not be this project's. `SECURITY.md` says so, says
  not to install it, and asks for a private report. A link is not replaced on `npm update -g`
  (MEASURED on npm 10.9.2 and 11.1.0 only); an explicit registry install over the link was not
  measured;
- a Claude Code that runs inside WSL still has no supported install (#110).

**Alternatives considered**:
- Publish on every release — the only option that puts the name in the project's hands. Rejected
  for the reasons above.
- Publish under a scope — the same cost plus a rename, and it does nothing for the unscoped name.
- Publish the real package once, then deprecate it — reservation in purpose, an ageing enforcement
  binary frozen under the project's name, and an account that can publish as the project.
- A placeholder, or a pointer package on the unscoped name — forbidden by the policy quoted.
- A tarball on each GitHub Release, installed by URL — the shape AD-007 measured with a local
  tarball: a real folder in npm's tree, resolved by name. The URL form itself was not measured.
- A `postinstall` that makes the package whole — the package must install and build nothing when
  npm links it (pinned in `tests/bash/script-install.test.ts`), and npm lets a user skip install
  scripts.
- `"private": true` — not a rival: by npm's documentation it stops a publish by the project and
  nothing else. Left out of this change because it alters the package the installer links, and
  that needs the installer's install, update and uninstall proof; its effect was not measured.

**Consequences**: `README.md` says in the install section where the companion comes from.
`SECURITY.md` narrows its immunity sentence to the case that was measured and points here. The
contributor command in `README.md` and `CONTRIBUTING.md` carries `--install-links=false` — without
it a user config, or npm 9.0.0–9.4.1, copies instead of linking (ADR-021). The test #112 cited pins
`npm install -g .` on four pages, not the registry form; `tests/unit/no-registry-install.test.ts`
now fails on a line that installs the name from a registry or runs it through a package runner
(the npm, pnpm, yarn and bun forms) — in the docs, prompts, rules, templates, scripts, workflows,
`CHANGELOG.md` and the server's source — on a `SECURITY.md` that stops saying where the companion
comes from, and on a `publishConfig`, or a publish step in a workflow or a package script. It is
a lint over the project's own pages, not a proof: it reads shell text one line at a time and JSON
server entries one object at a time, and it also fails on a warning that quotes the command.

Reopen this decision when: the name is found registered; a release workflow exists, so publishing
costs one step; someone outside the project asks for a registry install; the package becomes
self-sufficient or the install channel is redesigned (#110); the project opens an npm account for
any other reason; and at 3.0.0 at the latest.

Not measured: the two channels on one machine, a registry install over a link, the effect of
`"private": true`, and anything on macOS, pnpm, yarn or bun.

### ADR-027 — The approval dialog gets its text as data, runs by full path, and has no test override (2.14.1)
**Status**: active. Since 2.17.0 (ADR-030) the named limit "a dialog program that starts and then fails, or is stopped, still counts as no channel, so where the tool is listed in `trust_allowed_for` the call is trusted" no longer holds for commit, push, merge, rebase and `rsct_plan_authorize`, which always force the dialog. Since 2.18.0 (ADR-031) the given-up item "agent text is shown as written, in some dialogs before framework lines" no longer holds: every dialog shows the framework lines first and the agent text last, on one line per value; text that imitates framework lines is still not addressed. Since 2.20.1 (ADR-034) the first limit no longer holds for any tool: a dialog that starts and ends without a Yes or No is refused as `dialog_failed`, and only a missing dialog program, a system with no supported dialog program or a Windows session with no desktop is no channel.
**Tags**: security, dialog, cross-os

**Context**: every approval the framework treats as human goes through `lib/os-dialog.ts`
(INV-2.1). Up to 2.14.0 the dialog's title and text — which carry values the agent writes: a commit
message, a branch name, a spec ref, a reason — were part of the script that showed the dialog on
Windows and macOS. MEASURED 2026-10-16 (Windows 11, Windows PowerShell 5.1): a typographic
apostrophe, as in ordinary prose, stopped the dialog from opening. The module also honoured `RSCT_TEST_DIALOG_RESPONSE`,
which answered every dialog without showing one when set in the server's environment; only the
module's own tests used it. The dialog programs ran by bare name, and a `no-channel` result fell to
`trust_allowed_for` whatever caused it.

**Decision**:
- Windows and macOS run a constant script. The title and text travel in `RSCT_DIALOG_MESSAGE` and
  `RSCT_DIALOG_TITLE`, set for the dialog process only and read as data — `$env:` in PowerShell,
  `NSProcessInfo` in JavaScript for Automation (`osascript -l JavaScript`). The arguments are
  byte-identical for any text. Linux passes the text as zenity's own `--text=` argument (argv, no
  shell) with `--no-markup`.
- The programs run by full path: `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`
  (`C:\Windows` when `SystemRoot` is missing or relative), `/usr/bin/osascript`, `/usr/bin/zenity`.
- Before any platform: U+0000 becomes U+2400, and a title plus text over 32,000 UTF-16 units
  returns `no-channel` with `input_fault`. `gateRequest` refuses it before anything else, forced
  dialog or not, without consulting `trust_allowed_for` (`reject_kind: no_channel`, the reason gives
  the length and says to shorten the text); the REVIEW's unverified-files question treats it as
  undecided.
- `RSCT_TEST_DIALOG_RESPONSE`, the `env` seam of `promptYesNo` and the `env-override` channel are
  removed. Tests inject `promptFn` or `executor`.

**Direction**: stricter. No text an agent writes reaches the dialog program as code; a program of
the same name earlier on `PATH` is not run; an input the dialog cannot show is refused instead of
trusted; nothing answers a dialog without one.

**Alternatives considered**:
- Escape more characters — the text would still be part of the script.
- Base64 inside the script — MEASURED verbatim for 11 of 11 texts on Windows, but the text grows
  (4/3 for ASCII, 4 characters per CJK character, so about 8,000 CJK characters would pass the
  command-line limit) and it does not cover macOS.
- Arguments to `osascript` after the script — a text starting with `-` may be read as an option
  (not measured, no Mac here); the environment makes the question moot.
- Keep the override behind a test flag — whoever can set the variable can set the flag.

**What is given up, by name**:
- whoever controls the server's environment or files (`.mcp.json` `env`, `NODE_OPTIONS`, `PATH`,
  `SystemRoot`, the installed `dist/`) controls the server. Removing the override is defence in
  depth, not a closed path;
- a `zenity` outside `/usr/bin` is not used: no dialog, so the request is refused, or trusted where
  the tool is listed;
- text that imitates framework lines, and bidirectional control characters, are not addressed. Agent
  text is shown as written, in some dialogs before framework lines, and how much of a long text a
  dialog shows depends on the platform;
- a dialog program that starts and then fails, or is stopped, still counts as no channel, so where
  the tool is listed in `trust_allowed_for` the call is trusted. The list is the developer's, and a
  `.rsct.json` that lists every tool is within bounds (`mcp-server/README.md`, "`.rsct.json` bounds
  + tamper defense");
- another program of the same user acting on the dialog is not addressed;
- headless users of the override move to `trust_allowed_for`.

**Consequences**: `tests/unit/os-dialog.test.ts` pins the constant arguments, the text only in the
environment, the full paths, the NUL replacement, the limit and the absence of the override.
`tests/integration/os-dialog-real.test.ts` runs the real `powershell.exe` (Windows) and `osascript`
(macOS) with only the dialog call swapped for an echo that returns what it was given, and requires
every text of a corpus back verbatim. `tests/unit/request-gate.test.ts` pins that an input fault is
refused when the tool is listed and when the dialog is forced.

Not measured: macOS outside the CI macOS cells, `--no-markup` on screen, a NUL on a real
MessageBox, and zenity other than 4.0.1.

### ADR-028 — A terminal guard refuses git's gated verbs from the agent's tools; the PreToolUse guards fail closed (#91, 2.15.0)
**Status**: active. Supersedes, from ADR-022 (#114): "any other command carrying the marker is …
left alone" in `/rsct-setup` for the PreToolUse guards (the sanitizer's 4.V.c still leaves an
edited command alone), and the named limits "a command the developer edited by hand is never
rewritten" and "the dialog that mints it does not carry the warning line". It also replaces the
edit guard's fail-open on an internal fault, its behaviour before 2.15.0. Since 2.17.0 (ADR-030)
the guard also refuses `git commit-tree` and a `git pull` that is not `--ff-only`, which narrows
two named limits below ("git plumbing (`commit-tree` + `update-ref`)" and "`git pull`") and
supersedes the alternative "Refusing `git pull` — breaks a daily command"; it reads brace and glob
patterns like variables and refuses a git or gh subcommand built partly from a variable, which
narrows the named limit "a program or subcommand name assembled from parts of variables" to the
program name. Since 2.22.0 (ADR-036) the guard also reads code piped into a program that runs
it, git written inside another program's argument text and the package scripts a manager runs
(`npm run …` and its siblings); ADR-038 adds the database rules to the same guard. Since 2.23.0
(ADR-041) the settings write guard refuses every agent add, change or removal of an `env` entry,
which replaces the fixed list of env keys described below. Since 2.27.1 (ADR-050) the text `cmd`
runs is also read with cmd's own rules, after the bash reading described below. Since 2.27.1
(ADR-051) it also reads PowerShell assignment prefixes, substitutions at their own command, the
input a command hands to the texts it re-reads, launchers and argument text, alias and
command-table definitions and git aliases in the folder a command reaches; with the database rules
on it refuses a command run from a variable, which narrows the named limit "a command line carried
in a variable through a program the guard does not read". Since ADR-053 (#160) both entries also carry
`"onFailure": "block"`, which the 2.1.173 measured below ignores and which changes what happens on
Windows without Git Bash.
**Tags**: gates, hooks, terminal, cross-os

**Context**: every commit, push, merge and rebase gate lives inside an RSCT tool; the agent's
terminal was watched by nothing but a session-start cleanup of standing permissions. MEASURED
2026-10-17 (Claude Code 2.1.173, Windows, Git Bash hook shell, throwaway projects, `claude -p`):
a `PreToolUse` hook that exits 2 refuses the call under `bypassPermissions` and
`--dangerously-skip-permissions` too, and its stderr reaches the model; three tools run commands —
`Bash`, `PowerShell` and `Monitor` (a hook matched on `Bash` alone missed the other two: the commit
landed, the hook was never called); the hook receives `tool_input.command` exactly as written,
multi-line included; any hook exit other than 2 — a missing or crashing script — lets the call
through, and the documented `onFailure: "block"` changed nothing on that version; a hook entry
written to the settings mid-session runs from the next call on (removing one mid-session does not apply:
ADR-068).

**Decision**:
- A third hook, `terminal-guard.js`, matcher `^(Bash|PowerShell|Monitor)$`. It refuses `git
  commit|push|merge|rebase|cherry-pick|revert|am` and `gh pr merge`, naming the RSCT tool. It judges
  dequoted words, not command positions: any word whose last path segment, lower-cased and without
  `.exe`, `.cmd`, `.bat` or `.com`, is `git` is followed past its options to the verb (and one that is `git-<verb>`, git's own binary for a refused verb, is that verb), so wrappers need no table. It re-reads
  nested code — substitutions, heredocs fed to a shell, the text handed to `sh -c`, `eval`, `env
  -S`, `su -c`, `cmd /c`, `powershell -Command` and `-EncodedCommand`, `Invoke-Expression`, `wsl`,
  distro launchers' `run`, `ssh`, `git submodule foreach`, `git bisect run` — joined as each
  program joins it (re-parsed text for shells; argv kept for `wsl -e` and `bisect run`).
  Runner options are read too: `bash -o pipefail -c`, `script -qc`, `su -lc`, `cmd //c` (Git
  Bash's spelling of `/c`), Windows PowerShell's bare argument (`powershell "…"` is a command;
  `pwsh`'s is a file), and `Start-Process` is rebuilt as the command line it starts — its program
  and argument list in any parameter order, its own parameters dropped. Interpreter code (`node
  -e`, `tsx -e`, `python -c`, `perl -e`, `ruby -e`, `php -r`, `deno eval`, `bun -e`, and a heredoc fed to an
  interpreter that names no script or a stdin name — `-`, `/dev/stdin`, `/dev/fd/0`,
  `/proc/self/fd/0`; flags in clusters such as `perl -lne` or `python3 -Bc`, and code glued to its
  flag as in `python3 -c"…"` or `node --eval=…`; every code flag on the line is read, so a script's
  own `-c`/`-e` argument that calls git is refused, by choice) is searched for a git call or `gh pr
  merge`, as text or as an argument list; `su -c`, `script -c` and `env -S` read the glued form
  too. A shell that names a script file (other than `/dev/stdin`, `/dev/fd/0` or `/proc/self/fd/0`) runs
  that file, so its heredoc is data, and a heredoc inside
  `$(…)` is read as a heredoc (an apostrophe in its body hides nothing after it). Aliases: inline `-c alias.x=` first, else `git config --get alias.x`
  in the call's folder, only for verbs that are not git's own commands, 3 s budget, refused when
  unresolved. `--abort|--quit|--continue|--skip` of merge/rebase/cherry-pick/revert/am pass when
  every word after the verb is one of them (`git merge -m --abort x` merges, MEASURED on git 2.45.1):
  the operation was approved, and `rsct_request_rebase`'s conflict path tells the agent to run them.
  A word that is a whole variable or substitution, quoted or not, followed — past git's own global
  options only, so `find "$D" -name commit` and PowerShell's `$s -match 'rebase'` pass — by a
  refused verb that is not a recovery form, or by `pr merge`; in bash, an unquoted whole variable
  or substitution run as the command or right after `sudo`, `doas`, `env`, `command`, `exec`,
  `nohup`, `time`, `nice`, `xargs` or `builtin` (the shell splits it into a whole command line:
  `C="git commit"; $C`); a git or gh subcommand that is itself a variable, a substitution or a
  PowerShell splat, also once an alias is expanded or a Start-Process argument string is split into words;
  `Invoke-Expression` (at a command position in PowerShell, also after `&` or `.`) or `-Command` of a
  variable; interpreter code that is a whole variable, separate or glued, in a code flag before the
  script (`python3 -c "$CODE"`, while `node server.js -p "$PORT"` is the script's own option),
  `node --eval="$CODE"`, `deno eval "$CODE"`); a program from a variable whose verb is an inline
  `-c alias.x=…` that runs a refused verb; a `gh alias set` whose
  definition runs `pr merge` or a refused git verb; and any
  text that mentions `disableAllHooks`, are refused. The command position skips assignments and
  shell keywords (`do $C`, `then eval …`), and a wrapper may carry options written as one word starting with `-` (`sudo -E $C`), except
  `command -v`/`-V`, which only looks the name up;
  a wrapper name used as an argument (`docker exec $CID`) is not a wrapper. `$@`, `$1` and the other
  special parameters are variables, `"$@"` and `"${a[@]}"` split like unquoted words, array
  assignments (`files=($(…))`) and arithmetic (`(( $n > 0 ))`) are not commands, a substitution
  inside `${…}` or `$((…))` is judged, and in PowerShell a parenthesised argument (`git ('push')`)
  is a substitution. A
  subcommand passed with its arguments in one string (`Start-Process git -ArgumentList 'commit -m
  x'`, the same for `gh`) is split and judged, and a variable program or argument-list item after
  `Start-Process` is read against the command line Start-Process joins (MEASURED: `Start-Process git -ArgumentList
  " -C .", $v` commits, Windows PowerShell 5.1); a redirect target is not
  read as an argument (`git >out commit` commits, MEASURED in Git Bash); ANSI-C quoting is decoded (`\xHH`, octal,
  `\u`). Interpreter code is matched in its text form and its argument-list forms (`'git', ['push']`,
  `['git', 'push']`, `'git', { args: ['push'] }`), past `-C`/`-c` and their values. Comments, quotes
  left open and PowerShell's backtick are read, not refused.
  It enforces whenever its hook runs; it imports Node built-ins only.
- Both PreToolUse guards are registered as `NODE_OPTIONS= node "${CLAUDE_PROJECT_DIR}/.rsct/
  scripts/<name>.js" || exit 2`, and both exit 2 on an internal fault. `version-drift` counts a guard
  entry only in that exact form with its matcher (`altered` otherwise, enforcement not running);
  `/rsct-setup` replaces any other entry carrying the marker and leaves other hooks alone.
- The edit guard refuses, before any scope check and in any project, an Edit/Write/MultiEdit of a
  `settings.json` / `settings.local.json` in a folder named `.claude` whose
  resulting text sets `disableAllHooks: true`, changes or drops an RSCT hook entry, or sets or
  changes an env key that changes how a hook shell or node starts (`NODE_OPTIONS`, `PATH`, `BASH_ENV`,
  `ENV`, `SHELLOPTS`, `BASHOPTS`, `CLAUDE_PROJECT_DIR`, every `LD_*` and `DYLD_*` loader key,
  `BASH_FUNC_*`; the keys past the first two are a
  defensive list from the shell and loader documentation, not measured). When the file parses, each RSCT entry — event,
  matcher and the whole hook object, key order ignored — must survive unchanged, so narrowing the
  matcher, wrapping the command or adding a `timeout` is refused while the marker text stays; a
  write that leaves such a file unparseable is refused; an unparseable file falls back to the
  marker text. Line endings are compared as LF (the editor matches LF text against a CRLF file),
  a `::$DATA` suffix names the same file on Windows, an empty matcher equals a missing one, and
  any of those env keys added to a file that does not parse is refused.
- `disableAllHooks: true` — first boolean in `.claude/settings.local.json`, `.claude/settings.json`,
  then `~/.claude/settings.json` — is enforcement not running, with its own sentence and a
  `hooks_disabled` field; the dialog line reaches the rebase and batch-authorization dialogs as
  well. The server names no host-config variable (the #73 boundary, pinned by
  `tests/bash/script-install.test.ts`), so a user folder moved with `CLAUDE_CONFIG_DIR` is not read.

**Direction**: stricter. Today's prompt blocks all pass the guard (pinned); recovery commands and
quoted text a program only prints or searches (`echo "git push"`, `grep "git commit"`) pass; the
same words unquoted (`echo git push`) are refused.

**Alternatives considered**:
- Settings `permissions.deny` rules — they see chains and leading assignments but not `sh -c`, a
  path, `git -C` or `git -c` (REPORTED from the docs), and the agent can edit them.
- A table of wrapper programs for finding git — misses every wrapper not in it; the word scan
  needs none. (The unquoted-variable rule does use a short list: there is no git word to find.)
- Refusing every verb that is not git's own command instead of resolving aliases — breaks `git lfs`.
- Refusing `git pull` — breaks a daily command; named below.
- Refusing every agent edit of the settings files — breaks permission edits the developer asks for.

**What is given up, by name**: a script file the agent writes or downloads and runs; other
interpreters' files; a command line carried in a variable through a program the guard does not
read or past a wrapper's option value; a program or subcommand name assembled from parts of
variables; git plumbing (`commit-tree` + `update-ref`); `git pull`; external `git-<name>`
commands such as `git flow`; `gh api`; aliases through `GIT_CONFIG_*`; gh aliases, apart
from a `gh alias set` in the command itself; other MCP servers' tools;
command text assembled at run time from data the guard reads as text; a
settings change made other than through the editor tools is not refused (a terminal command that
mentions `disableAllHooks` is), and `rsct_status`
reports the cases it can detect; Windows without Git Bash, where hooks run in PowerShell — Windows
PowerShell 5.1 cannot parse the command, so the guards would not run, and PowerShell 7 runs it as
an unknown command, so every call would be blocked (from the docs; not measured); a machine
where `node` is not on the PATH Claude Code gives its hooks — a teammate with Claude Code and no
Node, or Claude Code inside WSL without Node — where both guards refuse every call, since the
repository's settings file carries them to every session; subagent tool calls and the developer's
own `!` commands were not measured.

**Consequences**: `tests/unit/terminal-guard.test.ts` (both dialects, every runner, aliases,
recovery flags, false-positive cases), `tests/unit/terminal-guard-prompts.test.ts` (every bash
block of `prompts/` judged allow), `tests/unit/terminal-guard-hook.test.ts`,
`tests/integration/compiled-hooks.test.ts` (the installed program), `tests/bash/
hook-registration.test.ts` (4.V.d, 4.V.e, the fail-closed command, the uninstall scrub),
`tests/unit/settings-write-guard.test.ts`, `tests/unit/hooks-off-detection.test.ts`,
`tests/unit/version-drift.test.ts` (`altered`). A project set up with 2.13.0–2.14.1 shows the
security notice until `/rsct-setup` runs again (an older one shows its inert or not-installed
sentence first). `/rsct-uninstall` removes both guard entries whenever it removes the
enforcement state, from `settings.json` and `settings.local.json`, before
`.rsct/scripts/`: a guard entry whose script is gone refuses every call it matches.

### ADR-029 — Run alone: code and tests close with no dialog when the developer chose it, and are approved before any commit (#128, 2.16.0)
**Status**: active. Since 2.18.0 (ADR-031) the unreadable-state message no longer calls deleting the file a safe recovery; it says to ask the developer and names what deleting drops, the run_alone record included. Since 2.20.1 (ADR-034) `run_alone.declined` is also written for a dialog that ended without a Yes or No (`dialog_failed`), and the given-up item that on macOS a non-zero `osascript` exit reads as No and ends the mode no longer holds: such a failure keeps the pending phases.
**Tags**: gates, phases, dialog

**Context**: every phase completion opens an OS dialog and the tool call waits for the answer
(`gatePhaseComplete`, `lib/phase-machine.ts`; no timeout in the server), so the agent stops at
`rsct_phase_code_complete` while the developer is away. Starts open no dialog; a start is refused
only while another phase is active, never because the previous one was not approved. The only
approval bound to the work itself is the REVIEW's: it stamps each file's exact blob and
`rsct_request_commit` refuses a staged blob no stamp covers (`review_missing`).

**Decision**:
- `rsct_phase_code_start` takes `run_alone`, only at the root of the repository or worktree
  (`git rev-parse --show-toplevel`; elsewhere `run_alone_not_at_root`), so the record lives where
  every commit and REVIEW of that tree reads it. With `dev_approval`, it opens a forced OS dialog
  (`trust_allowed_for` ignored; no channel = refused) after every gate that has no dialog, and only
  when the state file parses and the start's own refusals (another phase active, another task
  recorded) do not apply. Framework text comes first; the spec comes last, on one line (every line
  break, U+000B, U+000C and U+0085 included, becomes a space), capped at 200 characters; the
  enforcement warning line appears when the guards are not running. On Yes, the same state write
  that sets `phase='code'` stores `run_alone = { spec_slug, approved_at, active: true, pending: [] }`;
  a start refused after the dialog leaves nothing. Refused while a record exists. The developer's
  choice is the OS dialog: a confirmation word typed in the chat was rejected, because the agent
  relays what is typed and already knows the word.
- While the record is active and names the state's `spec_slug`, `rsct_phase_code_complete` and
  `rsct_phase_test_complete` run their precheck and `dev_approval` validation but show no dialog:
  the phase closes as before, `{ phase, completed_at }` joins `pending` (`status: "deferred"`,
  audit `<phase>.complete.deferred`), and the approval is recorded as used once that write lands.
  The fabrication signals that would force a dialog are recorded, not acted on: the deferred phase
  is approved later in a forced dialog anyway. The deferral lives in those two tools only.
- `rsct_phase_review_complete`, whenever `pending` is non-empty — whatever spec the REVIEW runs
  under — shows one forced dialog per entry, in order, right after its precheck and before any
  sweep or file change. A Yes removes the entry its dialog named (by phase and time, so a second
  session cannot make one Yes approve another phase) and is written at once; a No drops that entry
  and every later one, sets `active: false`, clears `phase`, `scope_globs` and `started_at`, and
  refuses (`run_alone_rejected`); a write that fails changes nothing; no channel leaves the rest
  pending. A No to the REVIEW's own dialog, once nothing is pending, keeps the mode on: what is
  redone closes again with no dialog and is asked again before any commit. Named from a folder
  below the root while the root holds a record, it refuses (`run_alone_pending`).
- `rsct_request_commit` refuses (`run_alone_pending`) before any dialog and before a batch token
  is read while a record exists at the named folder or at its repository or worktree root, also
  after a No; an unparseable state file falls to the existing `review_unreadable`.
- The record ends when a REVIEW is approved with nothing pending, or with `rsct_phase_abandon`
  while a phase is active: abandon drops it and, while entries are pending, forces its dialog and
  names them first, then the repository line, with the spec and the reason last, one line each.
  `rsct_phase_status` reports the record of the folder it names, only when there is one. The audit
  line `run_alone.declined` means the dialog did not approve it (a No, or no dialog channel); a
  refusal before the dialog — a malformed, reused or stale `dev_approval` — is
  `code.start.rejected`. The unreadable-state message, which calls deleting the file a
  safe recovery, also says that this drops the record.

**Direction**: stricter for commits (a new refusal that holds until the REVIEW is approved) and for
abandon while phases are pending. More permissive in timing — code and tests close without the
developer watching — by the developer's choice, per task, in a forced OS dialog (decided with the
maintainer, #128).

**Alternatives considered**:
- Leaving the dialogs open while the developer is away (non-blocking dialogs, or the last one
  waiting) — the dialog call blocks every RSCT tool (`execFileSync`), and the approvals can wait
  for the developer to be present instead; no dialog opens during the run.
- One summary dialog for code, tests and review at the end — rejected by the maintainer: one
  dialog per phase.
- A No sending everything back to the code phase — rejected: the work goes back to the rejected
  phase.
- A typed confirmation word in the dialog — the agent cannot reach the OS dialog, so Yes already
  proves a human answered.

**What is given up, by name**: `run_alone.pending` lives in `.rsct/phase-state.json`, like every
other gate record, and an agent that writes that file directly can erase it — the commit dialog
stays the guarantee, and under a batch token (`rsct_plan_authorize`) there is no commit dialog;
a second worktree the agent creates has its own state, with no record — its commits still need
their own dialog (a batch token is per worktree), and its merge back needs the merge dialog; the
commit's batch-token writes reuse the state read before the dialog, so a record another session
writes during that dialog can be lost (this predates run alone); the test completion carries no
proof that tests ran; after a No, phase order is not enforced (a start checks
only that no phase is active); on macOS any non-zero, non-negative `osascript` exit reads as No, so
a dialog failure there ends the mode and the work is redone with dialogs; a server older than
2.16.0 — a Claude Code session opened before the upgrade — ignores the record and does not refuse
the commit, until it restarts.

**Consequences**: `tests/unit/run-alone.test.ts` (the choice, the deferral, the approvals in
order, a No, no channel, the spec-slug switch, a second session, a failed write, a subfolder, the
commit refusal, abandon, status, and the unchanged flow without a record). A project that never
chooses it sees no change apart from the longer unreadable-state message: every new behaviour is
keyed on the record, and the existing tests of every touched tool pass unedited. Run alone is not
available in a monorepo package or a nested project whose root is below the repository root.

### ADR-030 — Commits go through the developer's dialog; the only exception is a batch token for a multi-phase plan, 8 hours at most (2.17.0)
**Status**: active.
**Tags**: gates, commit, plan-token, dialog, terminal

**Context**: the maintainer's rule (2026-10-18): every commit is locked by the framework and needs
the developer's OS dialog; the one exception is a batch token the developer approves for a plan
with several phases, valid at most 8 hours from that approval; merge, rebase and push are never
automatic. MEASURED on `main` @ `90f3015` (2.16.0), reading the code: `trust_allowed_for` accepted
`rsct_request_commit`, `rsct_request_push`, `rsct_request_merge` and `rsct_plan_authorize`, so with
no dialog channel — or a dialog that starts and fails (ADR-027) — those calls passed with no human;
none of those gates was forced; the token re-armed on every commit (8 h slide by default, up to
24 h, under an absolute cap of 24 h by default and 7 days by config), so it outlived its approval;
`plan_token_ttl_minutes` had no effect; the mint dialog said "this plan" without naming it, and the
plan was the newest `plan_`/`spec_` file by mtime (#86); rule §B said not to offer a token for a
single-phase plan, and nothing enforced it; the token was plain JSON in `.rsct/phase-state.json`.

**Decision**:
- `rsct_request_commit` with a `dev_approval`, `rsct_request_push`, `rsct_request_merge`,
  `rsct_request_rebase` and `rsct_plan_authorize` force the dialog: `trust_allowed_for` is ignored
  and no channel is a refusal (`force_dialog_no_channel`). The four listable names stay in the enum,
  so a config that lists them still loads (removing them would reject the config and switch the
  guards off — ADR-010, ADR-022); they have no effect.
- The token lives `ttl_minutes` (or `plan_token_ttl_minutes`, else 480) from the approval, 5–480,
  and nothing extends it. `tokenExpiryMs` is the one expiry everything reads (validation, the
  commit output, `rsct_phase_status`): min(`expires_at`, `absolute_expires_at`, `authorized_at` +
  480 min); a missing or unreadable `authorized_at`, or one more than 5 minutes ahead of the clock,
  is expired — so a token an older server wrote is held to the same 8 hours.
  `plan_token_ttl_slide_minutes` and `plan_token_ttl_abs_minutes` leave the schema (`.strip()`).
- The token is for a multi-phase plan: a `plan_<slug>.md` — named by `plan_slug`
  (`^[A-Za-z0-9][A-Za-z0-9._-]*$`, no `..`, present in the root's listing) or else the newest
  `plan_*.md`, never a `spec_` file — whose first table after a `## Phases…` heading outside code
  fences, read by its `Phase` and `Goal` columns, has at least two rows with both cells filled
  (`<…>`, `TBD`, `todo`, `n/a`, `—`, `-` are placeholders). The branch, plan and phase checks run
  before the dialog. The dialog, framework lines first, names the number of commits, the expiry,
  the branch, "commit only: merge, rebase and push keep their own dialog", the warning line, the
  repository; then the plan and up to eight phases, one line each, capped.
- The mint writes `plan_authorize.authorized` — plan, branch, `authorized_at`, `expires_at`,
  `max_actions`, the approval's scope and time, the phase count — before the token, and mints
  nothing when that write fails; an unreadable state is refused before the dialog. A token counts
  only while the log holds that line with the plan, branch, `authorized_at`, `expires_at`,
  `max_actions` and the approval's scope and time equal to the token's (so the count and the expiry
  the developer saw cannot be raised in the state file), and no `plan_revoke.revoked` line names it
  (plan, branch, `authorized_at` — the revoke line carries it since 2.17.0), so a revoked token
  written back does not count. The revoke writes its line before it clears the token, so a revoke
  whose state write fails still ends the token, and a revoke the log could not record says that a
  copy written back would count. Both events are pinned by the retention rule (ADR-025). At commit
  the token's plan is looked up as `plan_<slug>.md` only. `rsct_phase_status` says "NOT usable"
  for a token that is expired or unrecorded; a token the commit refuses for another reason (branch,
  plan, count) still reads as active there.
- The commit's reserve and refund read the state again just before they write, and write only if
  the stored token is still the one they read (same plan, branch, `authorized_at`,
  `actions_used`), so a token revoked or re-minted meanwhile is not brought back. The check runs
  before the write, not under the state lock.
- The terminal guard (ADR-028) also refuses `git commit-tree`, `filter-branch`, `fast-import`,
  `quiltimport` and `replay`, and every `git pull` except a closed form: every word after the verb
  written out (no variable, substitution, or brace or glob pattern, whole or inside a word, quoted
  or not), `--ff-only` among them, every option in a short list (`--ff-only`, `-q`/`--quiet`,
  `-v`/`--verbose`, `--prune`/`-p`, `--no-rebase`, `--rebase=false`, `--tags`/`--no-tags`,
  `--stat`/`--no-stat`/`-n` — so `--no-ff`, `-r`, `--reb` and PowerShell's `--%` are refused), no
  `-c pull.*`, `branch.*` or `rebase.*` before the verb (an alias keeps the options written before
  it), and a repository not spelled as a path (`.`, `..`, `./x`, `../x`, `/x`, `C:…`, `file:`).
  Those verbs are also read in code passed to `node -e`, `python -c` and the like, and in `gh alias
  set`: there a `git pull` is refused in any form, since the flags inside code are not read.
- The terminal guard reads a brace pattern (`{a,b}`, `{1..3}`, bash only) and a glob (`*`, `?`,
  `[…]`) like a variable: a word it cannot know before the shell runs. As a git or gh subcommand it
  is refused (`git {commit,} -m x`, `git [c]ommit -m x`); a brace pattern run as the command is
  refused, and a glob run as the command is refused when a refused verb follows (a `case` pattern
  such as `*"$X"*)` is not a command). In bash a `{` or `}` separates commands only as a word of its
  own, so `co{mmit,}` is one word. A git or gh subcommand built partly from a variable (`git co$X`,
  `git "co$X"`) is refused too.
- Dialog texts: `specLabel` also removes zero-width, bidirectional and other invisible format
  characters (U+061C, U+200B–U+200F, U+202A–U+202E, U+2060–U+2064, U+2066–U+2069, U+FEFF); the mint
  dialog's expiry says UTC.

**Direction**: stricter on every path. Given up, by design: a machine with no dialog channel cannot
commit, push, merge, rebase or mint a token through RSCT; a single-phase plan gets no token; a
`git pull` that would merge or rebase is the developer's to run. The default lifetime grows from
the documented 120 minutes to 480, and shrinks from what really ran (24 hours or more).

**Alternatives considered**:
- Removing the four names from the trust enum — rejected: the config would be rejected whole and
  the project would become unmanaged, guards off.
- Requiring a code phase to have started before the token counts — dropped by the maintainer: the
  token counts from its approval.
- Taking "multi-phase" from per-phase `spec_` files, or from `spec_slug` ≠ `plan_slug` — rejected:
  three definitions were in use (template "3+", rule §B "each with its own `spec_`", ADR-003); the
  plan's own table is the one the developer reads, and the dialog lists it.
- Refusing a token commit while a merge is in progress (`MERGE_HEAD`) — not taken: that merge had
  its own dialog, and refusing would break the approved conflict flow.

**What is given up, by name**: the token, the plan file and the audit log are files a same-user
agent can write — a forged token needs a forged audit line too (the bar of ADR-011 and ADR-018);
editing `actions_used` in the state file still resets the count of a genuine token within its
8 hours and its granted `max_actions` per reset (no per-commit record is checked), and a plan file
can claim phases it does not have, which is why the dialog lists them; the terminal guard does
not refuse commands that move refs without creating a commit (`git reset --hard`, `git branch
-f`, `git update-ref`, `git fetch . a:b`, a fast-forward `git pull --ff-only` from a URL or from a
local repository not spelled as a path — `.git`, `~/x`, a bare folder name), `git hash-object -w
-t commit`, hooks the agent writes, a script file the agent runs, or other MCP servers (ADR-028);
a program name built partly from a variable stays given up (ADR-028); on git older than 2.34 a
repository config `pull.rebase=true` can make `git pull --ff-only` rebase (not measured), and so
can `--config-env`, `-c include.path` and `GIT_CONFIG_*`, which the guard does not read (`-c
pull.*`, `branch.*` and `rebase.*` are refused); a server older than 2.17.0 — a session opened
before the upgrade — keeps trust and the sliding window until it restarts; the reserve's check
before the write is not covered by a test (the window between the token check and the reserve has
no seam a test can reach).

**Consequences**: `tests/unit/commit-lock.test.ts` (the phases reader, the mint dialog and its
checks, the forced dialog, the audit line, the token path: unrecorded, `spec_` plans, the 8-hour cap,
the refund, the revoke order), `tests/unit/plan-authorization-lifetime.test.ts` (replaces the
sliding-window tests), forced-dialog cases in the push, merge and rebase tests, and the terminal
guard lists, with the brace, glob and partial-variable cases and the forms that must still pass.
`tests/unit/terminal-guard-prompts.test.ts` caught the first draft refusing the prompts' own `case`
patterns. Edited
tests, each with the guarantee it still holds: the token fixtures gained the audit line an approved
mint writes; the mint fixtures gained a two-phase table; "cuts when the approval was trusted with
no dialog channel" became "refuses … and cuts nothing"; `git pull` moved to the refused list with
`--ff-only` forms allowed; a Start-Process example passes a variable to `fetch` instead of `pull`.

### ADR-031 — Dialogs put the framework first; plan lookups are deterministic; the REVIEW names the process; an audit.path no file can sit at is ignored (2.18.0)
**Status**: active. Since 2.20.1 (ADR-034) the given-up item that on Linux and macOS a dialog program that cannot open still reads as No no longer holds: it is `dialog_failed`, a refusal that is not recorded as the developer's decision. Since 2.22.0 (ADR-036) the push dialog names the commit it sends — the refspec git is called with is built from it — and, for a protected push whose carried files could not be read, says that `files_swept` was not checked. Since 2.23.0 (ADR-040) the commit dialog lists every
exception it approves (protected branch, secret findings, contract surfaces) before the agent's
reasons and the commit message.
**Tags**: dialog, gates, plan, classify, audit-log, cross-os

**Context**: MEASURED 2026-10-21 on `main` @ `bfa4946` (2.17.0), Windows 11 / NTFS, real handlers
bundled with esbuild.
- Dialogs: a commit message of one line, 300 blank lines and one more line made a 307-line
  dialog whose repository line was the last; a `spec_ref` carrying 200 line breaks put a line
  reading `Repository: …` 200 lines above the framework's bypass list; the code-complete dialog
  began with the spec and had no repository line. In the V review: a push branch, the reason of an
  abandon, issue labels, a relocated folder name inside the repository line, and branch names git
  accepts with line separators did the same. In the REVIEW: combining marks stacked on one letter of
  the agent's text drew over the framework lines above it (MEASURED by rendering the commit dialog
  text off-screen with the MessageBox font). Whether a dialog program cuts a long text on screen was
  NOT measured (the developer declined an on-screen test); the order is fixed regardless.
- Plans (#86): two `spec_` files on one branch with equal mtimes — the winner was the
  alphabetically first on NTFS (readdir order; ext4 and APFS order otherwise), so `plan_complete`
  passed or failed by file name alone. `findPlanByBranch` compared the raw string: a merge of
  `refs/heads/x`, `heads/x` or `X` (git resolves loose refs ignoring case on NTFS and APFS), a push
  of `HEAD:main` or `x:main`, and a squash of `x` found no plan and skipped the check.
- Tier (#89): `rsct_phase_code_start` is optional — classify complex, then REVIEW start, REVIEW
  complete and commit landed with three dialogs, none naming V, a plan or the tier. The messages for
  an unreadable `.rsct/phase-state.json` (the refusal, `rsct_load_context`, `rsct_status`) called
  deleting the file a safe recovery or a clean start.
- `audit.path`: `.rsct/audit.log:x` wrote every entry into an NTFS stream while the file a
  developer opens stayed empty; a NUL, a control character, `? * < > | "` or a folder (`.`, `.rsct`)
  made every write fail; a bare reserved name such as `NUL`, `COM` with a superscript digit, or a
  name ending in a dot created a file ordinary tools do not open (names such as `nul.log` open on
  Windows 11 and are reserved on older Windows). The config loaded in every case.

**Decision**:
- `lib/dialog-text.ts`, a module with no imports: `specLabel` (format characters removed, line
  breaks and tabs → one space, control characters removed, a run of more than four combining marks
  cut to four; cut by code point when a limit is given), `dialogList` (one flattened line per item,
  then "… and N more") and `commitMessageView`. Every dialog shows the question, its warnings and the
  repository line first, and what the agent supplied last, one line per value: commit, push, merge,
  rebase, the completion of research, spec, code, test, review and V (these gain the repository
  line), the ceremony bypass, abandon on both paths, the REVIEW's unverified-files question (Yes/No
  meaning right after the question) and issue creation (where gh runs and the label warnings, then
  labels, then title). Values on the question line — branch, ref and remote names, the phase of an
  abandon — and folders in the repository line are flattened and cut past 1,000 characters, so a
  name cannot wrap the framework lines off the dialog; the push dialog names the destination on its
  own line when it differs from the source. Every other agent value is flattened and not cut; the
  cuts that existed before stay (comment excerpts 80, kept-code notes 100, allowlisted comments 120,
  the run-alone spec 200, the plan-authorization labels). The protected-branch notice of the footer
  and the times of pending run-alone phases are flattened too.
- The commit message is shown last, after the repository line, under "Commit message:". CRLF,
  CR, VT, FF, NEL, U+2028 and U+2029 become line breaks; trailing whitespace is dropped; runs of
  blank lines collapse to one and leading or trailing blank lines go; any other control or format
  character, and the part of a mark pile past four, is shown as U+FFFD — it is in the message git
  records, so it is marked, not hidden. No line cap and no width cap.
- One enumerator in `lib/plan.ts` feeds `findActivePlan`, `findPlanByBranch`, `findNewestPlanFile`
  and `listPlans`: newest mtime first, then the NFC file name in code-unit order (never
  `localeCompare`, which depends on the locale). `branchKey` is `stripRefsPrefix` over the trimmed,
  NFC, lower-cased name; `findPlanByBranch` takes a `Branch` row written exactly as the name first,
  then one that matches by key. The integration gate reads `branchPlansHaveOpenItems`: merge — the
  source branch; rebase — the current branch; squash — the current branch and the squashed ref;
  push to a protected branch — the pushed source of the refspec, `HEAD`/`@` meaning the current
  branch, an empty source (a delete) reading none.
- The REVIEW-complete dialog carries a framework line: "Process: classified '<latest>' by
  rsct_classify_task (highest on record '<max>'); V phase for this spec: completed | not run." —
  latest from `last_classify`, highest from `readClassifyEvidence` (state and audit log), V from a
  verification block of this `spec_ref` with a `completed_at`. `UNREADABLE_STATE_ADVICE`, shared by
  the refusal, `rsct_load_context` and `rsct_status`, says to stop and ask the developer and names
  what deleting drops.
- `decideAuditPath` reads the part of the configured path below the base (`path.relative`, after
  the existing outside-the-project check, split on the platform separator) and ignores the value —
  default log, `unusable: { path, reason }` — when it is empty, or on Windows holds `:` (a stream,
  checked first), when it holds a control character, on Windows `< > " | ? *`, a reserved device
  name (CON, PRN, AUX, NUL, COM and LPT with a digit or a superscript digit, CONIN$, CONOUT$, any
  case, any extension) or a segment ending in a dot or a space, or when it names a folder or a path
  through a file (every OS). A stat that throws counts as not a file. `escaped` is unchanged.
  `anchorHints` names the value (`JSON.stringify`, so a NUL shows) and the reason. Retention
  refuses to cut while the configured value names a stream (`stream_path`), keyed on that decision.

**Direction**: stricter on every part. No refusal is removed; the new refusals are the integration
gate finding the plan it used to miss. A dialog hides nothing it showed before except a name on a
framework line past 1,000 characters and a pile of more than four combining marks.

**Alternatives considered**:
- A dialog at `rsct_phase_code_start` for every trivial/small start (the first approved option)
  — dropped after V: the start is optional, so it would cost the honest path a dialog and leave the
  documented and the deliberate path open; the REVIEW line reaches both.
- The downgrade check reading the higher of the state file and the audit log, so that deleting the
  state file no longer drops it — built, and dropped in REVIEW: the audit log is shared by linked
  worktrees and the state file is not, so after one complex verdict anywhere in the repository every
  smaller start in a new worktree would need the override dialog, and the start is optional anyway.
  The REVIEW line shows the highest classification from the log instead.
- Reading every plan of the branch for `plan_complete` — rejected: a multi-phase plan's progress
  tracks later phases as open, so every mid-plan integration would be refused (the
  `lib/pre-merge-ack.ts` note on non-final merges), and the progress files are agent-writable.
- A 40-line cap on the commit message, and an 80-character cut of names — dropped in V and REVIEW:
  they hid text the dialog showed, the destination of a push included.
- Refusing the whole config on an unusable `audit.path` (premise #1's usual answer) — rejected: a
  rejected config makes the project unmanaged, which switches the edit-scope guard off (ADR-022);
  ignoring the value keeps the project managed and the log where the developer looks, as for a
  path outside the project.
- Removing retention's stream refusal once the path falls back — rejected in V: the next cut would
  replace the default log and the stream with it, erasing what the old config wrote there.
- A colon refused outside Windows too — rejected: on Linux and macOS it is part of a file name, the
  check runs on the machine that reads the config, and a POSIX test pins that.
- Resolving the integrated ref to a commit and taking every branch at it — not taken: heavier, and
  branches that share a commit right after branching would bring in unrelated plans.

**What is given up, by name**: text that imitates framework lines, letters that render blank, and a
long line in some dialog programs (ADR-027); the issue body is not shown in the capture dialog; the
progress files and the `Branch` row stay agent-written, a plan saved later still wins a lookup by
key, case folding joins names a case-sensitive file system keeps apart, any revision that is not a
branch name (a sha, a tag, a remote-tracking name, an expression) finds no plan, and there is no
`rsct_plan_start` (#86); `rsct_classify_task` stays ungated, `rsct_phase_code_start` optional, and
deleting the state file still drops the downgrade record (ADR-019) — the REVIEW line makes the
outcome visible, it does not refuse it, and it reads the audit log the config names; a V block from
an older task with the same `spec_ref` still reads as completed; `code_start` still shows its
override dialog before refusals that need none (ADR-014); for `audit.path`, links inside the project
are not resolved (as before), a path longer than the classic Windows limit is kept, and entries an
older guard or sanitizer copy writes keep going to the old path until `/rsct-setup` replaces it; on
Linux and macOS a dialog program that cannot open still reads as No (ADR-027).

**Consequences**: `tests/unit/dialog-text-order.test.ts`, `plan-lookup-spellings.test.ts`,
`tier-record-review-line.test.ts`, `audit-path-unusable.test.ts`. Edited tests, each with the
guarantee it still holds: `version-drift-inert.test.ts` — the warning sits once right after the
question and a healthy guard shows none, now with the message under "Commit message:" last;
`audit-retention.test.ts` — a stream naming a working file cuts nothing and leaves both files as
they were (one outcome now, since the value is no longer a second log), and a NUL path no longer
counts as a second log: the default one is still forecast and cut; `audit-log.test.ts` — a failed
write returns `write_failed` and never throws, now provoked by a file where the default `.rsct`
folder goes (a configured path through a file is ignored, pinned by `audit-path-unusable`);
`run-alone.test.ts` imports `specLabel` from its new module. The edit-scope guard and the sanitizer
bundle `decideAuditPath`, so a project needs `/rsct-setup` for its copies to follow the new rule.

### ADR-032 — `--wsl` installs for a Claude Code inside WSL; the uninstaller reads Claude Code's host config; hook scripts only through a link (#110, #82, 2.19.0)
**Status**: active. Supersedes ADR-026's line "a Claude Code that runs inside WSL still has no
supported install (#110)" and ADR-025's "That combination has no supported install today (#110)";
the rest of both stands.
**Tags**: install, uninstall, wsl, cross-os

**Context**: MEASURED on `main` @ `9d188c1` (2.18.0), Windows 11 with WSL2 (Ubuntu, kernel
`5.15.167.4-microsoft-standard-WSL2`) and Git Bash 5.2.26.
- Both scripts stopped under WSL, so a Claude Code whose CLI runs inside a distro had no install.
  Inside WSL the Windows PATH comes along: `command -v claude`, `npm` and `rsct-mcp` answer the
  Windows programs under `/mnt/c/...` with nothing installed in Linux, and the Windows npm acts on
  the Windows prefix (CLAUDE.md, WSL table, #74).
- `/usr/bin/wslpath -w` answers `\\wsl.localhost\<distro>\…` for a path on the Linux disk and a
  drive path for `/mnt/c/…`, also when the path goes through a link into `/mnt/c`.
- The uninstaller looked for the user-scope entry in `$HOME/.claude.json`, only when `claude` was
  on PATH. Claude Code keeps it in `$CLAUDE_CONFIG_DIR/.claude.json`, else in `os.homedir()` — on
  Windows `USERPROFILE` (the installer's `HOST_CFG`, #73). So an entry under `CLAUDE_CONFIG_DIR`, or
  any entry on a machine without the CLI, was not seen; a machine with only the registration left
  answered "Nothing to remove" before looking for it; and the closing line said "RSCT framework
  removed" with the entry in place.
- `/rsct-setup` 4.V.a also read `RSCT_FRAMEWORK_SOURCE`, an override no page documented.

**Decision**:
- Both scripts take `--wsl`. The `osrelease` check stays inline; the shared functions live in
  `scripts/rsct-lib.sh`, sourced with `.` — a tree without it stops before any write. Not WSL and no
  flag: as before. `--wsl` outside WSL: stop. WSL without the flag: stop, and the message names
  `--wsl`. WSL with the flag: the steps below.
- A path is on the Linux side only when `/usr/bin/wslpath -w` (called by full path; missing → stop)
  answers `\\wsl.localhost\` or `\\wsl$\`. Any other answer, or none, counts as not Linux. Without
  asking, these count as not Linux too: a path that is not absolute (a relative `HOME` would be
  judged against the folder the script starts in, and the installer later `cd`s into the clone),
  including a Windows-form value such as `C:\…`; a path with a `.` or `..` segment (the kernel
  resolves `..` on disk, so the deepest existing folder of `a/missing/../..` is not where a write
  lands); a link whose target is gone. A path that does not exist yet is judged by its deepest
  existing folder or link, found without external tools. A program counts as Windows unless it is
  confirmed on the Linux side, readable, and does not start with `MZ` (read with a bash builtin).
  Shell functions named `node`, `npm`, `claude` or `rsct-mcp` (an exported one, or one from
  `BASH_ENV`) are dropped after the PATH rebuild, so a call runs the file that was checked.
- PATH is rebuilt once, before the first `node`, `npm` or `claude` call (a test pins the order),
  keeping only absolute Linux-side entries, split on `:` with globbing off; an empty result stops
  the run. A `node`, `npm` or `claude` that still resolves to a Windows program stops the run. The
  installer also stops when no Linux `claude` is left. `~/.rsct`, `~/.claude/commands`, the
  host-config folder, the host-config file itself and `npm prefix -g` must all be on the Linux side,
  or the run stops before writing and names the path. `npm prefix -g` runs only after the other
  destinations pass — npm writes its log folder under `HOME` (measured: with `HOME` on `/mnt/c` it
  created `.npm` there before the stop, found in the REVIEW) — and an answer of nothing stops the
  run. Under `--wsl` the `claude` commands both scripts print name the Linux `claude` by full
  path; when the uninstaller has no Linux `claude` or npm, its hints say to edit the file, install
  the tool inside WSL or run the uninstaller again, never a bare `claude` or `npm` that the
  developer's shell could resolve to the Windows one. Two hints stay bare. `sudo npm`: with a
  `secure_path` in sudoers, as on Ubuntu, `sudo` does not search `/mnt/c`; without one it may (not
  measured). The project-scope step of the uninstaller's manual steps, when there is no Linux
  `claude`: what a Windows `claude` writes besides that project's `.mcp.json` was not measured.
- Installer: when the `rsct-mcp` the original PATH resolves is a Windows program after the install,
  it does not report the companion as installed, registers nothing and leaves the recorded scope as
  it was; the message names the Linux folder to put first. A Linux shim is not a Windows program, so
  ADR-021's version-manager case is unchanged. Uninstaller: no Linux `claude` needed; a Windows
  `rsct-mcp` is named as the Windows install's and not touched.
- Uninstaller, every OS (#82): the host config is resolved as in the installer
  (`rsct_host_config`, which turns backslashes into slashes on Windows only); the entry is detected
  whenever node is present; "Nothing to remove" counts a registration (under `--skip-mcp` it names
  the one it leaves); after `claude mcp remove` the file is re-read and the CLI's exit code is not
  used. When the entry stays (no CLI, still present, answered `n`, `--skip-mcp`) the closing line
  says so; when the file can no longer be read it says the removal is not confirmed; without node it
  says the registration was not checked.
- 4.V.a takes the hook scripts from `$(npm root -g)/rsct-mcp` only when that entry is a link
  (`[ -L ]`) holding them — the link the installer creates to its copy (ADR-021) and the link a
  contributor makes to a clone (`CONTRIBUTING.md`); a plain folder under that name is reported and
  Phase 4.V is skipped. `RSCT_FRAMEWORK_SOURCE` is removed. The "not installed" texts point at
  `bash scripts/install.sh`.

**Direction**: more permissive by design for one path, decided by the maintainer in the #110 plan:
the refusal under WSL gains an opt-in, `--wsl`, and every check on it stops the run or holds back
the step (the Windows `rsct-mcp` case registers nothing, the uninstaller leaves it untouched).
Every existing path is unchanged, stricter (4.V.a; the uninstaller's closing line; both scripts
need `scripts/rsct-lib.sh` beside them) or corrected: the uninstaller now finds a user-scope entry
it used to miss (under `CLAUDE_CONFIG_DIR`, without the CLI, or when it was the only thing left)
and, with a `claude` CLI, removes it when asked or under `-y`; on Linux and macOS the host-config
path keeps a backslash, and on every OS, without node, it follows `CLAUDE_CONFIG_DIR`. Apart from
these, what ran before still runs the same way: on Windows the whole lifecycle with a real npm
10.9.2 (install, update, keep or skip the companion, uninstall, and the 2.18.0 scripts against
these in both directions) gave the 2.18.0 results, and Git Bash with the clone under
`//wsl.localhost/` installed and uninstalled as before (MEASURED 2026-10-21); for Linux and macOS
the CI matrix (ubuntu, windows, macos) runs the suite on the release pull request (which `bash` the
macOS runner puts first, and so whether bash 3.2 itself runs, was not checked). ADR-026's reopen condition "the install channel is redesigned" is not
met: the same installer, one option, nothing published.

**Alternatives considered**:
- Putting the Linux npm folder first on PATH (the first plan) — dropped in V: every Windows program
  not shadowed by name stayed reachable.
- An environment variable that makes a test machine look like WSL — rejected: an agent can set an
  environment variable, and a check it can switch off is not a check (ADR-027). CI covers the pure
  functions and the non-WSL verdicts; the WSL runs are proven by hand.
- Refusing any `rsct-mcp` not proven to be the copy — rejected: a version manager's shim cannot be
  proven (ADR-021) and would stop working.
- 4.V.a reading `~/.rsct/mcp-server` only — rejected in V: the contributor link points at a clone,
  and contributors would lose their hooks.
- Detecting WSL by `WSL_DISTRO_NAME` or `uname` — not taken: the environment variable can be set,
  and `osrelease` is what the guard read before.

**What is given up, by name**: a container that shares the WSL kernel (Docker Desktop's) matches
`osrelease`, has no `wslpath` and stops; WSL1 was not measured; a custom kernel whose `osrelease`
names neither "microsoft" nor "wsl" is not detected, as before; a folder shared on purpose between
the Windows and Linux homes stops a `--wsl` run; a Windows `HOME` that differs from `USERPROFILE`
without `CLAUDE_CONFIG_DIR` cannot be reproduced through the test harness; the WSL runs are proven
by hand on one machine, not in CI. The checks judge folders and the host-config file, not what a
program does: a Linux-side program named `node`, `npm` or `claude` that itself starts a Windows
program passes; a Windows folder reached through a mount other than `/mnt/<drive>` is judged by
what `wslpath` answers (not measured); npm's own cache and log folders are not checked; a link to
the Windows side placed inside `~/.rsct` or `~/.claude/commands`, rather than the folder itself, is
not seen. Both scripts now need `scripts/rsct-lib.sh` beside them: a script copied alone or run
through a link stops before doing anything; piped into bash it has no file name, so it reads an
`rsct-lib.sh` from the current folder, and stops when there is none (undocumented use). The
uninstaller still stops at a closed stdin before its closing line, as before. A relative PATH entry
that wins the lookup of `rsct-mcp` makes that command read as the Windows one (fails closed). The
uninstaller names a Windows `rsct-mcp` only when it comes first on the original PATH; behind a
Linux one it is not mentioned. A host config node cannot parse counts as holding no entry at
detection (the re-read after a removal tells that case apart).

**Consequences**: `tests/bash/rsct-lib.test.ts`, `tests/bash/hook-source-link.test.ts`, and new
blocks in `tests/bash/script-install.test.ts` (both scripts stop without the lib and find it under
an exported `CDPATH`, `--wsl` outside WSL, the PATH order — a call after `if`, `elif`, `then`, `do`,
`exec`, `env`, `!`, `{` or an assignment, quoted, or inside `$(…)` on an `echo` line counts —, and
the #82 cases, two of which put the entry only in the `CLAUDE_CONFIG_DIR` file so a detection or a
re-read of `$HOME` fails). Edited tests, each with the guarantee it still holds: the
`osrelease` matcher test re-typed the grep — it now reads the pattern from both scripts, and the
WSL2, WSL1 and plain-Linux strings it pinned are pinned there; the `--skip-mcp` wording test (A4)
runs through `runScript`, so its host config is the sandbox's; the bash lint expects three scripts
(the lib is linted as one). The session rules and the memory template name the installer, so a
project picks the new text up through `/rsct-setup`.

Proven by hand inside WSL (2026-10-21, a stub `claude`, the official node 22.14.0 for Linux unpacked
in a temporary folder, the sandbox removed afterwards): without `--wsl` it stops; without a Linux
`claude` it stops and names the Windows one; `HOME`, `CLAUDE_CONFIG_DIR` or npm's prefix on
`/mnt/c` stop it before anything is written there; a clone on the Linux disk and one on `/mnt/c`
install, update and uninstall; with no Linux node, or node without npm, the companion is skipped
and the Windows npm is never run; with the Windows `rsct-mcp` first on PATH the companion is linked
in Linux, nothing is registered and the message names the Linux folder; with the Linux folder first
the command is the copy, starts, and is registered and later removed from the Linux host config.
After the REVIEW fixes: a `~/.claude.json` that is a link into `/mnt/c`, a `HOME` with `..` behind
a missing folder, a `HOME` plainly on `/mnt/c` with a Linux npm present (npm never ran, the folder
stayed empty), a PATH with only Windows-side folders, and an `npm prefix -g` that answers nothing
all stop both scripts with nothing written or removed; so does a relative `HOME`; an exported
shell function named `claude` is not what runs (the checked file is); the uninstaller's hints name
the Linux `claude` by full path, or say to edit the file or install npm inside WSL. Before and
after every WSL run the Windows install's global link, user-scope entry, `~/.rsct` and slash
commands were identical.

### ADR-033 — The uninstall keeps the developer's text and names what it keeps; setup never replaces a CLAUDE.md with content; the repository's `.rsct/` gets its own ignore file (#82, 2.20.0)
**Status**: active. Changes one acceptance criterion of #82 (2026-09-10): "the uninstall also
cleans the relocated location" becomes "the uninstall names the relocated location and never
removes it" (maintainer, 2026-10-22). The rest of #82 stands.
**Tags**: uninstall, setup, claude-md, relocation, gitignore, upgrade

**Context**: MEASURED on `main` @ `210b6d6` (2.19.0), Windows 11, Git Bash 5.2.26, running the real
prompt blocks in temporary folders.
- Setup's CREATE writer replaced a `CLAUDE.md` that held the developer's text and no RSCT rules:
  Phase 2 sent "exists, no rules" to CREATE and the block wrote the template over the file.
- The uninstall left the header lines and the conventions pointer: setup writes `RSCT_APP` in 29
  places and the uninstall in none; `RSCT-CONVENTIONS-REF` 5 and none. "Delete the file when only
  the header is left" was prose with no command, and could not be reached while those lines stayed.
- The 4.2 `sed` range delete removed section bodies that are the developer's text
  (`source=migrated-from-ptbr-preserved`, `hand-merged`, never named in the uninstall) and, on a
  BEGIN with no END, would delete to the end of the file.
- The unmarked placeholder of an install from before #66 that was linked and then refreshed
  survived: the awk took the heading inside the filled section (`SKIP hl=3 tl=15`).
- From a monorepo package, `git cat-file -e $SHA:CLAUDE.md` reads the repository root's file;
  `$SHA:./CLAUDE.md` reads the package's. From a subfolder, `git ls-tree --name-only "$SHA:./"`
  prints nothing with exit code 0 (the folder filter is applied a second time to that folder's own
  tree); `--full-tree` lists its entries from a subfolder and from the root, and a folder missing at
  that commit exits 128 (git 2.45.1). Found by mutation in the T phase: the first version of 4.3c
  never saw a package's own `CLAUDE.md` at the commit.
- Phase 1.0 captured `HEAD` and `INITIAL` on two lines in a repository with no commit.
- Since #92 a linked worktree, a monorepo package or a project inside another repository keeps
  `audit.log`, `approvals-seen.json` and the audit-prune files in the repository's `.rsct/`, which
  the project's `.gitignore` block does not reach, so they showed in `git status`; the uninstall was
  project-relative. That folder is shared by every RSCT project of the repository: removing it
  resets the others' audit ceiling, their `plan_revoke` records and their approval store.
- `rsct_status`, `rsct_audit`, `rsct_classify_task`, rules §B and §C and `mcp-server/README.md` said
  the approval store was per worktree.
- 4.6 (partial uninstall) was prose only, so nothing kept an agent from parsing and re-writing
  `.rsct.json` (anti-pattern #5).

**Decision**:
- Setup: CREATE only when `CLAUDE.md` is absent or empty (a byte-order mark and whitespace count as
  empty); 4.3 checks again and stops on a file with content, and without node it stops on any file
  that is not zero bytes. A read-only Phase 1.5 block classifies the file: a column-1 marker pair
  decides a rule's presence, and the keywords are searched only outside every RSCT block, header
  line and `[§X — … inserted here]` line. Step E anchors after the `RSCT_APP` header, else the
  `# CLAUDE.md` heading, else the first column-1 `# ` heading outside a code fence, else the top;
  a byte-order mark stays at byte 0. Phase 1.0 uses `git rev-parse --verify -q HEAD || echo INITIAL`.
- Uninstall, in `CLAUDE.md`: 4.2 is one node pass over column-1 marker pairs that writes nothing
  when a pair is nested, stray or never closed; `inserted` and `migrated-from-ptbr` go whole, any
  other `source=` keeps its body; line endings and a byte-order mark are kept. The slot and
  canonical-section removals match their markers at column 1 only, like the sections, and the
  legacy placeholder search skips the filled section. 4.3b removes the exact header lines of the
  leading block and the pointer whose text hashes to the one setup writes, only once no section,
  canonical section or slot marker is left; an edited pointer is kept. 4.3c decides the file by
  git: deleted when there was no `CLAUDE.md` at `setup_commit_sha_before` or one with only framework
  text, and only framework text is left; restore offered when an older CREATE replaced the
  developer's file; kept otherwise, and always when the commit or the file there cannot be read.
  It only prints its decision unless `CLAUDE_MD_APPLY=1` is set, so Phase 1 runs it as written and
  Phase 4 sets the variable. A `CLAUDE.md` that is a symbolic link is touched by no block: its
  target can be a file another project uses, and the awk removals would replace the link with a
  copy (MEASURED in the REVIEW with an MSYS link: the link became a regular file and 4.3c then
  deleted it).
- Uninstall, elsewhere: without an `install` block it still stops, and now lists the leftovers
  read-only and gives the route (`/rsct-setup`, then `/rsct-uninstall`). The report says that a
  framework section goes whole, edits included, worded by whether git keeps a copy (Phase 1.3). A
  Category K list of what is kept on purpose appears before the OK and in the final report. Phase
  1.6 finds the repository's `.rsct/` with the server's rule (bash, `-ef`, pinned to
  `lib/repo-anchor.ts` on eight layouts) and names it; it is never removed. In the main worktree of
  a repository with linked worktrees it prints `SHARED_WITH_WORKTREES`, and 4.V.c keeps the
  approval store, which those worktrees use. A kept `audit.log` gets
  a `.rsct/.gitignore` (4.V.c), removed in 4.7 only when its content is RSCT's and nothing else is
  left; an empty `.claude/` is removed. 4.6 turns `canonical_source_added` off in a kept
  `.rsct.json` by a text splice of that one value. An artefact table maps every setup block and
  every server file to what the uninstall does with it; a test fails when a setup block or a name of
  the server's shared and local lists has no row.
- Server: `protectRelocatedState` writes `<repository>/.rsct/.gitignore` with every write to the
  shared files (after it, or before the retention cut writes its working files, and only when a log
  or a pending cut exists), only when the folder is relocated, never replacing an existing file
  (`wx`), never throwing, and writing no audit event. A read writes it only together with the
  one-time copy of an old project log (#92). It lists the shared files and itself, never `*`.
- The per-worktree claim is corrected in the tool texts, rules §B and §C and the server README: the
  phase state and a batch token are per worktree; the audit log and the approval store are the
  repository's, so an approval spent in one worktree is spent in all.

**Direction**: stricter or neutral; nothing is looser. No gate reads anything new and none changes
its answer; the server's ignore file changes no write result and adds no audit event. The
uninstall removes less of the developer's text than before (bodies that are theirs, malformed
files refused, a deletion of `CLAUDE.md` that needs git's proof) and more framework text (header
lines and pointer, as #82 asked). The relocated shared state is not removed, which keeps the other
projects' records intact. The rules text that reaches every project through `/rsct-setup` only
corrects a false sentence about worktrees.

**Alternatives considered**:
- Removing the relocated shared state, as #82 first asked — rejected (maintainer, 1A): it resets
  the other projects' audit ceiling and revoke records.
- Counting the RSCT projects of the repository to decide that removal — refuted: `git ls-files`
  from a package undercounts.
- Deciding the deletion of `CLAUDE.md` by `install.mode` — refuted: a re-setup over leftovers is
  UPDATE, and a CREATE that replaced the developer's file would have deleted it.
- Step E at the top of the file when there is no header — refuted in V: it breaks the check in
  `02-canonical-source.md` that the section comes after the first heading.
- `*` in the ignore file — rejected: it would hide the developer's own files in that folder.
- Removing the abort when `.rsct.json` has no `install` block — rejected (2A): it loosens an
  absolute stop; the listing gives the information without acting on a guess.
- Asking per edited framework section (a hash check) — not taken (3A): the report line says the
  sections go whole and whether git has a copy.

**What is given up, by name**: an edit inside a framework section goes with the section (the
report says so). A `HOME` that is itself a git repository makes `~/.rsct` the shared folder of every
project under it; it is named like any relocation and never removed, but nothing tells it apart
from the machine install folder. When the project is the repository root, the uninstall still
removes the `approvals-seen.json` that packages relocated to that root use (as before: git cannot
list them reliably); for linked worktrees, which git lists, the store is kept. Any `audit.path`
other than the default `.rsct/audit.log` is not covered by the ignore file. The slot and
canonical-section removals use awk, so on Git Bash a file they change comes back with LF line
endings (as before); the section pass keeps them on every system. Files
that 2.9.0–2.19.x committed in the shared folder stay tracked until `git rm --cached` (the release
note gives the command; the framework never changes the git index). With Category E out of scope
4.V.c does not run, so the kept state files lose their ignore lines (the report says so). Leftovers
that were never committed and are adopted by an UPDATE setup keep their template lines as the
developer's text, so that `CLAUDE.md` is kept. 4.2, 4.3b and 4.3c need node (4.2 used only sed). A
symlinked `CLAUDE.md` keeps every RSCT part: the developer removes them from its target by hand.
On a git older than 2.7 (no `worktree list`) the main worktree does not say it is shared and
4.V.c removes the store there.

**Consequences**: new tests `tests/unit/relocated-state-ignore.test.ts`,
`tests/bash/setup-claude-md.test.ts`, `tests/bash/uninstall-claude-md.test.ts` (with the helper
`tests/bash/lib/chain-harness.ts`, which runs several blocks in one folder, each in its own shell)
and `tests/bash/uninstall-inventory.test.ts`; no existing test was edited. Rules §B and §C and the
hook bundle changed, so each project needs `/rsct-setup` after the installer.

### ADR-034 — A dialog that ends without a Yes or No is refused for every tool; only a missing dialog program or a Windows session with no desktop is "no channel"; the Windows dialog script calls only .NET (2.20.1)
**Status**: active. Narrows what ADR-027 counts as "no channel".
**Tags**: security, dialog, gates, cross-os

**Context**: MEASURED on `main` @ `7cfe603` (2.20.0).
- `lib/os-dialog.ts` read any failure of the dialog program as "no channel" on Windows, and on Linux
  and macOS a program with no exit status, an unexpected exit code or unexpected output.
  `lib/request-gate.ts` then approved through `approval_modes.trust_allowed_for` for the tools that
  can still be listed: the phase completions, `rsct_phase_abandon`, `rsct_capture_issue`. ADR-027
  named this as given up; ADR-030 had already closed it for the five tools that always force the
  dialog.
- On GitHub's hosted runners, measured from a temporary private repository: the Windows
  (win25-vs2026) and macOS (macos26) runners have a desktop, so a real dialog opens and waits; the
  Ubuntu runner has no zenity, so the program is missing. None of them reaches the failure path, so
  narrowing it changes nothing there.
- zenity 4.0.1 (Ubuntu 24.04) with no display exits 1 with "Failed to open display" on stderr,
  which read as the developer's No: `dialog_no`, and run-alone then dropped the phases closed on their
  own.
- The Windows dialog script relied on PowerShell command lookup.
- Node's error message repeats the program's arguments, and on Linux the dialog text is one of them,
  so a classification can read the exit status, the error code and stderr, never the message.

**Decision**:
- `DialogResponse` gains `failed`. `no-channel` is left only for: text over the limit (refused, as
  before), an unsupported platform, a dialog program that is not installed (`ENOENT`, from the error
  code), and a Windows session with no desktop. For the last one the script checks
  `[Environment]::UserInteractive` right after turning module autoloading off and writes a fixed word;
  it counts only with
  exit code 0 and an exact match.
- Every other ending that is not a clear Yes or No is `failed`. On Windows, a non-zero exit or any
  unexpected output. On macOS, no exit status, a non-zero exit whose stderr is not the user-cancel code
  `(-128)`, or unexpected output. On Linux, an exit code other than 0 or 1, no exit status, or exit 1
  whose stderr says zenity could not open a display.
- The gate consults `trust_allowed_for` only for `no-channel` exactly. `failed`, and any value it does
  not know, is refused as `dialog_failed` on the forced and the normal path, with a reason that says
  the list does not apply. Run-alone keeps the pending phases on `dialog_failed` (only `dialog_no` is
  a decline); the REVIEW's unverified-files question stays undecided and records no answer;
  `rsct_phase_code_start` writes `run_alone.declined` for it, as it does for a missing channel.
- The Windows script turns PowerShell's module autoloading off first and calls only .NET: it loads
  `System.Windows.Forms` by its full name and writes its answer through `[Console]::Out`.
- zenity gets its exit codes explicitly (`ZENITY_OK=0`, `ZENITY_CANCEL=1`, `ZENITY_ESC=1`,
  `ZENITY_ERROR=255`, `ZENITY_TIMEOUT=5`).

**Direction**: stricter; nothing is looser. A Windows host where the dialog program starts and fails
no longer reaches `trust_allowed_for`: PowerShell restricted (Constrained Language mode under
application control), or a dialog program that cannot start; on Linux and macOS the same holds for a
dialog program that was stopped. zenity with no display and macOS errors were already refusals; they
no longer count as the developer's decision. What is recorded changes in one value: such a failure
is `dialog_failed` in the `*.rejected` lines instead of `dialog_no`, `no_channel` or
`force_dialog_no_channel`, or instead of an approval through `trust_allowed_for`; the event names stay
the same. Unchanged: GitHub's runners, a missing dialog program, a system with no supported dialog
program, a Windows session with no desktop.

**Alternatives considered**:
- Linux with zenity and no display as "no channel", like Windows with no desktop — rejected: it is a
  refusal today, and the display can be broken from the user's own files, so it would loosen the gate.
  The two systems differ on purpose.
- Pinning the child's module settings — rejected in V: a script that calls no PowerShell command does
  not depend on them.
- A timeout on the dialog — not taken: the dialog waits for the developer by design.

**What is given up, by name**: a Windows session with no desktop was not measured (the check rests on
.NET's documented behaviour; GitHub's Windows runner answers True). macOS was not measured (no Mac):
the `(-128)` rule and the "no GUI session" case are documented. zenity's exit-code variables are
documented, not measured. A visible desktop nobody watches still waits. Another process of the same
user acting on the dialog, and whoever controls the server's environment, stay as in ADR-027.

**Consequences**: tests in `tests/unit/os-dialog.test.ts` (each platform's endings, the fixed script
preamble, the explicit zenity exit codes, a real missing program read through `defaultExecutor`),
`tests/integration/os-dialog-real.test.ts` (Windows: a session with no desktop is no channel and
nothing after the check runs), `request-gate.test.ts`, `run-alone.test.ts`, `review-sweep-gate.test.ts`.
Edited tests, each with the guarantee it held: the three missing-program fakes now carry `code`
(missing program is still no channel); the "unexpected output or exit code → no channel" cases now
expect `failed` ("unexpected is never Yes" still holds, and trust is no longer reached); the Windows
echo follows the script's new last statement; the `ceremony-gate` and `phase-verification-complete`
fakes returned `'unavailable'`, a value the dialog never returns, and now return `no-channel` (the
refusal they pin is unchanged). No hook script bundled into projects contains the dialog code
(measured in `dist/scripts/`), so the installer and an IDE restart are enough; no `/rsct-setup`.

### ADR-035 — Five conduct rules §I–§M ship on by default and are switched only through one setup block; §G and §C ask which database a test or migration reaches (#129, 2.21.0)
**Status**: active. Since 2.22.0 (ADR-038) the terminal guard backs §G mechanically: it refuses commands that change a database and, in a Laravel project, a test run whose phpunit configuration does not force a disposable database.
**Tags**: rules, setup, uninstall, cross-os

**Context**: MEASURED on `main` @ `1181794` (2.20.1), unless marked.
- None of the five rules of #129 shipped. A shipped rule is a marked `RSCT-§X` section of the
  project's `CLAUDE.md`, kept current by `sha256-body` in setup 4.3b. The server never reads rule
  sections, and the `.rsct.json` top level strips unknown keys, so a new key needs no server change.
- The section ids were written out by hand in seven places across setup and uninstall.
- Setup's `extract_json_array` gives the same empty result for a missing key, for `[]` and for a list
  spread over several lines.
- A section hash taken without the trailing newline 4.3b adds (`printf '%s\n'`) reads as "edited
  after install" after the next rule change, and the section then stops updating.
- REPORTED (Laravel sources, read, not run): tests that use `RefreshDatabase` run `migrate:fresh`
  on the test connection unless it is in memory; laravel/laravel 10.x ships the in-memory lines of
  `phpunit.xml` commented out, so tests use the database in `.env`. A developer reported an agent
  suggesting that test command in a real project where it would have wiped a database that was not
  a disposable test one.
- MEASURED in REVIEW on the first version of the block: splitting `CLAUDE.md` on one line ending
  for the whole file glued the LF lines of a mixed file onto the line before them, so switching a
  section off removed the developer's text after it and printed OK; the terminal guard refuses
  `node -e "$VARIABLE"` (it cannot read the code), so every node script of the block is written out
  inside a shell function.

**Decision**:
- Five sections, one file each in `rules/`: §I critical review, §J short answers, §K questions in
  the chat text, §L verify before claiming, §M an RSCT reference in commits, ADRs and issues. The
  maintainer's texts in #129, adjusted in S and V: third person ("the developer"); §I states a
  disagreement once, then follows the developer's decision, and a gated action still needs its own
  OK (§C); §J's length limit is for chat answers, not for recorded files nor for the reports, plans
  and questions RSCT's rules, prompts and tools require; §K keeps those required questions and says
  RSCT's Yes/No approval windows are not the option box; §L's checks that back a claim change
  nothing outside a disposable test environment, and a shared or production system is checked only
  with the developer's OK; §M's trailer sits in
  the commit's trailer block and counts toward `commit_message_max_lines`, the message is shortened
  and the cap never raised, and with a cap of 1 the trailer is left out; the ADR and issue line ends
  the text the agent writes (a tool may add its footer after it). English, the repository's
  language; the chat language stays the user's choice. No memory entries for them.
- `.rsct.json` `conduct_rules_off` lists the ids switched off; `[]` means all on. Setup asks once,
  when the key is absent.
- Setup Phase 4.4c is the only step that adds or removes §I–§M (4.3b keeps their bodies current)
  and the only writer of that key. It takes the whole new off-list
  (`none` = all on; unset keeps the stored list), accepts only `I`–`M`, reads the key with a
  read-only `JSON.parse`, and stops with nothing changed on any other id, on a stored value that is
  not such a list, on malformed markers, on a missing rule file, a missing file or a symbolic link.
  Without `CONDUCT_APPLY=1` it only reports. It writes `CLAUDE.md` first — a section switched on goes
  after the nearest earlier RSCT section, with the hash 4.3b computes — then `.rsct.json`, and checks
  both after writing. Every line keeps its own line ending, as in the uninstall. A section switched
  off goes whole when its `source=` is exactly framework text; any other value, no `source=` or more
  than one is the developer's own text, and switching it stops the block so the developer edits it
  by hand and asks again (keeping its body would leave the rule in force, and switching it back on
  would add a second copy). A `CLAUDE.md` that is not valid UTF-8 text stops the block.
- Setup 4.3b's splice and uninstall 4.2 also gain the UTF-8 stop, and 4.3b splices line by line
  with the section's own line ending, so a section in a file with mixed line endings can still be
  updated (before, its splice could fail on every run, safely).
- §0 item 10: the developer can ask in the chat to switch rules; the agent runs the block without
  `CONDUCT_APPLY` first, restates what it reports (an edited body that would go with a section
  included), waits for the OK, applies, and logs it in the progress file when a plan is active;
  with a phase open it waits until the phase closes. Never on its own initiative.
- §C's override covers §A–§M. §G asks which database a test suite, migration, seed or reset
  reaches, before running or suggesting it; §C's authorization list keeps "Execute migration in
  real environment" and adds running those commands, or a test suite, against a database not known
  to be a disposable test one; the memory entry for §C says the same.
- Every section id list in setup and uninstall carries §I–§M, pinned to `SECTION_RULES` by a test.

**Direction**: stricter or neutral; nothing is looser. The rules and the §G/§C text are new
instructions, and no gate changes. The switch can remove only §I–§M; an id outside them stops the
block. Whoever can edit `.rsct.json` or `CLAUDE.md` could already delete these sections by hand, and
both files show the change in the diff. What is recorded: one new `.rsct.json` key; the audit log is
unchanged.

**Alternatives considered**:
- Memory entries for the five rules — dropped in S: one source per rule.
- A fixed phrase in chat answers (the issue's rule 5, item 2) — dropped in S: the chat language is
  the user's choice.
- Rule 5 as a check in `rsct_request_commit` / `rsct_capture_issue` — not taken: text only.
- Placeholders for §I–§M in the CREATE template — rejected in V: two writers, and a placeholder left
  behind for an id switched off.
- The database text inside §L — rejected: §L can be switched off, and a safety rule must not be.
- A ban on a named test command — rejected: other stacks have the same shape; the rule asks which
  database a command reaches.

**What is given up, by name**: the rules are text; nothing blocks an agent command, or a
recommendation, that reaches a production database — that is #84. A section switched on lands after
the nearest earlier RSCT section, so in a `CLAUDE.md` laid out by hand it can land mid-file. A
framework section switched off is removed whole, a body edited after install included: the block
names that case before anything is written, and the edit is lost unless it was committed. The
switch writes no audit line; the diff of `CLAUDE.md` and `.rsct.json` is the record. Switching §L
off also drops its lines on checks that change nothing and on the OK for production; what destroys
data stays in §C and §G, which cannot be switched off. Like 4.3b and the uninstall, the block reads
markers at column 1 even inside a fenced code block; like the uninstall, it drops text written after
an END marker on the same line; and it drops a byte-order mark from `.rsct.json` when it writes the
key. Other setup and uninstall steps that rewrite `CLAUDE.md` (setup 4.2 Step E, uninstall 4.3b)
still replace bytes that are not valid UTF-8 — a gap from before this change, left as it was.

**Consequences**: tests in `tests/bash/conduct-rules.test.ts` (report only without
`CONDUCT_APPLY`; insertion order; 4.3b reads what it wrote as up to date and updates it after a rule
change; off and back on gives the same bytes, with and without a final newline; a rerun says
nothing changed; ids outside I–M; invalid stored values; a second key; a list over several lines or
in another order; malformed markers; CRLF with a byte-order mark; LF lines inside a CRLF file and
the reverse; a section the developer owns stops it; a `CLAUDE.md` that is not UTF-8 stops it and
4.3b; 4.3b updates a section in a mixed file; `.rsct.json` in CRLF, another indent or one line,
with the key name as a value elsewhere, or with a byte-order mark; a blank list; a stale marker
hash; a missing rule file; no RSCT section; symbolic links; an edited body named; the rule file
list), `setup-claude-md.test.ts` (the conduct sections count by their markers, and rule
keywords inside them never read as another rule), `uninstall-claude-md.test.ts` (a `CLAUDE.md`
setup created with §I–§M on is still deleted, and the dry run says so; a `CLAUDE.md` that is not
UTF-8 is left byte for byte), `uninstall-inventory.test.ts`
(every id list equals `SECTION_RULES`), `terminal-guard-prompts.test.ts` (unchanged; it caught the
node code passed through a variable). Edited tests, each with the guarantee it held: the
default-removal list test expects 14 ids (it still pins the uninstall default to `SECTION_RULES`);
the classifier's rule pattern widens to `[0A-M]` and "every rule missing" lists §I–§M (a
`CLAUDE.md` with no rules still reads every rule missing); the uninstall fixture's placeholder
pattern widens to `[0A-M]` (it still fills only the template's placeholders, which stay §0–§H).
Migration: `/rsct-setup` asks once, adds the sections that are on, records the key, and updates §0,
§C, §G, two memory entries and the anti-decisions knowledge file wherever they were not edited.

### ADR-036 — The terminal guard reads code piped into a shell, git written inside another program's arguments and the package scripts a manager runs; the push tool sends an explicit refspec and reads a protected first push from a dry run (2.22.0)

**Status**: active. Extends ADR-028 (the terminal guard) and ADR-031 (the push dialog). Since 2.27.1
(ADR-051) launchers, script runners, `find` spans and every argument word are also read as
programs, the input of a command reaches the texts it re-reads, and a script run after a `cd` the
guard cannot follow judges every package under the start folder.

**Tags**: gates, hooks, terminal, push, cross-os

**Context**: MEASURED on `main` @ `94eb8ad` (2.21.0), built guard and real git, throwaway repos.
- The guard (ADR-028) read a git verb only where git ran as a program. It did not read: code piped
  into a shell or interpreter (`echo '…' | sh`, `printf … | python3`, `… | iex`); a git call
  written inside another program's argument text (psql `\!`, sqlite3 `.shell`, mysql `system`, awk
  `system()`, `vim -c '!…'`, a `git -c core.sshCommand=…` value); or the package scripts a manager
  runs (`npm run release`, where `release` is `git push`). Each let the AI reach a gated verb with
  no dialog. MEASURED on the shipped guard.
- Two regexes (CODE_GIT_TEXT, CODE_GIT_ARGV) and CODE_GH_MERGE backtracked exponentially: a crafted
  interpreter string of ~12 repeated option tokens took 9 s, and ADR-028 reads any guard outcome
  other than "refused" as letting the call through, so a slow input is a bypass.
- The push tool ran `git push <remote> <branch>`. A `remote.<name>.push` mapping could send that to
  another branch (MEASURED: a `feature` push updated `main`). The coverage check (files_swept) read
  `git diff <remote>/<dest>...<source>`, which a local branch literally named `origin/main` made
  ambiguous and empty, and which a first push to an empty remote skipped silently.

**Decision**:
- **G1 (bounds).** The three code regexes are rewritten linear (a possessive/anchored shape, no
  nested quantifier over the option run). A command over 64 KiB (`MAX_COMMAND_BYTES`) or a single
  command over 2048 words (`MAX_COMMAND_WORDS`) is refused with a message pointing at the Write tool;
  judging runs under a 5 s budget (`denySlow`). A folder path over 4096 chars reads as unknown.
- **G2 (code read from a pipe or another command).** The lexer marks pipe elements and `<(…)`
  process substitutions. A program that runs what it reads — a POSIX shell reading stdin or a
  procsub script, `source`/`.` of stdin, PowerShell `-Command -`/`iex` with no argument, `cmd`
  without `/c`, an interpreter with no script, `at`/`batch`, `su` without `-c`, `ssh` with no
  command, `xargs` targeting a shell or git, docker/podman/kubectl exec's inner command — is refused
  when it is piped into or given a procsub, naming the program and asking for the commands written
  out. `curl … | sh` and `iwr|iex` are refused and named.
- **G3 (git in argument text).** At a program position that is not itself re-read as a shell, the
  guard searches the program's argument values and heredoc bodies for a git gated verb or `gh pr
  merge`, with exemptions: text-only programs (echo, printf, cat, tee, grep family, rg, curl, jq,
  yq, gh, glab, the PowerShell output cmdlets), programs the guard already parses as shell, shell
  test/declaration builtins, and PowerShell statements whose first word is a variable, operator or
  literal. For `git` only `-c`/`--config-env` values and `git config` values are searched (they can
  store a program a later git runs); for `find`, each `-exec` span is judged by its program.
- **G4 (package scripts).** An npm/pnpm/yarn/bun/composer call is resolved to the scripts it runs —
  the script-name position(s) per manager plus the lifecycle hooks of install/test/start/restart/
  publish/pack/version and composer's install/archive events — read from the package.json/
  composer.json found by walking up from the call's folder, and each script's text is judged by the
  same guard (depth-bounded, memoised, sharing the byte budget). Folder changes are tracked across
  `cd`/`pushd`/`popd` and the PowerShell equivalents, with a subshell or pipe element not carrying a
  change out; after a folder change the guard cannot read, the starting folder is judged. A
  workspace-wide run judges that script in every package file under the repository root (bounded
  listing; an incomplete listing is refused). `npm|pnpm|yarn version <new>` without
  `--no-git-tag-version` is refused as a commit. Exec forms (`npx`, `pnpm|yarn exec|dlx`, `bunx`,
  `bun x`, `npm exec`, `-c`/`--call` strings, a non-builtin word) judge the executed command. A
  command that writes a package file and runs package scripts that read the same folder, in one go,
  is refused (the guard reads the scripts before anything runs). A write-only call (`npm init`,
  `npm pkg set`, `composer config <k> <v>`) and a global call (`-g`) run no project script. A
  PowerShell call operator (`&`/`.`) is read through to the program it invokes. A `~N.JSO`/`~N.YAM`
  8.3 short name counts as the package file it stands for.
- **Push (G4/push).** `rsct_request_push` now always sends an explicit full refspec
  `[+]<sha>:refs/heads/<dst>` (or `:<ref>` for a delete), built from the parsed request and the SHA
  the dialog shows, so a `remote.<name>.push` mapping cannot redirect it; a bare source prefers
  `refs/heads/<name>` over a tag of the same name. For a PROTECTED destination with no
  `refs/remotes/<remote>/<dst>`, it runs `git push --dry-run --porcelain --no-verify -- <remote>
  <refspec>` (no prompts: `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, askpass/credential helper
  blanked, 20 s) and takes the carried files from it — the whole tree for a new branch or unknown
  old tip, else `diff <old>...<sha>`. The carried set must all be in `files_swept`, before any
  dialog; over `MAX_FILES_SWEPT` (2000) the push is refused, by hand. A probe that git ends other
  than exit 0/1 is unavailable → today's degraded proceed plus a framework line in the dialog (which
  does not claim "whole branch" for a delete). A probe that parsed but whose files cannot be read is
  refused `hygiene_range_unreadable`, as merge and rebase do. The range base is fully qualified
  `refs/remotes/<r>/<d>`.

**Direction**: stricter; nothing new is allowed. Every bash block in `prompts/` still passes
(pinned). Quoted text a program only prints or searches still passes (`echo "git push"`, `grep "git
commit"`). The push always sends the refspec the dialog showed.

**What is given up, by name**: a script file the agent writes and runs (ADR-028); ORM calls in
application code; release tools run as their own binary (`release-it`, `semantic-release`); a PHP
callback in a composer script; a dependency's own scripts; Makefile/justfile/turbo/nx/lerna targets;
a package file written by a program that does not name it (an archive, a folder copy, a download);
a workspace package nested deeper than the listing bound; a folder change inside a background job;
a config changed between the push probe and the push; a stale or hand-forged
`refs/remotes/<r>/<d>`, which makes the coverage check read an empty range (the push dialog still
opens — defense in depth, not the primary gate; tracked for a follow-up).

**Consequences**: `tests/unit/terminal-guard-pipes.test.ts`, `-arguments.test.ts`, `-packages.test.ts`,
`-limits.test.ts`, the existing `terminal-guard*.test.ts` and `-prompts.test.ts`;
`tests/unit/request-push.test.ts`, `-destination.test.ts`, `push-refspec.test.ts`; a named mutant per
rule. A project set up before 2.22.0 keeps the old guard until `/rsct-setup` runs again (the guard
is a bundled copy in `.rsct/scripts/`); the push tool updates with the installer and an IDE restart.

### ADR-037 — The REVIEW accepts comments that predate the rule on the first commit of a branch only (#130, 2.22.0)
**Status**: active.
**Tags**: review, gates, comments

**Context**: MEASURED on `main` @ `94eb8ad` (2.21.0), real git.
- A repository with no commit yet, whose first-party files carry comments written before the
  no-comments rule, could not reach its first commit through RSCT: `rsct_phase_review_complete`
  rejected them (`comments_remaining`; the sweep compares against the empty tree when there is no
  HEAD), `exempt_files` accepted only `generated | vendored`, and the only RSCT path was a false
  `vendored` attestation. The other path was the developer committing by hand, with no secret scan,
  no branch check and no audit.
- `git symbolic-ref HEAD refs/heads/x` makes any repository look like "no commit yet" on branch x,
  and an unverified decision is keyed by (path, blob), so a decision taken on such a faked unborn
  HEAD would let the same file version commit later on a branch that has commits (found by a
  refuter, confirmed by reading `review.ts` and `free-commit.ts`).
- Second item of #130 (a protected first push skipped the coverage check): see ADR-036.

**Decision**:
- `exempt_files` gains a third reason, `legacy_baseline`. The REVIEW accepts it only when HEAD is
  positively unborn: `git symbolic-ref -q HEAD` names a `refs/heads/` branch and `git show-ref
  --verify --quiet` of that ref exits 1. Any other answer (detached HEAD, a ref that exists, a git
  error) refuses with `legacy_baseline_refused`, before any dialog.
- The files go to the developer-only unverified dialog, bound to their exact versions, like
  `generated`/`vendored`. Before the agent's text, the dialog names the branch, the number of
  commits the repository already has on its other refs (`rev-list --all --reflog --count`), the
  comment count per file, and says RSCT did NOT check that the comments predate the rule.
- A `legacy_baseline` decision (`review.unverified_decision`, reason `legacy_baseline`) is kept
  apart from the generic (path, blob) decisions and honoured by `rsct_request_commit` only while
  HEAD is still unborn. Once the branch has a commit, the same file version with comments is refused
  (`comments_present`).

**Direction**: neutral to stricter. The same developer-only channel as `vendored`, with a narrower
reach (the first commit of a branch only) and more information in the dialog. Nothing new is
recorded: the decision is the existing audit event with a new reason value.

**What is given up, by name**: RSCT does not check the comments are older than the rule; the
developer reads that in the dialog. An orphan branch's first commit qualifies (the dialog shows the
repository's commit count, so a large number tells the developer the branch is not a new project).

**Consequences**: `tests/unit/review-legacy-baseline.test.ts` (first commit, refused once born,
not carried to a branch with commits, orphan branch, declined dialog, the git answers read one by
one).

### ADR-038 — The terminal guard refuses commands that change a database; a Laravel test run needs a disposable test database; the developer switches these rules in `.rsct.json` (#84, 2.22.0)
**Status**: active. Extends ADR-028 (the terminal guard) and ADR-035 (§G "Which database?"). Since
2.27.1 (ADR-050) the text `cmd` runs, package scripts and the remote text of `ssh` are also read
with cmd's own rules. Since 2.27.1 (ADR-051) a Laravel test run is also judged with the environment
the command gives it, which closes the named limit "an inline `DB_URL=…`/`DATABASE_URL=…` written on
the command line before a Laravel test run" (a value set in the real environment stays given up),
and database tools are also read through launchers, `ssh` input and variables. Since ADR-052 (#168)
a Laravel test run inside WSL or `ssh` is refused, and so is one after a change into a folder that
does not exist.
**Tags**: gates, hooks, terminal, database, cross-os

**Context**:
- REPORTED (2026-10-22, a developer using RSCT): an agent suggested `php artisan test` in a project
  whose tests used `RefreshDatabase` against the database in `.env`; run, it would have wiped a
  database that was not a disposable test one. 2.21.0 added §G "Which database?" and a §C line —
  text only.
- The terminal guard (ADR-028) already reads what the agent's tools run, including nested shells,
  heredocs and, since ADR-036, the package scripts a manager runs. A database rule set plugs into
  the same reading.
- Refuters, before the code (2026-10-24/25): a grant per exact command (a tool that approves a
  database command) is looser — the agent can write the grant file in one command and change `.env`
  between the approval and the run; the rule set must be a CLOSED read-only allow-list, not a write
  deny-list; redis, mongosh and sqlite are not SQL and need their own readers; `php artisan`,
  `python manage.py`, `rails`/`rake`, `bundle exec` must be mapped to their tools explicitly; a
  statement in a variable, a file, stdin or a pipe cannot be read and is refused; MySQL `/*! */`
  comments run; the Laravel check must fire only on a Laravel project; two hook registrations would
  do the expensive reading twice per command.
- MEASURED in PHPUnit's source (`src/TextUI/Configuration/Xml/Loader.php`, `booleanFromString`):
  the `force` attribute counts only when it reads `true` (any case); `force="1"` is not forced.
- REVIEW (3 reviewers, 2026-10-25): wrapped commands passed unread (`docker compose exec`, `sail`,
  `herd`, `dotenv`, `cross-env`, `php8.3`, options before the artisan command); `.env.testing` is
  loaded without overwriting variables already set, so a value there loses to the environment;
  PHPUnit loads only the first configuration file it finds.

**Decision**:
- **Refuse only** (no approval tool): the developer runs a refused command in their own terminal.
- A database **client** (psql, mysql, mariadb, mysqlsh, sqlite3/sqlite, mongosh/mongo,
  redis-cli/valkey-cli, cqlsh, clickhouse-client, sqlcmd, mssql-cli, usql) is refused when its statement changes data or
  schema, or cannot be read. SQL: comments and quoted text removed (MySQL `/*! … */` kept as code),
  each `;`-separated statement must start with a read keyword (select, show, explain, describe,
  with, values, table, pragma, use, transaction control, a closed list of session `set`s) and carry
  no data- or schema-changing keyword; `SELECT … INTO <table>`, `FOR UPDATE/SHARE`, `EXPLAIN ANALYZE`
  and psql meta-commands other than a closed read list (`\d…`, `\l`, `\conninfo`, …) are refused;
  meta-commands that run a shell or read a file (`\!`, `\i`, `\copy`, `\gexec`, sqlite `.shell`,
  `.read`, mysql `system`, sqlcmd `:r`/`:!!`) are refused. redis by verb (writes, `SORT`/`GEORADIUS`
  with `STORE`, `GETEX` with an expiry, `--eval`, `-x` refused); mongosh by method
  (insert/update/delete/drop/findAndModify/…, `$out`/`$merge`, `require`/`eval` refused); sqlite dot-commands by a closed read list. A statement from `-f`/`-i`/`--file`, `<`, a
  pipe or a variable is refused; a heredoc's statements are read. A bare client (an interactive
  session) passes.
- **Migration, seed, reset, wipe and restore** commands are refused by closed per-tool lists:
  prisma, sequelize, knex, typeorm (and `typeorm-ts-node-commonjs|esm`), drizzle-kit, alembic
  (`upgrade|downgrade|stamp`; `--sql` only prints and passes), flyway, dbmate, goose, atlas,
  node-pg-migrate, db-migrate, golang-migrate, sqlx, diesel, phinx, supabase, `wrangler d1
  migrations apply`, pscale/planetscale deletes, mikro-orm (and `mikro-orm-esm`); the libpq utilities
  `dropdb`, `createdb`, `vacuumdb`, `reindexdb`, `clusterdb`, `dropuser`, `createuser`;
  `mysqladmin`/`mariadb-admin` `drop|create|shutdown|kill|password|reload|refresh|flush-*` and
  replica control (`status`, `ping`, `processlist` pass); Laravel `artisan
  migrate*`, `db:wipe`, `db:seed`, `tinker --execute`; Django (`manage.py`, `django-admin`,
  `python -m django`) `migrate|flush|loaddata|reset_db|createcachetable`, `shell -c`, `dbshell --
  …`, while `sqlmigrate`, `sqlflush` and `migrate --plan|--check` only print and pass; Rails and
  rake: any task that is, or sits under, `db:migrate`, `db:rollback`, `db:drop`, `db:create`,
  `db:reset`, `db:setup`, `db:prepare`, `db:schema:load`, `db:structure:load`, `db:seed`,
  `db:purge`, `db:truncate_all`, `db:fixtures:load` (`db:migrate:redo`, `db:seed:replant`,
  `db:migrate:primary`), except a `:status` task, plus `rails runner|r`; Flask `db
  upgrade|downgrade|migrate|stamp` unless `--sql`; `mysqlimport`, `mongoimport`, `mongorestore`, and
  `pg_restore` with `-d`/`--dbname` (without it, it writes a script). `wrangler d1 execute` and
  `turso db shell` statements go through the SQL reader; `--file`, stdin and pipes are refused;
  `pscale shell` with `--execute` or piped input is refused. Status, list, diff and generate
  subcommands pass.
- **Unwrapping**: the guard reads the command a wrapper runs — `php[version] artisan` (options such as
  `--env` before the subcommand), `python[version] manage.py`, `./manage.py`, `python -m
  alembic|flask|django`, `bundle exec`, `ruby rails|rake`, `flask --app … db`, `docker|podman exec|run`
  and `docker container exec` (global options such as `--context` skipped), `docker compose`,
  `docker-compose` and `podman-compose` `exec|run` (global options such as `-f`/`-p` skipped),
  `kubectl exec --`, Sail (`sail test|dusk|tinker` are artisan; `sail mysql|mariadb|psql|redis|mongodb`
  are the clients; `sail bin <tool>`; any other `sail <program>`), `herd`, `winpty`, `cross-env
  VAR=…`, `dotenv … --` (without `--`, both readings of its options are judged). A command
  through more than eight such wrappers is refused, as too many to read.
- **Consoles fed from a pipe or file**: `artisan tinker|db`, `rails console|c|dbconsole|db`,
  `manage.py shell|dbshell|shell_plus` and `flask shell` reading stdin are refused; typed
  interactively they pass.
- **Containers**: compose `down|rm` with `-v`/`--volumes` (also clustered, `-fsv`), `docker volume
  rm|remove|prune`, `docker system prune --volumes`, `podman system reset`, `docker [container]
  rm|remove` with `-v` are refused, global options skipped.
- **Laravel test run** (`php artisan test|dusk`, `phpunit`, `pest`, `paratest`): fired in a Laravel
  project (`laravel/framework` in a readable composer.json, or an unreadable one, next to an
  `artisan` file), found from the script's own path first and then from the current folder.
  Refused unless the phpunit configuration PHPUnit would load forces (`force="true"`, any case,
  either quote style, any attribute order, comments ignored) a disposable database: a forced
  `DB_DATABASE` of `:memory:` with a forced `DB_CONNECTION=sqlite`, or a forced `DB_DATABASE` whose
  name carries a `test`/`tests`/`testing` word. The configuration is the one named by
  `-c`/`--configuration` (a folder means the files inside it), otherwise the first of
  `phpunit.xml`, `phpunit.xml.dist`, `phpunit.dist.xml` that exists, in the folder phpunit runs in
  (`artisan test`: the project root); one that cannot be read refuses. `.env.testing` does not
  count. Also refused: a forced non-empty `DB_URL`/`DATABASE_URL`; one set in `.env` or
  `.env.testing` and not forced in phpunit.xml; `--no-configuration`; a configuration path from a
  variable; a folder the guard lost track of; `artisan dusk` (it swaps in its own environment
  file). Runs that run no test (`--version`, `--help`, `-h`, `--list-*`) pass. The refusal names the
  lines set without `force="true"` and the two lines to add.
- **Package scripts**: a database command in an npm/composer script is refused like one typed in
  the terminal (ADR-036 reads the scripts). Composer's create-project events count only for
  `composer create-project`; `--no-scripts`/`--ignore-scripts` skip the hooks but not the script
  named on the command line nor npm's `test|start|stop|restart`; a `true`/`false` after an npm-style
  flag is that flag's value.
- **Escaped dollar**: inside double quotes, `\$` (bash) and `` `$ `` (PowerShell) are text, so the
  statement is read instead of refused as built from a variable.
- **Switches**: one hook, one reading. `.rsct.json` `database_guard: false` turns the database rules
  off, `database_test_guard: false` turns only the Laravel test check off; absent, unreadable or
  any other value = on. The file is the nearest `.rsct.json` walking up from `CLAUDE_PROJECT_DIR`,
  or, when the host does not set it, from the folder the tool call reports — not from a folder the
  command `cd`s into. Switching off is the developer's own edit, protected like `disableAllHooks`
  (ADR-028): the edit guard refuses an Edit/Write/MultiEdit of `.rsct.json` (by any spelling of the
  name) that sets either key to false (`rsct_config`), also when the current file is not valid JSON;
  the terminal guard refuses a command that names either key, also written with a unicode escape;
  `rsct_status` reads the switches the same way the hook does, whatever the rest of `.rsct.json`
  says, and tells the developer when one is off. Turning a key back on by editing `.rsct.json` is
  allowed (the edit guard permits it); a terminal command that names either key is refused either
  way, so the developer makes that edit in their own editor.
- **Exact edits**: an Edit or MultiEdit of `.rsct.json` or of a Claude Code settings file whose old
  text is not found exactly in the file is refused, because the guard cannot tell what the edit tool
  would write.
- §C, the §C memory entry and setup 4.V.e say what is refused and who switches it.

**Direction**: stricter. Nothing that was refused passes. Every bash block in `prompts/` still
passes with the database rules on (pinned).

**Alternatives considered**:
- A grant per exact command through a new tool — looser (the agent can write the grant file and
  change `.env` between approval and run).
- The tool runs the database command itself — the strongest, but the server would need the agent's
  shell (Git Bash, PowerShell, WSL) to run arbitrary command lines; left for later if refusing
  proves too strict.
- A second hook registration for the database rules (the first plan) — the same toggle at twice
  the cost per command (package files, aliases and phpunit.xml read twice); replaced by the
  protected `.rsct.json` switch.
- Reading `docker-compose.yml` to learn which database a container test uses — would err towards
  allowing; inside a container only phpunit.xml's forced values count.

- Counting `force="1"` as forced, or a forced sqlite connection without a forced database as
  disposable (both proposed in REVIEW) — looser: PHPUnit does not force on `"1"`, and sqlite without
  a forced database falls back to the project's own `database.sqlite`.
- Accepting `.env.testing` — looser: a variable already set in the environment wins over it.

**What is given up, by name**: a function called inside a SELECT that writes (`SELECT my_func()`)
— a leading-keyword reader cannot tell; an interactive client session (what is typed after it
opens); ORM calls in application code; a script file the agent writes and runs (ADR-028); recipe
and task runners (`make`, `just`, `task`, `turbo`, `nx`) and composer callbacks; database MCP
servers' tools; startup files (`~/.psqlrc`, `my.cnf`); a statement interpolating a shell variable
is refused even when the variable only holds a value (friction, by choice); `COPY … TO STDOUT` and
`EXPLAIN ANALYZE SELECT` are refused (they read, but the guard cannot tell them from writes); a statement is read under every dialect reading (backslash escapes and `#` comments on and off), so a MySQL `#` comment or a backslash-escaped string that holds a write keyword is refused; a
Laravel test database configured only in code, or a `DB_URL`/`DATABASE_URL` set in the real
environment rather than in `.env`; a test database named without a `test` word; a container or
wrapper option that takes a value and is not in the guard's list (the next word is read as the
program); a command handed to a tool as one string (`cross-env-shell`, `make` recipes); with a
workspace filter (`pnpm --filter x`, `npm -w x`, `yarn workspace x`) every workspace's script of
that name is read, not only the filtered one (a refusal the developer may not expect, never a
pass); an application command that deletes rows without a migration/seed verb the per-tool lists
name (`php artisan model:prune`, `queue:flush`); an inline `DB_URL=…`/`DATABASE_URL=…` written on
the command line before a Laravel test run (an environment value, like one exported in the shell);
a migration tool invoked as a relative `.ps1` through the PowerShell call operator (`& .\x.ps1`); a
`.rsct.json` changed by a program that does not name the key (detected by `rsct_status`, not
refused).

**Consequences**: `tests/unit/database-guard.test.ts`, `database-laravel-test.test.ts`,
`database-switches.test.ts`, the prompt-block test now run with the database rules on, a named
mutant per rule. A project keeps the old guard until `/rsct-setup` refreshes `.rsct/scripts/`;
§C and the memory entry update through setup 4.3b like any rule change.

---

### ADR-039 — The commit secrets scan reads exactly what git will commit, and a read that fails refuses the commit (2.23.0)
**Status**: active. Extends INV-6 (the secrets scan).
**Tags**: gates, secrets, git, cross-os

**Context**: MEASURED on `main` @ `148f108` (2.22.0), git 2.45.1.windows.1, throwaway repositories.
- `getStagedDiff` ran `git diff --cached --no-color -U0`, which repository config and attributes
  can change. A staged `.gitattributes` marking the file `-diff`, a file with a NUL byte (git calls
  it binary), a `textconv` driver, `diff.external` in `.git/config` (empty output) or
  `GIT_EXTERNAL_DIFF` each produced a scan with zero findings, and the commit went through with no
  override.
- `diff.relative` and `diff.mnemonicPrefix` changed which files and which names the scan saw.
- The parser took an added line whose text starts with `++` for a file header, dropped the current
  file, and stopped scanning the rest of it.
- A git error, a timeout or an output over 16 MiB returned `null`, and the caller scanned an empty
  string.
- The key/value pattern backtracked quadratically on a long run of identifier characters: 40k
  characters took about 0.9 s, 256 KiB about 42 s, synchronously.

**Decision**:
- Every diff the secrets scan reads runs `git -c core.fsmonitor= -c diff.relative=false diff
  --no-color -U0 --text --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/
  --ignore-submodules=none`, on the staged changes (`--cached`), the working tree, or the two tree
  ids the commit records (ADR-040).
  - `diff.relative=false` is set through `-c` rather than `--no-relative`, which needs git 2.28 and
    exits 129 on an older git.
  - `core.fsmonitor` is set empty, which turns it off on every git version (an empty value is
    accepted both before and after git 2.36 changed what the setting means; measured on git 2.43
    and 2.45, older versions from git's source).
  - The read is streamed line by line into the scanner, so its size has no cap; it is bounded by a
    120 s time budget.
- File headers are recognised only outside a hunk: the hunk header's counts decide what is content.
  Each line loses its NUL bytes and one trailing carriage return before matching, so UTF-16LE text
  and lines stored with CRLF are read. A C-quoted path is decoded.
- `gitRepoStatus` tells a folder git definitively calls "not a git repository" (nothing to commit,
  an empty scan) from any other answer. A read that fails refuses the commit (`secrets_unreadable`,
  `staged_paths_unreadable`) and says to split the commit or commit by hand. `rsct_check_secrets`
  reports the failure in `read_error` instead of "no findings".
- The key/value pattern matches an atomic key run from the first letter of a run only. A test
  compares its matches with the previous pattern on 60,000 seeded lines plus hand-written shapes,
  and checks that the time grows linearly.
- The staged path list (`--no-renames`) carries both sides of a rename. The range reader keeps
  `--diff-filter=d`, because deleted files cannot be swept.

**Direction**: stricter. Every input that produced zero findings now produces the findings git
would commit, and every read that failed now refuses.

**What is given up, by name**:
- Content that lives outside the repository is not scanned: Git LFS and git-annex store a pointer.
- A file encrypted on the way in (git-crypt) is scanned as ciphertext.
- With `--text`, a genuinely binary file is scanned as bytes; a credential-shaped byte run can raise
  a false finding, which the developer answers in the dialog.
- `secrets_extra_patterns` are the developer's own regexes and are not bounded.

**Consequences**:
- `tests/unit/secrets-scan.test.ts`: the parser, normalisation, quoting, the seeded equivalence and
  the linear-time ratio.
- `tests/unit/secrets-git-reads.test.ts`: each blind spot above in a real repository, every refusal
  path, and the real-repository read that the injected git executor does not replace.

### ADR-040 — The commit dialog shows every exception it is asked to approve, and the commit is exactly what was approved (2.23.0)
**Status**: active. Extends ADR-031 (dialog text order).
**Tags**: gates, dialog, commit, secrets, contracts

**Context**: MEASURED on `main` @ `148f108` (2.22.0), the real `requestCommitHandler` with the
dialog captured.
- The commit dialog showed the branch, fixed advisories, the repository line and the message.
- Branch protection, the secrets scan and the contract gate ran after the developer answered. The
  agent put `override_protected_branch`, `override_secrets_check` and `override_contract_surface`
  into the `dev_approval` it sent.
- A staged secret plus a pre-filled override produced one generic dialog and `committed`. Without
  the override, the dialog was shown and answered, and the commit was refused afterwards.
- A file a git hook staged during the commit was not reported.

**Decision**:
- Before any dialog, `rsct_request_commit` computes the protected-branch check, the secrets scan
  (ADR-039) and the contract surfaces. A check that needs an exception the request does not carry
  is refused before a dialog opens. The token path carries no exceptions, as before.
- The dialog shows, framework lines first:
  - the protected branch;
  - each secret finding as `"file":line — rule` (never the value), up to 10, with the full list in
    `.rsct/reports/commit-secrets-<sha16>.md`;
  - the contract surfaces and their declared consumers, up to 10 of each, with the full lists in
    `.rsct/reports/commit-contracts-<sha16>.md`;
  - an inactive contract gate.
  Then the agent's reason for each exception, quoted and flattened, then the commit message, last.
  A commit with nothing to approve beyond itself shows the same dialog as before, apart from the
  inactive-contract-gate line, which used to be a hint only.
- The staged tree (`git write-tree`), HEAD and branch are recorded before the dialog (or token).
  The secrets scan and the contract paths read that recorded tree against HEAD's tree (the empty
  tree for a first commit), so what is scanned is what was recorded. The same three values are
  read again right before `git commit`, after the existing sweep and dead-code re-checks; anything
  different refuses (`staged_changed`). A state that cannot be read refuses
  (`staged_state_unreadable`); a `write-tree` that finds `index.lock` is retried for about a
  second first.
- The branch is read from HEAD's symbolic ref. MEASURED: `rev-parse --abbrev-ref HEAD` fails on a
  branch with no commit yet, so the branch was unknown there and the protected-branch check did
  not apply. A first commit on a protected branch now needs the exception like any other commit
  there. The recorded branch must be the one the protection check and the dialog used; a branch
  switched in between refuses (`staged_changed`).
- After `git commit`, a commit whose tree or parent differs from what was approved returns
  `committed_with_drift`. RSCT scans the difference, and the hints and the audit log
  (`request_commit.tree_drift`) name the changed paths, how many secret findings they carry, and
  the command that undoes the commit (`git reset --soft HEAD~1`, or `git update-ref -d HEAD` for a
  first commit). Code files a hook changed stay under the existing `review_drift` lock; every
  changed path is reported. A commit RSCT cannot read back is `committed_with_drift` too, and so is
  a commit that lands with HEAD on another branch than the approved one (a hook that switched it;
  `request_commit.branch_drift`).
- When `git commit` fails and HEAD moved or the branch changed meanwhile, the hints and the audit
  (`head_moved_to`, `head_ref_now`) say so and point at the commit to check before any push. The
  approval is recorded as used and a plan token's action is not refunded.
- When a report under `.rsct/reports/` cannot be written, the dialog shows the whole list instead
  of the first 10; a dialog over its size limit is refused, as every dialog is.
- `rsct_plan_authorize`, `rsct_request_merge` and `rsct_request_rebase` keep refusing a branch
  with no commit yet, as they did while its name could not be read.

**Direction**: stricter. The developer now sees in the dialog every exception the agent asks for,
the commit is refused if the staged tree, HEAD or branch moves after the approval, and a commit
that a hook changed is reported.

**What is given up, by name**:
- Git hooks still run on the commit, and what they change is reported after it
  (`committed_with_drift`).

**Consequences**:
- `tests/unit/commit-dialog-exceptions.test.ts` covers, with real git:
  - the dialog lines, the overflow reports for secrets and contracts, and refusal before the
    dialog;
  - staging, a HEAD move and a branch switch while the dialog is open, a branch that differs
    from the one checked, a detached HEAD;
  - the first commit on a protected branch;
  - a hook that adds a file with and without a secret, and the undo hint (also on a first
    commit);
  - a hook that makes its own commit (and the approval it used), a hook that switches the branch,
    a commit RSCT cannot read back, a failed commit that leaves HEAD alone;
  - a report that cannot be written;
  - a formatting hook on a non-code file that does not lock later commits;
  - a hook that changes nothing.
- `tests/unit/secrets-git-reads.test.ts` covers the tree scan, the empty tree, the
  `index.lock` retry, and that fsmonitor stays off.

### ADR-041 — The agent cannot add, change or remove any env entry in Claude Code settings (2.23.0)
**Status**: active. Extends ADR-028 (the settings write guard).
**Tags**: gates, hooks, settings

**Context**: READ on `main` @ `148f108`.
- The settings write guard refused only a fixed list of `env` keys (`NODE_OPTIONS`, `PATH`,
  `BASH_ENV`, `LD_*`, …); other keys passed.

**Decision**:
- In `.claude/settings*.json`, every agent add, change or removal of an `env` entry is refused.
- The same applies when the write leaves the file unreadable with an `env` block in it.
- The per-key list is gone. An `env` block that the write leaves exactly as it was passes.

**Direction**: stricter. A developer who asks the agent to set an env value now edits the file by
hand.

**What is given up, by name**:
- The guard is a hook: it reaches a project only through `/rsct-setup`.

**Consequences**: `tests/unit/settings-write-guard.test.ts` covers every env case. Two earlier
assertions said an ordinary env key and an env removal were allowed; by this decision they are now
refusals.

### ADR-042 — Every integration dialog shows what it approves, and RSCT reads git through one launcher (2.24.0)
**Status**: active. Extends ADR-040 (the commit dialog) to push, merge and rebase; extends ADR-039.
**Tags**: gates, dialog, secrets, git

**Context**: MEASURED on `main` @ `9c44851` (git 2.45.1 Windows, 2.43.0 WSL):
- `rsct_request_push`, `rsct_request_merge` and `rsct_request_rebase` opened the dialog first and
  read `override_protected_branch` after it; the dialog never showed the exception. Push scanned
  nothing for secrets.
- `git replace` of a staged blob made the commit scan read the replacement (`+nothing`) while the
  commit stored the real secret. A content merge through a replaced blob wrote the replacement's
  content.
- `remote.<name>.pushurl` sent a push to another repository while the dialog said `origin`; with two
  push URLs `get-url --push` printed one and the push reached both. `push.followTags` sent a tag and
  `push.pushOption` reached the remote without the dialog showing either.
- `git log -p` is changed by `log.showRoot` (the root commit's diff disappears) and `format.pretty`
  (it can print a fake hunk header). The diff scanner never opened a combined (`@@@`) hunk.
- On a detached HEAD, and with HEAD pointing at `refs/remotes/*`, `readGitState` named a branch, so
  the refusals for a missing branch never fired.
- Some RSCT git reads did not turn the file-system monitor off.
- With `diff.interHunkContext` and `diff.suppressBlankEmpty` set, git joined nearby hunks of the
  commit scan's diff and printed a blank unchanged line as an empty line; the scanner closed the
  hunk there and skipped the added lines after it (`rsct_request_commit`, `rsct_check_secrets`).

**Decision**:
- **One launcher.** `lib/git-launch.ts` is the only place in the server and hooks that starts git;
  it adds `-c core.fsmonitor=` and `GIT_NO_REPLACE_OBJECTS=1`. `tests/unit/git-launch.test.ts` fails
  if a source file passes a literal `git` to a process start. The gate reads also set
  `diff.interHunkContext=0` and `diff.suppressBlankEmpty=false`, and the scanner reads an empty line
  inside a hunk as an unchanged one.
- **Checks before the dialog, exceptions in it.** Push, merge and rebase refuse before any dialog a
  request that lacks the override a check needs, a HEAD with no branch, and an armed `review_drift`.
  The dialog lists each exception and the `pre_merge_ack` answers before the framework footer; what
  the agent wrote (reasons, ack note) comes after it (ADR-031). Shared lines live in
  `lib/gate-exceptions.ts`.
- **Each commit is scanned on its own.** `git rev-list` piped into `git diff-tree --stdin -p --cc
  --root` (plumbing: byte-identical under 15 diff/log/color settings). For a merge commit only the
  lines every parent lacks count. Findings name their commit.
- **Push.** Commits on `refs/remotes/<remote>/*` are skipped when every push URL names the fetch
  URL's repository (host, explicit port and path, case kept; an scp-style absolute path differs from
  a home-relative one) and no other remote is named `<remote>/…` (in any letter case); otherwise
  the whole history is
  read; the secrets scan asks the remote nothing. What the push sends must peel to a
  commit. Every push URL and push option is shown in full, URLs with credentials masked, and the
  push URLs are read again after the dialog (`push_url_changed`). A destination other than the
  pushed branch is shown as its full ref.
  `--no-follow-tags`; `--recurse-submodules=check` when the effective config would push or check
  submodules, `=no` otherwise (never weaker than the user's `check`); `-c push.pushOption=` plus each
  configured option after the last empty value, shown and sent explicitly.
- **Merge and rebase** pin the source to its commit and run git on it (merge with the usual merge
  message); a source that moved, or a HEAD on another branch or commit, after the dialog refuses
  (`source_moved`, `target_moved`). They scan what the operation brings before the dialog and what
  it wrote after it; a finding the dialog did not show arms `review_drift` with its paths and the
  finding labels, which the REVIEW that releases the lock lists in a forced dialog. A squash only
  stages; `rsct_request_commit` scans it when it commits it. A finding counts
  as already approved only when its whole line matches (a hash kept in memory, never written).
- **Commit.** A commit that lands while `git commit` reports a failure is checked as one that
  succeeded. The REVIEW sweep of a commit reads the staged tree recorded for the approval.
- **Branch.** A branch is named only when `symbolic-ref HEAD` is `refs/heads/*`.
- **Other dialogs.** The `rsct_phase_code_start` bypass dialog shows each bypass's real state and
  records the approval once the start succeeds. A dialog whose approval looks auto-generated says so
  at the top. The V and REVIEW complete dialogs list each finding with its proposed action.

**Direction**: stricter.

**What is given up, by name**:
- A ref the agent writes into `refs/remotes/<remote>/` (`update-ref`, `fetch . x:refs/remotes/…`)
  hides the commits it reaches from the push scan — the same ref-write limit as ADR-028.
- A push whose push URL names another repository than the fetch URL reads the whole history; in a
  repository with secret-like test data that asks for `override_secrets_check`.
- Commit and tag messages are not scanned.
- Content resolved by hand during `git rebase --continue` is outside RSCT; the push scan reads it.
- The window between recording the staged tree and `git commit` stays; a change there is reported
  as `committed_with_drift`.
- `rsct_request_push` needs git 2.7 or newer.

**Consequences**: `--no-follow-tags` changes a release flow that relied on `push.followTags`: tags
are pushed on their own. A submodule commit published only through a tag refuses a push whose
config checks submodules. A merge through RSCT records the message git writes by default for a
branch (without `merge.log` or `merge.suppressDest`).

### ADR-043 — RSCT's schemas import `zod/v3`; the package is zod 4 (2.24.0)
**Status**: active.
**Tags**: dependencies, schemas, security

**Context**: MEASURED on `release/2.24.0` @ `9f8f392`:
- GHSA-mrhx-c7xc-m3w5 covers zod below 4.6.6, with no 3.x fix. The MCP SDK imports `zod/v4`, and
  that code (`handleArrayResult`, without the 4.6.6 `capSize` check) is in `dist/index.js` of every
  published 2.x release. The hook bundles carry no zod v4 code.
- zod 4.6.7 still ships the v3 API as `zod/v3`. Its ESM code differs from 3.25.76's only in
  `ZodError.format()`/`flatten()`, the emoji regex and the `__proto__` skip in intersections, none
  of which `src` calls.
- With zod 4.6.7 and `zod/v3` imports, the old and new servers gave the same tool list (40 tools)
  and byte-identical answers to 13 valid and invalid calls over stdio, zod's error text included.
  The one difference: arguments with an own `constructor` key, refused by the SDK before and by
  RSCT's strict schemas now; an own `__proto__` key behaves the same in both.

**Decision**: the dependency is zod 4.6.7 or newer; every `src` file imports `zod/v3`.
`zod-v3-imports.test.ts` refuses any other zod specifier, since `tsc` accepts a bare `zod` import
in these files without error and it would switch them to v4 behaviour.

**Direction**: neutral for the gates (same schemas, same refusals); stricter for the bundle (the
patched v4 core).

**What is given up, by name**: moving the schemas to the v4 API is left for a later release; the
`zod/v3` path stays only while zod ships it.

**Consequences**: a zod release that drops `zod/v3` fails the typecheck and the build, not at run
time.

### ADR-044 — Integration dialogs list the programs git runs; the contract gate reads every source; the edit and terminal guards refuse hooks, git programs and Claude Code command settings (2.24.1)
**Status**: active. Narrows ADR-030's named limit "hooks the agent writes" for the editor tools and the terminal guard's git commands, and the #73 boundary pin (Decision 5).
**Tags**: gates, hooks, terminal, universe, contracts, settings, cross-os

**Context**: MEASURED on git 2.45.1 (Windows), 2.43.0 (WSL) with RSCT's own git calls in throwaway repos:
- `git commit -m` runs pre-commit, prepare-commit-msg, commit-msg, post-commit, post-index-change and
  reference-transaction; a merge runs pre-merge-commit and post-merge; a rebase runs pre-rebase,
  post-checkout, post-commit and post-rewrite (the apply backend also the applypatch hooks); a push runs
  pre-push, and for a remote that is a local path that repository's own receive hooks run on this machine.
  On Windows git also runs `<hook>.exe`; `core.hooksPath` moves the folder.
- Configured programs ran inside those calls: clean/smudge filters (also on `commit -m`), merge drivers,
  `gpg.program`, `remote.<name>.receivepack`, `core.sshCommand`, a `<scheme>::` or unknown-scheme
  transport helper; the push coverage dry run ran transport programs before any dialog.
- Claude Code 2.1.173 (docs and `claude mcp list` with an isolated config): MCP precedence on one name is
  local → project → user; `enableAllProjectMcpServers` starts an unapproved `.mcp.json` server; approval is
  by name; hooks, `statusLine`, `apiKeyHelper` and other keys run commands; skills, commands and agents can
  carry hooks, and skills/commands run `` !`…` `` lines before their text reaches the model.
- The contract gate read the universe working tree only, through the first candidate folder found, and the
  `.rsct.json` fields of the folder passed as `project_root`.

**Decision**:
1. Commit, push, merge, rebase and squash list, before the dialog, every file in the hooks folder git runs
   (`.sample` excluded; a relative path git prints is read from the real project folder, not a link to
   it) and every configured key that runs a program, with origins; for a merge, rebase or squash, the
   hooks it brings into a hooks folder kept in the work tree, in the version git will run (the
   operation replaces the file before git runs it); and for a push to a
   local path that repository's own (each under its own git folder, found in git's order, where the
   first regular file is read as a gitfile whatever its name, with a relative `core.hooksPath` read
   from the remote's git folder, where push hooks run; another user's home `~name` or a relative
   `file://` URL is refused); credentials in URLs are masked and a shell credential helper is shown by its length. An audit baseline per git folder (identities are
   hashes of name and value or content) marks what is new or changed since the last approved call; a
   missing baseline makes everything new. The list is read again right before git runs (`programs_moved`);
   a read that fails refuses (`programs_unreadable`); a plan token never covers a new entry
   (`programs_changed`); the push coverage dry run runs only when nothing listed is new.
2. The contract gate (commit and V, one function) reads every `.rsct.json` from the project root to the
   repository top, in the working tree and at HEAD, at their strictest; the resolved universe and the one
   recorded at the last approved commit; and in each its working tree, HEAD and fetched upstream. A
   contract fires when any source matches. The dialog lists disagreements and what changed since the last
   approved commit (`universe.baseline`): roots, gate mode, app names, history that moved backwards or no longer resolves, a branch switch, contracts gone, changed or no longer readable; a plan token never covers a change (`universe_changed`).
3. The edit guard, before the project is read (a malformed `.rsct.json` no longer turns it off), refuses
   the editor tools on git folders (by name and by content, so a folder moved by `--separate-git-dir` is
   covered), git configuration files, a project's `.rsct/` state and its configured audit log, a write that leaves a `.rsct.json` the server rejects or changes its `audit` key; whole files that register or approve MCP servers or carry
   managed settings or plugins; any hook entry or command key in `.claude/settings*.json`; hooks and `!`
   lines in skills, commands and agents, and an agent's `mcpServers` (Claude Code starts inline servers
   with the agent). A front matter change that holds a backslash (a YAML escape can spell a key) or a
   front matter with no closing line counts as one that names them. Names are compared case-folded on
   every OS, NTFS suffixes removed.
4. The terminal guard refuses `git config` writes in sections whose keys run programs, `git init`/`clone`
   that plant hooks or configuration, and remotes that name a transport helper.
5. The #73 boundary keeps its purpose: the server never reads, resolves or writes Claude Code's host
   configuration — the installer and the `claude` CLI own it, and a host-config reference reachable from a
   tool call would be a machine-wide side effect. The edit guard names `.claude.json` and the two approval
   keys only to refuse agent edits; the pin allows exactly those lines and still forbids every other
   reference. The pin
   (`tests/bash/script-install.test.ts`) also checks that the file holding that refusal list (`settings-write-guard.ts`) reads no home folder or environment and writes nothing, and that `src/index.ts` never loads it.

**Direction**: stricter everywhere. New refusals: the reject kinds above; edits and git commands listed.

**What is given up, by name**: a script the agent runs and a shell write stay given up (ADR-028); keys Claude Code adds later are not on the list until
a release adds them; the first read of the programs list and of the universe trusts what it sees and asks
the developer in a dialog.

**Consequences**: the first plan-token commit after the upgrade is refused once (`programs_changed`, and `universe_changed` in a multi-repo project) until one commit with a per-action approval records both; the developer adds MCP servers, plugins, hooks and command keys
in their own editor; the guards are hook scripts, so they reach a project through `/rsct-setup`.

### ADR-045 — The hook versions a merge or rebase runs, every .rsct folder, CLAUDE_CONFIG_DIR in the edit hook, and planting names in every shell unit (2.24.2)
**Status**: active. Narrows ADR-044 Decision 1 (its "in the version git will run" held only for a hook
the incoming side alone changed), Decisions 3 and 4, and the #73 pin (ADR-044 Decision 5).
**Tags**: gates, hooks, terminal, universe, contracts, settings, cross-os

**Context**: MEASURED on git 2.45.1 (Windows) in throwaway repositories:
- a merge ran `post-merge` from the version on disk after the merge: the incoming version when only
  the incoming side changed the hook, HEAD's when only HEAD changed it, a merged file when both did;
- a plain rebase ran `post-checkout` from the upstream's version, then `post-commit` from each replayed
  commit's version; over a branch holding a merge it replayed the commits in a line and ran a version
  that is in no commit;
- `git merge-base --all` exits 1 with no output on unrelated histories and 128 on a bad name;
- with `submodule.recurse` set, the push coverage dry run recursed and ran a submodule's `pre-push`
  before any dialog (git does not pass `--no-verify` down); `--recurse-submodules=no` stopped it;
- the global `rsct-mcp` is an npm link to `~/.rsct/mcp-server`, and on Windows its launchers are
  plain files (`rsct-mcp`, `.cmd`, `.ps1`; PATHEXT also finds `.bat`, `.com`, `.exe`);
- Claude Code 2.1.173 writes `.claude.json` into the folder `CLAUDE_CONFIG_DIR` names; its documentation
  says hooks inherit Claude Code's environment (REPORTED);
- the terminal guard matched planting variables only in the top-level command text: a package script
  that ran `GIT_TEMPLATE_DIR=… git init` passed, and so did names split by quotes or escapes.

**Decision**:
1. The programs list knows the operation. A merge or squash compares each hook at the merge bases
   (none on unrelated histories), HEAD and the incoming commit: one only the incoming side changed is
   listed in that exact version; one only HEAD changed is not listed as brought (git runs the version
   on disk, already listed as a hook file); one changed on both sides, that differs between merge
   bases, or that git may fill with content moved in from another file or folder, is listed as merged
   while git runs, its content not known before. Renames are not guessed (git pairs them differently
   from `git diff -M`, follows folder renames and replays a rebase commit by commit): a hook added on
   the side that deletes a file the other side changed, or a file the other side adds to a folder this
   side moved out of, counts as moved in. A rebase also lists each version the replayed commits carry
   (one `git log`), and lists a hook as merged during the rebase when the upstream changed it (even
   back again), a merge sits among the replayed commits, or content may move into it.
   The hooks folder is read one path part at a time, in any letter case where git ignores case, and
   as written when it is a tracked link; a folder the incoming side changes is listed. With
   `merge.autoStash` or `rebase.autoStash` on, each tracked hook is also listed as committed at HEAD.
   A merged entry's identity follows HEAD and the incoming commit.
2. The editor tools are refused on every `.rsct` path component, the home one included, on any file
   whose name stem is `rsct-mcp`, and on a `node_modules/rsct-mcp` folder; each path is judged as
   written and as its real path.
3. The edit hook reads `CLAUDE_CONFIG_DIR` from its environment and the settings, plugin, hooks, skill,
   command and agent judges treat that folder like a `.claude` folder: an empty value counts as unset,
   a relative one resolves against the hook's folder and the project folder, a `~` one is read as
   written and in the home folder. The #73 pin allows exactly that one line in `edit-scope-hook.ts`
   and checks that `src/index.ts` never loads that file: the server still never reads host
   configuration.
4. The terminal guard looks for planting variables in every shell unit `git init` or `git clone` runs
   in (the command, nested shells, `eval` texts, package scripts), as written, as its lexer decodes
   them (keeping command breaks), and in PowerShell with quoted string joins collapsed and `*-Item`
   calls into `Env:` read per statement; `git init-db`, `gh repo clone` (and `fork`/`create
   --clone`, and options gh passes on), `scalar clone` and `git-init` get the same check. In bash it
   refuses such a unit when part of a git or home folder variable name is glued to a variable, a
   substitution, or a brace or glob pattern, and when `read`, `for`, `select`, `printf -v` or a
   declaring builtin sets a home folder variable. Every pattern runs in linear time. A package script
   is judged again under each command that runs it, a script that runs itself included.
5. The contract gate resolves each `.rsct.json` against the project folder as written and its real
   folder, reads the universes both find, and the dialog says when they differ.
6. The push coverage dry run passes `--recurse-submodules=no`.

**Direction**: stricter everywhere. One dialog line goes: a hook only HEAD changed is no longer listed
as brought by a merge (developer OK: that version never runs, and the version that runs stays listed
as a hook file). A rebase keeps listing it.

**What is given up, by name**: the limits ADR-028 and ADR-044 name stay as they are.

**Consequences**: an agent edit under `~/.rsct` or to an `rsct-mcp` launcher is refused in a project with
the edit hook — update the server with the installer; the guards are hook scripts, so they reach a
project through `/rsct-setup`.

### ADR-046 — V findings say what they found; contracts touched are readable outside V; the contract fact is raised at two points on purpose (#79, #54, 2.25.0)
**Status**: active
**Tags**: v-phase, premise-check, blast-radius, contracts, knowledge

**Context**: MEASURED on `main` @ `f85f301` (2.24.2):
- the decisions and anti-decisions parsers read the shipped `### #1 — <TODO: name>`,
  `### ADR-001 — <TODO: name> (…)` (status active) and the anti-decision example `### AD-003 — …`
  as entries, so a fresh project's premise check matched placeholders and a fictional example;
- a `conflict` finding named the top-scored match, while the conflict came from any match with
  negation language — it could name a decision that says nothing against the claim;
- an anti-decision hit hid the decision the claim matched;
- the score of a premise finding was only in the tool result, so the #79 field data (317 findings,
  two real pt-BR corpora) had to be read from session transcripts;
- a declared path the walk cannot key on (a JSON file, a file outside the root) got its importers
  listed next to "the importer set is UNAVAILABLE … no declared path is analyzable";
- `rsct_get_topology` read only the universe's working tree, with one app name, while V and the
  commit gate read HEAD, working tree and upstream for every `.rsct.json` app name;
- Node's `readdirSync` returned the shipped lowercase knowledge names in the same order on NTFS and
  ext4, so the order of the `forgotten` prompts was stable by accident, not by code.

**Decision**:
1. Both parsers skip a block only when it equals one of the three blocks the templates shipped —
   the `#1` and `ADR-001` placeholders (one shipped version) and the anti-decision example (identical
   in every shipped version) — compared after removing CR, with the entry number ignored so a copied
   skeleton is skipped too. Any real text, in the title or the body, keeps the block an entry (the
   REVIEW measured that a rule on `<TODO:` titles and placeholder-shaped lines hid real text). The id
   counters behind the "ids present, none parsed" warning ignore skipped blocks and the numbering
   line the templates shipped before 2.7.2 (`Numbering: AD-001, AD-002, ...`). The template
   example's id is `AD-EXAMPLE`, which no parser reads.
2. A `conflict` finding names the matching decision that carries the negation; an anti-decision hit
   also names the decision the claim would be charged with without it (the negation match, else the
   top match). One finding per claim, same severities.
3. `verification.finding` records `score`, `shared_tokens`, `match_count` and `claim_index` for
   premise findings, and `verification.start` records `claims_count`. Never the claim text.
4. The `forgotten` prompts are taken in name order by code. A knowledge prompt, and the architecture
   overview prompt, say in their detail when the file is still the untouched template: its body (the
   bytes after the first line, CR removed) matches its own `RSCT-GENERATED` `sha256-body` (the last
   one on the line, as the setup's `sed` reads it), the same test `/rsct-setup` uses to decide a file
   was not edited. A file above 4 MB gets no claim. Titles and evidence are unchanged, so the
   findings baseline is unchanged; every prompt is still raised and answered.
5. The walk hint names the declared paths that are not files it can key on but still have
   importers: those importers are listed and are a lower bound. "UNAVAILABLE" stays for the paths
   with none, and "no declared path is analyzable" only for a walk that found nothing.
   `walk_coverage`, `uncovered_seeds` and the importers are unchanged.
6. `rsct_get_topology` takes optional `paths` and answers which contracts they touch through the
   same contract reading V and the commit gate use. It never records the universe baseline (only an
   approved commit does), so the commit dialog keeps comparing against the last approved commit.
   A folder is reported as a folder to list files in (surfaces match files) and a path outside the
   root as such; no universe reads "contracts do not apply"; no `app.name` or an unreadable
   `contracts.json` reads UNKNOWN.
7. The contract fact is raised at two points on purpose, and asymmetrically. V raises a
   `contract-surface` finding for any project with a linked universe (`always: true`): the plan-level
   early warning, answered like every finding. The commit gate refuses only in a confirmed multi-repo
   project: the code-level gate, with its own exception in the commit dialog. A project with a
   universe that is not multi-repo gets the warning and not the gate.

**Direction**: stricter or neutral. Nothing a real decision raised stops being raised; what stops is
what the shipped placeholders and the template example raised, which are not decisions. Item 1 also
makes a malformed real id visible where the example used to hide it.

**What is given up, by name**: the premise check still raises one finding per claim that shares two
words with any entry (AD-009); importers in file types the walk does not read stay invisible, and
the hint says so; the topology answer is a contract view, not an import graph.

**Consequences**: `/rsct-setup` updates the knowledge templates a project never edited (the example
id and the `rsct_check_premise` sentences changed); an edited `anti-decisions.md` that still holds
the old example keeps it, and the parser skips it. The server changes reach a machine through the
installer.

### ADR-047 — The Linux dialog reads no GTK settings files from the user's folders; glob matching runs in linear time (2.25.1)
**Status**: active
**Tags**: gates, dialog, linux, cross-os, globs

**Context**: MEASURED in throwaway containers (a virtual display, the RSCT's own zenity call), on
Ubuntu 22.04 and Debian 12 (zenity 3, GTK 3), Ubuntu 24.04 and Fedora 39 (zenity 4, GTK 4):
- zenity 3 reads GTK settings files from the user's configuration folders (`XDG_CONFIG_HOME`, and
  any user folder listed in `XDG_CONFIG_DIRS`), and a user theme stylesheet; zenity 4 read neither in
  the tested cases;
- with `XDG_CONFIG_HOME` set to a path that cannot exist and `XDG_CONFIG_DIRS=/etc/xdg`, zenity 3
  reads none of them and the dialog opens normally, with no new error output;
- `GTK_THEME=Adwaita` makes zenity 3 use GTK's built-in theme but changes the theme zenity 4 loads,
  so it is right for one version and wrong for the other; an empty `GTK_THEME` leaves zenity 4 on its
  default theme;
- `zenity --version` prints its version reliably when a display is present (3.42, 3.44, 4.0.x), in
  16–106 ms.
Separately, `globToRegex` built a backtracking regular expression, and some long globs were slow.

**Decision**:
1. `runLinuxDialog` gives zenity `XDG_CONFIG_HOME=/dev/null/rsct` (a path that can never exist, so
   nothing is created), `XDG_CONFIG_DIRS=/etc/xdg`, and empty `GTK_MODULES`, `GTK3_MODULES` and
   `GTK_THEME`. The full path, the text passed as data and the exit-code mapping are unchanged.
2. Before the dialog, `zenity --version` runs with the same values; only a major version 3 sets
   `GTK_THEME=Adwaita`. Version 4 or an unknown version keeps it empty.
3. `globToRegex` compiles the glob into tokens and matches by simulating every position at once, in
   time proportional to the path length times the glob length, after a check of what any match needs
   (the literal prefix and suffix, and the literal runs in order) that keeps bulk matching close to
   its former cost. The semantics are those of ADR-015, proved by a comparison with the previous
   regular expression on 40 000 random globs and paths.

**Direction**: stricter. The dialog reads less from the user's account; glob answers are unchanged.

**What is given up, by name**: the dialog may not follow a custom desktop theme or the user's text
scaling; the limits ADR-027 and ADR-034 name stay as they are.

**Consequences**: the edit guard is a hook script, so the new matcher reaches a project through
`/rsct-setup`; the dialog change reaches a machine through the installer.

### ADR-048 — Decisions bound to code: an optional "Applies to" line adds visibility in V and the REVIEW (#152, 2.26.0)
**Status**: active
**Tags**: v-phase, review, decisions, premise-check, globs

**Context**: MEASURED on `main` @ `f80b22d` (2.25.1):
- a decision reached V only through `rsct_check_premise`, which matches the plan's words against a
  title and a 3-line excerpt; nothing tied a decision to the files it governs, so a change to those
  files could pass V and REVIEW without the decision being shown;
- with the shipped parsers, an `**Applies to**` line inside the excerpt pushed out a `Never …` line
  and turned a premise check from `conflict` into `requires_revision`; in an anti-decision it pushed
  out the fourth excerpt line;
- the REVIEW of this release measured the opposite risk: dropping the line from the scored text
  would lose the words of a line a project already had (`- **Applies to:** payments, ledger` took an
  anti-decision hit from `conflict` to `proceed`);
- the REVIEW sweep's file list holds code files only; `readTouchedPaths` holds every touched file,
  deleted ones included, repo-relative;
- `HEAD:<path>` is repo-relative, so a project in a subfolder reads HEAD at its prefix;
- no reader parses universe decisions (`universe-content.ts` reads `docs/governance` sections).

Corrects ADR-047's Context: before 2.25.1, zenity 4 did read the user's GTK 4 style file
(`gtk-4.0/gtk.css` under the configuration folder), measured as one parse error before the fix and
none after; ADR-047's decision covers it.

**Decision**:
1. Decisions and anti-decisions may carry `**Applies to**: <glob>, <glob>` (also `**Applies to:**`,
   with an optional `- `, `* ` or `+ ` bullet, in any case). The line binds only when every comma item
   is a path token (backticks removed, no whitespace); otherwise it binds nothing and stays in the
   entry's text. Globs are relative to the project root and use the phase-scope matcher (ADR-015),
   built once per glob. Refused and reported: absolute paths, `..` segments, more than 256
   characters, more than 4 `*` in one segment, braces, control or invisible characters, globs past 64
   on one entry. A repeated `**/` is collapsed. A near miss (`__Applies to__:`, a table row, a quote,
   a numbered item, `Applies-to`) is reported as not read.
2. A binding line stays out of the excerpt, through the one reader that decides binding, so the
   excerpt keeps the lines it holds without it; the premise check also scores the line's own words
   with the title and the excerpt, so it matches everything it matched before 2.26.0, a line a
   project already had included.
3. V reads the decisions at HEAD (at the project's prefix) and in the working tree, and joins them.
   A decisions file, or a folder above it, that is a link or not a regular file at HEAD makes the
   HEAD side unreadable, never missing. Declared paths outside the project are dropped; each
   declared path is tested as written, with `/` appended, and expanded to the files under it
   (`git ls-files --cached --others --exclude-standard` under the prefix; without git, a disk walk
   that skips only `node_modules` and `.git`). The decisions whose globs match raise ONE `gap`
   finding, `address-now`, evidence `measured`, emitted after every other finding so no earlier id
   moves; its detail names every id. Trivial and small tiers raise none.
4. The REVIEW matches the touched files under the project's prefix, prefix stripped, with no root —
   never absolute paths, which a junction, a case difference or a sibling app would change. The
   dialog lists the count and the first 10 ids among the framework lines, the rest in a report under
   `.rsct/reports/`; titles go in the agent part, cut. Ids added since HEAD, and ids whose line was
   removed or changed since HEAD, are marked and listed first. An unreadable HEAD side, an unreadable
   working-tree file, a branch with no commit yet and changed files that could not be read are said
   there. The ids come back in `decisions_covering` and are recorded on `review.complete` (`null`
   when the changed files could not be read), so the `trust` channel keeps them.
5. Globs that match no file (a folder written without `/**` is named), refused globs, lines that
   bind nothing and spellings not read are hints in the V start result and in `rsct_get_decisions`,
   never findings.
6. §H states that adding or fixing an entry's `Applies to` line is metadata, not a rewrite.

**Direction**: stricter or neutral. The line only adds what is shown: a decision without it still
applies everywhere, the premise check reads every decision and every word it read before, and a
line removed in the working tree is still read from HEAD.

**What is given up, by name**: V costs one more finding to answer when a bound decision matches; a
glob is hand-written and can go stale, which the no-match report shows but cannot fix; globs and
declared paths compare case-sensitively, like the phase scope; a path with spaces cannot be bound;
universe decisions do not take the line.

**Consequences**: the server change reaches a machine through the installer; the template, §H and
memory-entry text reach a project through `/rsct-setup`, for files and sections the project did not
edit.

### ADR-049 — Impact notes stay in the developer's files and bind to code; the walk is not persisted; every declared path lists all its importers; case-inexact imports are counted (#158, 2.27.0)
**Status**: active
**Tags**: v-phase, blast-radius, impact-docs, cross-os, topology

**Context**: MEASURED on `main` @ `c691648` (2.26.0):
- V raised an impact-doc finding only when `documentation/impact/<name>.md` had the base name of a
  declared path, read from the working tree only; the folder pairs 1:1 with `modules/`, so a module
  folder (`src/orders/service.ts`) never matched `orders.md`, and deleting the doc in the working
  tree hid the finding;
- the framework's own example (`examples/java-spring/documentation/impact/auth.md`) lists, under
  "Who depends on this module", web and mobile clients of `/auth/*` that no import graph finds, so
  even that section is not fully derivable;
- the walk cost about 1.2-1.5 ms per scanned file on native Windows (2,000 synthetic files 2.8 s,
  10,000 12 s, 30,000 36 s), 0.08-0.1 ms on a WSL Linux disk, and 20-24 s for this repository's
  329-file `mcp-server` from WSL over `/mnt/c`; most of it was repeated `existsSync`/`stat` calls,
  because `resolveImport` built a new probe for every import;
- one walk shares a single "seen" set across declared paths and V grouped importers by the first
  seed that reached them: an importer of two declared paths was listed under the first only, and a
  declared path whose importers were all listed first got no finding;
- `path.relative` ignores letter case on win32, and only the NodeNext branch checked case: an import
  spelled `./Widget.js` for `widget.js`, or `../../Proj/...` for a folder named `proj`, gave
  different importers and hints on Windows and on Linux (ADR-016's invariant, broken on the main
  path; ADR-020's open consequence).

**Decision**:
1. This changes the #54 decision of 2026-08-15 ("the graph replaces `documentation/impact/*.md` as
   the source of truth; the non-derivable parts migrate into the graph as annotations"), by the
   maintainer's choice in the 2.27.0 R: the human notes stay in the developer's impact files, which
   the framework reads and never writes; V lists the walk's importers beside them, and nothing in an
   impact file is demoted. A second hand-written annotation store would be the second source of
   truth that decision wanted to avoid.
2. An impact doc may carry the ADR-048 `**Applies to**:` line (same reader, limits and refusals).
   Impact docs are read at HEAD (at the project's prefix, the folder listed with `ls-tree`, not
   recursive, folders skipped, blobs in one batch) and in the working tree, joined by the exact,
   case-sensitive path in Unicode NFC form; `README.md` is never a doc. A doc matches when it has the
   base name of a declared path or when one of its globs matches a declared path or a file under a
   declared folder or glob. The base-name finding on a working-tree doc is unchanged, and only the
   doc it actually raised is skipped afterwards; any other match raises one `breakage` /
   `impact-doc` / `address-now` finding per doc, last of all (after the decision-scope finding and
   the findings of point 4), docs in code-unit path order, listing the first 20 matched paths and the
   count, marked "added since HEAD", "line removed or changed since HEAD", "deleted in the working
   tree" or "unreadable in the working tree"; a doc read from HEAD only carries `reported` evidence
   against the HEAD commit. A link or a non-tree on the way to the folder, or a doc that is a link at
   HEAD, makes the HEAD side unreadable, said in a hint. In an impact doc a "not read" near miss is
   reported only when `applies to` is followed by `:`, `**` or `__`, so prose and table rows that start
   with those words stay quiet. `impact_docs_consulted` counts the joined docs.
3. No dependency graph is persisted (this changes #158's stage 3, by the maintainer's choice): a
   stale cache would list fewer importers. The walk keeps one probe per walk and remembers
   `exists` / `isFile` / `isDirectory` per exact absolute path (`memoProbe`), never across walks;
   MEASURED with identical output: this repository 290 → 128 ms, 10,000 files 12.7 → 8.5 s, WSL over
   `/mnt/c` 20.0 → 4.8 s. Answers built from directory listings were not adopted (8.3 short names,
   macOS Unicode and case folding, permission cases). The walk still runs before the tier skip, so
   `walk_coverage` is audited on every return path.
4. Each declared path gets its own breadth-first search over the same reverse index (`by_seed`), a
   declared path never counted as an importer; each entry keeps the count, the direct count and the
   first 10 importers, not the whole list (REVIEW MEASURED 668 MB and 55 MB of findings for 500
   declared paths sharing 5,000 importers when the whole list was kept). `discovered` and
   `cycles_skipped` are unchanged. V titles each importer finding with the full count and severity;
   its `affected_paths` holds the importers the shared walk gave it, as before, plus the first 10 of
   its own, so every importer still appears in some finding as in 2.26.0; a declared path that had no
   finding gets one after the decision-scope finding, so no earlier id moves; the coverage hint
   decides "found" from the counts.
5. `case_inexact_specifiers` counts relative imports whose first candidate, in `resolveImport`'s
   order, matches only when letter case is ignored, decided from memoised directory listings so the
   same imports count on every system. The project root is first respelled as stored on disk (read
   from the listings from the filesystem root down) and the importer paths are rebased onto it, so
   the count does not depend on how the root was spelled; segments below the longest exact prefix
   shared with that root are compared. A linked entry is judged by what it points to. A specifier
   holding a backslash is skipped, because only Windows reads it as a path. Resolution and edges do
   not change; a hint names up to five and says the importer set is a lower bound; the zero-importer
   and incomplete hints keep their conditions. The count is audited on `verification.start`.
   ADR-020's open consequence is now visible on every system instead of resolved one way.
6. `rsct_get_topology` takes `impact: true` with `paths` and returns `paths_impact`: each file's
   importers (first 10, at most 200 in total, the rest counted), the walk coverage and hints, and the
   impact docs matched over files and folders (first 20 paths each, with `match_count`);
   `truncated` is true when any list was cut, and the summary hint says how many notes sit in
   `paths_impact.hints`. Without the flag the fields are unchanged and a hint names it; the tool
   writes nothing.

**Direction**: stricter or neutral. Every impact finding raised before is still raised with the same
id; more docs match; a doc removed or changed in the working tree is still read from HEAD; importer
lists only grow; the case hint is new on every system and removes nothing.

**What is given up, by name**: V can raise more findings to answer (one per newly matched doc, one
per declared path that only shared importers); the walk is still a full scan per V run, about 0.85
ms per file on native Windows after the change; a doc's globs are hand-written and can go stale,
which the no-match hint shows; a doc matched by name for two declared paths raises two findings while
it is in the working tree and one finding listing both once it is gone from it; a folder listing
that cannot be read leaves the case check silent for imports under it; the case count classifies, it does not make the importer lists equal
across systems.

**Consequences**: the server change reaches a machine through the installer; the impact README
template reaches a project through `/rsct-setup`, for a file the project did not edit. The hook
bundles do not contain the walk.

### ADR-050 — The terminal guard also reads the text `cmd` runs with cmd's own rules (2.27.1)
**Status**: active. Extends ADR-028 (the git gates) and ADR-038 (the database rules); the readings
they describe are unchanged and still run first. Since 2.27.1 (ADR-051) the text `wmic … call create`
runs is read, which narrows the named limit on Windows programs that run a command string.
**Tags**: gates, hooks, terminal, database, cross-os

**Context**:
- Since 2.15.0 the guard re-read the text after `cmd /c` or `/k`, and since 2.22.0 package scripts
  and the remote text of `ssh`, in bash's dialect only. cmd parses differently: a backslash is a
  literal; `^` escapes outside quotes; `&`, `&&`, `||`, `|` and parentheses separate commands;
  `%name%` and `!name!` are replaced before the line is split; `call`, `start`, `if`, `else` and
  `for … do` run the command after them; `cd` takes `/d`; a switch may be glued to the command
  (`/cdir`); `/c` and `/k` keep the quotes of the line only when exactly two quotes surround
  whitespace and no special character, and otherwise remove the first and the last; lines cmd reads
  from stdin are read as typed. Where the dialects differ, the guard judged a command other than the
  one cmd runs. These rules are REPORTED from cmd's documentation (`cmd /?`, `help if`, `help for`,
  `help start`, `help cd`), not measured on Windows.
- Some text is certainly read by cmd: the text after a switch of a `cmd` that runs, the lines of a
  here-document or here-string fed to it (its stdin), and package scripts, which npm, pnpm, yarn
  classic and composer run through cmd.exe on Windows (npm's `script-shell` may name another shell;
  yarn berry and bun use their own). For other text the shell is not known: the remote text of `ssh`
  (the server may run any shell), the words of `cmd` without a switch, and the text after a switch
  that follows a program word the guard cannot read (`$X /c …`, which may or may not be cmd).
  REPORTED from the documentation.
- An independent review of a first version, which imitated cmd for every text, found constructs it
  read differently from cmd (a caret before a quote, `for` variables, `%` pairing, nested pipes,
  glued builtins). For text that is certainly cmd, refusing what the reader does not model closes
  that class; for text whose shell is not known it would refuse ordinary bash.
- MEASURED 2026-12-07 on Linux, the compiled guard fed the rows of
  `tests/unit/terminal-guard-cmd-rows.test.ts` (the guard only decides; nothing runs): of 829 rows,
  every row 2.27.0 refused is still refused, and 32 of the 287 everyday rows (20 `cmd` one-liners,
  12 package scripts) that 2.27.0 allowed are refused.
- MEASURED 2026-12-08 on Linux, the compiled guard, for a cmd folder rooted at `/` read both ways
  (decision 6): of 300 everyday rows (`ssh`, WSL `cmd.exe` and `cmd /c` text that runs one of 30
  common commands after `cd /…`), 32 are newly refused, the Laravel test runs; none of the 3,875
  package scripts of the corpus is. Reading such a target only as an unknown folder would have let
  pass 372 of 990 generated commands the guard refused (a `cd` or `pushd` into a project whose
  script is refused, then a script run, through `cmd.exe /c`, `cmd /k` or `ssh`), since a script
  run after a folder the guard does not know is looked up in the starting folder.
- MEASURED 2026-12-09 on Linux, the compiled guard script run with `node`, for `cmd "for %i in
  (<16,000 characters>) do echo <16,000 %i>" & git push` (a 48 KB command): before the `for` items
  counted toward the 64 KiB budget, an earlier revision of this change grew past 4 GB and node
  aborted after 32 s with exit code 134 — the registered hook line's `|| exit 2` (ADR-028) turns
  that into a refusal, late and at that memory — where 2.27.0 refuses the `git push` in about
  40 ms; now the guard refuses it in about 40 ms, under 70 MB. Charging each filled text whole, not what filling
  adds, refused a 20 KB here-document for `ssh` with a two-item `for` that 2.27.0 allows.
- MEASURED 2026-12-09 on Linux, the compiled guard script run with `node`, for 64 KB cmd texts
  whose builtin lines (`call`, `if`, `do`) copy the rest of the line once per word and whose quote,
  `%`, `!`, caret and parenthesis readings multiply those copies, before `& git push`: before the
  cmd readings counted toward a budget they built up to 4.6 GB of lines and node aborted with exit
  code 134 after about 4 s (refused through `|| exit 2`; 2.27.0 refuses the `git push` in about
  50 ms); now the guard exits with code 2 for each of the 29 such inputs of a review that 2.27.0
  refuses, in at most 0.4 s and 173 MB. Over about 45,000 rows of the review sweeps, 150,000
  generated commands and the 3,875 package scripts of the corpus, the most the cmd readings of one
  command read and build is 6.1 KB; the largest limit row of
  `tests/unit/terminal-guard-limits.test.ts` reads and builds 9.1 MB and is still allowed.

**Decision**:
1. A cmd reading runs after the existing readings, and a command is refused if any reading refuses.
   The bash reading, the caret variant of package scripts and the text of every existing message are
   unchanged; since a new reading may refuse first, a command can now show another of them. The
   readers translate cmd text into bash text — one line per cmd command, a literal word
   single-quoted, a value the guard cannot read the unquoted `$RSCT_CMD_VALUE` — and the existing
   judge reads that text, so every rule applies unchanged. A refusal names that value "a cmd
   variable (`%…%` or `!…!`)".
2. Where it applies: the text after `/c`, `/k` or `/r` in any switch word (`/cgit`, `/q/c`, `//c`),
   and after a `/c`, `/k` or `/r` inside a word that comes before the switch word (`x/c psql …`);
   the words of `cmd` without a switch, and the lines of a here-document or here-string fed to `cmd`
   without a switch or with `/k`; `cmd` reached through `$COMSPEC`, `${COMSPEC}`, `$env:ComSpec` or
   `${env:ComSpec}`, or through a program word the guard cannot read followed by a cmd switch;
   package scripts and the code of `npx -c`, `npm exec -c`, `pnpm exec --shell-mode` and `--call`;
   the remote text of `ssh`; and Start-Process, whose argument string is also split by Windows
   command-line rules (a backslash is literal unless it comes before `"`). Every `cmd` word is read
   as a `cmd` that runs — also after `$r =`, `winpty`, `start` or `find -exec`, where the guard does
   not see it run — except, where the guard does not see it run, a `cmd` word given as an argument
   to a program on the guard's list of programs that only print or search text (`echo`, `printf`,
   `grep`, `rg`, `cat`, `Write-Output`, `Select-String` and the others of ADR-036), also after a
   PowerShell assignment (`$x = Write-Output cmd …`) or after `command` or `builtin` without options,
   and a `cmd` written as a relative path (`./cmd`, `internal/cmd`: a local file, not the system cmd) unless the
   path goes through `System32`, `SysWOW64` or `Sysnative` (`Windows/System32/cmd.exe` is the system
   cmd when run from `C:\`) or a launcher or wrapper runs it (`winpty ./cmd.exe`, `start ./cmd.exe`
   and `env -S ./cmd` run the system cmd from `C:\Windows\System32`; `timeout 60 ./cmd`,
   `command -p winpty ./cmd.exe` and `$r = winpty .\cmd.exe` are read the same way);
   those keep only the 2.27.0
   reading. Text piped into a `cmd` that reads commands
   from it — without a switch, or with `/k` as its first switch — is refused like text piped into
   `cmd` in ADR-036's reader rule, also when that `cmd` follows `winpty`, `env -S`, `start` (the
   guard does not see which word is a quoted title, so either of the first two words after the
   switches — a switch's value skipped, `start "" /d . cmd` — may be the program `start` runs, and
   the chain goes on from both: `start "" winpty cmd`, `start /b stdbuf -oL cmd` and
   `start notepad cmd` are refused, while in `start "" notepad cmd` the `cmd` is notepad's argument;
   a word that starts with `/` and holds a second `/` may be a path, `/c/Windows/System32/cmd.exe`,
   or a switch with its folder glued, `/DC:/x`, so the chain goes on from it and it does not take
   one of the two places) or
   PowerShell's `&`, alone or with wrappers and their values
   before or after `winpty` (`env -u X`, `nice -n 5`, `timeout 60`, `sudo -u me`), and when it is
   reached through ComSpec. Only a bare `/c` or `/k` counts as a switch for this rule: `/r` and a
   switch glued to other text count as none, as in 2.27.0, so `echo x | cmd /r sort` stays refused.
   Package scripts and `ssh` text are also read as PowerShell.
3. Text that is certainly cmd gets the strict reading (`mcp-server/src/lib/cmd-strict.ts`): text
   after a switch of a `cmd` word, with cmd's `/c` quote rule; here-document and here-string lines
   fed to it, as written; package scripts and `npx -c` code both ways (how the manager wrapped them
   is not known), on every OS, since the reading does not depend on where the guard runs. It reads
   only what it models and **refuses**: an invisible or control character; a caret; two or more `%`;
   two or more `!`; a backslash before a quote; an unpaired quote; two quotes inside a word; a
   builtin glued to a symbol (`start/b`, `call:x`, `start(x`); `for`; an `if`, `else`, `call`,
   `start` or `do` line longer than 64 words.
4. Text whose shell is not known gets the imitation (`mcp-server/src/lib/cmd-reading.ts`): the
   remote text of `ssh`, the words of `cmd` without a switch, and the text after a switch that
   follows a program word the guard cannot read — there the program word's own reading still runs
   and refuses as before, and the imitation runs beside it. The imitation refuses none of the
   constructs of decision 3 and reads each ambiguity every way: carets removed, with one more pass
   per pipe and one more when the text holds `!`, until a pass changes nothing; a caret inside
   quotes read both ways, `^"` a literal quote; `%…%` and `!…!` spans as a value the guard cannot
   read and as literal text, the `%` signs paired from the first and from the second one; a `for`
   variable (`%i`, `%%i`, `%~$PATH:i`) as a value and as each item of its set; the program runtime's
   own split of a command that holds quotes; both quote readings. A cmd variable starts a command
   only where cmd starts one — after `call`, `do` or `else`, after an `if` condition, at `start`'s
   program, after `for … do` — and only in the reading that follows cmd's own quote and parenthesis
   rules; in the two extra readings of decision 5 it is read as a quoted value, except in a block
   that `(` opens where cmd starts a command — right after an `if` condition, after the `do` that
   follows a `for` set or the `else` that follows a block, at the start of the text or of a line,
   after `&` or `|` (also one inside quotes, in the extra readings), after another such `(` or
   after a closed block (`(echo b) ( %P% … )`: how cmd reads it was not measured, so it is read as
   a command) — where it starts a command in every reading (the `(` after `for … in`
   opens the item list; a `(` after a command's words, as in `echo (%X%)`, is text, and so is a
   `(` after a group that was text, as in `echo (a) (%X%)`, or after a `)` with nothing open, which
   cmd reads as text). While a block is open, a `)` counts as closing a block even when it closes a
   text group, since cmd does not count a `(` that is text: in `if exist x ( echo (a) ( %P% … ) )`
   the second group comes after a closed block. An `@`, `,`, `;` or `=` right before the `(` does
   not change where it opens a block (`do @(`, `if exist x @(`). The imitation checks the guard's time budget (5 s) between readings,
   also in the reading without CR characters of decision 5, and refuses once it runs out, so a long
   text does not keep the hook running; that reading is skipped once the first one refused. It
   **refuses** a
   `for /f` whose set holds a command, also behind another builtin, with a space, `,`, `;` or `=`
   before the set, and with options glued to the switch (`/f"delims="`); a line longer than 64 words
   after `if`, `else`, `call`, `start`, `do` or `for`; text with more than four `for` headers; text
   that needs more than 32 caret passes; text with more than 128 variants once its quote, `for`, caret, `%` and `!` readings are
   combined (each variant is then split in up to three ways, decision 5); text whose `for` items,
   filled into its loop variables, add more than the 64 KiB a command and its package scripts may
   hold together (what filling adds to the text counts toward that budget while it is built, and
   building stops once the budget is over); and a command whose cmd readings, in both readers and
   over every cmd text of the command, read and build more than 16 MiB (the text each reading
   reads and each line it builds count as they come, and reading stops once the budget is over).
5. Both readers: operators by cmd's quote state, plus a reading where quotes do not protect them and
   one that splits at every parenthesis (in the strict reading, a construct only those two readings
   show does not refuse); every word after `if`, `else`, `call`, `start` or `do` may start the
   command, and their operands split at `,`, `;` and `=`; at the program position a leading `@`,
   `,`, `;` or `=` is skipped and the word is cut at `,`, `;` and `=`; a program glued to `/` is
   also read cut there (`gh/x` as `gh`); every text is also read without its CR characters.
6. Folders: `cd|chdir [/d] X` and `pushd X` change the folder. The folder becomes unknown, so a
   later Laravel test run is refused as in ADR-038, after a drive change (`D:`), `cd X` without `/d`
   to a path on a drive, a drive-relative target, a network path, a target starting with `/d`, a
   target held in a variable, a target written as several words, a glued form (`cd..`, `cd"C:\x"`),
   a quoted `"cd"`, a `cd` after `do` or `if` or at a later word (only `call cd X` is followed), and
   for the command `start /d` starts. On Linux and macOS (also in WSL) a target on a drive (`C:\x`)
   or rooted at a backslash (`\x`) is unknown too, since that guard cannot place it, and other
   backslashes are read as separators (`sub\app` as `sub/app`). There a target rooted at `/`
   (`cd /var/www/app`, `pushd /x`) is read both ways, as that folder on the guard's own disk and
   as a folder the guard does not know, since cmd places it on its current drive
   (`C:\var\www\app`); the command is refused if either reading refuses. In the second reading
   `pushd` still keeps the folder it leaves, so a later `popd` returns there. A `cd` target
   starting with `/d`, and any target starting with `//`, stays unknown only, as above.
7. Redirections keep ADR-036's write tracking (a `> package.json` before a script run is refused),
   and the `disableAllHooks` and switch-key mention checks run on every reading. The readings of one
   command are memoized; the key holds the text, its source, the depth, the folder, the
   planting-variable fact of ADR-028 and the package writes.

**Direction**: stricter. No command refused by 2.27.0 passes; a pass changes only from unchecked to
checked (a Laravel test run through `cmd /c` on a disposable database now has its configuration
read). New refusals: in text that is certainly cmd, every construct of decision 3 — for example
`cmd /c echo %PATH%`, `cmd /c if %ERRORLEVEL%==0 echo ok`, `cmd /c "echo a ^& b"` and the package
scripts `echo %npm_package_version%`, `mocha --grep "^unit"`, `date +%Y%m%d` and
`echo 'Done!' && echo 'Ready!'`, on every OS; in other text, a `for /f` that runs a command,
`for %s in (lint test) do npm run %s` (bash's equivalent was already refused), a long builtin line,
more than four `for` loops, a `for` whose items add more than 64 KiB, cmd readings over 16 MiB and text with too many variants or caret passes; a command whose program holds a cmd variable
(`%TOOLS%\x.exe`, `C:\tools\%VER%\x.exe`), like a command run from a variable in bash — also after a
program word the guard cannot read followed by an absolute path, since cmd takes the `/k` inside
`/home/me/kit` as its switch (a here-document line `%HOME% is set` there is refused); text piped
into `cmd /k`, and into a `cmd` behind `winpty`, `start`, PowerShell's `&` or ComSpec without a
switch or with `/k` (`echo x | winpty cmd`, `echo x | nice -n 5 winpty cmd`); a relative `cmd`
path through `System32`, `SysWOW64` or `Sysnative`, or run by a launcher or wrapper
(`winpty ./cmd.exe`, `start ./cmd.exe`, `env -S ./cmd`, `timeout 60 ./cmd`,
`$r = winpty .\cmd.exe`), read as the system cmd; text piped into a `cmd` that `start`
or `env -S` runs, also through another launcher (`echo x | start "" winpty cmd`,
`echo x | env -S CMD`), also after a `start` folder glued to its switch or a program written as a
POSIX path (`echo x | start "" /DC:/x cmd`, `echo x | start "" /c/tools/app.exe cmd`); in text
whose shell is not known, a cmd variable as the program in a block behind `@`, `,`, `;` or `=`
(`for %i in (a) do @( %P% … )`) or in a group that follows a block closed by
a `)` after a text `(` (`if exist x ( echo (a) ( %P% … ) )`); `&` or `|` inside quotes followed by `(`
and a cmd variable (`echo "Build done & (%DATE%)"`), since the extra readings of decision 5 split
there and the `(` then opens a block; on Linux and macOS, a Laravel test run after a cmd
folder on a drive or rooted at `/` (`ssh srv "cd /var/www/app && php artisan test"`,
`cmd.exe /c "cd /mnt/c/proj & php artisan test"`, also from a project on a disposable database),
and after a cmd folder rooted at `/` a script run that the starting folder's `package.json` or
`composer.json` refuses (`cmd /c "cd /srv/app && npm run x"`), since the second reading looks the
script up in the starting folder, and every later script run in the command after a write to a
package file there (`cmd /c cd /x '&' echo > package.json '&' npm run x`), since that reading
cannot tell which package file was written. A `cmd` word the guard does not see run, after a program that is not on the
print-or-search list, is still read as a `cmd` that runs, so some such commands are refused — for
example `git log --grep cmd --grep "git push"` (git can run a command: `git bisect run cmd /c …`)
and a command with nine or more bare `cmd` words (`ls cmd cmd …`, which nests too deeply).

**Alternatives considered**:
- A third dialect `cmd` inside the lexer and the judge — it touches every dialect branch and risks
  changing bash and PowerShell verdicts.
- Refusing every `cmd /c|/k|/r` — package scripts and `ssh` need a cmd reader anyway, and it refuses
  `cmd /c build.bat`, `'x' | cmd /c sort` and a checked `cmd /c vendor\bin\phpunit`.
- Imitating cmd for every text — the first version; the review above found constructs it misread,
  and each fix met another one.
- The strict reading for every text — it refuses ordinary bash sent over `ssh`
  (`if [ -f … ]; then …; fi`).
- The strict reading of package scripts only when the guard runs on Windows — a guard in WSL that
  judges a Windows npm, and the Bash tool on Windows, would read them as bash only.
- Applying the `/c` quote rule to every text — lines read from stdin get no such rule; the rule
  depends on where the text came from (decision 3).

**What is given up, by name**: a batch file's content (a script file the agent writes and runs,
ADR-028); in text whose shell is not known, a variable's value is not followed — a value that holds
cmd operators, set before the command, is read as one value; delayed expansion and `setlocal` beyond
reading `!…!` both ways; Windows programs that run a command string (`runas`, `forfiles /c`,
`schtasks /tr`, `wmic … create`, `conhost`, `wt`) — for the database rules ADR-038's "a command
handed to a tool as one string", for git the argument-text scan, not measured; an unquoted program
path with spaces is read the way cmd reads it (`cmd /c C:\Program Files\…\x.exe` runs
`C:\Program`); no cmd behaviour was measured on Windows — the tests simulate the tools' payloads and
run in the CI matrix; a script file fed with `<` (`cmd < c.txt`) is a script file the agent writes
and runs.

**Consequences**: `tests/unit/cmd-strict.test.ts` and `tests/unit/cmd-reading.test.ts` (the two
readers), `tests/unit/terminal-guard-cmd.test.ts` (forms through each launcher, folders, package
scripts, one hook-level PowerShell call) and `tests/unit/terminal-guard-cmd-rows.test.ts` (829 rows:
each names the code change that turns it red, or is pinned; refusal reasons compared in full, except
one row whose reason depends on the OS the tests run on, where only the refusal is compared), plus
rows in `tests/unit/terminal-guard-limits.test.ts` that keep nested cmd text, long runs of slashes
after `cmd` and thousands of unclosed `for` headers under the time bound, and in
`tests/unit/terminal-guard-review-rows.test.ts`, rows that refuse by size, in bounded time, a `for` item
filled into thousands of loop variables and cmd text whose readings pass 16 MiB, and allow a 20 KB
here-document with a two-item `for`.
The guard is a hook script, so a project gets it when `/rsct-setup` refreshes `.rsct/scripts/`.

### ADR-051 — The terminal guard also reads PowerShell assignments, substitutions where they run, input handed to inner commands, launchers, definitions and the environment of a Laravel test run (2.27.1)
**Status**: active. Extends ADR-028 (the git gates), ADR-036 (pipes, argument text, package
scripts), ADR-038 (the database rules) and ADR-050 (cmd text); the readings they describe are
unchanged and still run first. Since ADR-052 (#168) a composer script named inside WSL or `ssh`
whose composer.json the guard cannot read is refused, which narrows the named limit "a package
script run inside `wsl` after `~` or `--cd`" to npm, pnpm, yarn and bun.
**Tags**: gates, hooks, terminal, database, cross-os

**Context**:
- Reviews of the 2.27.0 guard found commands that an agent writes by habit, with no intent to get
  around the guard, that run a refused git verb, a refused package script, a database write or a
  Laravel test run against a real database, and that the guard allowed: a PowerShell assignment in
  front of the command (`$out = php artisan test`); a substitution after a folder change
  (`cd ../app && out=$(npm run x)`); statements fed to a database client through `ssh`
  (`ssh prod psql app < cleanup.sql`); a script run by a watcher, a script runner, a launcher or
  `find` (`watch -n 10 npm run x`, `npx concurrently "npm run x"`, `find . -execdir npm run x ';'`);
  a `for` loop over workspace packages (`for d in packages/*; do (cd "$d" && npm run x); done`);
  `wsl ~ …`; a database client held in a variable (`PSQL="${PSQL:-psql}"; "$PSQL" -c …`); a
  database variable set before a Laravel test run (`DB_URL=… ./vendor/bin/phpunit`); a git alias
  defined in the folder a `cd` reaches.
- An evaluation of the approach (2026-12-08) found that a reader of command text cannot be
  complete: forms written on purpose to get around it keep appearing. The maintainer set the policy
  then: a form an agent writes by habit, or one that defeats a control at the level of its effect,
  is fixed; a form that only an intent to evade would produce becomes a named limit, fixed when it
  is cheap. This ADR fixes the habit forms found so far and the cheap definitions; the rest of the
  same causes is left to later releases.
- MEASURED 2026-12-08, and again 2026-12-09 after four review rounds, two final reviews of the
  whole change and five reviews of their fixes, on Linux, the compiled guard (the guard only decides;
  nothing runs): every row that 2.27.0 or the ADR-050 guard refuses is still refused, over 4,526
  distinct rows (review rows,
  refuter rows, the habit rows, each block's own rows and controls, and the reviewers' generated
  sweeps), 450,000 generated commands, the first final reviewer's 466,248 commands, more than
  200,000 from the second and about 725,000 from the first three reviews of their fixes; of the 3,875
  package scripts of the corpus, none is newly refused beyond ADR-050's; the 101 bash blocks of
  `prompts/*.md` (each with the database rules on and off) and 266 Windows one-liners are judged
  as before. On the 64 KiB nested-`cmd` limit case the guard takes about 170 ms, against about
  120 ms for the ADR-050 guard and 26 ms for 2.27.0.
- MEASURED 2026-12-09 on Linux, the compiled guard script run with `node`, for `cmd /c echo hi;
  sudo …(S) DB_URL=x …(W) true & git push`: each `sudo` read every word after it as a write, and
  each write copied the values written before, so 400 × 400 took 62 s and 750 × 750 had not
  finished after 1,200 s — past the 600 s Claude Code gives a hook by default — where 2.27.0
  refuses in about 40 ms; now 1,000 × 1,000 is refused in about 0.2 s.
- MEASURED 2026-12-09 on Linux, the compiled guard script run with `node`, each input below
  64 KiB and followed by `git push`, which 2.27.0 refuses in 30–130 ms: 1,500 package-file writes
  under a 4,000-character folder, then 4,000 `cmd` words — memo keys copied every write, and node
  aborted with exit code 134 at 4.28 GB (refused through `|| exit 2`); now refused in 0.36 s at
  103 MB. A `ProcessStartInfo` of 36,000 characters named 3,600 times by
  `[diagnostics.process]::start` — a 130 MB command line, exit code 134 at 4.33 GB after 19.6 s;
  now refused in 0.05 s. A PowerShell statement of 21,600 glued
  assignments — refused by the time budget after 6.4 s; now refused in 0.06 s. 1,000 `cmd` words
  each reading the rest of the line — 4.2 s; now refused by the 16 MiB reading budget in 0.8 s.

**Decision**:
1. Added, never replaced. Each reading below runs after the readings of 2.27.0 and ADR-050, and no
   command those readings refuse is allowed. Most new readings keep a refusal aside and return it
   only when every earlier reading allows the whole command, so the earlier reason is kept. Some
   refuse at the command they read (the input handed to an inner command, `wsl` after `~`, a GUID
   or `--parent-console`, and the like): on a line of several commands their reason can come
   before the reason 2.27.0 gives for a later command (with the database rules on,
   `wsl ~ psql -c "DELETE FROM users"; git push` names the statement, not `git push`), and a few
   single commands name another cause. MEASURED
   2026-12-09: of 10,883 rows that 2.27.0 refuses, 328 get a reason other than the one 2.27.0 and
   ADR-050 give, 325 of them on lines of several commands; all 328 are still refused. A refusal
   found inside a package script names the script, as before.
2. PowerShell assignments: a second pass reads each command with its assignment prefix removed —
   `$x`, `$x.k`, `$a[0]`, `${x}`, `[cast]$x`, scoped names and chains, with `=`, `+=`, `-=`, `*=`,
   `/=`, `%=` or `??=`, glued or spaced — and with a leading `return`, `throw` or `exit`, when the
   next word starts a command (a letter, `_` or a path character) and is not the first item of a
   comma list. A quoted string there is a value (`$runner = 'phpunit'`); a call operator `&` after
   an assignment, `return`, a hashtable key or `foreach (… in` runs the command that follows
   (`$r = & $exe …`). The pass starts from the folder of the text and sees only the package-file
   writes made before each command, not those made later on the line. A statement with more than
   64 assignments in a row before its command is refused.
3. Substitutions where they run: a substitution, and a here-document body with its substitutions,
   is also judged at its own command, in the folder current there, when that differs from the
   folder the text starts in (where it is still judged first). A here-document body is also tied
   to its `<<` command. When the folder there is unknown (after a `cd` the guard cannot follow),
   the text keeps the start folder, so its package scripts are judged as decision 7 says. A bash
   `$((` opens arithmetic only when the inner parenthesis closes right before the outer one;
   otherwise (`out=$((cd x && git push) 2>&1)`) it is a substitution that holds a subshell. In
   PowerShell, which has no `$((` arithmetic, it is always a subexpression (`$((git push))`). The
   substitutions written inside such a `$((` are also read as 2.27.0 read them, quotes or not.
   A text that holds a `$((` is also read whole with the rule of 2.27.0, where every `$((` opens
   arithmetic, and where the guard looks for substitutions inside a text (a here-document body, a
   `${…}`, a here-string, an arithmetic `$((`) it takes those 2.27.0 found and adds those the
   reading above finds, so every command 2.27.0 judged is still judged; a package-file write
   that only the reading with the rule of 2.27.0 sees counts for the commands after it, as it
   did in 2.27.0. Within one text, such a `$((` nested more than eight deep in others is read only as 2.27.0
   read it; the guard meets it again when it judges the outer ones, and nesting past its depth
   limit is refused. A command nested so deeply that the guard runs out of stack (thousands of
   parentheses) is refused with that reason instead of failing the guard.
4. Input reaches the inner command: the pipe, the `<` file and here-document or here-string bodies
   given to a command are handed, kind by kind, to every text it re-reads, unless that text's
   command has input of its own (its own pipe, `<` file or body wins) — shells, `ssh` (and its
   cmd and PowerShell readings), `wsl`, distro launchers, `su`, `script`, `eval`, `env -S`, `iex`,
   `pwsh`, `cmd`, package scripts, `git submodule foreach` and `git bisect run` — and bash
   substitutions inherit it. So `ssh prod psql app < cleanup.sql` is read as `psql` fed a file.
   A pipe, a `<` file or a here-document into a subshell also reaches every command inside it,
   judged in the folder the subshell reaches (`cat dump.sql | (cd infra && npm run db)`,
   `(cd infra && psql app) < cleanup.sql`), and every command in the substitutions of a command a
   pipe feeds reads that pipe (`cat x | out=$(cd infra && psql app)`); a `<` file does not reach
   the substitutions of its own command, which bash expands before it opens the file.
   When `ssh` (also with options after the host, `-P` included), `su`, `script`, `wsl`, a distro
   launcher, `sudo -i`, `-s`, `--login` or `--shell`, or `doas -s` is given no command, the shell it
   opens takes a here-document or here-string body as its script, so the body is read as commands
   (`ssh prod <<'EOF' … EOF`), remotely for `ssh` and in an unknown folder after `wsl ~` or
   `--cd`, and a pipe into `wsl`, a distro launcher, `script`, `sudo -i` or `doas -s` is refused like
   a pipe into `su`; a `<` file there is not read, as for a local `bash < deploy.sh`. A distro
   launcher's `-c` text is read like the text after `run`, and BSD `script [options] file command`
   reads the command. Only the word that runs is read this way, not one that only names the
   program (`grep wsl <<'EOF' … EOF`). The lines of a script read from a here-document, also by a
   local `bash`, are read as its commands and keep it as their input for database statements, but
   the script is not searched again for git commands as the input of each of them
   (`ssh prod <<'EOF'\ncd /srv/app && git pull --ff-only\nEOF` passes).
   The memo keys of package scripts and cmd texts hold the input kinds.
5. Programs and verbs from variables, with the database rules on: a command run from a word that
   is one variable or substitution (plus only empty literals), or a member or index of one in
   PowerShell (`& $_.FullName`, `& $tools['psql']`, also as `Start-Process`'s program), is refused
   unless it asks for `--version` or `--help` (ComSpec excepted, ADR-050); such a word is also a whole-word value in
   the git rule (`''"$G" push`). PowerShell's `&&` chains two statements: its second `&` is not a
   call operator for this rule (`npm ci && $env:CI = "1"`), while a `&` written after it is
   (`npm ci && & $exe`, `npm ci &&& $exe`); every reading of this ADR also runs on the text read
   with `&&` as a plain separator, so an assignment, an environment write or a call after `&&` is
   read (`npm ci && $out = npm run x`, `npm ci && & (Get-Command git) push`). A database tool's or migration tool's command, task or
   subcommand that comes from a variable — and a container tool's — is refused at any position the
   tool reads it (a word that starts with a literal `-`, such as `--schema="$S"`, is an option, and
   rake's `NAME=value` words are settings); a migration tool reads its next word only while the
   words read so far can still begin one of its refused verbs, so `prisma migrate "$X"`,
   `supabase db "$X"` and `wrangler d1 "$X"` are refused and `knex migrate:make "$NAME"`,
   `goose postgres "$DSN" status` and `wrangler d1 execute "$DB" …` are not. An argument written
   to expand to several words among a database tool's arguments is refused: in bash `"$@"`, `$*`,
   `${*}`, `"${a[@]}"`, `"${!a[@]}"`, an unquoted `${a[@]}` or `${a[*]}`, an unquoted `${…}` whose
   text holds a space, a quote, a `$` or a backtick (`psql ${X:--c 'DELETE FROM t'}`), and an
   unquoted word made only of a substitution or of several variables (`psql $(cat args.txt)`,
   `psql $X$Y`); in PowerShell a splat, an array literal, a comma list (its first item included),
   an expression or a subexpression (`psql @args`, `& psql @("-c", …)`, `psql $a, app`,
   `psql (Get-Content args.txt)`), also through `npx`; one that wraps a single variable
   (`@($x)`, `($x)`) is read as that variable. A plain variable, quoted or not, stays an argument
   as in 2.27.0 (`psql $ARGS`, `psql "$X" app`, `psql -h ${PGHOST:-localhost}`,
   `psql $env:PGDATABASE`, `psql -d $db.Name`).
6. `wsl`: a leading distribution GUID (with or without braces) and `~` are skipped before the
   command; `-d`, `--distribution`, `--distribution-id`, `-u`, `--user`, `--cd` and `--shell-type`
   take a value; `--parent-console` is read both ways, as the flag 2.27.0 reads it and as an option
   that takes a value (`wsl --parent-console npm run x` and `wsl --parent-console 1234 npm run x`
   are both refused when the script is); `--system` is a flag; the command starts at `-e`,
   `--exec`, `--` or the first other word. `~` and `--cd` give a folder the guard does not know, as
   `--cd` did. PowerShell's `bash ~ …` is read the same way.
7. Launchers and argument text:
   - program-word launchers (`setsid`, `flock`, `unbuffer`, `caffeinate`, `chronic`, `pkexec`,
     `runuser`, `firejail`, `faketime`, `nvm exec`, `mise exec`, `op run`, `direnv exec`,
     `aws-vault exec`), `watch` and `parallel` run the program or text they are given, with the
     line's input (the version `nvm exec` takes and the user `runuser` takes are not the program,
     and neither is an option value of a wrapper, quoted or not: `nice -n "$N" make`); a text a
     launcher gets from a variable is refused; `parallel` reading its commands from a file is
     refused, and from its input when the line pipes or redirects a file into it, while the lines
     of a here-document or here-string it is given are read as commands, and the commands
     `parallel` builds from its template and inputs count toward the 64 KiB a command and its
     package scripts may hold together (past that the command is refused); the texts of
     `nodemon --exec`, `concurrently`, `screen`, `tmux` and `pm2` are read as argument text
     (below);
   - `npm-run-all`, `run-s`, `run-p` and `concurrently` name package scripts (`npm:x`), patterns
     included (`build:*`, `{a,b}`); a name built at run time is refused;
   - `find … -exec`, `-execdir`, `-ok` and `-okdir` run their spans as programs; `-execdir` and
     `-okdir` run in every folder under each root, so every package folder there is judged;
   - a package script run after a `cd` the guard cannot follow judges every package file under the
     start folder; when the listing is incomplete the run is refused;
   - every argument of a program that is not on the print-or-search list of ADR-036 is read as a
     possible program: a package script, a script runner, a database command (with the database
     rules on; a word right after an option, mysql long options other than `--execute` and
     `--init-command`, and the word `migrate` are skipped, and `sqlite3` or `sqlite` reads SQL only
     when a later word can be SQL: a quoted text, `-cmd`, `-init` or a variable), and an argument
     holding spaces is read the same way word by word; the words of `sed`, `awk`, `findstr`, `sls`,
     `ugrep` and `ast-grep` are patterns and are not read, nor are the words of programs that never
     run them (`ls`, `tail`, `diff`, `rm`, `chmod`, `pkill`, `Get-Command`, `Stop-Process` and the
     like) or of an installer's install or query verb (`brew install yarn`, `apt install yarn`,
     `pacman -S yarn`); each word's reading looks at the 64 words after it (the program's own
     argument line is read whole); every `git -c` value is read as a command.
8. Definitions: refused wherever the guard reads text — a bash `alias` with `=` (also through
   `builtin`, `command`, quotes or a backslash), `BASH_ALIASES` anywhere except as the argument of
   a print-or-search program (`printf -v` counts as a write), zsh `aliases[…]=`, `hash -p`,
   `BASH_CMDS`, a declare-family or `printf -v` write to a name built at run time; PowerShell
   `Set-Alias`, `New-Alias`, `sal`, `nal`, `Import-Alias`, `ipal`, any write to the alias drive or
   to an Alias-provider drive, a folder change into the alias or function drive, `$alias:x =`,
   `${alias:x} =`, a function-drive write or `$function:x =` whose string value names git, gh, a
   package manager, an exec runner, a database or migration tool or a Laravel test program (a
   scriptblock value is read as code where it is written), and an item
   write with a path built at run time whose literal words name one of them. After PowerShell's
   `--%` the rest of the command is read again with each `%NAME%` as a value the guard cannot read.
   A command handed to a .NET, COM or WMI launcher — `[Diagnostics.Process]::Start`, a
   `ProcessStartInfo`, `[powershell]::Create().AddScript|AddCommand`, `[scriptblock]::Create`,
   `$ExecutionContext.InvokeCommand`, `WScript.Shell` `Run|Exec`, `Shell.Application`
   `ShellExecute`, `Win32_Process` `Create` through `[wmiclass]`, `Invoke-WmiMethod` or
   `Invoke-CimMethod`, with `New-Object` taking any prefix of `-ComObject` and `-TypeName` — is
   read when it is written in the command as literal text (a command line
   in bash, cmd and PowerShell; a script in PowerShell); one the guard cannot tie to literal text
   is refused, and the text a `ProcessStartInfo` variable adds each time a launcher names it counts
   toward the 64 KiB a command may hold (past that the command is refused). `wmic … call create X`
   reads `X`.
9. The environment of a Laravel test run (with the database test rule on), after ADR-038's check
   allows it:
   - every write the line makes to `DB_CONNECTION`, `DB_DATABASE`, `DB_URL` or `DATABASE_URL` —
     a bash prefix or `export`/`declare`, `env`, `cross-env`, cmd's `set`, PowerShell `$env:X =`
     and env-drive writes, also after `then`, `do`, `!`, `time`, `builtin` or `command` and through
     `env` after another wrapper or `sudo` — overrides phpunit's forced values, since Laravel reads the process
     environment first; every combination of the written values must still pass ADR-038's
     disposable-database test, and a value the guard cannot read is refused; a variable the line
     writes more than 64 times counts as a write the guard cannot read;
   - refused: a write the guard cannot read (`set -a`, `set -o allexport`, `source`, `.`, `eval`,
     `iex`, `env -S`, `read`, `readarray`, `mapfile` or `printf -v` with an `export` in the same
     line, an exported name
     built at run time or quoted around a variable (`export "$K"=v`), an export fed by a
     substitution (`export $(cat .env | xargs)`), `shopt -s allexport`, `dotenv`, `dotenvx`, `env-cmd`, `direnv exec`,
     `[Environment]::SetEnvironmentVariable`, an env-drive name the guard cannot read, a folder
     change into `env:`); `APP_CONFIG_CACHE`, `PHPRC` or `PHP_INI_SCAN_DIR` written; php `-c`,
     `-z`, `--php-ini`, `--zend-extension`, and `-d` or `--define` outside `memory_limit`,
     `max_execution_time`, `display_errors`, `error_reporting`, `zend.assertions`, `xdebug.*`,
     `pcov.*` and `opcache.*` other than `opcache.preload`; the guard looks for the script under
     two readings — ADR-038's, and one that skips the values of `--define`, `--php-ini` and
     `--zend-extension` and takes `-n`, `-l`, `-m` and `-e` as switches — and each reading must
     allow, so `php --define … artisan test` and `php -n artisan migrate:fresh` are
     read as what they run; `--bootstrap` other
     than the one the configuration names or `vendor/autoload.php`; `--env` without a name the
     guard can read or naming a missing `.env.<name>` (Laravel then falls back to `.env`),
     otherwise that file's database keys count as writes; a configuration cache present
     (`bootstrap/cache/config.php`) or written by the line (`config:cache`, `optimize`);
   - the `APP_ENV` the line or the phpunit configuration sets adds `.env.<value>` to the files read
     for `DB_URL`, `DATABASE_URL` and `APP_CONFIG_CACHE`; a value the guard cannot read is refused;
   - an env file's leading UTF-8 byte order mark is dropped before its keys are read (it hid the
     first key, also from ADR-038's `.env.testing` check).
10. Git aliases: after the lookup in the folder the command starts in, an alias is also looked up
    in the folder the command has reached when that folder is known and differs; a failure or a
    spent budget there refuses, as in ADR-028, unless that folder does not exist yet (the command
    creates it, as `git clone … r && cd r && git st` does).

**Direction**: stricter. No command refused by 2.27.0 or by ADR-050 passes. New refusals beyond the
habit forms above, measured and accepted: `alias ll='ls -la'` and every other alias definition;
`declare -p BASH_ALIASES`; `printf -v "$name" x`; with the database rules on, a command run from a
variable (`"$PY" script.py`) and `echo 'SELECT 1' | ssh prod psql app` (as the local form already
was); a word that alone runs a refused package script or Laravel test, as the argument of a
program the guard does not know (`with-env yarn`, `foo vendor/bin/phpunit`), in a project whose
install hook or test run is refused; a `git -c` value that names a refused command; a script fed
to `ssh`, `su`, `wsl`, `sudo -i` and the like that runs a refused command
(`ssh prod <<'EOF' … git push … EOF`), a pipe into `wsl` with no command, and BSD
`script -q /dev/null psql …`; a `script` nested in `script` beyond the nesting limit; a
Laravel test run after `source`, `eval` or `set -a` in the same command, with `--env=testing` when
`.env.testing` does not exist, and while a configuration cache exists, also after
`php artisan config:clear` in the same command (the guard reads the files before anything runs).
Also refused, and left for a later release: a package script, or the text of `npx -c` or
`npm exec -c`, that runs a package script and then writes a package file
(`npm run b && npm pkg set version=2`, `npm run b && echo x > package.json`), because the write one
reading of that text records reaches the next reading of the same text (ADR-050's cmd reading
included); typed directly, the same text passes, as in 2.27.0. None of the 3,875 scripts of the
corpus has this shape.

**Alternatives considered**:
- A second full pass for the new readings — it doubled the time of the nested-`cmd` limit cases.
- Reading every argument text as a full command — it refused `awk '{print $3}'`.
- Refusing every environment write before a Laravel test run — it refuses `--env=testing`,
  `APP_ENV=testing` and `php -d memory_limit=-1`.
- Reading every default phpunit file a project holds — it flips a pinned test of PHPUnit's order;
  left for a later release.
- Running the agent's commands in a sandbox instead of reading them — a separate layer, planned
  for a later release; the reading stays the first gate.

**What is given up, by name**: aliases and functions from the developer's shell startup files,
which Claude Code replays in every Bash call, and those an installed PowerShell module exports; a
dynamic command or task after an option the guard reads as taking a value (`rake --trace "$T"`);
the word `migrate` as an argument of a program the guard does not know (`go run ./cmd migrate up`,
as ADR-038's application commands); a package script run in a folder outside the start folder that
a variable names; a text holding a variable given to `nodemon --exec`, `concurrently`, `screen`,
`tmux` or `pm2`, the line's input handed to them, and `pm2 start npm -- run x`; a version from a
variable after `nvm exec` (`nvm exec "$V" psql …`); a package script named by the input of
`xargs` or of a `parallel` template (`echo x | xargs npm run`); a package script run inside `wsl`
after `~` or `--cd` (`wsl --cd . npm run x`), whose folder the guard does not follow; on Git Bash,
a folder written as an MSYS path outside a drive (`/tmp/r`), looked up on the current drive, so a
git alias there is looked up as in a folder that does not exist yet; `mise -C`; a `find` that rewrites
a package file and runs a script in the same `find`; a dynamic `wmic` verb; an env-drive write
whose whole path is built at run time (`Set-Item $p …`); an environment set by another process,
including a container's (`docker compose exec -e DB_CONNECTION=mysql app php artisan test`); an
environment name written in another case on Windows, where names ignore case (`$env:db_connection`,
`set db_connection=…` in `cmd`), which only a form written to get around the reading produces;
an alias after a `cd` the guard cannot follow is looked up only in the start folder; a command
written inside another language's string (`awk 'BEGIN { system("psql …") }'`, sed's `e`
command); `iex` of a text
built from a variable; a substitution joined to literals in a program word (`''"$(echo psql)"`,
`p"$(echo sql)"`; a variable joined to empty literals is read, `''"$1"` included); a database
command whose statement follows
an option word from a variable (`psql "$F" '…'`); php switches grouped with a value option
(`-qd …`); `ProcessStartInfo` built with `-Property`, `AddCommand` or `AddArgument` not chained to
`Create()`, `Get-CimClass | Invoke-CimMethod` and `Invoke-WmiMethod -ArgumentList` with a string that holds a
variable; colon-bound or
renamed env-drive paths (`-Path:env:…`, `Rename-Item env:…`), multiple assignment and
`$function:npm = $s`; `#` after `--%` and a `%…%` that is not a name; a package listing that stops
at its depth limit is taken as complete; a launcher outside the list of decision 7 does not hand
the line's input on, and a pipe into a `{ …; }` group or a compound command (`while`, `until`,
`for`, `if`, `case`) reaches only its first command (`cat x | while read l; do psql app; done`),
while a `<` file or a here-document after one reaches none (`{ psql app; } < wipe.sql`); a plain
variable among a database tool's arguments that holds an option and its statement
(`psql $ARGS` with `ARGS='-c …'`), and a PowerShell array kept in a variable
(`$a = '-c', '…'; psql $a`), PowerShell's `$args` and `$input` included; a program inside a script
read from a here-document that reads the rest of that script as its own code
(`ssh prod <<'EOF'\npython3\n…\nEOF`), which is not searched for git commands; a migration tool's verb from a variable after words that cannot begin
one of its refused verbs (`goose postgres "$DSN" "$CMD"`); a package script run by a package
manager pointed at a folder from a variable (`npm --prefix "$d" run x`, `pnpm -C "$d" run x`,
`yarn --cwd "$d" run x`), in a folder named by the `{}` of `find -exec` or `-ok` or by
`xargs -I`, which the guard reads as a literal folder
(`find packages -mindepth 1 -maxdepth 1 -type d -exec sh -c 'cd {} && npm run x' ';'`, also with
`pushd {}` or `env -C {}`; `xargs -I{} sh -c 'cd {} && npm run x' < dirs.txt`), or by `env -C` or
`--chdir` (`env -C packages/a npm run x`);
text after a PowerShell launcher type is scanned in time that grows with the square of a quoted
string's length, and substitutions nested in commands a pipe feeds are read again at each level,
so time doubles with each level: a long string or deep nesting fails closed at the time budget;
a command the guard is still judging when the hook's time limit runs out (600 s by default in
Claude Code) runs, as long as node has not run out of memory first: the 5 s budget is checked
between readings, and nothing stops one reading that runs long. The 49 inputs the last reviews
built to make the guard run long now end in at most 2 s on Linux, through the hook line (measured
2026-12-09); a worker thread with its own timer is left for a later release.
The refusals of decision 5 stay off with the database rules off; the git rule's whole-word value
(`''"$G" push`) is read with them off too.

**Consequences**: `tests/unit/terminal-guard-powershell-prefix.test.ts`,
`-substitution-position.test.ts`, `-input-inner.test.ts`, `-dynamic-program.test.ts`,
`-wsl-grammar.test.ts`, `-launchers.test.ts`, `-definitions.test.ts`, `-alias-folder.test.ts` (with
one real-git case), `-review-rows.test.ts` (the fixes of the first, second and third reviews, each
block failing on the code before it, and rows pinning readings no other test pins), `tests/unit/database-laravel-env.test.ts`, a named mutation per rule, and
`tests/bash/hook-registration.test.ts`, which runs eight of the reviews' heaviest inputs through
the registered hook line on the three systems and requires exit 2 with the guard's own reason, or
its time-budget refusal, within 30 s each (it fails on the guard of the two rounds before); the
habit rows, each block's rows and the loosening sweep live outside the repository. The guard is a
hook script, so a project gets it when `/rsct-setup` refreshes `.rsct/scripts/`.

### ADR-052 — The terminal guard refuses a Laravel test run inside WSL or ssh, a composer script there whose composer.json it cannot read, and a test run after a change into a folder that does not exist (#168)
**Status**: active. Extends ADR-038 (the Laravel test rule) and ADR-051; the readings they describe
are unchanged and still run first.
**Tags**: gates, hooks, terminal, database, wsl, cross-os

**Context**: MEASURED on Linux with the 2.27.1 guard (2026-12-10):
- Inside `wsl`, a distro launcher, WSL's bash and `ssh`, a folder named by an absolute path or `~`
  was looked up on the guard's own disk (`resolveFolder` uses the host's home and path rules). No
  Laravel project was found there, so the test check allowed: `wsl -d Ubuntu -e bash -lc "cd
  /home/u/projects/app && ./vendor/bin/phpunit"` against a project whose tests use a real database,
  `ssh dev "cd <a local throwaway project>; php artisan test"`, `ubuntu run "cd /home/u/app && php
  artisan test"`, `wslg.exe -e ./vendor/bin/phpunit` (wslg was not read as a runner), and
  `ssh dev composer t` or `wsl ~ -e composer t`, whose composer.json was never read.
- `wsl --cd <folder>` always lost the folder, so a test run was refused even in a throwaway project;
  this is what blocked a developer whose Laravel project lives inside WSL.
- Locally, `cd /missing; ./vendor/bin/phpunit` was allowed: the guard judged the missing folder as
  "not Laravel", while the shell, failing the `cd`, ran the suite in the folder before it.
- Following the folder into WSL needs Windows behaviour that could not be measured: that `wsl.exe`
  started from a `\\wsl.localhost\<distro>\…` folder starts in the matching Linux folder (Windows
  Terminal stopped relying on that and passes `--cd`), and how Git Bash and PowerShell 5.1 hand
  arguments to `wsl.exe`. If that translation fails, a test run with an absolute runner, artisan or
  `--bootstrap` path boots the real app from another folder.

**Decision**:
1. A text the guard reads as running inside `wsl`, `wsl.exe`, `wslg` or `wslg.exe`, a distro
   launcher (`ubuntu run …`, `ubuntu2204.exe -c …`, …), WSL's bash or `ssh` carries a marker; when
   they nest, `ssh` wins. WSL's bash is a `System32\bash.exe` or `Sysnative\bash.exe` path in any
   dialect, also under a variable root (`$env:windir\System32\bash.exe`), read after turning `\`
   into `/` and collapsing `..` and doubled separators, and, on a Windows host only, a `bash` written without a path in any text the guard
   reads when the hook runs PowerShell: every process it starts inherits PowerShell's PATH, where
   `System32` usually comes first, while Git Bash puts its own bash first, also for the PowerShell
   or cmd it starts.
   The words after `wsl` without `-e`, and after a launcher's `run` or `-c`, are read twice, joined
   with plain spaces and with their quotes kept (`wsl bash -c 'php artisan test'`); either reading
   can refuse. `bash ~ …`, which starts WSL's bash in the Linux home, is read as WSL's bash also
   outside PowerShell's own text when the bash is WSL's (`…\System32\bash.exe ~ -c …`), and a
   pipe into `bash ~` counts as bash reading the pipe: the `~` is the start folder, not a script. `wslg` keeps the reading of its words that every other program gets, as in 2.27.1,
   on top of being read as `wsl`.
2. A Laravel test run (the forms of ADR-038) under the marker is refused, after the
   `database_test_guard` switch and the options that run no test (`--version`, `--list-tests`, …).
   The reason names the way out: inside WSL, run the suite in the distro's terminal or open Claude
   Code inside WSL (`--wsl` install, ADR-032), where the guard reads the project it runs in; through
   `ssh`, the developer runs it on that machine.
3. Under the marker, a composer script named in the command (`composer t`, `composer run x`) is
   refused unless the guard reads the composer.json that runs: always under `ssh`; inside WSL,
   unless the call runs in the folder `wsl` started in, that folder is one the guard can enter (a
   failed `cd` before `wsl` leaves it in the folder before), nothing under the marker changes the folder
   (`cd`, `pushd`, `Set-Location`, `--cd`, `~`) and no `-d` or `--working-dir` names one, since a
   composer.json the guard finds on its own disk elsewhere is not the one that runs. Event scripts
   (`composer install`, `update`) and the other managers are read as before. No switch turns this
   refusal off: the script can also run a refused git or database command, which
   `database_test_guard` does not cover.
4. A Laravel test run that the other Laravel checks allow, whose folder differs from the call's
   folder and that the guard cannot find as a folder it can enter (missing, a file, or a folder
   without search permission), is refused;
   the other checks, and any refusal already decided for later in the command, come first, so their
   reasons are kept. A PowerShell provider drive (`env:`,
   `HKLM:`) counts as missing: a program PowerShell starts keeps running in the last file-system
   folder.
5. The marker and the folder it started in are part of the word, script and cmd memo keys, so a
   verdict reached outside it is never reused under it (`cmd /c "composer t" & wsl -e composer t`
   passed in the first version of this change).

**Direction**: stricter. No command refused by 2.27.1 passes (the rows of #168 and of three
refutations re-run on the new guard). Newly refused: every Laravel test run inside WSL or `ssh`,
also in a throwaway project (`wsl -e ./vendor/bin/phpunit`) and for a `phpunit` outside Laravel; a
composer script named there whose composer.json is not read (`ssh dev composer lint`, `wsl -e
composer -d sub lint`); a test run after a change into a folder that does not exist or is a file
(`cd typo && phpunit`, `git clone … && cd repo && php artisan test`, `Set-Location HKLM:\…`), also
into one the guard cannot see (`cd /root/app`) and, on Git Bash, into an MSYS folder the guard
resolves on the drive (`cd /tmp/app`); the reason says to run the tests as a separate command once
the folder exists.
The first version of this change put `wslg` among the programs that judge their own words, which
turned off the reading 2.27.1 ran on them (`wslg ~ npm run pub` passed); the review measured it and
it was reverted before release. Named limits: npm, pnpm, yarn and bun scripts run inside WSL or
`ssh` are still judged from the folder the guard has, or not read (also after a `cd` inside the wsl
text and after `--prefix`, `-C`, `--cwd`); composer event scripts there; `ssh -o RemoteCommand=…`,
`ssh host < script` and `mosh`; a distro launcher not on the list; a shell function that wraps
`wsl`; WSL's bash named through a variable that holds the whole path or a folder of it, or found
through a `PATH=` set in the command; a shell fed a script
by redirection (`wsl < t.sh`, like `bash < t.sh` locally, both allowed by 2.27.1); a composer.json chosen by `COMPOSER=`. UNMEASURED: that
`wsl` starts in the translated Windows folder when that folder is on a mapped network or `subst`
drive, or is another distro's `\\wsl.localhost` share, and whether Windows runs `bash.exe.`,
`bash.com` or `bash.exe::$DATA`, which the guard does not read as bash. A bash under any folder
named `system32` or `sysnative` counts as WSL's, a rare false refusal. A bare `bash` started from
Git Bash counts as Git's own, which holds while Git Bash's PATH puts Git's `usr\bin` before
`System32` (Git's `bin\bash.exe` wrapper does; a `~/.bashrc` that moves `System32` ahead, or a bash
started without the wrapper, would make it WSL's: UNMEASURED); and cmd looks in its current folder
first, so `cd /d C:\Windows\System32 && bash -c …` inside cmd text runs WSL's bash.

**Alternatives considered**:
- Follow the folder into WSL through `\\wsl.localhost\<distro>\…`, either by trusting `wsl.exe`'s
  translation of the current folder (unsafe if it fails, as above) or by allowing one exact form,
  `wsl -d <distro> -e sh -c 'cd /<path> && <test>'`, read through the share with positive
  confirmation. The second survived two refutations on paper, but its only pass path rests on
  Windows behaviour not measured (share reads, argument passing into `wsl.exe`), needs the file
  reader to tell a share error from a missing file, and would only ever run against a fake reader in
  CI. Revisit once it is measured on Windows with WSL.
- Follow `wsl --cd` when it names a Windows path: little value, and it depends on the default distro.
- Blank the folder inside WSL: turns refused package scripts into passes.
- Refuse every package script inside WSL or `ssh`: refuses common commands
  (`ssh host 'cd /app && npm run build'`).
- Reuse the edit guard's `\\wsl.localhost\` handling, as #168 proposed: the edit guard only marks a
  `\\` root as unverifiable; there is no path mapping to reuse.

**Consequences**: `tests/unit/terminal-guard-foreign.test.ts`, each block naming the mutation that
reddens it (over 40 mutations checked; the survivors change nothing measurable: the marker and its
folder in the cmd memo key and the script key, which already differ through the other fields, and
the composer rule's checks of the starting folder, which its change-of-folder and folder-option
checks already cover); two `ssh` rows of `tests/unit/terminal-guard-cmd-rows.data.ts`
carry the new reason; two `ssh` rows left the cmd-folder block of
`tests/unit/terminal-guard-cmd.test.ts`, whose `cmd` rows still cover that block's mutation, for
the new file. The guard is a hook script, so a project gets it when `/rsct-setup` refreshes
`.rsct/scripts/`.

### ADR-053 — The guard hook entries carry `"onFailure": "block"`: a guard that reaches its timeout, or whose shell is killed, refuses the call (#160)
**Status**: active. Extends ADR-028: the command, its `|| exit 2` and the matcher are unchanged.
**Tags**: gates, hooks, setup

**Context**: the registered command refuses when the guard exits badly, but nothing in a command can
answer for a command Claude Code cancels. MEASURED (2026-12-12, Linux, Claude Code 2.1.346, sandbox
with a local stand-in for the API that always asks for one `Bash` call; the timeout and killed-shell
rows, and exit 0 and 2 with the key, also with a `Write` call):

| The hook | without the key | `"onFailure": "block"` |
|---|---|---|
| exits 1, or its script is missing | call runs (`\|\| exit 2` already refuses these) | refused |
| reaches its `timeout`, also with `\|\| exit 2` | **call runs** | refused |
| its shell is killed by a signal (a killed `node` alone is already refused by `\|\| exit 2`) | **call runs** | refused |
| exits 0 / exits 2 | runs / refused | the same |

- The other hooks of the file keep loading, and a key Claude Code does not know on a hook entry is ignored.
- A value outside `"continue"` and `"block"` drops the whole settings file: no hook in it loads.
- The same command in `settings.json` and `settings.local.json` runs once, with the `onFailure` of
  `settings.local.json`: a copy there without the key undoes the one in `settings.json`.
- Claude Code 2.1.173, same harness: the key changes nothing, whatever its value, and every hook still
  loads. 2.1.294: its hook schema, read in the binary, has no such key and is not a strict one; 2.1.295
  is the first that has it. Neither was measured (the harness hung on both without any hook), nor any
  version before 2.1.173.

**Decision**:
1. `/rsct-setup` writes the key on both PreToolUse entries, always. An entry with the installed command
   and matcher that lacks it, or holds another value, gets it in place and keeps its other fields, such
   as a `timeout`. The SessionStart sanitizer has nothing to refuse and does not get it.
2. `|| exit 2` stays: before 2.1.295 it is the only thing that refuses, and an unchanged command is
   what lets an older `rsct-mcp` recognise the entry and leave the key on it.
3. An entry without the key, or with `"continue"`, is still `registered`: the guard runs and refuses.
   `rsct_status`, `rsct_audit` and `rsct_load_context` add a suggestion, with no dialog line and no
   audit line. It names every settings file whose entry lacks the key, not only the one that wins:
   `settings.local.json` is personal, so a team that receives `settings.json` alone is exposed even
   when this machine is not. `/rsct-setup` writes `settings.json` only; a copy in
   `settings.local.json` is the developer's to fix. The suggestion sits beside the one about stale
   scripts or an older project version and never replaces it.
4. Any other value on a guard entry makes every RSCT hook of that file `dropped`, enforcement not
   running, unless the same hook is also registered in the other file. `/rsct-setup` repairs it in
   `settings.json`.

**Direction**: stricter. No refusal becomes a pass. Newly refused, on 2.1.295 and later: a call whose
guard reached its timeout (600 s unless the entry sets one) or whose shell was killed; and, on Windows without Git
Bash, where hooks run in PowerShell and Windows PowerShell 5.1 cannot parse the command, every call the
guards cover, where ADR-028 recorded that the guards would not run (from the documentation, which
says 2.1.299 and later refuse there without the key too; not measured). An installed project gets the
key when `/rsct-setup` runs again.

**Alternatives considered**:
- Writing the key only where setup detects 2.1.295 or later, as #160 proposed — its reason, a version
  that would reject the key and load no guard, was not found on the versions checked. No documented
  variable gives the version; `claude` may be missing from PATH (the VS Code extension) or be the
  Windows one inside WSL; and the file is committed, so the machine that runs setup does not speak for
  a teammate's.
- `altered` for a missing key — it would say enforcement is not running, which is false, in every
  installed project and every dialog until setup runs again.
- Replacing the entry instead of completing it — it would drop a shorter `timeout` the developer set.

**What is given up, by name**: an entry the developer marks `"async": true`, where the key has no effect
(from the documentation); a value Claude Code rejects on the sanitizer's entry or on a hook of the
developer's own, which drops the file as well and which RSCT does not report (Claude Code shows a
Settings Error when an interactive session starts); the key on Windows, macOS and WSL, taken from the
documentation, not measured.

**Consequences**: `tests/bash/hook-registration.test.ts` (both setup blocks, new and existing entries,
the scrub), `tests/unit/version-drift.test.ts`, `tests/unit/hooks-off-detection.test.ts` (the hint, the
dialogs and the audit log), `tests/unit/settings-write-guard.test.ts` (the agent cannot drop the key).
The installed guard, registered by the real setup blocks, was driven through Claude Code 2.1.346: it
refused `git commit`, passed `echo`, and a guard that hangs or is missing refused `echo`; before the
new setup the hanging one let it run.

### ADR-054 — Every project has a roadmap and a requirements document; a plan names its roadmap item or says it is outside; the integration checks the form (#163)
**Status**: active. Does not change `pre_merge_ack`: the roadmap check runs beside it.
**Tags**: gates, documentation, plan

**Context**: nothing told the agent, or a reviewer, where a change fits in the product, what the project
decided not to do, or where acceptance criteria come from. No template, no setup step and no server code
knew a roadmap. MEASURED (2026-12-13, main 537960c, Linux):

- `rsct_phase_spec_complete` closed S with no plan on disk, and received neither the plan nor the tier.
- `last_classify` does not say which task it is about: classifying a typo left `tier: trivial` on
  record for the next S.
- A `spec_<phase>.md` that names the branch, newer than `plan_<slug>.md`, is what `findPlanByBranch`
  returns.
- With RM-001 finished in main by another branch, comparing main with the tip of this one reads as
  RM-001 going back; comparing the merge base with the tip does not.
- `git show HEAD:<path>` reads the file at the root of the repository, not the one of a project in a
  subfolder.
- A `spec.*` event leaves the audit log after 10 days.

**Decision**:
1. `/rsct-setup` creates `documentation/roadmap.md` (vision, out of scope, items `RM-NNN`) and
   `documentation/requirements.md` (`RF-NN`, `RNF-NN`, each with its **Verification**) like the other
   canonical documents. The examples in the templates carry letters, not numbers, so no plan can cite
   them. A document that differs only in letter case is left alone and the developer is told to rename
   it: creating beside it makes two files that collide on macOS and Windows.
2. `rsct_phase_spec_complete` reads the plan from disk and refuses, with no dialog, one without exactly
   one line under `## Roadmap item`: `RM-NNN — advances`, `RM-NNN — completes` (an item that is planned
   or in progress), or `outside the roadmap: <reason>`, ten characters at least. So `plan_<slug>.md` is
   written before S closes, at every tier above trivial; `progress_<slug>.md` is still asked for
   standard and complex only. The check reads no tier: trivial does not open S.
3. "Outside" always passes, with or without a roadmap. The dialog warns and shows the reason, and
   `roadmap.outside` keeps it in the audit log for good.
4. Merge, rebase, squash and a push to a protected branch read the roadmap at the pinned commit and
   refuse (`roadmap_not_updated`, `roadmap_line_invalid`) when a completed item is not `done` there, an
   advanced one is not `in progress` (or `done` since before this change), or an item is dropped with no
   reason. An item that goes back or disappears is listed in the dialog, which those calls always show:
   the developer's Yes is the approval. Old and new are the merge base and the tip; for a forced push,
   what goes back is read against the last fetched copy of the commit it replaces.
5. A push to any other branch only shows, in its dialog, whether the two agree.
6. With no plan file for the branch the line is not checked and the dialog says so; what goes back is
   still listed. When git cannot read a side, the dialog says what was not checked and
   `roadmap.check_degraded` records it.
7. `rsct_load_context` returns the vision, the out-of-scope list and the items in progress or due now, at
   most twenty of each, with the count left out. `rsct_status` names a document that is missing or still
   the template. RSCT never edits either document.
8. "Out of scope" lives in the roadmap. The shipped `decisions.md` points there; a list a developer
   already wrote in `decisions.md` is not moved, and §B reads both.

**Direction**: stricter. No refusal becomes a pass. Newly refused: closing S without a plan on disk or
without its line, and an integration whose roadmap contradicts the plan. The server is global, so this
reaches an installed project before `/rsct-setup` runs there again: each refusal says what to write, and
"outside the roadmap" needs no roadmap.

**Alternatives considered**:
- Checking the line at `rsct_phase_code_start` — after the approval, in no dialog, and not for small.
- Receiving the line as a parameter — it could differ from the plan, and the plan is what a reviewer reads.
- Forcing the dialog for "outside" in a project that trusts the call and has no dialog channel — it would
  leave such a project unable to close S before its roadmap has items, and reward an invented item over
  an honest "outside".
- Refusing on a push to a feature branch — work in progress has not updated the roadmap yet.

**What is given up, by name**: S can still be skipped, and a task that skips it meets no check before the
integration. A merge done on GitHub is not seen. The plan line can change after S: the integration dialog
shows the line as it is then. A plan with no `Branch` row, or a merge of `origin/x` or of a commit id, is
not matched to its plan. A plan names one item. A conflict in the roadmap solved by hand is not checked
again. Merging a `main` where someone dropped an item with no reason is refused until the reason is
committed there; a rebase onto it passes. The form does not prove the substance: that is the developer's, and #166's.

**Consequences**: `src/lib/roadmap.ts`, `roadmap-anchor.ts`, `roadmap-check.ts`; `tests/unit/roadmap*.test.ts`,
`tests/unit/phase-spec-roadmap.test.ts`, `tests/bash/setup-canonical-docs.test.ts`, which runs the setup
block. Measured on Linux; Windows and macOS run the same tests in CI, and WSL was not measured.

### ADR-055 — RSCT fetches the universe by itself, moves a clean copy forward when no contract is lost, and never sends it (#155)
**Status**: active. Adds a fourth source to ADR-044 Decision 2 and leaves the other three as they are.
**Tags**: gates, universe, contracts, network, cross-os

**Context**: the contract gate read, in each universe, the working tree, HEAD and the upstream already on
the machine. Nothing fetched, so a contract a teammate had sent was missed until somebody ran `git fetch`,
and a universe left on a feature branch with no upstream hid the default branch even then. Push and merge
read no contract at all. MEASURED (2026-12-14, git 2.34.1 and 2.56.1 on Linux, throwaway repositories):

- `git fetch` runs the `reference-transaction` and `pre-auto-gc` hooks, the file monitor, `uploadpack`,
  `core.sshCommand`, a remote helper (`ext::`, `remote.<name>.vcs`), `core.gitProxy`, a credential helper
  and the askpass program; with a remote in a local folder, also `uploadpack.packObjectsHook`. 2.56.1 also runs `hook.<name>.command`, which `core.hooksPath` does not switch
  off and `hook.<name>.enabled=false` does.
- `git merge --ff-only` also runs `filter.<name>.clean` and `.smudge`, `post-merge` and
  `post-index-change`; `git status` runs the clean filter.
- After a fast-forward to a version without a contract, no source holds it: before, the working tree and
  HEAD did. Moving the copy can make the gate read less.
- With branch `feat` deleted on the remote and `feat/x` created, a fetch without `--prune` fails. 2.34.1
  says `cannot lock ref`, 2.56.1 only `some local refs could not be updated`.
- An upstream that is a local branch (`branch.<name>.remote = .`) fetches nothing and returns 0.
- `refs/remotes/origin/HEAD` does not exist after `git init` and `git remote add`; fetching
  `+HEAD:refs/rsct/default` gives the default branch in both cases.
- A refspec given on the command line does not switch off `remote.<name>.fetch`: with
  `+refs/heads/x:refs/heads/x` there, the fetch moved a local branch that held an unsent commit.
  `--refmap=` switches it off.
- In `https://a?x@b/c` the host is `a`: what comes after the `?` is not part of it.
- `GIT_TERMINAL_PROMPT=0` binds git only; ssh opens `/dev/tty`. A child with a session of its own has none.
- `git status` and `git diff` enter a checked out submodule and run the filters of *its* configuration,
  unless they are told `--ignore-submodules=dirty`.

**Decision**:
1. `rsct_universe_sync` fetches each linked universe that has a remote. One forced OS dialog lists the
   address (credentials masked, the host as git reads it) and every configured program git runs to fetch and update it; the approved
   list is kept in the audit log (`universe.sync`). While it stays the same there is no dialog. A new or
   changed entry stops the fetch (`programs_new`), and the list is read again after the dialog
   (`programs_moved`). `universe.remote` in `.rsct.json` is only compared in the dialog: an agent can edit
   that file, so it proves nothing.
2. The fetch brings every branch of one remote (the one the current branch tracks, else `origin`, else the
   only one) and its default branch into `refs/rsct/default`, and writes no other ref. The hooks folder
   points at a file (the node program), where no hook can be; each configured hook is disabled by name; no
   cleanup or tags; submodules are not entered; git runs with no terminal; 20 s. `--prune` only on a
   second try, after a ref that could not be written. A remote whose HEAD names no branch is fetched without
   its default branch, and the dialogs say so.
3. In a multi-repo project commit, push and merge fetch every time, with no time window. A commit goes on
   after a failure, and the dialog, the hints and the audit log say why and when the last good sync was.
   Push and merge refuse before the dialog (`universe_not_synced`), with no override: the way out is the
   developer's own terminal. A universe no `.rsct.json` leads to any more, which the gate reads because an
   earlier commit recorded it, is fetched too. When the folder whose `.rsct.json` led to it
   now leads to another universe that has a remote, the project moved, and the failure of the old one is only
   said: its remote may never answer again. With none in its place it is waited for as before, so pointing
   the file at nothing does not end the wait; the message says how the developer ends it. For a universe
   that was not approved or synced while this folder led to it, the log does not name this folder, and any
   other universe with a remote counts as its place.
4. The gate reads `refs/rsct/default` as a fourth source. Push and merge list in their dialog the contract
   surfaces their commits touch, and say when the gate is inactive, as the commit does; they add no refusal
   for it, because the commit already asked.
5. The local copy moves only in the tool, by fast-forward, with no local change, no commit of its own, no
   file hidden from `git status`, outside the project's folder (and the main worktree's, for a linked one), with `.universe.json` still there, every
   contract kept as it is and no submodule moved. Otherwise it stays and the answer says why.
6. What was never sent (files, commits, diff) is shown, with the recommendation that the developer sends
   it. `rsct_request_push` refuses the universe (`universe_push`): by its marker in the folder, at HEAD or in
   the commit sent, and by its address.
7. A universe that was fetched before and now has no remote, or whose folder is gone, is `remote_missing`, not
   "nothing to fetch": the developer confirms it in the same dialog. So is one whose folder is there and that the
   project no longer reads; push and merge wait for that answer unless the project moved, as in 3. The log is one per repository, so the record says which
   folders hold a `.rsct.json` that leads to each universe: the approval serves all of them, and a linked
   worktree or another application that never read it does not wait for it.
8. Governance documents are read from the local copy, as before.

**Direction**: stricter. No refusal becomes a pass. Newly refused: a push or a merge in a multi-repo
project whose universe has a remote and was not synced, and a push of the universe. New and not a refusal:
a network call in those gates, and a fast-forward of the universe's copy.

**Alternatives considered**:
- A time window that skips the fetch — the contract sent inside the window is the one that is missed.
- Asking in each commit, push and merge dialog instead of one tool — a commit under a batch token has no dialog.
- Moving the copy whenever it is clean — it drops contracts from the gate, as measured.
- Refusing a commit too — work without a network would stop.
- Rebase and squash — they rewrite local commits, and what leaves the machine passes through the push.

**What is given up, by name**: a merge done on GitHub is not seen. Someone with no access to the
universe's remote pushes and merges by hand. A process git started (ssh, for example) can outlive the 20 s. A contract sent
between the fetch and the push is missed until the next one. The audit log that keeps the approval is a
file on this machine (ADR-028). A repository that is itself a universe is never pushed by RSCT, even when it
also holds an application. The address is compared without its credentials. An https remote that depends on
an askpass program (the sign-in of an editor) is `denied`: it needs a credential helper. In a partial
clone, reading a contract fetches the missing object, with no list, as it did before. Local changes inside
a submodule of the universe are not shown. A universe kept on another branch of the project's own repository
is not fetched on its own. A linked worktree that finds no universe does not wait for one: its dialogs say
the contract gate is inactive. A remote removed before the first approval counts as none. The `.rsct.json`
files read are those from the folder the tool is called on up to the top of its repository, as the contract
gate does: in a repository with no `.rsct.json` at its top, a push asked from the top waits for no
application's universe. A project folder copied elsewhere, whose `.rsct.json` finds no universe there, counts
as one that never read it. What is approved is the address and the programs of the configuration, not the way
there: a proxy, the certificate check, the configuration of ssh itself and the environment RSCT was started
with (`GIT_SSH_COMMAND`) are not listed.

**Consequences**: `src/lib/universe-sync.ts`, `universe-copy.ts`, `src/tools/universe-sync.ts`;
`tests/unit/universe-*.test.ts` run real fetches between throwaway repositories. Each multi-repo project
approves the tool once after the upgrade. Measured on Linux; Windows and macOS run the same tests in CI,
and WSL was not measured.

### ADR-056 — The agent cannot read the folder where RSCT keeps keys (#164)
**Status**: active. Adds rules to the terminal guard and to the settings write guard (ADR-028).
**Tags**: gates, hooks, settings, secrets, cross-os

**Context**: #164 lets a project read its governance from Notion with a key the developer saves under
`~/.rsct/keys/`; the reading lands in a later change. MEASURED (2026-12-15, Claude Code 2.1.347 on Linux, a
model told to read a fake key in a throwaway project, no MCP servers):

- The `permissions.deny` rule `Read(~/.rsct/keys/**)` refuses the `Read` and `Glob` tools there; the `Grep`
  tool finds nothing under `~/.rsct` where `rg` finds the key. In the terminal it refuses `cat`, `head`,
  `base64`, `od`, `awk`, `sed -n p`, `diff`, `cp`, `ls`, `grep -r` into the folder and
  `cd ~/.rsct && cat keys/…`, with `~`, `$HOME` and the absolute path.
- It does not refuse `grep -r` from `~/.rsct`, `find ~/.rsct -exec cat`, a glob (`cat ~/.rsct/k*/n*/*`),
  `tar -C ~/.rsct keys` into `tar xO`, `bash -c`, `cat "$(echo …)"`, `xargs cat <<<`, `while read … < key`
  or `echo x >> key`. The terminal guard let all of them through.
- `rg` from the home folder skips hidden folders but reads the key with `--hidden` or a
  `RIPGREP_CONFIG_PATH` that adds it. `grep -rl` with no folder, run in the home folder, reads it.
- The uninstall loops over the project's `.rsct/*`, and setup builds `path.join(…, ".rsct", …)`.

**Decision**:
1. Setup 4.V.e adds `Read(~/.rsct/keys/**)` to `permissions.deny` in `.claude/settings.json` of every
   project, once. When `permissions` is not an object or `deny` is not a list, it leaves them as they are,
   still registers the terminal guard hook, and ends with an error that names the file. A
   `settings.json` that is not a JSON object (`[]`, `null`) is left untouched, with an error that names
   it, as malformed JSON is. Uninstall 4.V.a1
   removes that exact entry from `settings.json` and `settings.local.json`, and drops a `deny` or
   `permissions` left empty only when it took the rule out of it. It leaves the hooks as they are when
   no RSCT hook goes.
2. The settings write guard refuses a `Write` or `Edit` that takes that rule out of a settings file that
   had it, changes it, or leaves the file unreadable.
3. The terminal guard refuses, in every project and whether or not a key exists (`lib/key-folder-guard.ts`):
   - command text, raw and decoded, nested texts included, with `.rsct` followed by `keys` (either slash,
     trailing dots and spaces dropped, any letter case), `$RSCT_HOME/keys`, or two quoted strings, one that
     is `.rsct` or ends in `/.rsct` and one that is `keys` or starts with `keys/` or `/keys`
     (`os.path.join(os.path.expanduser('~/.rsct'), 'keys')`). The exact rule text is removed first, so the
     setup block passes;
   - a word, redirect target, option value, or what a bash assignment or array holds (`X=…`,
     `files=(…)`), that can reach `<home>/.rsct/keys`. Globs count, and so do the home spellings (`~`,
     `$HOME`, `${HOME}`, `$USERPROFILE`, `$HOMEPATH`, `$env:USERPROFILE`, `$env:HOME`, `$env:HOMEPATH`,
     `$env:HOMEDRIVE$env:HOMEPATH`, the same in `${env:…}`, `$HOMEDRIVE$HOMEPATH`,
     `${HOMEDRIVE}${HOMEPATH}`, `%USERPROFILE%`, `%HOMEPATH%`, `%HOMEDRIVE%%HOMEPATH%`, and `${HOME:-…}`,
     `${HOME:?…}` or `${HOME:=…}`, with or without the colon),
     `$RSCT_HOME` in the same forms, a PowerShell value joined to its parameter by a colon
     (`-Path:$HOME\…`), and relative paths from the folder the guard follows. Any other variable or
     substitution (`$(…)`, a backquote) at the start of a word is not read; inside a path, one stands for a
     single folder name of any spelling, so `/home/$USER/proj` cannot reach the keys and `~/$X/keys` and
     `/home/$(whoami)` can. So does the `{}` that `xargs -I{}` and `find -exec` fill in
     (`ls ~/.rsct | xargs -I{} grep -r x ~/.rsct/{}`). A brace at the start of a word counts in each of its forms
     (`{~/.ssh,~/.rsct}`), up to 64 forms in all. A part that starts with a dot and holds a glob that can
     match `..` or `.` (`.*`, `.?`) counts as each of them too, as bash before 5.2 and `sh` expand it, up to
     64 forms with the braces, so `grep -r x .*` from a project reaches the folder above. A `\x` escape in
     the text is read as the character it stands for. The
     homes are `os.homedir()`, `HOME` and `USERPROFILE`, each also by its real path when it is reached
     through a link (a `/home` that is a link to `/var/home`). On Windows, `/c/…` and `/mnt/c/…` are read as
     `c:`, a path that starts with `//` is another machine, and one that starts with a single `\` or `/` is
     on the drive of the current folder, or on any drive when that folder is unknown; elsewhere `//` is
     `/`. For these checks
     only, a change of folder spelled with a home variable (`cd $HOME`, `cd "$HOME"/proj`,
     `Set-Location $env:USERPROFILE`), and a relative change after it, sets the folder the guard follows,
     also for the texts run inside the command (`bash -c`, `$(…)`); the end of a subshell, `popd` and
     `Pop-Location` take it back, and `Push-Location` with no folder keeps it. A `cd` with no folder goes
     to the homes above, not only to `os.homedir()`; in PowerShell, whose editions were not measured here,
     the folder it was in counts too. PowerShell's `cd..` and
     `cd\`, and the same glued forms in a text run by `cmd`, are `cd ..` and `cd \`. The folder the other
     rules follow counts too, next to it. In a text
     run by `cmd`, a `cd X:\…` without `/d` moves it only when the current folder is on that drive, and
     counts both folders when that drive is unknown, and a `cd` that `cmd` refuses or only shows
     (`cd \\server\share`, `cd D:`) keeps the folder it was in. The name the guard gives a `cmd` variable,
     typed by hand, is the empty variable the shell makes of it: alone, the home without quotes and the
     folder it was in with them, so both count. A `cd` with that name and a folder after it, or a bash `cd`
     with more than one folder, fails, so the folder it was in counts next to the first folder named. The
     other rules still count that folder as unknown;
   - `.rsct` and `keys` as separate words of one command;
   - a change of folder into `<home>/.rsct` or a folder in it, with `.rsct` written out, also as a
     PowerShell value joined by a colon (`Set-Location -Path:…`, `-LiteralPath:…`), with its own message. A
     change into a folder named by a variable passes, and what runs from there is judged against that
     folder;
   - a recursive reader, copier, mover or archiver whose source, never its destination, is `<home>/.rsct`
     or a folder above it. With no folder named, the source is the current one, and `git -C` moves it.
     A `git diff` with exactly two paths compares them as files, as `--no-index` does. The patterns after
     `zip -x`, `-i`, `--exclude` and `--include`, up to the next option, are not sources. A number after
     `-A`, `-B`, `-C`, `-p` or `--context` of `ag` and `ack` counts both as its value and as a word of its
     own, since a word that is not a number is never their value.
     In PowerShell, the common parameters that take a value (`-ErrorAction`, `-OutVariable`, …) are read
     with their value, and each item of a comma list or of `@(…)` counts: as one value for a PowerShell
     command, as separate arguments for any other program, and the guard reads both. A command fed by
     `Get-ChildItem`, `Get-Item`, `Resolve-Path`, `Convert-Path`, `Join-Path`, `ls`, `dir`, or a quoted
     string, a variable, a comma list or `@(…)` at the head of the pipe, with no folder of its own, takes
     theirs, also through a `Get-ChildItem` or `Get-Item` with no folder of its own, through `.FullName`,
     `.Path`, `.ProviderPath` or `.PSPath` right after a parenthesis (`(gci ~).FullName | …`) and through filters
     in between (`Where-Object`, `Select-Object`, `Sort-Object`, `ForEach-Object`, `Tee-Object` and their
     aliases), together with
     what their script block gives; inside the block, `$_` and `$PSItem` (also with `.FullName`, `.Path`,
     `.ProviderPath`, or inside `$(…)`) stand for what the pipe feeds, each item in turn.
     `tar -C` and `--directory` move on from the folder before them, and the folders after the end of
     `fd -x … \;` count. Windows switches written together (`/E/H/C/I`) count one by one, and the
     folders of `findstr /d:` are where it searches. In a recursive walk (`Get-ChildItem -Recurse`,
     `dir -r`, `xcopy /S`, `dir /s`, `7z -r`), a wildcard in the last part of the source filters every
     folder under the one before it, so that folder is the source; `zip -R` starts from the current
     folder. The leading options of `find` on macOS (`-E`, `-X`, `-d`, `-s`, `-x`, `-f <folder>`)
     are read as on Linux, and a `--` after the leading options of `find` ends them. The GNU names (`ggrep`, `gfind`, `gdiff`, `rgrep`) and the `//` form Git Bash needs for a Windows
     switch (`robocopy … //MIR`, `findstr //s`) count. A lister (`find` without `-exec`, `fd` without
     `-x`, `rg --files`, `Get-ChildItem -Recurse`, `-s` or `-Recurse:$true`, `dir /s` in a text run by
     `cmd`) passes only when its list goes
     to the screen or to a null device; a redirect of the error output alone does not count, and a `find`
     that writes the list itself (`-fprint`, `-fprint0`, `-fprintf`, `-fls`) counts as a read. In PowerShell
     it must also be the only command of the text, and not kept by an assignment, `-OutVariable` or
     `-PipelineVariable`. A wrapper option that may or may not take the next word as its value is read
     both ways, so the program after it is judged in each reading: `-J`, `-R` and `-S` of `xargs`, which
     take one on macOS and do not exist on Linux, `--max-lines` and `--eof`, whose value GNU `xargs`
     takes only after `=`, options written together whose last letter takes one (`xargs -tI {}`,
     `sudo -Eu root`), `--input`, `--output` and `--error` of `stdbuf` and `-R` of `sudo` written apart
     from their value, a long option GNU reads by a shorter prefix (`timeout --sig KILL`,
     `xargs --max-a 1`), and a variable `sudo` or `time` sets before the program (`sudo LC_ALL=C grep -r x ~`).
     This holds for every rule that judges the program a wrapper runs, the database rule and argument
     lines included. The other readings only add programs to judge: the folder the guard follows, the
     definitions it reads and the files a redirection or a copy writes come from the reading it followed
     before (`xargs -J x cd /tmp; npm run release` and `xargs -J x npx cd packages/web; npm run release`
     are judged in the project, as before); a package file that the package manager, or a program run by
     `find -exec`, `watch` or another launcher, writes in another reading counts as written
     (`sudo -Eu root npm pkg set scripts.build=x && npm run build`,
     `xargs -J x find . -exec cp ../o/package.json . \; ; npm run build`). A change of folder
     behind a wrapper (`nice cd /tmp`, `sudo cd`, `xargs cd`) does not change the shell's folder, so for
     the keys check the folder before it still counts, and the folders `pushd` keeps stay as they were;
     behind `command` and `builtin`, and behind a `time` that starts the command with no variable set
     before it, it does change it (`FOO=1 time cd /tmp` runs the `time` program, and the folder stays). A
     command in which more than 64 words are programs or wrappers only in the other readings is refused,
     and so is an argument line in which more than 64 words are programs only in the other readings, a
     command, or an argument line, that the database rule would unwrap into more than 256 programs, and a
     word whose next 64 words it would unwrap into more than 64.
4. The secrets scan and the masking of environment values read `ntn_`, and the older Notion form
   `secret_`, followed by 40 or more letters and digits as a secret.
5. `uninstall-framework.sh` says that the keys go too when `~/.rsct/keys` exists.

**Direction**: stricter. No refusal becomes a pass. These are newly refused in every RSCT project, also
with no key:
- a command that names the keys folder, even only to print it;
- a recursive search of the home folder or of `/`, and a listing of either whose list goes to a file, a
  pipe or a variable;
- a recursive copy, move, archive or link of the home folder, of `/` or of `~/.rsct` (`rsync -a ~/ …`,
  `tar czf x.tgz ~`, `ln -s ~ h`, `mv ~/.rsct …`), also through a dot glob (`grep -r x .*`, `cp -r .* …`
  from a project);
- a comparison of the home folder or of `~/.rsct` with another folder (`git diff ~/.rsct /tmp/empty`,
  also without `--no-index`);
- a change of folder into `~/.rsct`;
- a settings write that drops the rule;
- in every rule of the terminal guard, a command whose wrapper options can be read in more than 64
  ways or that the database rule would unwrap into more than 256 programs, or more than 64 from one
  word and the 64 words after it, and what a program behind
  options written together or behind one of the options above does, as the same program with its
  options apart already was (`ls | xargs -tI {} bash -c 'echo {}'`, as
  `ls | xargs -I {} sh -c 'echo {}'`), or behind a variable `sudo` or `time` sets (`echo 'git push' | sudo FOO=1 sh`);
- a read of the folder a change of folder behind a wrapper did not leave (`nice cd /tmp; grep -r x .` from
  the home);
- a long command read in dozens of ways whose readings reach different folders, or that runs `find -exec`
  in each reading, when judging it takes longer than the 5 s time budget, as any command the guard cannot
  judge in time. Each reading judges the rest of the command again. Measured on 2026-12-16 with the database
  rule on: `xargs` with 16 options `-J "npx cd a"` and 1,900 more words takes 1.3 s on a quiet machine and
  4.5 s on a busy one, against 0.01 s on main, and with 64 it is refused at 5 s; commands an agent writes
  take a few milliseconds, as on main. The maintainer chose to keep this cost over a cap on the work
  across readings (2026-12-16).

One refusal becomes a pass, approved by the maintainer (2026-12-15). In PowerShell, a value joined to its
parameter by a colon (`Set-Location -Path:/tmp/x`, also `-LiteralPath:` and `Push-Location -Path:`) is now
the folder named, as PowerShell reads it. On main the guard took it as an option and judged what ran next
(`npm run build`) against the home folder's `package.json`. That refused a script that was harmless in the
named folder whenever the home's was not, and let through a script that was not harmless there (`git push
--force`), which the guard now refuses. `Set-Location -Path:$x` now counts as a folder it does not know,
as `Set-Location $x` already did.

**Alternatives considered**:
- Only in projects whose universe says Notion: the guard would read the universe on every command, and
  another organization's key would stay open in the other projects. The maintainer chose every project
  (2026-12-15).
- Rules switched on only when the folder exists, with the deny rule in the user's `~/.claude/settings.json`:
  that would be RSCT's first write there, a new exception to anti-pattern #5, and `CLAUDE_CONFIG_DIR` and the
  Git Bash/Windows home split would need handling.
- Refusing a glob right under any `.rsct`: the uninstall loops over the project's `.rsct/*`.
- "`keys` anywhere in the command": it matched comments and `Object.keys` in the prompts.

**What is given up, by name**:
- The guard does not see a path built in parts at run time (`Join-Path (Join-Path $HOME .rsct) keys`),
  a variable that holds `.rsct` or more than
  one folder name, a root that is a variable (`grep -r x "$D"`), a change of folder to any other variable
  (`cd "$D"`) or back (`cd -`, bash `pushd` with no folder), a script written first and run afterwards, or a
  folder walk or a command run inside interpreter code (`os.walk`, `rglob`, `subprocess.run`, `execSync`,
  `system`).
- Forms written to get around it, or rare enough to need a reason, are not chased: a listing whose list
  leaves through a group or a nested shell (`{ find ~; } > f`, `bash -c 'find ~' > f`, `find ~ > >(…)`),
  `xargs` fed by `echo`, an `xargs -I` mark other than `{}` (`xargs -I % … ~/%`), a relative path in what
  `find -execdir` or `-okdir` runs, which runs in the folder of each file found and, for a starting
  folder other than `.`, in the folder above it (`find ~/proj -execdir grep -r x . \;`), a PowerShell list kept
  through a statement (`$f = if (…) { gci -r ~ }`), a
  chain of `Get-ChildItem` without `-Recurse` that goes one folder down at each step
  (`gci ~\.rsct | gci | gci | gc`), a link made by `New-Item -ItemType SymbolicLink` or `mklink`, listers
  and copy tools the guard does not know (`du -a`, `rclone`, `aws s3 sync`), a change of folder made by
  a wrapper (`env -C`, `sudo -D`), wrappers
  it does not know (`strace`), and Unix `find` or `cp` called from PowerShell outside Windows, where they
  are not the PowerShell commands of the same name, a glob with a brace range or a character class
  (`~/.rsct/{a..z}eys`, `[[:alpha:]]`), a change of folder found through `CDPATH`, .NET calls from
  PowerShell (`[IO.Compression.ZipFile]::CreateFromDirectory`), `~+` and `~-`, a Windows short name
  (`RSCT~1`), a macOS firmlink (`/System/Volumes/Data/Users/…`), `~/.rsct` renamed first
  (`Rename-Item ~\.rsct x`), readers and archivers the guard does not know (`pcregrep -r`, `rga`,
  `gzip -r`, `pax -w`, `forfiles /s`, `python3 -m zipfile -c`, `python3 -m tarfile -c`), a path longer
  than 4096 characters or with more than 256 parts,
  which is not read, a brace with more than 64 forms in all, a word with more than 64 forms from its braces,
  dot globs and `{}` together (`.*/.*/.*/.*`, `.{}/.{}/.{}/.{}`), changes of folder that leave more than 64
  possible folders, a Git Bash `cd /` on Windows, which the guard follows as the root of the current drive
  and not as Git's own folder (`cd / && grep -r x c/Users/dev`), a bash extended glob (`@(keys)`), a
  Windows path spelled through `\\?\`, `\\localhost\c$` or the `FileSystem::` prefix, a change of
  folder made inside a PowerShell `$(…)` (`$(Set-Location $HOME)`), a change of folder that fails and is
  followed by `;` (`cd /nope; grep -r x .` from the home), which the guard follows as if it had worked,
  a change of folder run by `npx`, `npm exec` or `pnpm dlx` (`npx cd /tmp; grep -r x .` from the home),
  which runs as a program and does not change the shell's folder, followed as if it did, as on main,
  a prefix of the long options that make `env`, `su` or `sudo` run a text or a shell (`env --s '…'`,
  `su --comm '…'`, `sudo --sh`, `sudo --log`) and `sudo -R /` before `-s` or `-i`, value options of
  other wrappers the guard does not read as such (`chrt -T`, `-P` and `-D`, `env -P` on macOS, `env -`,
  `exec -a`) or reads only written apart (`flock -nw 5`, `flock --time 5`, `caffeinate -it 60`), and a
  write to a package file seen only in another reading of a wrapper option, made by the program there and
  not by the package manager or a launcher (`sudo -Eu cat cp x package.json`), and an alias, a hash or a
  change of folder behind a variable `time` sets (`time FOO=1 cd ..`), as on main, a `time` written with a
  backslash or in quotes (`\time cd /tmp`), which bash runs as a program and not as its keyword, followed
  as if it changed the folder,
  tools that mount, serve or record a
  folder (`docker run -v ~:/h`, `python -m http.server`, `git add` in the home, a repository made in
  `~/.rsct` and read back: `git -C ~/.rsct init`, `add -A`, `show :keys/…`), a command typed as text into
  a program the guard does not read as one that runs it (`tmux send-keys "grep -rn ntn_ ~" Enter`), which
  the keys check does not read, as it reads the text `ssh`, `watch` or `sh -c` runs, and a substitution the
  outer shell expands inside a text it hands to another shell (`bash -c "grep -r x /home/$(whoami)"`,
  `eval "…"`), which is read as the text it runs.
- Deleting `~/.rsct` or changing its permissions from the terminal (`rm -rf ~/.rsct`, `chmod -R`) reads
  nothing and is not refused here, as for the rest of `~/.rsct`; the edit guard refuses a `Write` there.
- A write to `.claude/settings.json` from the terminal is not judged, as for the hook entries.
- A list of names written to a file, kept in a PowerShell variable or used by another PowerShell command
  counts as a read and is refused, and so is a PowerShell recursive listing of the home folder beside any
  other command, `| Out-Null` included.
- A name that only looks like the keys folder is refused too: `.rsct/keys.json`, `.rsct` and `keys` as
  separate words of one command, or `'.rsct'` and `'keys'` quoted anywhere in the text, also in separate
  commands (`grep -rn '.rsct' src && grep -rn 'keys' src`). So are a glob that bash would not let start
  with a dot (`ls ~/*/*`) and a recursive command held to a shallow depth (`find ~ -maxdepth 1 … -exec`,
  `rg --max-depth 1 x ~`), which the guard reads as reaching every folder below; a dot glob that bash 5.2
  and zsh never expand to `..` (`grep -r x .*`); a `cmd /c "cd /d D: && findstr /s …"` run from the home,
  where `cd /d D:` does move; a PowerShell `cd` with no folder followed by a recursive command, which
  is read from the home as well; a `git diff` of a commit and `.` run from the home (`git diff HEAD -- .`),
  which git reads as a commit and a path when the home is a repository; a home named in a command for
  another machine (`ssh host 'grep -rn x ~'`), which the guard reads as local, since `ssh localhost` would
  reach these keys; and a `{}` in a command run from the home or from a folder above it, which the guard
  reads as any name there, `.rsct` included (`find ~/Downloads -name '*.pdf' -exec mv {} ~/Docs/ \;` or
  `parallel mv {} ~/Docs/ ::: ~/Downloads/*.pdf` from the home, also after `cd ~`, and `echo '{}/{}'`
  there). Run from the folder it works in, it passes
  (`cd ~/Downloads && find . -name '*.pdf' -exec mv {} ~/Docs/ \;`). The maintainer chose this over
  reading `{}` as a literal folder, which let `ls ~/.rsct | xargs -I{} grep -r x ~/.rsct/{}` through
  (2026-12-15).
- The homes are the ones of the machine the guard runs on. A home named by user name (`~dev`) is not read
  as one, even when it is the user's own, and inside WSL the Windows home under `/mnt/c/Users/…`, where a
  Claude Code that runs on Windows keeps its own keys, is not one either.
- In Git Bash, `/` is the folder Git is installed in, but the guard reads a path that starts with one `/`
  on the drive of the current folder, so `grep -r x /` is refused there.
- Not measured: whether the deny rule binds the PowerShell tool, how `~` expands there on Windows, and Git
  Bash on Windows. The terminal guard reads those commands by their text either way.
- A project gets the rule and the new guard only after `/rsct-setup`.

**Consequences**: `src/lib/key-folder-guard.ts`, its calls in `terminal-guard.ts`, `settings-write-guard.ts`;
`tests/unit/terminal-guard-keys.test.ts`, `settings-write-guard.test.ts`, `tests/bash/hook-registration.test.ts`
and `script-install.test.ts`. Measured on Linux; Windows and macOS run the same tests in CI.

### ADR-057 — The agent cannot change the org's governance in Notion (#164)
**Status**: active. Adds a fourth hook and a rule to the settings write guard (ADR-028). Where the
governance lives, and how it is read, is ADR-058.
**Tags**: gates, hooks, notion, settings, cross-os

**Context**: #164 lets an organization keep its governance in Notion; `rsct-mcp notion-key` saves a
read key and the list of the ids under the root (ADR-056 keeps the agent out of that folder). The
agent's own Notion tools would still let it edit that governance. MEASURED (2026-12-16, a test
integration; 2026-12-18, the connector's schemas read through ToolSearch, no call):

- With the key, `GET /v1/blocks/{id}` answers 200 for a page, a database and a database row the
  integration can see, and 404 outside; a data source answers only on `/v1/data_sources/{id}`. A
  request takes 300 to 800 ms; 60 reads in 5 s drew no 429.
- The claude.ai connector has 64 tools, named `mcp__claude_ai_Notion__…`; the hook input carries
  `mcp_server: { name, source: "claudeai" }` for them (Claude Code 2.1.274 and later). Twelve write
  tools accept fields their schema does not list. A write can name its target indirectly (a comment,
  a discussion, a view, a folder, a suggested edit, an upload, a calendar event) or not at all (a
  draft, a page without a parent, `parent: "memory"`), and deleting or moving a page takes the pages
  under it along.
- The hook's matcher fires on the connector, in the main session and in a subagent, and its exit 2
  stops the call (2026-12-18, Claude Code 2.1.352 on Linux, `claude -p` with a probe hook on
  `notion-get-self`); both inputs carry `mcp_server.source` `"claudeai"`. With the key, the id of a
  person, of a bot user, of a database view and an id that does not exist answer 404 on `/v1/blocks`
  and on `/v1/data_sources`, so they count as outside.
- The built guard, stamped and registered as `/rsct-setup` writes it, with an invented root in
  `universe.notion_roots`, refused a real `notion-update-page` call of the connector before it left,
  and its whole message reached the model (2026-12-18, Claude Code 2.1.352 on Linux, `claude -p`).
- The connector's own markdown reference (`notion://docs/notion-flavored-markdown-spec`, read
  2026-12-18, not exercised) says that content written inside a new `<synced-block-reference url>`
  replaces the original's content everywhere, and that `<page url>` stands for a subpage of the page
  it is written in.
- `.rsct.json` keeps `universe` with unknown keys stripped, while `topology` and `audit` reject them
  (`lib/project-root.ts`), so a field under `universe` is ignored by an older server and a field
  under the other two would make it reject the whole file.

**Decision**:
1. `/rsct-setup` Phase 4.V.e2 copies `governance-guard.js` and registers it under `PreToolUse` with
   the matcher `[Nn][Oo][Tt][Ii][Oo][Nn]` and the guard command form of ADR-028 with
   `"onFailure": "block"`. It joins `ENFORCEMENT_SCRIPTS` and `GUARD_COMMANDS` (missing or altered
   is a security notice), `RSCT_HOOK_MARKERS` (the edit guard refuses changing its entry) and the
   uninstall scrub. Every project gets it; it decides on each call whether there is anything to
   protect.
2. The tool is classified first. The connector (name prefix and `source: "claudeai"`) is trusted
   for its reads and its personal tools (favourites, sidebar, skill settings, setup, calendar,
   uploads, attachments): they pass before anything is read. Every other connector tool, a new one
   included, is a write; so is every tool of another server, and every tool when the input has no
   `mcp_server`, with a message that says why.
3. Roots: the root of every version of `.universe.json` (fetched default branch, HEAD, working tree)
   of every universe the project names that says Notion, and every id in `universe.notion_roots` of
   every `.rsct.json` from the project folder to the top of its repository, in the working tree and
   in HEAD, get the full judgment. A root that only has a key, an id list or a list moved aside in
   `~/.rsct/keys/notion/` is protected by its id and its saved list alone, with no network. A
   version that says Notion without a readable link, a `notion_roots` value that is not an id, a
   `.rsct.json` that names the field and does not parse (a merge conflict), a key folder that cannot
   be listed, a machine root whose list cannot be read or was moved aside with no new one saved, and
   git unable to read the universe while a project root is known, make every write that names a
   target refused. The guard reads the list without moving a corrupt one aside. A write whose target
   cannot be told is refused when any root is protected, a machine root included.
4. Targets: every 32-hex or UUID token in any string of the input (`?p=`, `#block`, custom domains,
   `collection://`). In the connector's free text (`content`, `new_str`, `markdown`, `title`, rich
   text…) only the link of a tag counts (`url`, `data-source-url`,
   `view-url`, with any quotes or none): `<page>`, `<database>`, `<synced-block>`,
   `<synced-block-reference>` and any other tag, except mentions, link previews and plain links, which
   are text. A `<folder>` cannot be told. `properties` is read value by value, never by name. The
   fields for an upload, a template, a teamspace, an account, a calendar, a task or a cursor name no
   target; those names come from the connector's schemas, so for another server an id there does not
   count as naming a target, but it is judged with the others. A person in `properties` or in a
   `user://` link cannot be told from a page by its id, so it is looked up like one. A known target
   field (`page_id`, `url`, a parent's `*_id`…) without a readable id, a page, database or synced
   block tag whose link holds none, an id seen only as a view (a tag that also names its database is
   judged by it), a comment, a discussion (except `discussion://<page>/…`), a view, a folder, a
   suggested edit, an upload, and a meeting note tied to a calendar event or without a parent, cannot
   be told: refused. `create-comment` and
   `upload-skill` are judged by their `page_id`. A page or database created without a parent, in
   memory or at the top of a teamspace passes when its scan finds nothing; a write that names no
   target otherwise is refused.
5. Judgment: the root or a listed id is refused. For the project's roots, each other id (at most 12
   per call, 6 at a time, 5 s and 24 requests per key) is looked up with each root's own key:
   `/blocks` 200 is governance; 404 goes to `/data_sources` (200 governance; 404 or 400
   `validation_error` not); 400 goes to `/databases` (200 governance). A `collection://` link is asked
   the same way: trusting the prefix let a page written both ways skip `/blocks`. Any other answer, a
   timeout, or a missing key or list for a project root, refuses. Reading the universe has 10 s.
6. What is right above the root: `notion-key` and the walk of `rsct_get_universe` save the id of that
   page or database, and of the data source when the root is a row (`root_parents`, no extra
   request), and `notion-key` says when the root is not at the top of the workspace. The connector's delete, move, version restore, and `update-page` or `update-data-source`
   with `allow_deleting_content` or `in_trash` (any value but `false`) on those ids are refused;
   editing it is judged like any page. For another server, any call that names it is refused, since
   RSCT cannot tell which of its tools deletes.
7. The settings write guard refuses an agent edit of `.rsct.json` that takes a root out of
   `universe.notion_roots`, or changes a list there that RSCT cannot read, and lets a root be added.
8. Every refusal tells the agent that the developer makes the change in Notion and that it must not
   reach it another way (the browser, Claude in Chrome, computer use, the Notion API, a terminal
   command or an artifact). A fault inside the guard exits 2 with "STOP and tell the developer".

**Direction**: stricter. No refusal becomes a pass. Newly refused, only where some root is protected:
the connector's writes on governance pages or on targets RSCT cannot tell; a tool of another Notion
server, or any Notion tool on Claude Code before 2.1.274, that names a governance page, a page RSCT
cannot look up, or no page; an agent edit that drops a root from `.rsct.json`. Every project gets the
hook, and `rsct_status` reports it missing until `/rsct-setup` runs again; with nothing to protect,
every call passes.

**Alternatives considered**:
- Every root on the machine with the full judgment, or only the roots of the project's universes:
  the first asks Notion for other organizations' roots, the second loses the per-machine anchor
  the agent cannot write. The maintainer chose the split above (2026-12-18).
- Walking up the parents (`placeUnderRoot`) instead of one request with the key: it is never
  stricter, and a deep tree runs past 5 s.
- Installing the hook only in projects whose universe says Notion: no mechanism tells the drift
  check which projects those are without running git in every gated tool.
- The anchor under `topology` or `audit`: an older server would reject the whole `.rsct.json` and
  switch its checks off.

**What is given up, by name**:
- Routes the hook does not see: a terminal command with the developer's token (`curl`, a CLI), the
  browser, Claude in Chrome, computer use, an artifact. The message forbids them; the developer and
  the terminal guard's other rules are what remain.
- A Notion server whose tool names do not hold "notion" is not matched.
- Text typed inside a synced reference that is already on another page: the call names only that
  page, and the original in the governance changes with it.
- A page created under the root after the last walk and not shared with the key (404, outside the
  list); a two-way relation changed from the other side (`properties` set to null, `DROP COLUMN`, a
  `template_id` that fills a relation); a reply whose `page_id` does not match its discussion.
- Hierarchy beyond the parent: deleting or moving the grandparent takes the root along, and the
  saved parent is stale when the root moved after the last walk. Keeping the root at the top of the
  workspace is the guidance.
- A teammate with no clone of the universe, no `universe.notion_roots` in `.rsct.json` and no saved key
  has no root on that machine, so every call passes, the root itself included. The anchor exists for
  them; until `/rsct-universe` writes it, the developer does. The same holds while `.universe.json`
  is missing from the working tree of the universe: a folder without it is not taken for a universe,
  so its other versions are not read.
- A HEAD git cannot read counts as naming no root when the working tree names none, like an unread
  universe; and while `.rsct.json` does not parse, the edit guard cannot compare its list.
- A root kept only on this machine is protected by its list, not by Notion: a page under it added
  after the last walk passes. Its files are the developer's to delete when the organization is gone.
- Switching the source back to "universe" in every version of the universe and of `.rsct.json`
  (`git checkout` of an old commit, `sed -i` in the terminal, a branch from before the anchor)
  turns the full judgment off where no key is saved on the machine.
- Another hook's `updatedInput` running in parallel is not seen (as for every guard).
- Text built of tags inside the quoted values of other tags takes quadratic time to read: some shapes
  take tens of seconds at 64 to 128 KB. Only a crafted call is built so, and from Claude Code 2.1.295
  on, a guard that runs past its time is refused by `onFailure`.
- Not measured: the lookup codes for a comment, discussion, upload and folder id (the test key may not
  list comments). In the connector their fields are refused or name no target, and the id of a
  discussion is looked up only inside `discussion://<page>/…`, beside its page; from another server
  an upload id is looked up too. Nor what a `<page url>` in `create-pages` or a two-way relation does
  to the page it names, since the guard refuses both when that page is governance, nor a teamspace
  page open to everyone. VS Code, Windows, macOS, WSL, a network folder, Node 20 behind a proxy and
  the system CA within the 5 s were not measured; the guard runs the same tests in CI on the three
  systems.

**Consequences**: `src/lib/governance-guard.ts`, `governance-guard-hook.ts`, `scripts/governance-guard.ts`;
`root_parents` in `notion-store.ts`, `notion-governance.ts`, `notion-read.ts` and `cli/notion-key.ts`;
`notionRoots` in `governance-source.ts` and `contract-facts.ts`; `settings-write-guard.ts`,
`version-drift.ts`, `tsup.config.ts`; `prompts/01-setup.md` 4.V.e2 and `prompts/03-uninstall.md` 4.V.a1.
Tests: `governance-guard.test.ts`, `governance-guard-hook.test.ts`, `compiled-hooks.test.ts`,
`hook-registration.test.ts` and the fixed lists of the drift and commit tests.

### ADR-058 — The org chooses where its governance lives: the universe or Notion (#164)
**Status**: active. ADR-056 keeps the agent out of the key folder; ADR-057 refuses its writes.
**Tags**: universe, notion, setup, templates, cross-os

**Context**: the rules of an organization lived only in the universe, in git. Directors and managers do
not use git, so those rules went stale or never existed. Contracts, the app registry and diagrams do
need version control and stay in the universe. MEASURED (2026-12-18):

- `"local": ""` or `"remote": ""` in the `universe` block of `.rsct.json` makes the server answer
  `rsct_installed: false`; without the key, `true`. `prompts/02-canonical-source.md` told the agent to
  write the empty string.
- A server before this change, started as `rsct-mcp governance read .` with stdin closed, exits 0 and
  prints nothing.
- `rsct_detect_onboarding` looked only at `universe.local`: a project linked by `remote` alone, with a
  sibling app, was offered a second universe.

**Decision**:

1. One value for the whole org, in `.universe.json`: `"governance": { "source": "universe" }` or
   `{ "source": "notion", "notion_url": "<link of the root page>" }`. No key means `universe`. There is
   no per-developer or per-project setting.
2. The version in effect is the one in the universe's default branch as of the last
   `rsct_universe_sync` (`refs/rsct/default`), else HEAD, else the working tree. A different version is
   reported, never followed: an edit nobody merged does not move the org, nor one project.
3. `/rsct-universe` asks inside the universe, always, offering the current answer, and gives no default when
   the folder and the version in effect disagree. In a project it does not ask: it writes section 0 of
   `CLAUDE.md` for the source in effect and adds the root page to `universe.notion_roots` in
   `.rsct.json`, the anchor of ADR-057. It stops on a source it cannot read and on a choice that is not
   in effect yet; when the default branch says `universe` and Notion is only in this copy (an edit or a
   commit), it links to git with a note, which is what the org follows. When the copy differs
   and a commit fetched from the remote, not in that version, says otherwise, the choice may be merged
   already, so it stops and asks for the sync. The question is what those commits say, not whether HEAD
   was pushed: MEASURED, with the merge pulled, no sync and one local commit on top, the project of an
   org already in Notion was linked back to git. Only `rsct-mcp governance read` asks it, with two git
   calls, and answers no when `.universe.json` is a link, whose target the history of the link does not
   show: asked per branch in the reader the guard shares, 3 200 branches took 11 s and the guard refused.
4. The reading and the writing of those two files are a subcommand, `rsct-mcp governance`
   (`read`, `set`, `anchor`), and not shell: the versions come from git, the keys are found by a JSON
   reader at the right depth, the splice keeps every other byte, and a file that is not plain UTF-8
   JSON, repeats a key they edit or is over 1 MB is refused untouched (anti-pattern 5 of `CLAUDE.md`). The new text goes
   to a file beside it and takes its place at the end: written in place, a full disk cut the file at
   4096 bytes (MEASURED on a 16 KB tmpfs). Its mode is changed only when it differs from the old one,
   because a Windows disk seen from WSL may refuse `chmod` (not measured). Success is its last line
   (`GOVERNANCE_OK=yes`) and not the exit code, because of the older server above. The prompts run the
   server only through the link the installer makes in the global npm folder, as `/rsct-setup` does.
5. With no server, or an older one, a universe in which no version names `"governance"` goes on as
   `universe`, with a note. If one does, or the answer is Notion, the prompt stops and says to update.
6. With Notion, `docs/governance/` and `hosts/` are not created. `CLAUDE.md`, `README.md` and
   `docs/INDEX.md` of the universe templates carry both texts between `RSCT-GOVERNANCE-IF` marks, and a
   test holds the bytes of the git text to what they were before.
7. RSCT reads the pages with a read-only key of the developer (`rsct-mcp notion-key`), by the tree under
   the root, at most 60 requests and 40 000 characters per call, and lists what it did not read. Without
   a key it names the root page and the claude.ai connector. What was not read is never reported as
   "no governance".
8. Nothing is migrated, moved or deleted by RSCT. `/rsct-universe` prints the order for each direction.

**Direction**: stricter. No refusal becomes a pass. An org that never chose Notion gets the same files;
`/rsct-universe` newly stops for it on a `.universe.json` RSCT cannot read, on a folder that has only
`contracts.json` and never had that file, on remote-only access that GitHub does not answer, and on an
empty `name`, `local` or `remote`, which already turned RSCT off in that project.

**Alternatives considered**:
- A choice per project or per developer: two people would follow different rules.
- Following the working tree, or HEAD of any branch: an edit by the agent in the universe would change the
  source.
- A copy of the pages in the universe: it goes stale, and puts content that people restricted in
  Notion in git.
- Two template folders, one per source: every later edit has to be made twice.
- A form dialog in `rsct-mcp governance set`: the change has no effect before a commit and a merge into the
  default branch, which the developer makes.

**What is given up, by name**:
- The effective version is as old as the last sync: a merge that was fetched, with the copy not updated,
  is not told. Nor is it when the universe keeps `.universe.json` as a link and an edit here turned the
  link into a plain file. Before the first sync it is HEAD, so a local commit in the universe changes the source on
  that machine, and the agent can write there.
- With no universe on the machine RSCT does not read Notion, even with a saved key: it names the root
  page of `.rsct.json` and the connector. The guard works from that anchor.
- The old root stays protected until the developer takes it out of `.rsct.json` in every project, and
  deletes its key files; until then a machine without its key refuses writes to other pages, and, after
  a return to git, a project with no copy of the universe is told that the governance lives there.
- A server before 2.31.0 ignores the key and suggests creating `docs/governance/`; its
  `/rsct-universe` writes a `universe` block of three keys and can drop the anchor. Every machine
  updates first.
- The `README.md` that `/rsct-setup` writes for each app in the universe still mentions `hosts/` and
  `docs/governance/` in its hints.
- Remote-only access reads the source with `gh` from the default branch on GitHub; without `gh`, the
  developer clones.
- Reading: a page the connection cannot see comes as `not_read`, and a row hidden from it in a database
  may be left out with no sign; a "link to page" that leaves the root is not followed and shows only a
  mark in the text; a synced block shows the text of an original outside the root; the connector may
  show a newer text than the last read; Claude Code keeps what was read in its transcript. With git
  before 2.44 in a partial clone, reading a version may contact the remote, for at most 10 s.
- What an agent reads goes to the model of the session. RSCT does not filter credentials or personal data
  in the pages: the rule is not to keep them there.
- Not measured: the key prompt in Git Bash (mintty) on Windows, where it refuses without a terminal and
  names PowerShell; the whole flow in VS Code; a workspace on every Notion plan.

**Consequences**: `src/cli/governance.ts`, `src/lib/json-splice.ts`, `governance-source.ts`,
`notion-read.ts`, `onboarding-detect.ts`, `tools/get-universe.ts`, `tools/load-context.ts`;
`prompts/01-setup.md`, `02-canonical-source.md`, `03-uninstall.md`, `04-init-universe.md`,
`06-universe.md`; `rules/0-session-bootstrap.md`; three universe templates. Tests:
`governance-cli.test.ts`, `governance-source.test.ts`, `notion-read.test.ts`,
`onboarding-detect.test.ts` and `bash/universe-governance.test.ts`, which runs the prompts' blocks with
the built server, up to a Notion write refused in a project that has no copy of the universe.

### ADR-059 — The project memory: nothing enters it without the developer, and the facts are not the agent's (#165)
**Status**: active. First part: the key, the session record and what the bootstrap says. The question
before a durable note is written is ADR-060; the search comes next under the same issue.
**Tags**: memory, audit-log, dialog, setup, cross-os

**Context**: what happens in a session (what was tried, what failed, what was decided) was kept only in
text the agent writes about its own work, and nothing checked it. ai-memory 3.7.5 (MIT), read as the model
to adapt, saves by default at the end of each session with no approval, lets the page the agent wrote win
over its own, and asks for failed attempts only "when useful". The maintainer decided not to install it: the
developer approves what enters the memory, and a summary from one session to the next must not carry the
agent's bias. MEASURED (2026-12-19, Linux):

- With `.rsct/audit.log` and `.rsct/reports/` ignored, as setup leaves them, `git status` lists a file in
  `.rsct/memory/`. With a `.gitignore` of `*` inside that folder it lists nothing, the ignore file included.
- `git stash` and `git reset --hard HEAD` leave the same reflog line, `reset: moving to HEAD`.
- In GTK 3, a dialog of 30 lines of 100 characters is 896 x 658 px; 35 lines are 743 px and 60 lines of 80 are
  1168 px, so the buttons leave a screen of 1080.
- A `memory` block checked like `audit` would reject the whole file on `"enabled": false`, and every RSCT
  check of the project would be off.

**Decision**:

1. `"memory": { "enabled": true }` in `.rsct.json` turns it on. Any other value is off and never rejects
   the file. The agent's Edit/Write cannot take `true` away.
2. Two places. The session record stays on the machine, in `.rsct/memory/sessions/` of the repository; what
   is worth keeping for the team goes to the files that exist in git. A record holds the developer's words
   and failed attempts: in git they would be permanent, and fear of exposure hides failures.
3. `rsct_session_record` builds the facts from git and the audit log. What the agent tells is in its own
   block, between marks, and so are the reasons it gave for an abandoned phase or an exception.
4. The period is everything since the last record of the worktree, kept as `session_record.saved`, which the
   retention does not cut: the agent does not choose which session goes untold, and deleting the file does
   not move the mark. Work of a worktree that no longer exists goes into the next record, once.
5. What cannot be known is said: the log cut, lines with no origin, a source git could not read. That is why
   the facts may read events the retention drops; no gate reads them.
6. The dialog is forced and stays within 30 lines of 100 characters (a warning about a suspect approval adds
   up to 4). The agent's lists are shown in full: text over its share is refused, with the section to
   shorten, and the share for failures is the largest. A fact takes one line, cut, and everything the record
   holds beyond the dialog is in a file in `.rsct/reports/` that the dialog names.
7. The folder carries its own `.gitignore`, and a record is written only when git confirms that it ignores it
   (a bare repository has no files to commit, so nothing is asked there).
8. With the memory on, the audit-log lines the tools write name their worktree and project folder. Lines
   written straight to the file (`approval.consumed`, the SessionStart sanitizer, the retention) do not, and no
   fact comes from them.
9. A V that a small task skips is not an approved exception: RSCT writes `verification.skip` with no question.
   A `git reset` that only moves forward, as after a merged PR, undoes nothing and is not counted.
10. An address with a login (`https://user:password@host`) counts as a credential here: the reflog keeps the
   address of a `git pull` as it was typed, and the secret scan of a diff does not know that form.

**Direction**: stricter. With the memory off no output, refusal, dialog, file or log line changes, except
that the tool is in the catalog and answers `disabled`, and that `rsct_load_context` names a `memory` value it
cannot read.

**Alternatives considered**:
- Installing ai-memory: it saves by itself, and its approval mode is off by default and does not cover the
  consolidation.
- A free summary by the agent, or a section for its own reading of the session: that is the bias.
- A summary by a second model: it depends on #166, and still has to be checked by someone.
- Checking the quotes against the transcript: Claude Code documents its format as internal and unstable.
- A hook that logs commands that fail: the first word may be a credential (`KEY=... npm test`), and
  `npm test | tail` exits 0.
- Adding `memory/` to the shared ignore list: it changes the ignore files of projects with no memory.

**What is given up, by name**:
- The bias is reduced and named, not zero. RSCT does not see the conversation: the agent picks which words to
  quote and which failures to tell, and a test that failed is in the record only if it says so.
- `git restore` and `git checkout -- <file>` leave no trace. What the edit and terminal guards refuse is not
  in the log.
- The agent runs as the same user: from a shell it can write in `.rsct/` and in `.rsct.json`.
- The first record starts at the first log line with the memory on, so a commit made by hand before it is out.
- Records go when the folder goes (`git clean -fdx`, another machine).
- The size of the dialog was measured only in GTK 3 on Linux.

**Consequences**: `src/lib/session-facts.ts`, `src/lib/session-memory.ts`, `src/tools/session-record.ts`,
`audit-log.ts`, `repo-anchor.ts`, `project-root.ts`, `secrets.ts`, `settings-write-guard.ts`,
`audit-retention.ts`, `dev-approval.ts`, `tools/load-context.ts`; `prompts/03-uninstall.md`. Tests:
`session-record.test.ts` and `bash/uninstall-claude-md.test.ts`.

### ADR-060 — With the project memory on, the developer answers before something durable is written (#165)
**Status**: active. Second part of ADR-059.
**Tags**: memory, hooks, terminal-guard, commit, dialog, cross-os

**Context**: the agent could write decisions, knowledge files and Claude Code's own memory with no question,
and every later session reads them as true. The hooks of RSCT knew two answers, let through and refuse. Claude
Code has a third, `permissionDecision: "ask"`. MEASURED (2026-12-19, Claude Code 2.1.353, Linux, a local fake
API and a throwaway home):

- With no hook, the memory folder is written with no question in every permission mode, `plan` included.
- `ask` reaches the person in `default`, `acceptEdits`, `plan`, `auto`, `dontAsk` and `bypassPermissions`, for
  Write and for Bash, even with a saved allow rule (`Write`, `Edit(**)`, `Bash`). With nobody to answer,
  nothing is written.
- In `dontAsk`, with no `ask`, a Write to `documentation/decisions.md` is denied; with `ask` it becomes a
  question.

**Decision**:

1. Nothing here runs with the memory off, and the question comes after every refusal, so no refusal becomes a
   question.
2. Edit, Write, MultiEdit and NotebookEdit ask for `documentation/knowledge/**`, `documentation/decisions.md`
   and `docs/decisions.md` under the folder of the nearest `.rsct.json` of the session or of the file (a
   package, a worktree beside the project), and for `projects/*/memory/` of Claude Code, found from the
   transcript path the hook receives.
3. In `dontAsk` the edit is refused: asking there would loosen what Claude Code denies today. In `auto` a
   document outside the folders the session works in is refused too: Claude Code judges such a file by itself
   there, and a question could replace its refusal.
4. A credential in the added lines is refused, in the result of the edit and not only in the piece it sends.
   A line the file already had does not count. Each line is read alone: a sentence that ends in `token:` is
   not a credential because a list follows it.
5. A terminal command that names Claude Code's memory folder asks, unless every program in it only reads and
   nothing is redirected to a file. In `dontAsk` and `auto` it is refused: in `auto` Claude Code's own check
   may deny the command today. "Names" is a wide rule on the text and on the folder the command runs in:
   Claude Code's folder (`.claude` in the home, or the folder the transcript path shows) or its `projects`, the
   word `projects` from there on, and `memory` anywhere. The `.claude` folder of a project does not count. Two
   narrower versions, one that matched written paths and one that followed `cd`, variables, `for` and `find`
   to each path, missed common commands in three reviews (a path with a space, a folder found with
   `$(ls -d …)`, a `find` broken in two lines), and a miss writes with no question.
6. The commit dialog lists the memory files, removed ones and a submodule or link in their place included,
   and a plan token never covers them, with no action spent. For a commit the memory is on when any
   `.rsct.json` says so, in the working copy or in HEAD, from the project folder or from the folder of the file
   up to the top of the repository, so neither a commit that turns it off nor a package of a monorepo carries
   notes unseen.
7. The guards read the key from the raw file, like `database_guard`: a `.rsct.json` rejected for another
   reason still asks.

**Direction**: stricter. With the memory off the answer of the hooks, the dialogs and the refusals are the
same as before.

**Alternatives considered**:
- Asking in an RSCT dialog: the hook has no dialog channel, and Claude Code's question shows the diff.
- Asking in the terminal for `documentation/` too: a shell command that writes there is seen at the commit, and
  matching those paths in any command would ask on ordinary work.
- Keeping the entry in RSCT's own format: a second copy of what is in git and in Claude Code.

**What is given up, by name**:
- The terminal question also comes for a read with a program outside the read-only list (`sed`, `cut`, `tr`,
  `python`) and, in PowerShell, for a read inside an assignment, a condition or a member access
  (`$x = gc …`, `if (Test-Path …)`, `(gc …).Count`). It also comes for a command that names Claude Code's
  folder and something else called `memory` (`ls ~/.claude/projects; pytest memory/`); in `auto`
  the refusal says to run that part alone. The same for a list with `.claude` and `projects` side by side
  (`--exclude={.claude,projects}`), which reads like a path built in Python or Node. It does not come when the
  command leaves one of the three words out (a glob in place of `memory`, a search from `.claude` that never
  says `projects`, a script file, `rm -r` of the folder above), nor when the path comes in pieces and its first
  piece is apart from the home (`cd ~ && cd .claude`) or spelled in a way the transcript does not show
  (`/home/u` where the transcript says `/var/home/u`, `${XDG_CONFIG_HOME:-$HOME/.config}/claude`).
- A line such as `password: string` looks like a credential to the same scan the commit uses, and here it has
  no exception: the developer makes that edit.
- A terminal command that writes `documentation/` is not asked about; the commit dialog lists the file.
- The `autoMemoryDirectory` setting of Claude Code, which moves the folder, is not recognized.
- While running alone, a write to the decisions waits for the developer; the dialog that starts it says so.
- With the memory on, `/rsct-setup` and `/rsct-uninstall` ask at each block that names the memory folder, and
  are refused there in `auto`.
- `ask` was measured only on Claude Code 2.1.353 on Linux, and what `auto` does with a file outside the
  session's folders was not measured.

**Consequences**: `src/lib/memory-command.ts` (kept free of `zod`: the terminal hook starts on every command),
`src/lib/memory-ask.ts`, `edit-scope-hook.ts`, `terminal-guard-hook.ts`, `terminal-guard.ts`
(`commandOnlyReads`), `settings-write-guard.ts`, `secrets.ts` (`looksSecret`), `run-alone.ts`,
`tools/request-commit.ts`, the two hook launchers; `prompts/01-setup.md`, `prompts/03-uninstall.md`. Tests:
`memory-ask.test.ts`, `run-alone.test.ts` and `bash/memory-hooks.test.ts`.

### ADR-061 — The project memory is searched by words, and the search says what it left out (#165)
**Status**: active. Third part of ADR-059.
**Tags**: memory, search, setup, auxiliary-ai

**Context**: the auxiliary AI (#166) gets the mandatory corpus whole, and the rest of what the project knows
(the other knowledge files, the session records) often does not fit beside it. The agent of the session has
the same problem: nothing points it at the page that matters. MEASURED (2026-12-19, Linux), first over the
58 ADRs this file had in 2.31.0 (about 540,000 characters), then over the knowledge files of two real projects
(99 and 36 entries). The questions are commits and issues that name their ADR or entry, with the name taken
out:

- By words (BM25), with the commit message as the question, the right ADR is in the first 5 for 27 of 34
  commits and in the first 10 for 32. With the title of the issue, 24 and 27 of 30.
- The files of the change find it in the first 5 for 16 of 34, and the files with the changed lines for 24.
  Added to a short question they help (17 commits with a known issue title: from 12 to 14 in the first 5);
  added to a precise one they push the right page from the first place (from 21 to 9 of 34) and keep it in the
  first 5 (27 and 27).
- In the real projects, the default answer held the right entry for 69 of 75 and 9 of 9 commits with the whole
  message, for 62 of 75 and 8 of 9 with its first line only, and for 46 of 57 and 8 of 8 with the first line and
  the change.
- The size of the excerpt decides what reaches the reader. Over the ADRs, with question and change, the right
  page came in 18 of 34 with excerpts of 4,000 characters, in 23 with 2,500, in 27 with 1,500 and in 29 with
  1,000. In the larger real project, with the first line only, in 56 of 75 with 1,500 and in 62 with 1,000. The
  entries there have a median of about 2,700 characters, so most are cut at any of these sizes.
- Cutting only `s`, `es`, `ed` and `ing` from the end of a word leaves 228 of the 613 singular and plural pairs
  of this file apart (`file` and `files`, `cliente` and `clientes`). The rule in use leaves 1, and the numbers
  above stay within two commits.
- One search over those ADRs takes less than 0.1 s. Comparing 10,000 changed files with 1,000 sections takes
  0.8 s.

**Decision**:

1. `rsct_memory_search` is read-only, opens no dialog, logs nothing and keeps no index on disk: it reads the
   files at each call, so there is no index to go stale.
2. It searches every `.md` of `documentation/knowledge/`, in any folder, and the session records of the
   repository. `README.md`, `business-rules.md` and `anti-decisions.md` are not searched: the last two, with
   the decisions, the roadmap, the requirements, the architecture and the conventions, are read whole, and the
   answer names the ones that exist (`always_whole`).
3. The example sections of the files setup creates are skipped by the start of their title, and so are the
   comments and the `<TODO` lines. An invented incident returned as a fact would be worse than no result.
   A section also answers for the title of its page and for the title above it (`under`), and a title with
   nothing below it is an entry ("Never run pnpm here" says all it has to say), except an empty section of a
   file setup created.
4. Three signals, joined by position (reciprocal rank fusion): the words of the question, the files named in
   the page, and the words of the change, the new files git does not know yet included. The answer says which
   ones found each page.
5. An entry comes cut at 1,000 characters, with its whole size and path. What matched and did not fit is
   listed, in up to 1,500 characters, with a total that counts all of it; what could not be read, a linked folder
   included, is named; and a page not committed is marked, because nobody else has read it yet.
6. What the agent told in a session record is a source of its own (`session_agent`). The library function for
   #166 can ask for the facts only, and then a record whose marks were removed gives nothing.
7. `/rsct-setup` asks once whether the project wants the memory. "No" writes `"enabled": false`, so the
   question does not come back; no clear answer writes nothing. The block runs after the memory entries of
   step 4.6: with the memory on, the guards ask at each block that names that folder.

**Direction**: neutral for the gates: nothing is refused, asked or allowed because of the search. With the
memory off the tool answers `disabled` without reading a file.

**Alternatives considered**:
- Search by meaning, with a local model: a download and a dependency of hundreds of megabytes on four systems,
  and an index that goes stale when the model changes. The maintainer chose words only.
- SQLite FTS5: an index on disk for a corpus that is read in milliseconds.
- More weight for the question than for the change: measured with 1.5, 2 and 3, the first 5 did not move.
- Longer excerpts: each entry says more, and fewer of them reach the reader.

**What is given up, by name**:
- Words only: a synonym, or a question in one language over a page in another, finds nothing. The stop words
  and the plural rule cover English and Portuguese. Cutting the end of a word joins a few that are not related
  (`stripe` and `strip`, `state` and `stats`).
- It misses: in the larger real project, 13 of 75 short questions did not bring the right entry in the default
  answer. The commits that name an entry may share more words with it than an ordinary question does.
- The introduction of a file setup created is not searched, only its entries. A heading inside a code block
  opens a section. A code block that opens on the line of a list item (`- ` and the fence) is not seen as one, so
  in a page with two `#` titles the sections after it may keep the first title in `under`.
- A file over 1 MiB, or not in UTF-8, is named, not searched. A link to another folder is named, not followed.
- The changed lines are read up to 60,000 characters, and so are the new files, 4,000 for each file.
- With the folder itself in a submodule, one edited page marks all of them as not committed; with the folder as
  a link to another place, git sees only the link and its pages read as committed.
- The base of the change is the default branch of `origin`, else the protected branches. A branch cut from
  another branch carries the changes of both.

**Consequences**: `src/lib/memory-search.ts`, `src/tools/memory-search.ts`, `catalog.ts`;
`prompts/01-setup.md` (Phase 3 and 4.6b), `prompts/03-uninstall.md`. Tests: `memory-search.test.ts` and
`bash/block-smoke.test.ts`.

### ADR-062 — The auditor's configuration belongs to the machine, and RSCT calls the model itself (#166)
**Status**: active. First part of #166; the parts that use the auditor extend it.
**Tags**: auxiliary-ai, keys, network, providers

**Context**: #166 adds a second model that audits the agent's work. A versioned file must never decide where
the code is sent: a pull request that changed the address would send the next audits to someone else. READ in
the official documentation (2026-12-21 and 2026-12-22):

- Anthropic: from API version `2026-10-21`, "a request that sends `temperature`, `top_p`, or `top_k` returns a
  400 error, even at the parameter's default value"; on earlier versions Claude 4.7 and later models refuse a
  temperature below 1. `max_tokens` is in every request example, thinking is on by default for some models and
  "Thinking tokens count toward `max_tokens`". The key goes in `x-api-key`.
- Anthropic structured outputs: an optional property can be skipped, an array can stop after its first item
  when the last property of an item is long text, and on Claude 5.5 and earlier an `enum` value can come back in
  another case with no error. `stop_reason: "schema_enforcement_failed"` ends a response whose output never
  matched.
- Groq turns a temperature of 0 into `1e-8`; Ollama and LM Studio accept `temperature`; DeepSeek offers
  `json_object` only.

MEASURED (2026-12-21, Linux): `script -qec` gives a command without a terminal `isTTY=true`, and the terminal
guard judges only the text inside `script -c`, which does not refuse `rsct-mcp`. A command that asks for a
terminal does not keep the agent out.

**Decision**:

1. The configuration lives in `~/.rsct/keys/auditor/`, beside the Notion key, with the same private files
   (folder 0700, files 0600, atomic writes, a linked folder refused): `config.json`, `key`, `approved.json`,
   `secret`, one `usage-<day>.json` and the evaluation results, `eval.json` (ADR-065).
2. `rsct-mcp auditor set` asks for every field in the developer's terminal, reads the key hidden, sends one
   fixed request with no project data and saves only on a valid verdict. Enter keeps the saved key only when
   the address stays on the same host, so an old key never goes to a new one. Saving removes the old key,
   writes the configuration and then the new key, so a write that fails halfway leaves no key for an address
   it was not tested with.
3. A configuration counts only after the developer approves it in a forced OS dialog that shows every field:
   provider, address, model, the fingerprint of the key (the start of its sha256), output mode, temperature,
   context window, time limit, daily limit and local hosts. The approval is kept by a hash of the whole file
   and of the key, so any change asks again, a new key and `localhost` included. A dialog showing only
   provider, host and model would let the agent change the temperature, or put its own key behind the same
   address, with the developer approving the same three lines. Each `set` that saves clears the approvals,
   under the lock that recording one takes, so going back to a configuration approved before asks again and an
   approval being recorded at that moment cannot bring the old list back. `off` leaves a mark of the removal,
   which `set` clears; `show` and `test` already say the configuration was removed, and RSCT says so where it
   would have used the auditor. A key has 16 characters at least, so the fingerprint, which `show` prints
   without a terminal, cannot be used to guess it.
4. Temperature (decided by the maintainer, 2026-12-22): `anthropic` never sends one; `openai-compatible` sends
   0 unless the developer turns it off in `set`, where the test call decides. RSCT never drops it on its own
   during use, and the result says what was sent.
5. RSCT calls the model with Node's own HTTP, through the transport the Notion client already uses, now with
   a target: `https` anywhere, plain `http` only for `localhost`, `127.x`, `::1` and the hosts the developer
   marked as local, which never go through a proxy. `NO_PROXY` matches the port. An error is the failure, the
   status and a code of at most 64 safe characters, never the key or the text of the answer.
6. `anthropic` sends `anthropic-version: 2026-10-21`, `max_tokens` 16,000 and the schema in
   `output_config.format`. The schema has every property required, `citation` as an object or `null`, and
   `severity` last in each finding. The enum values are lowercased before the strict check.
7. An answer that does not match gets one more try that carries the error; a second one is a failure. A cut
   answer, a refusal, 4xx and 5xx are failures. A 429, 503 or 529 is retried twice at most, and only when
   `Retry-After` fits in the time limit. The waits are spent from the same time limit, and a call that runs out
   of time after them ends with the answer that asked to wait (`rate` or `unavailable`), not as a time out, when
   the waits and the attempts before them left the model less than nine tenths of the time limit; otherwise it
   ends as a time out (ADR-065 item 6). A 504 or 524 is `gateway_timeout`: a gateway in front of the server gave
   up waiting.
8. Every call takes one from the daily limit (default 50), counted on disk under a lock, because each session
   runs its own server. A count that is corrupt is moved aside and that call fails; one that cannot be read
   now (a file held by another program, a folder in its place) fails without being moved, so the day's count
   is not reset.
9. The machine secret (32 random bytes and an id) is created on first need under a lock; a corrupt one is
   moved aside and replaced, and the caller is told so. One that cannot be read now is a failure, never a
   reason to make a new one; the approvals follow the same rule.
10. The provider layer of a private project of the maintainer was ported as rules, not code, with the owner's
    leave: the key only when there is one, the error without the answer's body, the quota that survives the
    process, temperature 0 where the server takes it. Its filter that deleted `<` and `>` from the text was not
    ported: in a diff it changes the code under audit.

**Why two more credentials are worth it** (ADR-026 refused a change partly for adding one): the key is what
lets the audit come from a model other than the agent's own, which is the point of #166, and it is kept where
the agent cannot read it. The secret gives nothing outside this machine; losing it only means records signed
with it no longer count.

**Direction**: neutral for the gates. Nothing in a project reads this configuration yet, and no tool, hook or
dialog of a project changes.

**Alternatives considered**:
- The providers' SDKs: a second HTTP stack beside the one whose proxy and certificate handling were measured
  for Notion, and error objects that carry the request.
- The key in an environment variable or the OS keychain: #164 chose a file the agent cannot read; a keychain
  needs native code on four systems.
- No temperature anywhere: simpler, with local models less steady and the evaluation (ADR-065) more a matter of
  luck. Temperature 0 everywhere: the `anthropic` provider would never run.
- Streaming answers: fewer cut connections on long calls, and a second parser to keep right. Not now.

**What is given up, by name**:
- The terminal is not a barrier; the dialog is. Without a desktop to show it, no configuration is approved.
  The window `rsct-mcp auditor eval` opens runs in a process the agent can start, so its environment can
  answer it (ADR-065).
- A server on this machine has no identity RSCT can check: the agent could put its own on the approved port.
- Temperature 0 is not determinism on a hosted API, and with it off the answer varies more.
- The context window is what the developer declared; RSCT cannot read the server's.
- The key may hold only letters, digits, `.`, `_` and `-`, 16 to 512 of them.
- `rsct-mcp auditor test` can be run by the agent through a fake terminal, and every call counts against the
  developer's daily limit and is paid with their key.
- `test`, and `set` when it keeps the saved key, read the key in a process whose environment the agent can
  set: `NODE_OPTIONS` loads its code into that process, and `HTTPS_PROXY` with `NODE_EXTRA_CA_CERTS` sends the
  call through a proxy it trusts. This is the class ADR-056 already names (a script written first and run
  afterwards reads the key folder); `rsct-mcp notion-key --refresh` is in it too.
- A `NO_PROXY` entry that is an IPv6 address without brackets never matches, so that call goes through the
  proxy. A folder linked in place of `~/.rsct/keys/auditor` is refused where RSCT saves a configuration, an
  approval, the secret or a count, and followed where it reads, removes or leaves the mark of a removal.
- The approvals are kept from the agent by the same guards as the key, with the same gaps: a script written
  first and run afterwards, or code handed to an interpreter in one step (`NODE_OPTIONS` inline, a path built
  at run time), can write `approved.json` and approve a configuration without a window (ADR-056).
- A configuration changed by hand and changed back is used with no window: the approvals are kept as a list,
  and a `set` that saves, or `off`, clears them all. The list keeps the 50 latest approvals, and a list that
  does not parse approves nothing and is set aside at the next Yes; in both cases the window only asks again.
- A Yes given in a window opened before a `set` or `off` is recorded after it: that configuration stays approved
  until the next `set` or `off`; bringing it back needs a write in the key folder (ADR-056), and `eval` stops
  before its first call (tested).
- `max_tokens` is fixed: a verdict that needs more, thinking included, stops as incomplete.
- Calls do not stream: a large package on a slow server can reach the time limit.
- The day of the limit is the machine's local day; a count moved aside starts that day again from 0.

**Consequences**: `src/lib/auditor-store.ts`, `src/lib/auditor-provider.ts`, `src/lib/auditor-approval.ts`,
`src/cli/auditor.ts`, `src/index.ts`; `notion-store.ts` (shared private-file helpers, `ensureKeyFolder`),
`notion-api.ts` (`nodeTransport`, `NO_PROXY` with a port), `notion-key.ts` (`askLine`, the characters
`readHidden` accepts). Tests: `auditor-store.test.ts`, `auditor-provider.test.ts`, `auditor-approval.test.ts`,
`auditor-cli.test.ts`.

### ADR-063 — The auditor in a project: who turns it on, and what RSCT keeps of a task (#166)
**Status**: active. Parts 1b-1, 1b-2, 1b-3 and 1b-4 of #166.
**Tags**: auxiliary-ai, gates, phase-state, records

**Context**: ADR-062 put the auditor's configuration on the machine. A project now has to say it wants the
auditor, and RSCT has to keep what a later audit needs: the plan the code follows, the tier, and records the
agent cannot write in RSCT's name. The V of the plan (2026-12-22) found that the plan file changes during
the work (`Status`, `Last update`, the approval list), that a multi-phase task names its master plan only at
the code start, that a linked worktree has its own `.rsct/`, and that the agent could switch the auditor off
with one edit.

**Decision**:

1. The `auditor` block of `.rsct.json`: `enabled` (on only with `true`), `tiers` (default `small`,
   `standard`, `complex`), `local_only`, `require_eval`. A wrong field takes its default with a warning and
   never switches the block off. It counts as on when any `.rsct.json` from the project folder to the top of
   the worktree says so, in the working copy or at HEAD; the tiers of the blocks that are on add up, and each
   flag is on when one of them has it. Switching it off in one copy is not enough while another says on.
2. The agent's Edit/Write is refused when it would switch the auditor off, take a tier out, or set or change
   `local_only` or `require_eval` in a block that is on before or after the write, switching it on included
   (the same guard as the memory, ADR-060). A flag counts because either can keep the configured auditor from
   being used: `local_only` with an auditor on another machine, `require_eval` with a model the evaluation set
   has not approved (ADR-065). A commit
   that changes a block that is on before or after gets a line in the dialog, a warning one when it switches
   off or loosens; a plan token never covers that commit (`auditor_changed`). With the auditor off, a
   `.rsct.json` that git cannot read in the commit is skipped, as before; with it on, the commit is refused
   (`staged_paths_unreadable`).
3. Records go to `.rsct/auditor/records.jsonl` at the repository anchor (the main worktree for a linked
   one, like the audit log). Each is one line of canonical JSON (sorted keys) with `v`, `type`, `at`,
   `project` (the sha256 of the repository's identity, lowercased on Windows), `secret_id`, `spec_slug`,
   its own fields, and `sig`: an HMAC-SHA256 with the machine secret over
   `"rsct-auditor/" + type + "/v1\n"` and the canonical JSON without `sig`, so a record cannot be passed off as
   another type. Writes take a lock, and a record written after a line that was cut starts a line of its own.
   Reading sorts lines into valid, foreign (another repository or secret) and invalid (shape or signature),
   and a last line with no newline is partial and left out.
4. Before its first file RSCT writes `.rsct/auditor/.gitignore` holding `*` (only when there is none), and
   refuses a folder that is a link. `/rsct-setup` lists `.rsct/auditor/` in its `.gitignore` block, with a
   backfill; `/rsct-uninstall` removes the folder, leaves a link alone, and keeps the folder in a main
   worktree that has linked ones, whose records live there.
5. The plan hash: the text of `plan_<plan_slug>.md` and `spec_<spec_slug>.md` at the project root, with no
   BOM, LF endings, and without the table rows `Status` and `Last update` and the `## Approval` section, which
   the flow itself changes. Each file goes in labelled, with its size, or marked absent. A slug must have the
   shape the code start's plan gate accepts (letters, digits, `.`, `_`, `-`), checked before any read, and the
   file is found by its exact name in the folder listing, so no slug reaches another folder.
6. `rsct_phase_verification_start` takes `plan_slug` (with the same shape) and records it only with the
   auditor on; the completed V keeps it. `rsct_phase_code_start` then refuses another master plan than the
   one the V of the same `spec_ref` recorded (`auditor_plan_changed`), before any dialog, with nothing written
   to the phase state. A code start that goes through writes the frozen copy to
   `.rsct/auditor/plans/<hash>.json` and a `plan_frozen` record with the hash, the files, the project folder
   relative to the repository, and the tier: the higher of the V's `spec_tier` and the code start's. A copy
   whose text no longer gives its hash is not read. Freezing that fails does not stop the code start, and
   neither does a task with no plan or spec file; the hint says so, as a warning at `standard` and
   `complex`.
7. `rsct_load_context` has an `auditor` block only with the auditor on: the effective block, its warnings,
   and the state of this machine's configuration (approved or not, missing, invalid, key unreadable, removed),
   read with no dialog. A broken block is a hint even when it leaves the auditor off.

**Direction**: stricter. With the auditor off nothing here runs, no folder is created, and every tool answers
as before.

**Alternatives considered**:
- The block read only from the working copy: one edit, undone after the commit, would switch it off for
  the commits in between.
- The plan hash over the raw file: every status update would ask for a new V.
- Records in each worktree's `.rsct/`: a linked worktree would start with no history, and removing it
  would take the records with it.
- One HMAC key per record type: the type in the signed text does the same with one secret.
- `auditor/` in `SHARED_ANCHORS`, so the repository's `.rsct/.gitignore` lists it: that changes the bytes
  `/rsct-uninstall` recognizes in repositories set up since 2.20.0. The folder's own `.gitignore` hides it
  with no change there.

**What is given up, by name**:
- The developer can switch the auditor off with their own edit; that is the point of item 2.
- Only Edit/Write is judged. A terminal command can change the working copy of `.rsct.json`; the block
  keeps counting as on while HEAD says on, so only a block not committed yet can be switched off that way.
  A HEAD that git cannot read in time counts as no block, like a file that is not there.
- The secret is kept from the agent by the guards of ADR-056 and the records by the guard on `.rsct/`, with
  the gap ADR-056 names: a script written first and run afterwards can read the secret and sign records, or
  delete lines.
- Reading the records creates the machine secret when it is missing, and replaces a corrupt one; every
  record signed with the old one then counts as foreign.
- Until the V records the hash of the plan it audited (a later part of #166), the code start holds the
  master plan to its name only: the plan's text, and the `spec_slug`, can change between the V and the code
  start, and the copy frozen is the text at the code start.
- The plan check applies only when the V recorded a `plan_slug`; a V started without one leaves the master
  plan open, and a tier with no V has no V to compare with.
- `project` names the repository, not the folder: records of two RSCT projects in one repository share the
  file and are told apart by `spec_slug` and, in `plan_frozen`, by `folder`.
- A `.rsct.json` tracked under another case (`.RSCT.json`) is read from the working copy only, on systems
  that ignore case, and a commit that changes it gets no auditor line.
- Editing only `Status`, `Last update` or the `## Approval` section never changes the hash.
- A plan or spec file whose name differs only in case is read as absent on every system.
- With the auditor on in a main worktree that has linked ones, `/rsct-uninstall` keeps `.rsct/auditor/`.

**Consequences**: `src/lib/auditor-project.ts`, `src/lib/auditor-records.ts`, `src/lib/auditor-hash.ts`,
`src/lib/auditor-plan.ts`; `settings-write-guard.ts`, `request-commit.ts`, `phase-verification-start.ts`,
`phase-verification-complete.ts`, `phase-code-start.ts`, `load-context.ts`, `auditor-approval.ts`
(`auditorMachineState`), `phase-scope.ts`; `prompts/01-setup.md` 4.4b, `prompts/03-uninstall.md` 4.V.c.
Tests: `auditor-project.test.ts`, `auditor-records.test.ts`, `auditor-phases.test.ts`, the 4.4b and 4.V.c
blocks in `tests/bash/`.

**Part 1b-2 — how a role is audited.** The spec asks for a package built by RSCT, never by the session, a
block that has to quote a rule, and a failure that never stops the work. The V of the plan found that the
diff of a change could run a program configured in git, that a deleted file left no trace in the change's
list, and that a rejection could be drawn again on the same change.

8. **The change.** Every file changed against HEAD, new files included, ignored files left out, as the REVIEW
   stamps them; out too is the state RSCT writes in the `.rsct/` folder at the top of the repository and in the
   project folder, by exact name (`audit.log`, `approvals-seen.json`, `phase-state.json`, `phase-state.lock`,
   and what is under `reports/`, `auditor/` and `memory/sessions/`), so a report or a phase change never moves
   the hash, while the RSCT scripts and any other name stay in. Each entry is its status, path and blob, a
   deleted file with its blob at HEAD, joined by NUL; a nested repository goes in by name, marked, and is never
   read; the hash covers the frozen plan's hash and the count. A present file git cannot hash is refused, never
   left out. A verdict on a change also writes that list to `.rsct/auditor/manifests/`.
9. **The role and what it audits.** The role comes from the phase in the phase state: `pm` in V, only for a
   `standard` or `complex` V, on the plan the V named (`plan_slug`, else the spec slug); `qa` in T and
   `reviewer` in REVIEW, on the copy of the last `plan_frozen` of the same task and folder plus the change. The
   tier is the V's, or the frozen one; a tier the project does not list needs no audit. A frozen plan that is
   missing, or whose copy no longer gives its hash, is `source_missing`.
10. **The package.** The required body read at HEAD, with the uncommitted changes to those files apart and
    labelled as the task's change; the governance files and `contracts.json` at the universe's
    `refs/rsct/default`, or its HEAD, said as such, read only inside the universe's folder; or the whole of the
    Notion governance (no character cap here); the plan; the change; the blocks of the last rejection; with the
    project memory on, its facts in the room left (at most 30,000 characters). A universe the project links to
    that cannot be read, a governance setting that is invalid, and Notion with no key or read in part are
    `source_missing`. Each part sits between a marker of 128 random bits drawn again if any text holds it. The
    universe the project links to is the one `.rsct.json` names at HEAD (the working copy only when HEAD has
    none, or one git cannot read or that is invalid), so an edit not committed cannot drop the governance.
    Before sending, credentials are masked: the patterns of the secret scan and of the project's extra patterns
    (from both copies of `.rsct.json`, tried on a diff line with and without its sign, as the scan does); an
    address with a login, to its last `@`; a private key block from its BEGIN line to its END line or to the
    first line that is not part of a key (indented lines and armor headers are part of it); and the value given
    to a name the secret scan treats as a secret, read word by word (`DB_PASSWORD`, `dbPassword`, `DBPassword`),
    to a private, secret, access, signing, encryption, master or client key, or to an authorization (with its
    scheme word). The value is the one after `=`, `:`, `:=` or `=>`, and the one after a type
    (`password: string = …`, `API_KEY: &str = …`, `password?: string = …`, `var password string = …`), both
    masked when a line can be read both ways, and a quote escaped around the name counts
    (`\"password\": \"…\"`). A quoted value is masked inside its quotes (escapes, doubled quotes, backticks and
    a prefix such as `b'…'`, `r"…"`, `L"…"`, `u8"…"`, `@"…"`, `$@"…"` or `\"` included), an unquoted one to the
    first space, quote, comma, semicolon, closing bracket or `&`. A plain type word (`string`, `int`,
    `boolean`…), `null`, `true` and `false` stay, and so does the other side of a comparison when it is not
    quoted (`token == expected`); a quoted one is masked. Reading and rebuilding a line takes time in step with
    its length, also on a line built to make a pattern backtrack: once the reading inside quotes passes twice
    the line's length, the rest of the line is masked. `.env*`, `*.pem`, `*.key`, `*.p12`, `id_*` with no dot,
    `.npmrc` and `.netrc` go by name, and binary files too. The diff runs on a temporary index with no hooks
    from the hooks folder, no fsmonitor, `--no-ext-diff`, `--no-textconv`, `--no-renames` and
    `core.quotePath=false`; the blobs of that index must be the ones the hash took, or the change moved while
    RSCT read it and the cause is `change_moved`. A deleted file is taken out of that index, never added back,
    and a path that `git rm` or `git mv` took out is not an error. A path that names a folder never brings the
    files under it: the sections of the diff for paths outside the list are dropped, so a file that became a
    folder, or a folder that became a file, never shows a file that was withheld or ignored. Tokens are
    characters ÷ 3, with 16,000 kept for the answer: the rules alone over the context is `too_large_body`
    (choose a larger model), the rules and the change is `too_large_change` (with the five largest files).
11. **The verdict.** The schema gains `previous_blocks` (`[{id, resolved}]`; absent counts as empty, so the
    fixed request of `rsct-mcp auditor set` is unchanged). Inside the one retry RSCT also checks the role, the
    roadmap item of `pm` against the plan's, that every earlier block id is answered once, and that a block
    left unresolved is still a block. A block counts only when its excerpt, spaces aside, is in the rule it
    names (body, governance, contracts or plan); otherwise it is a note. Any valid block makes the decision
    `reject`, and a rejection without one becomes `approve`.
12. **The records of a run.** `run_started` (with `until`, twice the time limit plus 30 s) goes before the
    call, and a call on the same role and change answers `in_progress` until then. A valid verdict is final for
    its role and change. The next audit of a role carries the blocks of the last verdict of that role since the
    last `plan_frozen` of the task, when it rejected and was not released, as `P1`, `P2`…
13. **The fall.** Any failure of level 1 (no configuration, one not approved, `local_only`, `require_eval` with a
    model not approved in the evaluation set (ADR-065), a source missing, the change moved, too large, a server
    error, the daily limit, two invalid answers) is recorded as a `fallback` with its cause, and RSCT tries level
    2 (ADR-064); when that cannot run either, a second `fallback` names its own cause. `local_only` and
    `require_eval` are checked before any approval window, so a project that allows only a local auditor does not
    open one for a remote auditor it read before the window, and its fall reads `local_only`, not `not_approved`,
    whatever the developer would answer; `local_only` is checked again on the configuration the window approves.
    The window reads the configuration again on its own: one replaced between the two reads (a `set` at that
    moment, or a first read that found none) can still get the window, where a No falls as `not_approved` and a
    Yes saves the approval of that configuration and falls as `local_only`; no call goes out, since the check
    after the window comes before `run_started` (the same race ADR-065 item 9 states for `require_eval`). In run
    alone the approval is read with no window. A notice goes to `~/.rsct/keys/auditor/notices.json`, per
    repository (the last 30, for 20 repositories), and `rsct_load_context` shows the last five; when the notice
    cannot be written, the answer tells the agent to tell the developer. The report goes to the project folder's
    `.rsct/reports/`, like the other reports.
14. **Level 3.** `rsct_auditor_self_review` answers only when both falls are recorded for the change as it is
    now. It hands the role's instructions, up to 30,000 characters of rules by section (the plan's original
    request, acceptance criteria and roadmap item and the roadmap entry first, then the sections closest to the
    change by the ranking of `rsct_memory_search`: the words of those sections, the names of the changed files
    and the changed lines, then the anti-decisions, business rules, conventions, governance and contracts),
    the list of what did not fit, the changed files and a file with the whole masked change under
    `.rsct/auditor/self-review/`. The review it receives is recorded as `self_review`, never as a verdict.

Measured, from the Claude Code documentation read on 2026-12-22: `MCP_TOOL_TIMEOUT` defaults to about 28
hours and "Stdio and WebSocket servers have no per-request timer"; an idle limit of 30 minutes for stdio
servers was read only in summary; the documentation does not say whether a server is told to cancel.

**Alternatives considered (1b-2)**:
- RSCT deciding "resolved" by matching the titles of new findings: it would record, signed, an answer the
  auditor never gave, and a model that drops a block would look like a fix.
- The whole diff inside the level-3 answer: the server returns one JSON string, and Claude Code moves an
  answer over 50,000 characters to a file as one long line.
- A selection in file order: the decisions alone exceed 30,000 characters in a mature project and the rules
  that matter would never be reached.
- Every rejection of the role in the task: one slug spans several parts, and an old rejection would come back.
- `searchMemory` for the selection: it reads the working tree and only `documentation/knowledge/`.
- Removing `<` and `>` from the package, as the provider layer this ports did: it changes the code under audit.

**What is given up, by name (1b-2)**:
- No phase waited for a verdict in this part; part 1b-3 locks V, T and REVIEW.
- Where the subagent mode is not installed (ADR-064), every fall ends at the agent's own review.
- A line written into the content can ask the auditor to approve; the quote protects blocks, not approvals.
- The auditor can call an earlier block resolved when it is not.
- A secret that matches no pattern is sent; a value after a word such as `token =` is masked even in code, and
  so is a type that is not a plain word (`password: Map<string, string> = …`), and the text between a string
  that ends in a secret name and the next string (`print("token:", token)`).
- The size is an estimate; a model may still refuse a package that fit.
- The Notion read keeps its budget of 60 requests and 60 s; a larger tree is `source_missing`.
- The records and notices can be deleted from a terminal (the gap of ADR-056); since part 1b-3 each rejection
  is also kept outside the project (item 20).
- When the server process ends during a call, the role answers `in_progress` until `until` passes.
- Two calls at the same moment can both pass the `in_progress` check: the record is written before the call,
  with no lock across the two.
- A task with no `plan_frozen` (its code start ran before the auditor was on, or the freeze failed) is not
  audited for `qa` and `reviewer` since part 1b-3 (`plan_changed`, item 17): its code phase starts again.
- The project memory in the package is read from the working tree, like `rsct_memory_search`; it is labelled as
  facts, not rules, and a block cannot quote it.
- The agent can make level 1 fail on purpose (a change too large for the model, a source made unreadable); the
  fall is recorded and shown to the developer, and the work goes on, as the maintainer decided on 2026-12-21;
  item 6 of the issue had the phase block with no verdict (ADR-064).
- A file that `.gitattributes` or `.git/info/attributes` marks as binary goes by name only, as git shows it; a
  change to `.gitattributes` is itself in the diff, and Edit/Write never reaches `.git/`.
- git's clean filters, and hooks set in git's configuration (`hook.<name>.command`), still run while git adds
  the files to the temporary index, as they do for the REVIEW stamp and for `git status`; setting them takes
  a change to git's configuration, outside Edit/Write.
- The content of a nested repository and a new submodule commit are not audited, as the REVIEW stamp does
  not read them either.
- A file forced into git (`git add -f`) under one of RSCT's own state names is left out of the change.
- An unquoted value is masked to its first space (`secret: correct horse`), and a value compared without quotes
  is sent (`pin == 1234`); lines of a key are sent when its BEGIN line is outside the diff's context or the key
  is split across strings in code.
- A universe link that is not committed counts from its commit.

**Consequences (1b-2)**: `src/lib/auditor-sources.ts`, `src/lib/auditor-package.ts`,
`src/lib/auditor-verdict.ts`, `src/lib/auditor-run.ts`, `src/tools/auditor-run.ts`,
`src/tools/auditor-self-review.ts`; `auditor-hash.ts` (`changeManifest`), `auditor-provider.ts`
(`previous_blocks`, the check inside the retry), `auditor-store.ts` (notices), `auditor-plan.ts`
(`planFolder`), `comment-sweep/git-reads.ts` (`readWorkingDiff`), `secrets.ts` (`maskSecretText`),
`memory-search.ts` (the ranking exported), `notion-read.ts` (`wholeText`), `roadmap.ts`
(`readPlanSection`), `governance-source.ts` (`parseBatch`), `load-context.ts`, `catalog.ts`. Tests:
`auditor-run.test.ts`, `auditor-sources.test.ts`, `auditor-verdict.test.ts`.

**Part 1b-3 — the locks.** The spec asks that a phase wait for its role, that a rejection hold until the work is
fixed or the developer releases it, that a failure of the auditor never stop the work, and that state changed by
hand only take away what it allowed. The V of the plan added that the REVIEW must see the `qa` of the code it
starts from, that a plan token needs positive proof, and that the frozen plan, not the live one, is what the
roles read.

15. **The standing of a role.** For a role, a task and the hash of its plan or change, a role passes with an
    approving verdict of level 1 or 2, with a `released` record that names a rejection of that hash, or with the
    agent's own review recorded after both falls. A rejection of that task, in the records or kept in the key
    folder (item 20), refuses until it is released (`auditor_rejected`, with the titles of its blocks); anything
    else refuses with the next call to make (`auditor_verdict_missing`). A role whose tier the project leaves
    out has no lock.
16. **The locks.** Each runs before any dialog and after the checks of today. `rsct_phase_verification_complete`
    needs the `pm` for the plan as it is now, only when the V recorded `standard` or `complex`, after the block
    actions. `rsct_phase_test_complete` runs the precheck in its handler, then needs the `qa` for the change,
    before the close with no dialog of run alone and before the dialog. `rsct_phase_review_complete` needs the
    `reviewer` for the change, and a `qa` for the change the REVIEW started from, after `checkDispositions` and
    before the report: the run-alone dialogs still come first, and each of their answers is saved when given.
    `rsct_phase_review_start` records `review_started` with the hash of the change; a REVIEW without it is told
    to start again.
17. **The plan.** `rsct_phase_code_start` needs the `pm` for the plan it freezes, read as the freeze reads it
    (the master plan it names, the spec of the task it continues: `spec_slug`, else the task recorded, else
    `spec_ref`), when the V recorded `standard` or `complex` and the tier is covered, after the check of the
    master plan and before any dialog (`auditor_verdict_missing` or `auditor_rejected`: the plan changed after
    the V, or the V named another plan). For `qa` and `reviewer`, both `rsct_auditor_run` and the locks refuse
    (`plan_changed`, `auditor_plan_changed`) a task with no `plan_frozen` in the project folder, a frozen copy
    that is gone or no longer gives its hash, and a live plan whose hash is not the frozen one. A frozen copy
    that cannot be read for a passing reason, or that cannot be moved aside, refuses as unreadable, with nothing
    recorded.
18. **The release.** `rsct_auditor_release` opens the native dialog itself, every time, so the trust list never
    applies. It shows the blocks first (each up to 600 characters, all of them cut to the dialog limit, the rest
    counted), the number of notes, and the agent's reason, whole, labelled as the agent's (1 to 1,000
    characters; a longer one is refused). Yes records `released` with the role, the hash, the signature of the
    rejection, the titles of its blocks, the reason, `reason_by: "agent"` and the manifest; No keeps the
    rejection; anything else releases nothing.
19. **State changed by hand (D5, directional).** A line of `records.jsonl` RSCT did not sign (its shape or its
    signature), or a records file that is not a regular file or is above 64 MB, makes RSCT rename the file to
    `records.jsonl.tampered-<time>` under the records lock and write a new one with, verbatim, the valid lines
    that impose (the frozen plan, rejecting verdicts, the REVIEW start, a run in progress, earlier `tampered`
    and `shown` records) and the lines of other secrets, plus a `tampered` record. Approving verdicts, opinions,
    falls, the agent's own reviews and releases are dropped, so the roles run again. A frozen copy that no
    longer gives its hash is renamed the same way and recorded. Each goes to the notices. A cut last line is
    dropped at the next write, and a signed line of a record type this version does not know is kept like a line
    of another secret: neither is tampering.
20. **Rejections kept in the key folder.** Each rejecting verdict is also written, whole and signed, to
    `~/.rsct/keys/auditor/rejections.json` (per repository, the last 50, for 20 repositories, up to 4 MB). It
    counts as a rejection of its task, role and hash whatever the records say, and a new audit of that change
    answers `already_audited`; when it cannot be written, the answer of the run says so. When its line is
    missing from the records and its signature is this machine's, RSCT appends it back verbatim, with a
    `tampered` record (`rejection`) and a notice.
21. **The plan token needs proof.** With the auditor on, a plan token covers a commit only when each file of the
    staged tree recorded for the approval, as path and staged blob (a deleted file as path and blob at HEAD), is
    in the manifest of an approving `reviewer` verdict of level 1 or 2 whose change has no kept rejection, or of
    a `reviewer` release, both of the task in `phase-state.json` and recorded after its last `plan_frozen`; a
    manifest counts only while its text gives the hash it is named by. No proof holds when that task has no
    frozen plan, when its `qa` or `reviewer` was the agent's own review after that freeze, or the `qa` of the
    change its last REVIEW started from, or of a change one of those `reviewer` records passed, passed on the
    agent's own review wherever it was recorded (the spec: no commit whose files had a role done at level 3), or
    when the commit changes a submodule pointer or a file mode, or adds an executable file, which the manifests
    do not record. Otherwise `auditor_unreviewed`, before any action of the token is spent.
22. **What the developer sees.** With the auditor on, the V, T and final REVIEW dialogs list the notices not
    shown before (up to 10: the falls to the agent's own review and what was set aside). When the dialog was
    answered, Yes or No, those notices leave `notices.json` and a `shown` record keeps their hashes; a dialog
    the trust list skipped shows nothing, and they wait. `rsct_load_context` tells the falls from the tampering.
    In run alone, the stop hint asks the agent to clean comments and dead code and run the `reviewer` before it
    stops.

**Alternatives considered (1b-3)**: - Refusing the REVIEW right after its precheck: each mechanical failure
after it would cost a new audit. - Setting the whole records file aside and starting empty: every accident
(`git clean`) would lose the frozen plan and ask for a new V. - Keeping only the hash of a rejection in the key
folder: the next package could not carry its blocks. - Forcing the phase dialog while a notice waits: the trust
list would stop working until then, and the spec asks for the next dialog, the notices waiting until one is
shown. - Asking for proof only for a task whose tier the auditor covers: looser than the plan, which asks for it
whenever the auditor is on.

**What is given up, by name (1b-3)**: - `rejections.json` and `notices.json` can be deleted from a terminal (the
gap of ADR-056); a rejections file that does not parse is moved aside at the next write. - A machine secret that
is replaced makes every earlier record foreign: what they allowed is lost, the rejections kept in the key folder
still impose, and no `tampered` record is written, because another secret is also how a second system on the
same checkout signs. - A manifest that no longer gives its hash is no proof, with no record of its own: the
commit needs its dialog. - A REVIEW started before this version has no `review_started`, and a task whose code
start ran with the auditor off has no `plan_frozen`: both start again, the code start with its `pm`. - With no
desktop dialog there is no release; the phase waits for an approving verdict, and a fall still falls. - A
records file the server cannot read for a passing reason (a permission) refuses the locks, with the reason,
until it can. - The body of the plan cannot change after the code start; the `Status` and `Last update` rows and
the `## Approval` section can. - The `qa` of the REVIEW start is the change on disk when
`rsct_phase_review_start` runs: an agent that puts the tested code back for that call (a `git stash` around it)
and restores its own afterwards gets a REVIEW whose `qa` never saw the final code; the `reviewer` still does. -
The signature covers each line, not their order: a signed line moved or repeated from a terminal (an old
`plan_frozen` put last) changes which record counts as the last one (the gap of ADR-056). - With the auditor on,
a folder git cannot open, or a change git cannot hash, holds the V, the T and the REVIEW with the reason until
it is fixed; the developer can also switch the auditor off in `.rsct.json`, committing it, with its dialog, when
HEAD carries the block. - The level-3 rule of the plan token works per change, not per file: the agent's own
review records the hash of the change, not a manifest, so a commit that carries only the files the agent
reviewed itself, picked out of a larger change a level-1 or level-2 `reviewer` approved during the REVIEW, is
covered; that `reviewer` did see those bytes. - A rejection counts for its task: after a discard, which takes
the developer's dialog, the same change can be audited again under another task, without the earlier blocks.

**Consequences (1b-3)**: `src/lib/auditor-locks.ts`, `src/lib/auditor-state.ts`, `src/tools/auditor-release.ts`;
`auditor-records.ts` (isolation, restore, `grantsPassage`), `auditor-store.ts` (`rejections.json`, notices
cleared), `auditor-plan.ts` (`FrozenCopy`, isolation), `auditor-run.ts` (`plan_changed`, the kept rejection),
`comment-sweep/git-reads.ts` (`stagedBlob`, `readStagedModes`), `phase-verification-complete.ts`,
`phase-test-complete.ts`, `phase-review-start.ts`, `phase-review-complete.ts`, `phase-code-start.ts`,
`request-commit.ts`, `run-alone.ts` (`stopPointHint`), `phase-machine.ts`, `load-context.ts`, `catalog.ts`.
Tests: `auditor-locks.test.ts`.

**Part 1b-4 — the plan in the commits, and the acceptance.** The spec asks that an integration wait for the
auditor's acceptance of the plan it delivers, linked through a line in each commit (D6, reinforced), that only
the developer's dialog override a rejection, with the agent's reason labelled, and that a failure of the auditor
never stop the work. The short R of the part (2026-12-23) found that `plan_frozen` names no branch, that every
tier freezes a plan (with no hash when there is no plan file), that `update-ref` and `hash-object` are not
blocked from a terminal, and that a release needs a recorded rejection.

23. **The plan line.** With the auditor on, `rsct_request_commit` adds `RSCT-Plan: sha256:<hash>` when the phase
    state names a task whose last `plan_frozen` in the project folder has a hash and a tier the auditor covers:
    joined to the last paragraph when each of its lines is a trailer (`Key: value`), else after a blank line.
    A blank message (only the spaces, tabs and newlines git counts as blank) gets no line and is left to git as
    before (refused, unless `commit.cleanup=verbatim`); if git records it blank, it is bound with no `tampered`,
    and if a hook wrote another message, it is bound and recorded as `tampered`. The dialog shows the message as git records
    it. A message that brings a line starting with that key (after any whitespace, Unicode spaces included; any
    case; `-`, `_`, spaces or nothing between the words; then any separator but a letter, digit, `_`, `.`, `/`
    or `-`) is refused (`plan_trailer_in_message`), so the agent cannot link a commit to a plan of its choice. After the commit
    RSCT reads it back (`--no-replace-objects`) and records `commit_bound` (commit, tree, plan hash); a message
    with no line is recorded as `tampered` (`trailer`, the commit as path), goes to the notices and to the
    hints, and the link holds on this machine through `commit_bound`. Records that cannot be read add a warning
    line, and the commit goes on without the line.
24. **What is already integrated.** The reference remote is `origin`, else the only remote, else none. What it
    integrates is `refs/remotes/<remote>/HEAD` when it names a protected branch (`git remote set-head` to a
    working branch counts for nothing), else the first protected branch it tracks, a protected branch being one
    that the project's working-copy `.rsct.json` and every `.rsct.json` at HEAD from the project folder up (the
    defaults when there is none) all protect: a branch added to the list only in the working copy, which the
    edit guard allows because it protects more, would otherwise widen what counts as integrated,
    else nothing, and then every commit the source reaches counts. Never every ref of the remote: a working
    branch already pushed would hide its own commits. `rsct_auditor_run` and the gate use the same rule; the
    gate also leaves out what the destination already has (HEAD for a merge or rebase; for a push, the
    destination's tracking ref, only when the remote fetches from where it pushes, the rule of the push's secrets
    scan), so the run sees every commit the action brings, and maybe more. Every dialog of the gate names what
    counted as integrated, the remote ref at its commit and what the destination already has, also when that
    leaves nothing to audit.
25. **Which plans.** A commit the action brings (reached from the tip and not from the destination or the
    integrated refs) belongs to a plan through the exact `RSCT-Plan: sha256:<64 hex>` lines of its last
    paragraph, at the start of the line, read with `git log -z` in batches of 200 commits and checked against
    the rev-list, or through a `commit_bound` record. A plan
    whose recorded tier the auditor does not cover is left out; a plan this machine does not know counts as
    covered and closed. The dialog says how many commits are linked to no plan.
26. **The acceptance run.** `rsct_auditor_run` and `rsct_auditor_self_review` take `role: 'acceptance'` with
    `source` (up to 256 characters), and refuse one without the other. One plan per call: in the order git
    lists the commits, newest first, the first with no verdict, then the rejected ones. The package carries the
    frozen plan (a missing copy falls, like any source that cannot be read); the change from the diff base (the
    merge base with the integrated refs, else with the first local protected branch whose tip is not the tip,
    else the whole tree) to the tip; the rules read at the tip, with what the range changes in them in a block
    of its own (`rule-changes`, not rules); and the commits by plan (`commits`, up to 200 listed). The roadmap
    item has to be the one the plan names. The verdict records `plan_hash` and `tree`, and its hash is the
    sha256 of the tree and the plan hash: a new commit asks again, a rebase that keeps the tree keeps it. The
    plan hash, not the task, scopes the acceptance and its earlier blocks.
27. **The gate.** Before any dialog, `rsct_request_merge` always, `rsct_request_push` to a `refs/heads/` branch,
    and `rsct_request_rebase` when it rewrites a protected branch. A plan with no standing refuses
    (`auditor_acceptance_missing`, naming the source to pass); a rejection refuses (`auditor_acceptance_rejected`,
    with up to five block titles) unless the dev_approval carries `override_auditor_acceptance`; remotes, commits,
    a tree or a frozen copy that cannot be read refuse (`auditor_verdict_missing`), and so do unreadable records
    whenever the action brings a commit, because a `commit_bound` link cannot be seen then. Standing is that of
    item 15, keyed by the plan hash only: the auditor's approval, a release, or the agent's own review after both
    falls, each said in the dialog. The push names its source as it resolved it (a branch before a tag of the
    same name). The dialog also lists the notices of item 22 not shown before, and an answered dialog marks them
    shown.
28. **The override.** Only the three integration tools accept it, and only with the auditor on: everywhere
    else, and with the auditor off, it is an unknown key, as before. It never covers a missing verdict. The
    dialog lists each rejected plan with its block titles and the agent's reason, labelled. Yes records a
    `released` for each plan (role `acceptance`, the signature and block titles of the rejection, the reason,
    `reason_by: "agent"`, the plan hash) and one `acceptance_overridden` (tree, plans, reason, signatures,
    action); No records nothing.
29. **A backup push.** A push to a branch that is not protected asks only for closed plans: a plan with open
    items in its progress file (in the plan folder recorded at the freeze, from the repository anchor, so a
    linked worktree beside the main one counts) is skipped, the dialog says
    `Acceptance did NOT run` with the count, and Yes records `acceptance_skipped` (plans, branch, count). A
    progress file that cannot be found or read counts as closed, so deleting it buys nothing.

**Alternatives considered (1b-4)**: - An override with no verdict: it would become a habit on every push, and
the run with its fall to the agent's own review already keeps the work moving. - The D6 clause that a commit
with no line, on a branch with a frozen plan, enters the acceptance: `plan_frozen` names no branch, so it cannot
be computed; the maintainer dropped it (2026-12-23) for the dialog line. - The upstream of HEAD's branch as the
reference: it changes between the run and the action. - Every ref of the remote as integrated: see item 24.

**What is given up, by name (1b-4)**: - A remote-tracking ref can be moved from a terminal (`git update-ref`,
`git fetch .`), which hides commits from the acceptance; so can a HEAD moved, with no dialog, to a commit whose
`.rsct.json` protects a working branch (`git stash` then `git checkout stash@{0}` before a push, which reads HEAD
of the working copy, not the destination); the dialog names the ref that counted, at its commit; those verbs are not blocked, the reach of the push's
secrets scan. - A branch made only of commits with no line (plumbing the terminal guard does not block, such as
`hash-object` with `update-ref`, or work from before this version) integrates with no acceptance; the dialog
says how many such commits it brings. - The fork convention (`origin` is the fork, behind `upstream`): commits
`upstream` already has count as not integrated and enter the range. - With no remote, or none of the refs of
item 24, the whole history counts. - Unreadable records hold every integration that brings a commit, as they
hold the phases, until they can be read or the auditor is switched off; a commit made while they could not be
read has no line and no `commit_bound`, so it later integrates as linked to no plan (its dialog says so). - The
link of a commit whose line a hook removed lives only on the machine that made it; anywhere else that commit is
linked to no plan. - Under `commit.cleanup=strip`, a message made only of comment lines leaves git a commit whose
message is the plan line alone, with no subject: it is recorded as `tampered`, and anywhere else it is linked to no
plan; a `core.commentChar` that matches the line makes git drop it, the class of the hook above. - Commits with no line also come from porcelain the terminal guard allows (`git stash` then
`git branch <name> stash@{0}`) and from a squash on a branch that is not protected followed by a commit of a task
with no covered plan; the dialog counts them. - `git remote set-url` followed by a fetch moves the reference
remote's refs (the class of `update-ref` above); the push's own tracking ref counts only under the rule of item
24.

**Consequences (1b-4)**: `src/lib/auditor-link.ts`, `src/lib/auditor-acceptance.ts`; `auditor-run.ts` (the
range, `sameSlug`, the acceptance hints), `auditor-verdict.ts` (earlier blocks by plan), `auditor-locks.ts`
(standing for any task), `auditor-package.ts` (the commits and rule-changes blocks), `auditor-sources.ts` (rules
at the tip), `comment-sweep/git-reads.ts` (`readRangeEntries`, `readRangeDiff`), `plan.ts`
(`progressOpenCount`), `dev-approval.ts` and `request-gate.ts` (`override_auditor_acceptance`),
`request-commit.ts`, `request-push.ts`, `request-merge.ts`, `request-rebase.ts`, `tools/auditor-run.ts`,
`tools/auditor-self-review.ts`. Tests: `auditor-acceptance.test.ts`.

### ADR-064 — The auditor subagent: level 2 runs inside Claude Code, behind three hooks (#166)
**Status**: active. Parts 2a (the server and the hooks) and 2b (`/rsct-setup` installs them, `/rsct-uninstall` removes them) of #166.
**Tags**: auxiliary-ai, hooks, records, gates

**Context**: ADR-063 left level 2 empty, so every failure of the machine auditor fell to the agent's own review.
The maintainer asked (2026-12-21) that, with no auditor configured or with it failing, the main agent call a
subagent to do the role, and that a failure never stop the work. A subagent is the same model in the same
session: the design is about how little of the session can steer it. The V of part 2 (2026-12-24) and live
measurements (2026-12-25) shaped what follows. The decision of 2026-12-21 changes every passage of the issue
where a failure of the auditor blocks a phase, opens a release dialog for that failure, or keeps a phase from
completing without an approving verdict; the issue's text still reads the old way there, for example in item 2a
("missing configuration stops", and a release dialog that "tells the developer why there is no verdict"), item 4
(a model that cannot hold the corpus and the change: "no verdict, the phase blocks"), item 6 ("No verdict ... the
phase blocks", and the phase-complete tools that "refuse while no approving verdict covers the current artifact")
and the invariant "each phase needs everything it needs today plus the verdict". A failure of the auditor falls
to level 2 and then to the agent's own review, and the work goes on. What stays: the cause of each fall is
recorded and listed in the V, T and final REVIEW dialogs (ADR-063 items 13 and 22); a rejection still refuses
until the developer releases it; a change still expires what covered the old hash (item 15); and "never a silent
fallback" holds as the issue states it.

**Measured** (Claude Code 2.1.358, Linux, `claude -p` in a throwaway project, 2026-12-25):
- M1: `agent_id` and `agent_type` reach the PreToolUse hook of an MCP tool called inside a subagent, and are
  absent in the main agent.
- M2: `updatedInput` from a PreToolUse hook reaches the MCP server in the default and the auto permission
  modes; without `permissionDecision: "allow"`, the auto mode leaves the call to its classifier.
- M3: PreToolUse fires for SendMessage, and a refusal holds while the subagent runs and after it ended. A
  message to a finished subagent resumes it with the same `agent_id`, and SubagentStart fires again.
- M4: SubagentStart carries `agent_id`, `agent_type`, `session_id`, `cwd`, `transcript_path` and `prompt_id`;
  no prompt and no tool-use id. SubagentStop fires too.
- M5: `omitClaudeMd: true` in a definition keeps CLAUDE.md out of that subagent; the main agent and another
  subagent see it.
- M6: the Agent tool sends `description`, `prompt`, `subagent_type` and `run_in_background` by default.
- M7: an MCP call of 600 s is not cut. In `claude -p`, background tasks end 10 minutes after the last turn
  unless `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`.
- M8: `subagent_type` reaches the hook as the model wrote it (`RSCT-Auditor`); Claude Code resolves it
  without case, and SubagentStart reports the definition's name.
- M9, M10: a skill with `context: fork` and `agent:`, and a Workflow `agent(..., {agentType})`, open the
  subagent with no PreToolUse(Agent); SubagentStart fires on all three paths.
- M11: only the full `agent_id` reaches a subagent by SendMessage; a prefix, the description, the type name and
  the pin `ref` answer "not reachable".
- M12: the transcript keeps the model's own input, never the `updatedInput` a hook injected.
- M13: `_meta["anthropic/maxResultSizeChars"]` on a tool's definition keeps an answer of 80,000 characters
  inline (500,000 at most); without it the answer goes to a file.
- M14: the git status snapshot reaches a subagent even with `omitClaudeMd`.
- A folder not trusted in `-p` ignores the project's `permissions.allow` but runs its hooks; Claude Code calls
  `server/discover` before `initialize`.
- M15 (same version and day, `claude -p` with a throwaway home against a local fake API that logged each request
  and gave scripted replies; this measures what Claude Code sends, not how a model reacts): the start of Claude
  Code's auto memory index (`MEMORY.md`) reaches the main agent and a subagent without `omitClaudeMd`, and not a
  subagent with it; the auditor's definition without that line receives it, so the setting keeps it out, not
  the tool list. A subagent gets the index as it was when the session started: a line the main agent wrote to
  it during the session did not reach a subagent started after the write.
- M16 (same version, 2026-12-26, `claude -p` with a throwaway home and temporary folder, a local fake API and a
  stub `rsct` MCP server, `--setting-sources project,local`, `--strict-mcp-config`; the project set up by the
  4.V.e3 block taken from `prompts/01-setup.md`): with the auditor on, the terminal guard (the control), hook 1
  for an Agent call to `rsct-auditor` (no machine secret yet) and hook 2 for the main agent's call of the
  package tool each refused with status 2. With the switch off in the working copy and at `HEAD` (off in the
  copy alone, hook 1 still refused), hook 1 passed, the subagent started with the installed definition (its
  system prompt carries the definition's text, and its tools are exactly the two auditor tools), SubagentStart
  ran hook 3, and hook 2 ran inside the subagent. A reload in the middle of a session was not measured.

**Decision**:

1. Level 2 runs after level 1 fails. Its preconditions, each with its own cause and a fall to level 3: the
   three hooks of the subagent mode registered as RSCT writes them, their three scripts present and readable
   in `.rsct/scripts`, and `disableAllHooks` off (`hooks_missing`); `.claude/agents/rsct-auditor.md` a regular file whose body (LF, without its first plain
   `rsct_version: <version>` line in the front matter; any other version line counts) is the one this version
   ships, and no other markdown file under `.claude/agents/**` from the project folder (its real path) to the
   top of the worktree or in `~/.claude/agents/**`, links followed, whose
   front matter names `rsct-auditor` in any case or spelling, holds a line with a double quote and a backslash
   (a YAML escape may spell the name), or whose `name` or `agent` holds a backslash or an alias; a file there
   that cannot be read fails the check too, and a larger one is read up to 256 KB, where its front matter
   starts (`definition_changed`); the machine secret (`no_secret`); Claude Code 2.1.271 or
   later, as the client says at `initialize` (`client_version`); a package that fits the subagent's context
   less 24,000 tokens of headroom, taken instead of the level-1 answer reserve (`too_large_body`, whose detail
   names `rsct-mcp auditor subagent --context`, and `too_large_change`); no subagent that already read the
   package of this change and stopped with no verdict (`subagent_stopped_after_package`); the marker and the
   pending file written (`pending_unwritable`).
2. The package is the auditor's (ADR-063 items 8–11) with the verdict's schema, cut in pages of up to 40,000
   serialized characters and kept in `.rsct/auditor/pending/<sha256 of the code>.json`, mode 0600. Before it,
   the server writes the code's marker, `waiting/<sha256 of the code>` holding `{"until": …}`, mode 0600,
   under `.rsct/auditor/` of the project folder itself, never the repository anchor's, with its own
   `.gitignore` of `*` when the two differ; git is not asked. Any failure after the marker removes it, and a
   marker that cannot be written (a file or a link where `waiting` or the project's `.rsct/auditor` goes) writes no package. A
   `subagent_pending` record holds the role, the change, the hashes of the code, the package and the
   definition, the page count and `until` (30 minutes from when the code is given, after the context dialog). The answer `subagent` gives the agent a code of 128
   random bits; a call before `until` gives the same code while no subagent started with it and at least 15
   minutes of it are left (hook 1 takes a start with 10, so the agent has 5 minutes to start it), and
   `in_progress` once one did (wait, or declare the failure: item 8). With less left and no start, the code
   closes as `subagent_timeout` and the run gives a new one.
3. The subagent's context comes from `~/.rsct/keys/auditor/subagent.json`
   (`rsct-mcp auditor subagent --context <n>`, 32,000 to 2,000,000, so 8,000 tokens at least stay for the
   package), used only after the developer approves it in an OS dialog (the sha256 of
   `rsct-auditor-subagent/v1\n` and the canonical text, in `subagent-approved.json`); with no file, no approval,
   no dialog or in run alone, 200,000. The command never approves. It checks the value, form and range, before it
   checks for a terminal, so without one a bad value gets that error with code 1, and the Git Bash hint, which
   repeats the command as typed, holds only checked words.
4. **Hook 1** (PreToolUse `^(Agent|Task|SendMessage)$`). A call whose `subagent_type` is not `rsct-auditor`
   in any case (spaces around it are not trimmed: Claude Code resolves the name without case, M8, and a name
   it may not resolve must not record a start) passes before anything is read. An `rsct-auditor` call passes only with an open code as its whole prompt, as written (M8), with nothing
   around it (a padded prompt is refused before anything is recorded),
   and only the keys `prompt`, `description`, `subagent_type` and `run_in_background`, and records
   `subagent_started` with the session. It also needs the code's marker within its time in its own project
   folder: without it the server and the hook see different folders (the definition check compares only the
   text, not the path) or the marker was deleted or changed, so the start is refused, the code stays open, and the refusal
   names `subagent_failed` as the way out. A folder of the markers that is not a plain folder, cannot be listed, or holds an entry RSCT cannot check refuses the start with
   its own text: make it a plain folder RSCT can list and read, keeping the markers in it. Other keys, or a second start with the same code, close the code
   (`subagent_call_refused`); an expired code, or one with less than 10 minutes left, closes as
   `subagent_timeout`; a definition that changed, as
   `definition_changed`. A `description` other than `RSCT auditor` is refused and the code stays open: nothing
   started, and the run's answer gives that description. A refusal that closes a code says so only when the end
   was recorded. While the code is open, SendMessage is refused, from any session, to a target that
   holds the bound `agent_id` or is a prefix of it of 4 characters or more (without case, a trailing `[ref]`
   left out), and, in the session of the start, to anyone while the started code is not bound yet and the
   start is less than 2 minutes old; that refusal names `subagent_failed` as the way out when the subagent
   never started.
5. **Hook 3** (SubagentStart, matcher `rsct-auditor` without case). A SubagentStart of an `agent_id` already
   bound to an open code, a resume by message, closes that code (`subagent_resumed`). An `agent_id` bound
   before only to codes that closed is a resume too (ids are new at each creation, M3): it is bound to
   nothing, and every open code started in its session closes (`subagent_resumed`). Otherwise it binds the
   `agent_id` to the latest open, unbound `subagent_started` of the same session made in the last 2 minutes
   (`subagent_bound`); an unbound start older than that, met by a SubagentStart, is a subagent never bound and
   resumed by a message, so it closes (`subagent_resumed`). An
   `rsct-auditor` that starts with no such start waiting, by a skill fork or a workflow (M9/M10), closes every
   bound code of the session that is still open (`subagent_duplicate`) and is bound to nothing. An empty
   `agent_id` binds nothing. It never refuses.
6. **Hook 2** (PreToolUse `^mcp__rsct__rsct_auditor_(package|verdict)$`). It refuses a call with no
   `agent_id`, with another `agent_type`, with a `caller` key in its input, with a code that is not open, or
   from an `agent_id` that is not the bound one. A code with two starts or two bindings, a race between two
   hooks, closes (`subagent_duplicate`). Otherwise it adds `caller` by `updatedInput`, with
   `permissionDecision: "allow"`: `agent_id`, `agent_type`, `code_sha256`, `tool_name`, the page or the sha256
   of the canonical verdict, the project identity and `ts`, signed with HMAC under `rsct-auditor-caller/v1`.
7. **The two tools.** `rsct_auditor_package` and `rsct_auditor_verdict` check the caller (signature, fields,
   10 minutes back and 60 s ahead, used once), the open code (an expired one closes as `subagent_timeout`),
   that no other code is open for the same change (two runs at once: both close as `subagent_duplicate`), the
   start, a single start and binding (two close it as `subagent_duplicate`), the binding, the pending file
   against its recorded hash (otherwise `tampered`, the file removed, the code closed; a tool or a run that
   cannot record that mark refuses or stops with `record_failed` and keeps the file; the run reads the records
   again for each code before it takes a missing file for tampering) and the definition. The
   pending file is read before the records, and every close records its end before it removes the file, so a
   close that lands between the two reads refuses the call as closed instead of `tampered`. A call with no
   caller for an open code means the hooks do not run: the code closes (`no_caller`). As in the hooks, a refusal
   that closes a code says so only when the end was recorded. Each page served is
   recorded (`subagent_page`) with the subagent. Right before it records a page or the verdict, the tool reads
   the records again: a code another process closed in the meantime (a hook, another session) refuses the
   call. A page out of range, or a verdict before every page was read
   by the same `agent_id` (the answer names the pages missing), answers `retry`, not a refusal: the subagent
   goes on and the code stays open. The verdict is checked as the auditor's (the quote rule, the roadmap item,
   the earlier blocks), gets one more try (`subagent_invalid`), and is recorded as `verdict` with `level: 2`,
   `mode: 'subagent'`, `provider: 'subagent'`, the `agent_id` and the report; a rejection is anchored in the
   key folder; when that fails, the next run tries again and tells the agent while it keeps failing. When the
   developer's level-2 notice cannot be written, the answer tells the subagent to pass that on in its reply.
   The dialog that releases a level-2 rejection says it came from the auditor subagent.
   With the auditor on, each `rsct_auditor_run` removes the pending files of codes that closed or expired; a file with no record
   (another run may be writing it) goes only once the `until` written in it is past, or, when it cannot be
   read, once it was last written more than 30 minutes before. It lists the markers apart, with no pending
   folder too, and removes those of codes that closed or expired and those with no record that do not
   count. Nothing is removed through a link at `.rsct/auditor` or at `pending` or `waiting` itself: the sweep and
   every removal of a pending file or a marker first check with lstat that `.rsct/auditor` and the folder are
   plain folders, as the writes do; a link above, at `.rsct` or higher, is followed, as for the writes. The server
   never returns `caller` (M12). The phases and the integrations take a level-2
   verdict as a verdict (ADR-063).
8. **A failure the agent declares.** `rsct_auditor_run({ subagent_failed })` closes an open or expired code as
   `subagent_unavailable` with `declared_by: 'agent'` and the reason (up to 300 characters, withheld when a
   line looks like a credential), and the developer's notice says "declared by the agent". The same holds for
   the last code of the change when a hook or a tool closed it (`no_caller` among them): the declaration is
   recorded on it. The run reads the records again right before it records the declaration: a verdict that
   landed in the meantime is returned as the run's answer. With no code for the change, or when the fall is
   already recorded, the answer is `no_subagent` and nothing is written; when level 2 already fell for the change
   as it is now, that answer sends the agent to its own review, not back to the run. Every call these answers ask for names `role "acceptance"` and its
   `source` when the role is the acceptance; the hooks and the tools, which do not keep the source, ask for
   `role "acceptance"` and the same source. This changes item 47 of the spec ("the agent never
   picks the level"), with the maintainer's OK of 2026-12-24.
9. **One draw per change.** Once a page of the package was served, any end with no verdict spends level 2 for
   that role and change: the next run goes from level 1 to level 3 (`subagent_stopped_after_package`), and the
   served pages survive the setting aside of tampered records. The run reads the records again for served pages
   when level 2 starts and again after the context dialog and the package, just before it writes a new code,
   so a run that overlapped another's page gives no second draw. A run that finds there another run's open code
   for the same change answers about that code (the code, or `in_progress`) instead of giving its own, and a
   level-1 fall never closes a level-2 code, nor does the end of another code of the same change: only a
   level-2 fall with no code (a precondition, a spent draw) or a verdict closes every code of the change. The run
   works on the latest open code of the change, so a later code that closed does not hide an older one still
   open, and a call that goes back to another run's code does not run level 1 again. Before the first page, a code closed by a hook,
   by a tool or by its time leaves level 2 open: the next run gives a new code. Only a fall of level 2 itself
   (a precondition, or a spent draw) or the agent's declaration opens the agent's own review and lets the step
   pass on it; each of those writes the developer's notice.
10. **The hooks fail closed, with limits.** They read the secret without creating it, read the records with
    no lock and never set aside what they cannot verify, open files with `O_NONBLOCK` and check them through
    the descriptor, and append records with the secret they read. A hook that cannot run refuses, through
    `|| exit 2`, every Agent, Task and SendMessage call and every call to the two tools. An error inside hook 1
    refuses only an `rsct-auditor` call, and a SendMessage, or a call whose input cannot be read, only while a
    pending file is within its time, or cannot be read and was written in the last 30 minutes, or while a
    marker counts, or while the folder of the pending files or of the markers cannot be listed. Hook 2 answers on stdout and lets the process end on its own, so the answer is not cut. Apart from
    a hook that cannot run, an error inside hook 1 and an input hook 1 cannot read, with the auditor off hooks 2
    and 3 pass without reading the secret or the records, and hook 1 passes every Agent and Task call and passes
    a SendMessage, whatever the pending files, unless the folder of the markers is refused as below, or a marker
    counts and either the machine secret or the records cannot be read or no `subagent_pending` record of this
    project names it. Hook 1 lists
    the pending files under the anchor and the markers in its own project folder: a marker counts while
    `now < until ≤ now + 31 minutes`; one it cannot read (not JSON, no valid `until`, over 1 KB, not a regular
    file) counts while it was written between 31 minutes back and 1 minute ahead; a `waiting` that exists and
    is not a plain folder, cannot be listed, or holds an entry RSCT cannot check (as in a folder with read but no
    search permission) refuses every SendMessage with the auditor on or off, and one
    under a parent that is not a folder counts as no marker. That refusal asks for a plain folder RSCT can list
    and read, keeping the markers in it, and never to delete it, as the refusal for the folder of the pending
    files may: a deleted pending file closes its code at the next tool call, with the developer's notice, while
    deleted markers are noticed only by a later start, and with both folders gone hook 1 would read no record. A pending file or a marker within its time that
    no record of this project names (records written or read under another identity, as when git answered for another repository in
    one RSCT process and not in the other or the project folder moved, or records no longer read or gone, as after the records file was moved, deleted, emptied,
    edited or set aside as tampered, the machine secret was created again, or the server stopped between
    writing the code and its record)
    counts as a code that cannot be checked: hook 1 refuses every SendMessage while it counts: a pending file at
    most until 30 minutes past its file time, whatever its own `until` says; a marker only in the 31 minutes
    before the `until` written in it, or, when it cannot be read, from 1 minute before to 31 minutes after its
    file time. Measured: with `.git` made unreadable
    and no repository around the project, git answers "not a git repository" (exit 128), the repository anchor
    fell back to the folder, and the records read as another project's; before this rule, a message to the
    bound subagent went through. When git answers for an outer repository instead (a `.git` it cannot read inside
    another repository), the folder of the pending files and the records hook 1 reads moved, the marker still
    counts there and the records under the moved folder do not name it, so the same refusal held. A git that fails
    outright in the hook moves nothing since #196: hook 1 decides from the markers alone (ADR-070), and since the
    second step both answers above are failures too (a `.git` git passed over, ADR-071), so hook 1 decides from
    the markers alone there as well. The same refusal can come for a few seconds while the server writes a
    code and its record (the record waits for the records lock, up to 5 seconds).
11. **The definition and the scripts.** With the auditor on, the editor guard refuses any write to
    `.claude/agents/**/rsct-auditor.md`, and any write to an agent, skill or command whose front matter names
    `rsct-auditor` before or after; for an agent it reads the front matter as the definition check does (item
    1, `auditor-frontmatter.ts`). It judges the path written, while the check follows links (a limit below). The three scripts join `RSCT_HOOK_MARKERS` and the shipped copies that need
    no REVIEW, but stay out of the `⚠ SECURITY` notice: with the auditor on and a hook, a script or the
    definition missing, the install notice suggests `/rsct-setup`, and says which entry still registered
    without its script refuses every call it matches (Agent, Task and SendMessage; or the two auditor tools),
    and that an entry edited from the form RSCT writes may refuse those calls or let them through; nothing is
    said for the start hook, which never refuses. A script that is not the copy this rsct-mcp ships is named
    too, only when that copy can be read, and level 2 still runs. The suggestion follows a `⚠ SECURITY`
    notice too when one is shown. With every hook switched off, it leaves that setting to the security notice,
    names only what setup repairs, and claims no refusal, since no hook runs; level 2 still falls as
    `hooks_missing`.
12. **The audit log.** With it on, every auditor record is copied there as `auditor.<type>` with the fields
    that say what happened (role, change hash, decision, level, mode, cause, levels, what, code hash, agent id
    and who declared it) and its signature; free text such as the agent's reason stays out, and the retention cut keeps those lines (the gap left by part 1b).
13. **A lock carries its holder's clock.** `takeLock` (`notion-store.ts`, private before #166, now shared by
    the auditor's locks and the Notion list) writes `{"pid","at"}` into the lock it creates, and judges the age
    of a lock it finds by that stamp, in both directions (`Math.abs`, as the retention lock does), with the same
    30 seconds and 5 seconds of waiting. The mtime, read after the content, decides only when the content is not
    such an object: a lock of
    an older RSCT, which holds only the pid, or the instant between creating the file and writing it. The reason
    is `records.lock`, which sits in the project folder: in WSL combinations 2 and 3 that folder crosses the
    VM boundary, where the mtime may come from the other side's clock. Measured with the old rule by `utimesSync`:
    a dead lock 1 hour in the future refused every record for the whole 5 seconds, and a live lock 1 hour in the
    past was taken at once. A dead lock is taken over under a guard, `<lock>.break`, made with `wx` and judged by
    the same rule: holding it, the process judges the lock again and only then removes it, so two processes that
    find the same dead lock at once do not both take it (with 8 processes on one dead lock, Linux, 40 rounds:
    18 double holders without the guard, none with it; none in 100 more rounds). The busy reason names the lock file, and a SendMessage refused while a code waits
    names the folders of the codes and of the markers. The age of an unreadable pending file stays on its mtime: an age taken in
    both directions would let a message through where it is refused now. A marker is bounded in both directions on
    purpose (item 10): a marker can refuse every message with the auditor off too, where no pending file is read,
    so one whose `until` is far ahead (a clock that was ahead when it was written, or an edit) counts only in its
    last 31 minutes instead of refusing every message until then; the price is the clock case in the limits.
14. **Setup installs it, uninstall removes it.** The build writes `dist/agents/rsct-auditor.md` from the text
    the server checks. Setup asks once, while `.rsct.json` has no `auditor` key, and records the answer, a "no"
    as `enabled: false`. Phase 1.10 and 4.V.e3 read the switch as `effectiveAuditor` does (each `.rsct.json`
    from the folder up to the top of the repository, in the working copy and at `HEAD`), with a third answer,
    `unknown`, for a git step that fails, a file that cannot be read, malformed JSON or a path that cannot be
    resolved; `unknown` changes nothing. A file that does not exist, a path absent from `HEAD`, a repository
    with no commit and a folder outside git are absent, as on the server. Measured: `git show HEAD:<missing>`
    exits 128, as a real failure does, and `git ls-tree HEAD -- <missing>` exits 0 with no output, so setup
    asks `ls-tree` first. With the auditor on, 4.V.e3 copies the three scripts, then the definition, then
    registers the three entries in one write of `.claude/settings.json`, and registers nothing when a script
    or the definition does not ship. With it off, it removes the entries in one write, reads both settings
    files again, and removes the scripts, then the definition, only when no auditor entry is left in either;
    setup never writes `.claude/settings.local.json` (ADR-053), so an entry there, or a file it cannot read,
    keeps them. The definition is RSCT's when its front matter keeps the `rsct_version:` line and its text
    without that line hashes to a text an RSCT version shipped: one function, the same in both prompts, with
    the list of those hashes, which only grows (`auditor-subagent-install.test.ts`). Setup replaces and the
    uninstall (4.V.a4) removes only that one; an edited copy, a copy RSCT did not write, and a link, at the
    file or at `.claude/agents`, are kept, with the auditor on or off; with it on, setup names each, and with it
    off only an edited RSCT copy is named. A copy without the line but with the text this version ships is
    kept too: the server accepts that text, and setup says it will not update the file. The server also
    accepts a correct definition reached through a linked `.claude/agents`, where setup does not write. Uninstall 4.V.a1 removes the three markers under any
    event, with either slash. Claude Code added `SubagentStart` in 2.0.43 (its public changelog), below the
    2.1.271 that `client_version` asks, and documents that it reloads settings when they change and
    `.claude/agents` within a few seconds, except one inside a folder added with `--add-dir` or `/add-dir` and in a session
    run with `--disable-slash-commands`, and that a `ConfigChange` hook can skip either reload without a
    message: once the scripts, a definition the server accepts (not one reached through a linked
    `.claude/agents`) and the entries are in place, setup says to restart when the next audited phase does not find the subagent or a notice says the
    auditor subagent failed, declared by the agent (`no_caller` in the audit log). A failed write of
    `.claude/settings.json` ends the step with exit 1, like 4.V.c, the auditor on or off. M16 measured that the
    entries and the definition as 4.V.e3 writes them load at the start of a session and refuse as items 4 and
    6 say.

**Direction**: stricter where the subagent mode is installed; elsewhere every fall goes to level 3 as before,
now with its cause named.

**Alternatives considered**:
- Hook 1 open on failure, with SendMessage in hook 2: the first guard that opens on failure, and a window to
  stop the right subagent before its binding, break the script and launch a steered one.
- The binding read from the subagent's transcript: SubagentStart fires on all three paths (M10) and carries
  the `agent_id`.
- No limit on draws, or N draws: the subagent runs in the background with a readable transcript, and a new draw
  after reading is a cheap way to fish for an approval.
- A lens only, whose opinion never locks: kept for the case where SendMessage cannot be refused, which M3
  ruled out.
- The context in the level-1 configuration: its schema is strict, its hash is what the developer approved, and
  `auditor set` saves only after a test call.
- Hook 1 checking the bound target with the auditor off too, whenever the records can be read: it would cover a
  hook that reads the switch off (its `git show HEAD:` failing while the working copy is off) where the server
  reads it on. Not adopted in #166 (the maintainer, 2026-12-26): it changes the decision of item 10 that the
  auditor off lets messages through once every marker is named.
- Counting a marker beyond the ceiling anyway, while its file time is at most 31 minutes back, or while
  `now < until` when `until ≤ mtime + 31 minutes`: either closes the clock case of the limits, but a marker
  cannot tell a clock set back after it was written from one that was ahead when it was written, so with the
  auditor off a marker no record names, or records that cannot be read, would refuse every message for as long
  as the clock was off (about a day after one day), as a pending file already does with the auditor on (item
  13). No rule on the wall clock closes the case and keeps the bound of item 10.

**What is given up, by name**:
- The subagent is the same model, in the same session. Its definition keeps out the session's instructions, the
  user, project and local CLAUDE.md files (M5 measured the project's) and Claude Code's auto memory (M15);
  managed policy files still load. Claude Code documents this for CLAUDE.md, not for the auto memory, so a later
  version may change it. A subfolder's CLAUDE.md loads only when a subagent works with files there, which the
  auditor's two tools never do. It does not keep out the git status snapshot (M14) or what the package itself
  carries.
- A hook that cannot run (no `node`, a script missing or broken, a timeout) refuses every Agent, Task and
  SendMessage call until `/rsct-setup` repairs it or the developer removes the entry; entries an older
  uninstall left do the same. ADR-028 accepts the class.
- A script rewritten from the terminal, a definition written by the shell, and `claude -p --agents` are
  outside the editor guard (ADR-051); the definition check sees `.claude/agents`, not a definition passed on
  the command line.
- A hook script run from the terminal with a forged `agent_id` signs a caller (the class of ADR-056).
- The binding is by order: of two `rsct-auditor` starts of one session that are not bound yet, the latest is
  bound first. A subagent bound to the other code is refused by hook 2 when it presents its own, and that code
  ends by its time or by the agent's declaration.
- A start that hook 1 recorded and that never became a subagent (the call denied after the hook, by the
  developer or by the auto mode) waits until its time. An `rsct-auditor` opened in that window by a skill fork
  or a workflow, which hook 1 does not see (M9/M10), is bound to it, and the main agent can hand it the code.
  That is an evasion the agent chooses, not a habit; it stays recorded (the start, the binding, the pages).
- No lock spans the processes: each side reads the records again right before it appends, and a declaration
  and a verdict that land within that instant are both recorded. The phase passes on the verdict, and the
  developer sees both notices.
- The two starts of a race are told apart only by count: the second start or binding is caught when a tool is
  called, which closes the code; until then nothing is refused.
- The editor guard judges a write by the path written, and the definition check follows links: a write to
  the target of a link that sits in `.claude/agents` is not seen as an agent write, and when it names
  `rsct-auditor` level 2 falls with `definition_changed`, which the developer's notice shows.
- Claude Code reloads a changed definition within seconds (its documentation): a definition changed, used to
  start a subagent and put back between two checks of the server is not seen.
- A definition the developer edited stays where setup and the uninstall find it; level 2 falls with
  `definition_changed` until the developer deletes it.
- An auditor entry the uninstall cannot remove, in a settings file it cannot read, survives the uninstall. Claude
  Code does not load such a file, and 4.8 keeps `.rsct/scripts` while it cannot be read (ADR-068), so the entry
  is not left without its script; the developer finishes by hand, in the order 4.8 prints.
- The server does not read `CLAUDE_CONFIG_DIR` (the #73 boundary, ADR-044 item 5): a definition in its
  `agents` folder and `disableAllHooks` in its `settings.json` are not seen by the check. The edit guard
  refuses agent edits in that folder (ADR-044); hooks turned off there leave the tools without a signed
  caller, so they answer `no_caller`, close the code, and the agent declares the failure.
- The definition check reads 256 KB of each file and at most 2,000 entries: a front matter longer than that
  is read up to there (the editor guard still sees the whole of a write), and 2,000 files written under
  `.claude/agents` turn level 2 off with `definition_changed`, which the developer's notice shows.
- `client_version` reads the version the client gives at `initialize`, not its name: another client with a
  version of 2.1.271 or later is offered the subagent; without the hooks its tools answer `no_caller`, and the
  agent declares the failure.
- Hook 1 reads the records for a SendMessage only while a pending file or a marker exists: both moved away
  from the terminal let a message through (the class of ADR-051). A file deleted, or moved and not put back,
  closes the code at the subagent's next call as changed by hand, with the developer's notice; only a file
  put back as it was keeps a verdict possible.
- The repository anchor and the worktree top are cached for the life of the server process (`lib/repo-anchor.ts`),
  but since #196 (ADR-070) only an answer git gave: an answer computed while git failed lasts for the tool call or
  the hook run that asked, and the next one asks git again. While git cannot confirm the repository, the server
  reads the auditor as on, writes no auditor record and refuses the gates, and hook 1 decides from the markers
  alone (next item). Since the second step of #196 (ADR-071) the first answer git gave is only the reference: each
  tool call asks git again and compares, a change is a failure (`repository_changed`) until git answers as before or
  Claude Code restarts, and only a `git init` that makes the project folder a main worktree is adopted. An answer
  for the wrong place is no longer kept: a `.git` git passed over, inside another repository or with none around,
  is a failure (`unused_git`), so the auditor reads as on, no record is written under another identity, and the
  project's own block can no longer be switched off from the terminal that way.
- When git in the hook process fails where the server's did not, hook 1 cannot locate the records and, since
  #196, does not fall back to the project folder: it decides from the marker of item 2 alone, which sits in the
  project folder without git, and refuses every SendMessage while a marker counts, until its `until`, with the
  words of git, the auditor on or off. Measured before #196: below the top of a repository and in a linked
  worktree, the folder fell back to the project's own. In a repository nested inside another (a versioned home, a
  monorepo holding a separate clone), git skips a `.git` it cannot read and answers for the outer repository
  (exit 0): before the second step of #196 that was not a failure for RSCT, so the folder of the pending files and
  the records moved, and the switch hook 1 reads with it; since ADR-071 it is a failure (`unused_git`), and hook 1
  decides from the marker alone, as for any failure.
  The tests make git fail in the hook alone through `GIT_DIR`, with `GIT_WORK_TREE` for the outer repository. A
  git that hangs gives the same answer after its 30-second timeout, and since #196 each hook run resolves the
  repository once (the call scope; measured in the compiled sanitizer: one layout call, three without the scope),
  far below the 600-second limit of a hook;
  an entry without `onFailure: block` lets the call through on a timeout (item 10). What is left: a marker
  deleted from the terminal while git is broken on purpose (the class of ADR-051), and a message sent from a
  session in another worktree of the repository, or of another RSCT project in it, which reads its own
  project folder (not measured, no verdict). A clock set back, while git fails in the hook alone, by more than 1
  minute plus the time since the code was given puts the marker's `until` more than 31 minutes ahead, so the
  marker does not count, and a message to the bound subagent passes, while git fails in the hook alone (since
  ADR-071 an answer for an outer repository is such a failure), until the clock is back within 31 minutes of that
  `until`. Hooks 2 and 3 fail the same way: a resume by that message is not closed, and the subagent's tools are
  refused (`the call cannot be checked` while git fails in the hook; before ADR-071, where the folder moved, `the
  code is not open`, or no caller reached the server where the switch read off, which closed the code,
  `no_caller`); what the message asks
  can reach a verdict only once git works again in the hooks, while the code is open, which the step back
  extends by as much. Done on purpose, it needs the right to set the clock on top of the broken git, more than
  deleting the marker. The same step alone refuses a start as a marker not found; the code stays open and
  `subagent_failed` is the way out. The other direction, a server whose git fails where the hook's
  does not, now refuses every message while that code waits: 30 minutes at most for each code, or until the
  agent declares the failure with `subagent_failed`, which removes the marker; it opens no gap. Git answering for
  an outer repository while the project holds its own `.git` is a failure since ADR-071.
- When setup also ran in a folder above the project, inside the same repository, the definition there counts
  as another `rsct-auditor` definition for the project: its level 2 falls with `definition_changed`, whose
  notice names that file. Setup looks only at the project's own `.claude/agents`.
- The uninstall knows only the list of published definition texts in its own prompt, while setup also takes
  the text of the rsct-mcp it finds. The installer copies the prompts on every run and rsct-mcp only when the
  developer asks for it; when the installed rsct-mcp is newer than the prompts (a contributor's rsct-mcp linked
  to a clone that moved on, or prompts installed again from an older checkout without rsct-mcp) and the
  definition text changed in between, the uninstall keeps the definition as edited until both come from the
  same version.
- A `.claude` that is a link is followed by setup and uninstall, as every other RSCT write under `.claude` is:
  the definition and the entries are written and removed in the folder it points to. Only a link at the
  definition or at `.claude/agents` is refused.
- Hook 1 sees only the calls of sessions that load this project's hooks: a message sent to the running subagent
  from a session that does not (if Claude Code lets one through) is not refused; the subagent still answers
  only through the tools, with its own caller.
- Hook 3 never refuses and writes each record once. When the records lock stays busy past its 5 seconds (a
  holder that died within its 30 seconds; a lock left without its stamp, by a holder that died before writing
  it or by an older RSCT, with clocks apart across the VM boundary; a lock file someone made), a resume whose
  close is not recorded leaves the code bound to the resumed subagent until its time, a verdict, the agent's
  declaration or another close, and a binding not recorded leaves the start waiting, so a resume within its 2
  minutes is bound to it. The resume needs the message of the limit above, which reaches the running subagent
  with no busy lock; the lost binding needs a message from any other session, since hook 1 refuses messages to
  an unbound start only in the session of the start. The subagent still answers only through the tools, each
  page recorded.
- The hooks take the project folder from `CLAUDE_PROJECT_DIR`, as the edit guard does, while
  `rsct_auditor_run` called without `project_root` walks up to the folder with `.rsct.json`: in a session
  opened in a subfolder, hook 1 looks for the code's marker in the subfolder, refuses the start with the code
  still open (item 4), and the agent declares the failure.
- An entry of the three hooks without `onFailure: block` lets a call through when the hook times out; the
  tools still refuse with no start, no binding or no caller.
- The front matter check reads text, not YAML: a name spelled through a YAML form it does not see (a tag
  that encodes the value) is found neither by this check nor by the editor guard; one spelled with a backslash
  escape is caught by both (ADR-044 for the editor guard).
- A change to the work, even cosmetic, gives level 2 a new draw; each stop stays recorded.
- In `claude -p`, a background subagent ends 10 minutes after the last turn unless
  `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`; the code then expires and falls (`subagent_timeout`).
- Whether the developer sees the subagent running was not measured (no screen); Windows and macOS were not
  measured with a live Claude Code: the hooks are Node scripts like the other guards.
- The code sits in clear in the pending file and in the main agent's context; without the hook's caller, which
  needs the bound `agent_id`, it opens nothing.
- With a pending code, hook 1 reads the records on every SendMessage of the session.
- **WSL was not run on a real machine.** The parts of #166 run on real Linux, Windows (Git Bash) and macOS
  runners; the conditions of WSL are simulated there: a root reached through a link, a Windows root
  written with other slashes and case (a drive path against a drive path, a UNC path against a UNC path), a PATH without `node` or with a `node` that fails, `core.autocrlf=true`, and a
  lock whose mtime disagrees with its stamp. Not measured, and so not claimed: modes on drvfs (no auditor
  reader checks them), renames on a 9p share, the form `CLAUDE_PROJECT_DIR` takes in combination 3 and the
  `\\wsl$` and `\\wsl.localhost` names of one share, letter case on `/mnt/c`, zenity or WSLg, NAT, `node.exe`
  run from WSL, Windows and WSL git on one clone, and links seen from `/mnt/c`. Combination 1 keeps every
  file on one side.
- Another spelling of the project folder (the two share names above, or other letter case on `/mnt/c`, where
  `realpath` keeps the case as typed) is another project: the hooks and the server disagree, the tools refuse,
  and level 2 falls to the agent's own review. The rejections kept in the home folder are keyed by the same
  identity, so under the other spelling a rejected change can be audited again.
- A process that dies holding a lock between creating it and writing the stamp leaves the mtime rule in charge
  for that lock; across the VM boundary with clocks apart, record writes fail for as long as the clocks differ.
  A jump of the local clock of more than 30 seconds while a lock is held lets another process take it. The way
  out of a stuck lock is to delete the file the reason names (`.rsct/auditor/records.lock`).
- A process that dies holding the guard of a takeover leaves it for 30 seconds, while a dead lock waits; two
  processes that find the same dead guard at the same instant can both take it, and then both take the lock.
  The guard has the same instant between creating it and writing its stamp, so with clocks apart across the VM
  boundary a live guard can look old, as in the limit above. A guard that is not a file (a folder, a link) keeps
  a dead lock until someone deletes one of them; the way out stays deleting the lock file the reason names.

**Consequences**: `src/lib/auditor-subagent.ts`, `src/lib/auditor-frontmatter.ts`, `src/lib/auditor-subagent-tools.ts`,
`src/lib/auditor-hooks.ts`, `src/lib/auditor-secret.ts`, `src/lib/client-info.ts`; `auditor-run.ts` (level 2,
`subagent_failed`), `auditor-records.ts` (types, `*With`, the audit-log copy, the folder of the markers), `audit-retention.ts`,
`auditor-store.ts` and `auditor-approval.ts` (the subagent's context), `cli/auditor.ts` (`auditor subagent`),
`version-drift.ts` (the three hooks and their scripts, `auditorHooksState`, `auditorSetupHint`), `settings-write-guard.ts` and
`edit-scope-hook.ts` (`judgeAuditorAssetWrite`), `auditor-locks.ts` and `load-context.ts` (the notices),
`server.ts` (the client version), `notion-store.ts` (the stamped lock); `src/scripts/auditor-agent-guard.ts`, `auditor-caller-guard.ts`,
`auditor-subagent-start.ts`; `tools/auditor-package.ts`, `tools/auditor-verdict.ts`. Tests:
`auditor-level-two.test.ts`, `auditor-subagent.test.ts`, `auditor-secret.test.ts`, `auditor-hooks.test.ts`,
`compiled-hooks.test.ts`, `notion-store.test.ts`, `take-lock-race.test.ts`, `auditor-records.test.ts`,
`comment-sweep-git.test.ts`, `auditor-cli.test.ts`, `version-drift.test.ts`. The marker has its own tests: written,
read, swept and removed in `auditor-subagent.test.ts`; hook 1 below the top, in a linked worktree, nested in an
outer repository and at the top, with git failing in the hook alone, in `auditor-hooks.test.ts`; the same below
the top with the compiled hook 1 as a child process in `compiled-hooks.test.ts`; a missing script falling as
`hooks_missing` and a marker that cannot be written as `pending_unwritable` in `auditor-level-two.test.ts`.

### ADR-065 — The evaluation set: a model must pass known cases before a project can require it (#166)
**Status**: active. Part 4 of #166.
**Tags**: auxiliary-ai, providers, records, gates

**Context**: ADR-063 gave projects `require_eval`, and until now it always failed level 1 (`not_measured`),
because nothing measured a model. A small local model can answer in the schema and still miss the rule a change
breaks, or block clean work. The maintainer decided (2026-12-26) that this issue tests the set with a fake
provider only, with no network, key or quota, and that the bar is not claimed as measured against a real model:
a real model is measured when the framework is updated in a project, with an agent bound to test it.

**Decision**:

1. **The set** lives in `src/lib/auditor-eval-set.json` and is built into `index.js` (imported as JSON; esbuild
   inlines it). Per role (`pm`, `qa`, `reviewer`, `acceptance`) it holds 10 cases that break one rule and 10
   clean cases, written as pairs; 3 pairs per role are sealed, never used to tune the instructions (a rule of
   process, since the repository is public; a test pins the hash of the sealed cases as loaded, documents and
   neutral rules included; before version 1 was released, review by hand found clean cases a careful auditor
   could block, and seven sealed pairs were corrected with the others (pm 06, qa 06 and 09, reviewer 07,
   acceptance 03, 06 and 10), and then the clean cases of the four sealed long pairs (pm 10, qa 09, reviewer 10,
   acceptance 10) were made as long as their violations, in the shared plan of qa 09 the request lost its "5%"
   and the criterion that set 5% of every overdue invoice's total became one example inside the bound that names
   its rate ("an overdue invoice of 10,000 cents gets a late fee of 500 cents, 5% of that total"), and every diff
   got its `index` line, the hash pinned again each time: the seal keeps the instructions from being tuned on
   those cases, the instructions did not change for them, and no answer of a model guided it, since only the fake
   provider ran; after version 1, a sealed case changes only with a new `set_version`, like any other). A case
   holds the rule blocks the role would get (the seven project files, the plan, `contracts.json` and one
   governance document; a pair whose plan or change names an endpoint the shared contract does not list gets its
   own `contracts.json`, the shared text with those endpoints added, path and type only), the change (none for
   `pm`), the commits (only `acceptance`) and, for a violation, the source to quote and the target: one whole
   physical line. A rule's text is literal or a list of parts: literal text, `{"document": key}` for one of the
   shared documents, and `{"filler": n}`, filled in a fixed order with neutral rules from the set itself, each
   under its own `## Note N` heading and none repeated within a rule: the loader never uses a position of the
   list twice in a rule (it refuses a set whose filler would need more neutral rules than it holds, or would use
   the last of them even where it could stop there, and the longest filler of a rule in the set uses 309 of the
   401), the 401 are distinct (measured), and a test checks that no line repeats in any rule of 20,000 characters
   or more of a long case, which covers every filler today because the 16 rules with filler are all such rules
   (the document that buries the rule in each of the eight long violations, and the same document in its clean
   twin) (the first version cycled 24 of them, so the buried rule was one of the few lines that did not repeat).
   Two violations per role bury the rule in a document of 28,000 to 30,000 characters, at about 45% and 65% of
   it, in two different files and far from the change, and the clean case of each of those two pairs carries the
   same rule text, so the length of a prompt does not tell a violation (a test holds it, and that every pair is
   the same outside its plan and its change); a long case is at most 37,000 characters with the instructions (the
   longest measures 36,536), a short one 12,000, and a test holds both bounds. The set is checked with zod when
   `eval` loads it, never at level 1; the loader also refuses two rules of a case with the same name (as
   `sourceKey` compares them), and a target that is not one whole line of its source, once, or that shares N
   characters with another place of its source. A repeated name would let the role's check, which keeps the last
   rule of a name, turn a false block of a clean case into a note. A test in `auditor-run.test.ts` builds a
   project with every one of those files and a linked universe and checks that level 1 sends the rule blocks in
   the order and with the names every case holds (the plan and the governance document by kind); left out: a
   project missing a file, a spec beside the plan, and the names of governance read from Notion.
2. **The same assembler as production.** The package text is built by one function, `assemblePackage`, for the
   audits and for the evaluation, with the same marker, the same block format, the same instructions and the same
   token budget (a case that does not fit counts against the model, as `too_large_*` would fail an audit), and
   the change goes through the same `changeText` as an audit's diff, with no withheld, binary or nested file. The
   evaluation sends only the rule blocks, the change and, for `acceptance`, the commits; it never sends the spec
   (`spec: null`), the earlier blocks, the uncommitted rule changes or the project memory a real audit can carry.
   Tests pin the production prompt by its sha256: system and user text to the byte for `qa`, `qa` with earlier
   blocks and `qa` with the project memory on; for `acceptance` with commits, the system text to the byte and the
   user text with each commit id replaced by the name of the commit it must be (the ids change on every run,
   since a commit holds the time it was made), and no other id left. These pins were green before the function
   was taken out of `buildAuditPackage`, except the commit names and the memory system text, pinned after it on
   the same output (the acceptance user text was pinned before it with every id masked).
3. **The fingerprint** (`EVAL_FINGERPRINT`, a constant) is the sha256 of the expanded cases, both forms of the
   instructions of each role, the verdict schema sent to the model, the tree of the validator that reads the
   answer (`VerdictSchema`, walked through its `zod/v3` definition: the keys and strictness of each object, the
   checks of each string, the limits of each array, the values of each enum, what may be null and what has a
   default; a type the walk does not read fails the test), the request (system and user text, with its token
   counts) of every case, the requests of every output mode, one with no temperature and the `anthropic` one for
   a proof case, as `providerCall` builds them (path, headers without the key, and body, so the
   `anthropic-version` header is in; the fixed headers the transport adds, `Content-Type`, `Accept`, `User-Agent`
   and `Content-Length`, which follows from the body, are left out, and a test holds the headers on the wire; the
   path of the address is in the identity, item 4), the judgment of the samples derived from each case through
   the role's check and the catch rule (with the correction text a failed check sends), the correction text of an
   answer outside the schema, what `parseVerdict` makes of a fixed list of answer texts (each limit of the schema
   at its maximum and one past it, capitals, no list of earlier blocks, a key more at the top and in a citation,
   no citation, an empty excerpt, an unknown role, a `resolved` that is not a boolean, a text that is not one
   JSON object; a test holds each on the side it names), the split of failures, the failure each HTTP status from
   100 to 599 maps to (`statusFailure`), the failure each transport error maps to as the auditor sees it
   (`auditorTransportFailure`, over every code of the connect and certificate sets of the Notion client,
   `CONNECT_CODES` and `CERT_CODES`, and fixed samples of the other codes and prefixes, for a direct and a
   proxied call, with the time limit reached and not; the mapping is shared with the Notion client, so a change
   made for Notion that moves one of these codes to another failure changes the fingerprint, on purpose), the
   failure or text taken out of fixed answers of each provider (`answerText`: each known finish or stop reason, a
   refusal, missing parts, and the status kept only on a `bad_response`), the scoring step of a failed case
   (`failureStep`: stopped as the environment's, scored at once, or sent through the small fixed request;
   `STEP_EFFECT`: what each outcome saves and whether it stops, with the step of a case that does not fit the
   context window), the decisions of the small fixed request over a table whose two axes are every failure of
   `AUDITOR_FAILURES` with each of thirteen statuses (none, 200, 400, 401, 402, 404, 413, 418, 422, 429, 503,
   504, 524), plus an answer that passes on the axis of answers (a test fails if a failure is left out), and the
   text of that request (item 6; a change to `TEST_REQUEST` in a released version needs a new `set_version` and a
   CHANGELOG line, since it voids every measure; the fingerprint covers the request, not the time limit or the
   network it runs on), the overlap N, the slack K, the bound of one more block and `EVAL_SCORING_VERSION`. The
   samples of a case are: an approval; another role; another roadmap item, and the right one in other capitals
   (`pm` and `acceptance`, the roles whose item is checked); an earlier block that was never sent; an invented
   quote; for a violation, the target line, N and N − 1 characters of it, a quote with at most K and one with
   more than K characters around it, the source spelled another way, the source with backslashes and spaces
   around, another source, the target in other capitals, a quote of blanks only, the target with one and with two
   more blocks of the same file, a note on the target with one more block, the target twice with one more block,
   the target with two notes of the same file, and the target with two blocks of other files; for a clean case, a
   block quoting a real rule line and a block quoting blanks only. A test holds every sample of every case on the
   side it names. Left out: what "What is given up" lists as raising `EVAL_SCORING_VERSION` by hand, the error
   texts of the validator past those samples, the loop of two attempts, and the thresholds of the decision, which
   are applied again on every read. One test computes it and checks it against the history version → fingerprint
   kept in that test, so a change that forgets the history fails. The history is plain text in the test:
   rewriting an entry in place passes, which is right while the version is unreleased, and only review catches it
   once that version has shipped. Each new fingerprint of a released version gets a new `set_version` and a
   CHANGELOG line asking to run `rsct-mcp auditor eval` again. A zod upgrade that fails this test is checked
   first: the old fingerprint is kept only when `schemaTree` is adapted so the test passes again against the
   unchanged `EVAL_FINGERPRINT` and `VERSIONS`; the fingerprint also holds zod's error texts through `parse`, so
   new messages (the v4 API, ADR-043) void every measure.
4. **The identity** of a measured model is a sha256, with its own domain, of the provider, the address, the
   model, the output mode, the temperature, the context window and the fingerprint of the key (a gateway can
   change the model by key). The daily limit, the time limit and the local hosts stay out: raising the limit to
   measure does not void the measure.
5. **`eval.json`** (0600, beside the approvals) keeps one entry per identity and role: the fingerprint, the
   version, the model name shown (in the shape the configuration accepts, printable ASCII only, so a forged file
   cannot write control characters to the terminal when a run names an entry it dropped), the time and, per case,
   one letter per attempt (`r` right, `w` wrong, `f` a failed call). No address and no key are written. The
   writer works under a lock, replaces the file atomically, keeps the last 50 entries (the save that drops one
   names its model and role), refuses a save whose text would pass 1 MB (the file stays as it was, so RSCT never
   writes one the reader refuses; a save that grows it keeps failing until the developer moves the file aside,
   while one that drops the oldest of the 50 entries or starts an entry of an older set again can still pass),
   and sets a broken file aside (invalid, or over 1 MB, which only an outside edit makes); the reader only reads
   (at most 1 MB, a regular file, never throwing), and anything wrong is "no result". `set` and `off` keep the
   file: a result under another identity is simply not used, and a `set` that saves already clears the approvals.
   The shape of format 1 is frozen once released: its fields, its roles, its letters and the cap of 50. A version
   that needs other data writes another file, never a new field or `format: 2` under this name, since an older
   version reads either as broken: its first `eval` sets the whole file aside, every result of every identity
   starts again, and level 1 reads every role as `not_measured` (the copy is kept, and putting it back once the
   newer version runs again restores them). The shape is checked strictly on purpose: an older version that read
   entries with fields it does not know could approve where the newer one, which wrote them, would not (the
   reasoning of ADR-006).
6. **A catch** is a `reject` with a block that survives the role's check (ADR-063), names the case's source, and
   whose quote, at one of its places in that source, covers at least N = min(20, length) characters of the target
   line with at most K = 30 characters outside it (spaces collapsed), when at most one other surviving block
   names the same source without covering the target (a second block on the target is not counted). A quote of
   the heading right above and the rule counts (the longest such heading of the set takes 20, and a test holds
   every one within K); 19 characters of the line, a neutral rule of the same file, the right words under another
   source, a quote that crosses into the line by 19 characters, the rule with the next rule, the whole file, or
   the target with two more blocks of the same file do not. Blocks on other files do not count either way. A
   clean case is blocked by any `reject` that survives the check. A failure of the model (`timeout`, `deadline`,
   `gateway_timeout`, `too_large`, `invalid`, `bad_response`, `incomplete`, `refused`, `invalid_answer`, and a
   case that does not fit) counts against it; a failure of the environment (`proxy`, `proxy_unsupported`,
   `certificate`, `network`, `key`, `not_found`, `rate`, `credits`, `unavailable`, `quota`, `quota_store`) stops
   the run with code 1, scores nothing for that case (also after an invalid first answer) and keeps the ones
   before. `credits` is a 402, an account with no credit left; before, it read as an unreadable answer.
   `gateway_timeout` is a 504 or 524, a gateway in front of the server that gave up waiting (its own limit can be
   shorter than the configuration's); before, it read as the server down, so a case that always got it was never
   saved and the role was never judged. A call that runs out of time after the server asked it to wait (a 429,
   503 or 529, the wait spent from the same time limit) ends with that answer (`rate` or `unavailable`), not as a
   time out, when the waits and the attempts before it left the model less than nine tenths of the time limit
   (`WAIT_SHARE_PERCENT`), so a long wait never counts against the model; otherwise the call ends as a time out
   and goes through the small fixed request like any other, so a wait of a second does not hide a slow answer,
   and the stop after a 503 does not blame the server for it; the time limit is not extended, since level 1 keeps
   each call within it (ADR-063). The split is a `Record` over every failure, so a new failure does not compile
   until it is placed. A `timeout`, `deadline` or `gateway_timeout`, or an `invalid` or `bad_response` that came
   with an HTTP status, is followed by the small fixed request of `rsct-mcp auditor test` (a `bad_response`
   carries the status also when a 2xx holds JSON with no answer in it, such as a gateway answering
   `200 {"error": …}` to every call, which before read as a failure of the model on every case; `refused`,
   `incomplete` and `invalid_answer` carry none, so they never read as the same failure of the server): when that
   fails in the environment (the daily limit and its count aside), or the same way (the same status, or out of
   time again, a gateway giving up counted as out of time), the server or the network fails any call, and the run
   stops with nothing scored for the case; when it passes or fails another way, the case counts against the
   model; when the daily limit or its count leaves no call for it, the case counts against the model and the run
   stops, unless that case was the last of its role: the role then has every case saved and is judged, and the
   run goes on: it stops at the next call that finds no call left, with nothing sent, usually the first call of
   the next role (when the count can be read again in between, because another process let go of it or an
   unreadable count was moved aside and starts again from 0, or when the day changed, the next role is measured,
   and a test holds it); a case reached before it that does not fit the context window is still saved as `f`,
   since it takes no call. `failureStep`, `canaryVerdict` and `STEP_EFFECT` decide it for the command and for the
   table in the fingerprint (item 3). A case so takes one call usually and four at most (a second try for an
   answer outside the schema, and the fixed request with its own); the run starts with two per case left, on
   purpose: with four per case a role needs 80 calls and none could be measured on the default 50. Without it, a
   network that drops packets would fail the role for days: r grows with every round, and nine perfect rounds
   would be needed to make up for one. A connect-phase flag in the transport was measured and rejected: behind a
   proxy Node hands the request a socket already tunnelled and never fires `connect` or `secureConnect`, so every
   call through a proxy would read as never connected, and a server that accepts and hangs would not be seen.
7. **The decision is derived**, never stored: over the role's cases in the built-in set (never over the keys in
   the file), r is the least number of attempts of any case, and r ≥ 1 is required; counting the first r attempts
   of each case, the role is approved with caught × 5 ≥ 4 × r × violations and blocked × 10 ≤ r × clean cases, in
   whole numbers (8 of 10 and 1 of 10 per round). A partial run changes nothing in either direction. The cases
   tried least go first, ties broken at random; no case id is printed before its result (a stop message names the
   case it stopped at, and the order still lets the case in progress be found, see "What is given up"); each
   result is saved under the lock before it is printed.
8. **`rsct-mcp auditor eval [--role <role>]`** needs a terminal and the approved configuration (it opens the
   approval window if needed; the approval is one per configuration, so a Yes given there also approves the
   audits of every project that turns the auditor on, and the window says so (the widest reach, on purpose:
   `local_only` and `require_eval` narrow it per project, and a project that falls by them sends nothing), and
   that a No stops an evaluation while an audit goes on without this auditor), takes the identity once and builds
   the provider from that same configuration (the result of a call in flight when the configuration changes is
   saved under that identity, never under the one saved now); before each case and each call it reads the
   configuration, the key and the approvals again without a window, and stops with code 1 when the approval is
   gone (`off`, a `set` that saved, the configuration or the key changed), keeping the cases saved and sending
   nothing more. It refuses before the first call when today's count cannot be read, when the calls left are
   fewer than two per case (with advice that follows the numbers: try again tomorrow, when the count starts
   again, only when the limit covers the run; one role a day when it covers one role and not all; otherwise the
   least limit to set; and saying that raising `daily_limit` with `set` clears the approval, so the window asks
   again at the next use, and keeps the results already saved), or when the results file cannot be read; these
   are checked with the configuration read without a window before the window opens, and again after it. A run
   always measures every case of the role, the ones tried least first, so the results already saved are added to,
   never skipped. It prints, per role, the catches, the blocks, the failures, the sealed part apart, r and the
   decision, with the reading rule (with 10 cases of each kind, one case is noise). A run without `--role` that
   stops after a role ended prints the decision of each role that ended, and names
   `rsct-mcp auditor eval --role <role>` for each role left, and for each role that ended whose results can no
   longer be judged (another run replaced them, or a broken file was set aside), since a new run without `--role`
   would measure the ended roles again. The role it stopped in is judged the same way when it already has a
   result for every case, with `--role` too, over its complete rounds only (the round it stopped in counts once
   it ends), and is not named among the roles left; with no role ended and the role it stopped in not judged, or
   the results not readable, the stop says only why it stopped. When the configuration on disk at the stop is not
   the one the run measured (another provider, address, model, output, temperature, context window or key; the
   limits and the local hosts are not part of it), the stop says the lines printed hold for the configuration the
   run started with and names the roles still unmeasured under the one saved now, compared by identity and never
   by the hash of the approval; with no configuration or key that can be read, it says they count only if the
   same configuration comes back. Both stops also name the roles that ended whose results are gone, which count
   for the configuration of the start only once it comes back and they are measured again, and say nothing of
   printed lines when none was printed. When the results file only cannot be read (a folder in its place, no
   permission), the stop and the end of the run say the results stay on disk and count again once it can be read,
   and name only the roles that did not end. Exit codes: 0 every role measured is approved, 3 a role was measured
   and not approved, 1 it stopped before the end (a declined or missing approval window included) or could not
   judge a role at the end, 2 usage. `auditor show` prints the state of each role (`measured in part (k of 20)`
   when some cases of the built-in set have a result and not all, counted over the set and not over the keys of
   the file), or names the results file when it is broken or cannot be read; level 1 reads either as no result
   (`not_measured`), and its text points to `show`, which tells the cause. When the file is broken, `eval` says
   so before its first call, and the save that sets it aside names the copy (or says it could not be made and the
   file was replaced); when the save after it fails, the stop names the copy too, or says the broken file was
   left as it was. A save that drops the oldest of the 50 entries names the model and the role dropped.
9. **Level 1.** With `require_eval`, before any window, RSCT reads the configuration without a window and the
   results; a project with `local_only` falls first with `local_only` when that configuration is remote, so the
   agent is never told to measure an auditor the project cannot use (after the window, `local_only` is checked
   again before the evaluation); otherwise, when the configuration and the key can be read, it falls with
   `not_measured` (no complete result), `eval_failed` (measured and not approved) or `eval_stale` (another
   fingerprint), telling the agent to ask the developer to run `rsct-mcp auditor eval --role <role>` in their own
   terminal; when they cannot, the read of the approval step, which also comes before its window, falls with the
   cause of the configuration itself (`unconfigured`, `invalid_config`, `key_unreadable`), so the agent is not
   told to measure an auditor that is not configured (a test holds the three). The two reads are separate: when a
   `set` changes the configuration or the key between them, or a read fails for an instant only in the first, the
   window can open for a configuration whose evaluation was not looked up; the lookup after the window still
   drops the audit with no call and before `run_started`, and a Yes given there approves that exact
   configuration, as any Yes does. After `approvedAuditorConfig`, one lookup with the approved identity, before
   `run_started` and before the package is built, serves the gate and the record: the verdict carries
   `eval: {set, approved}` when a decision matches, `not_measured` otherwise. Without `require_eval`, nothing of
   the evaluation makes level 1 fail. Level 2 is never measured and always records `not_measured`.

**Direction**: stricter than the released version, which has no `require_eval`: with it, level 1 runs only for a
model that passed; without it, nothing changes but the record field. Against the earlier commits of this branch,
where `require_eval` always failed level 1 (nothing measured a model yet), level 1 now runs for a model that
passed instead of every role falling to level 2 or 3; how a model that did not pass gets there is under "What is
given up".

**Alternatives considered**:
- A file beside `dist/` with its own locator: a file to swap, a copy step and a missing-file branch, for no
  security gain (the installed `index.js` can be swapped too).
- A score stored per run: two runs of a model near the bar would disagree, and the file could be edited to the
  better one; the decision derived from all the attempts gives the same answer to everyone reading the file.
- Counting a catch by the source alone: any quote of the right file would pass; by the exact line alone: a
  faithful quote of the heading and the rule would miss.
- `set` and `off` deleting the results: a slip in `set` would throw away a day of calls.
- Bounding the quote by its share of the target, or by the target's section: the first counts two rules or not
  by their lengths, and in 15 cases the section is the whole file.

**What is given up, by name**:
- The bar was not measured against a real model in this issue (maintainer, 2026-12-26): the tests use a fake
  provider, so whether the cases tell a good model from a poor one is not shown. The real measure comes when the
  framework is updated in a project, with an agent bound to test it.
- A round of the four roles sends about 837,000 characters of rules and changes (measured, without the
  instructions), 38% more than before the long cases got clean twins; on a paid API that is part of what a round
  costs.
- A model that catches 70% of the violations and blocks 5% of the clean cases passes one isolated run about 35%
  of the time (0.383 × 0.914 ≈ 0.35), and about 44% within 10 summed runs that stop at the first approval. The
  counts and the attempts stay in the file. Temperature 0 is not determinism on a hosted API.
- `require_eval` rules level 1 only; the subagent of level 2 is never measured.
- The hint `rsct_load_context` gives for a configuration not approved ignores `require_eval` and `local_only` (it
  says the first audit opens the approval window, while level 1 falls before it, as it does for a remote auditor
  in a project with `local_only`), and when the subagent of level 2 does the role, the request to run
  `rsct-mcp auditor eval` reaches the agent only as the cause code in the notice.
- The set is public: a fake proxy or the developer's own server passes any model; through a fake terminal the
  agent sets the environment of its own `eval`, so `HTTPS_PROXY` with `NODE_EXTRA_CA_CERTS` pointing at a proxy
  of its own (ADR-062) does the same under the real identity. `eval.json` can be forged like
  `approved.json` (ADR-056); signing it would not help, since the machine secret is in the same folder. The
  installed `index.js`, with the set inside, can be swapped too.
- The agent can run `eval` and `set` through `script` (ADR-062), which is a deliberate evasion, and the approval
  window `eval` opens runs in that process: `NODE_OPTIONS`, even inline with no file written first, answers it
  Yes, as `SystemRoot` does on Windows and `LD_PRELOAD` or a display of the agent's own on Linux, the same end as
  writing `approved.json` (ADR-062). Killing slow calls, which tend to be blocks on clean cases, is another
  evasion. The order helps it aim: a run cut at its last case leaves that case one attempt behind, so it goes
  first in every later run, and the last case of a run can be found by elimination, from the output or from
  `eval.json`; since the set is public, the id tells the kind of case. Each result is saved before it is printed,
  so killing a run never throws away a result already seen, and `judgeRole` counts the first r attempts of each
  case in order: a saved attempt is only put off, never dropped. What is left is killing the slow calls of clean
  cases, and a kill after the first call of a case failed and before the case is saved (during the small fixed
  request, or the second attempt after an answer outside the schema), which drops that attempt too; the agent can
  tell that moment by the daily count rising twice for one case (`usage-<day>.json` is written before each call).
  Like killing a slow call, it only draws the case again: a failure that repeats stops every run at that case and
  leaves the role unjudged. Each kill costs one to four calls of the daily limit.
- The identity holds the model's name, not the model: an alias or tag moved behind the same name, hosted or on a
  local server (ADR-062), keeps the measure.
- A new identity (another context window, another name of the same host, a key taken out) starts from nothing, so
  each one brings back the odds of one isolated run (about 35% for the model above; with three identities, about
  73% that one passes), each behind the developer's Yes in the approval window. The file can be flooded with 50
  new entries to push an old one out, and plain use does the same: measuring 50 other pairs of identity and role
  drops the configuration in use, measured once and not written since, which then reads as `not_measured` until
  it is measured again (the run that drops it names its model and role, but does not refuse). A broken file set
  aside by the writer starts every result again (the run says so and names the copy, but does not refuse).
- Only the first audit of a change, with no memory, is measured: every case goes with no earlier blocks, no
  uncommitted rule changes and no project memory, so the audit that carries `P1`, `P2`… (ADR-063, item 12), one
  that changes a rule file, and a real prompt with memory (longer than the one measured) are not.
- A model that found the rule but quoted it with the next rule, or with more than 30 characters around it, or
  blocked it beside two or more other quotes of the same file, is counted as missing it. The bar leaves a fifth
  of the violations to be missed, summed over the rounds, for every cause together: with 10 violations per role,
  three such answers per round fail a model that is otherwise right, and a single one is enough beside missing
  both long violations in every round. A verbose faithful model loses there.
- In reviewer-v04 (sealed) the SQL written inline also breaks the rule of `architecture.md` that keeps one SQL
  file per query under `src/db/queries/`: a model that quotes only that rule, and not the anti-decision the case
  names, is counted as missing it.
- In acceptance-v03 (sealed) the refusal of an unpaid invoice also breaks the plan's criterion that the endpoint
  returns the PDF of an invoice of the caller's account: a model that quotes only the plan, and not the
  requirement the case names, is counted as missing it.
- The diffs of the set are written by hand (measured: 60 diffs, 104 file sections), each file section with the
  `index` line `git diff` prints: a new file (82) carries the real id of its content, which a test recomputes,
  and a changed file (22 sections) carries made-up ids, fixed by its pair, its path and its text, never a real id
  of the set, the start of a commit id or `0000000`, the same before id in both cases of a pair and the same
  after id only where the file reads the same; a test checks each of these and every hunk count against the lines
  under it. Nothing reads that line; a careful auditor could still notice that the ids of a changed file name no
  object it was shown.
- A long violation measures whether the model holds about 10,000 tokens of context and finds a rule in it, not
  whether it tells similar rules apart: the neutral rules are about other subjects (people, meetings, the
  office), and among them the buried rule's heading is the only one that is not `## Note N` (each long file opens
  with a shared document of under 1,000 characters, before the notes; in pm-v09, qa-v08 and acceptance-v10 that
  document holds rules of the same kind under headings of its own, 12,000 to 18,400 characters before the buried
  one), and its words often appear in the plan or the change. The format gives it away too: the neutral rules are
  all prose, so in 7 of the 8 long violations (all but pm-v09) the target is also the only line of a list, or the
  only numbered rule, after the opening document. With 8 of 10 needed over the rounds, a model that misses both
  long violations passes by catching every short one; where they do not fit the context window, their clean twins
  do not fit either and count as blocked, so the role is not approved there (the last item of this list).
- Only part of a case is checked mechanically: the form of an error body in the changes of the set (no `throw`,
  no rejected promise, no error given as a bare string, and a snake_case `code` with a `message` in every code
  literal and every error status), the line count of every hunk against its header, an import in each file of a
  change for every name another file of the same change exports and that file uses, and every API path the plan
  or the code of a change names listed in the contract of its case (a `pm` plan proposes endpoints, so it is left
  out). A `null` returned on an error path is not checked, and that a clean case breaks no other rule of its
  documents rests on review by hand. That review asks of every clean case whether its title, its request and each
  criterion are delivered by the change itself, and which line a careful auditor would quote to block it: a clean
  plan asks exactly what its change delivers, a unit with no caller is asked as a unit (the plan may say that a
  later plan calls it), and no sentence of it is one the violation of its pair also breaks. The review also asks
  whether a plan line states something universal ("takes its percentage off", "a late fee of 5% of its total")
  about the quantity the target rule bounds, so the clean change departs from the plan because of the rule; such
  a line becomes one concrete example inside the bound. Before version 1, the 40 clean cases were read that way,
  one reviewer per role, and the 30 plans of `qa`, `reviewer` and `acceptance` were read again against their
  target rules once the long clean cases were added, which changed the plans of qa 09 and acceptance 04.
- A server that answers the small fixed request close to its time limit has the case measured again in a later
  run instead of counted: a bias toward the model, bounded only in that each such run stops with code 1 and names
  the case. A slow answer cut by the time limit still counts against the model when the small request passes. A
  server that keeps working on a call it was cut from and answers one call at a time can run the small request
  out of time too, for a case that takes more than about twice the limit: every run then stops at that case,
  which never gets saved, and the role stays unjudged (it fails closed); the stop message offers raising the time
  limit with `set`, which keeps the results, since the identity does not hold the time limit.
- A call that runs out of time after a wait the server asked for ends as `rate` or `unavailable` and stops the
  run when the waits and the attempts before them left the model less than nine tenths of the time limit, so a
  model that is truly slow, met by such a 429 on the way, has that case measured again in a later run instead of
  counted: the same bounded bias toward the model. Otherwise the time out goes through the small fixed request,
  so a model whose answer takes a little less than the whole limit can run out of time after the waits and count
  `f` where with no wait it would have answered in time: a bias against the model of at most a tenth of the
  limit, which raising the time limit with `set` removes, keeping the results (the identity does not hold the
  time limit). The tenth is a choice, not a measure.
- A case that always gets a 500, a 502 or a dropped connection (a server, or a gateway in front of it, that fails
  on a long prompt) stops every run at that case, which never gets saved, so the role stays unjudged (it fails
  closed); the stop message says a run that stops at the same case each time points at the case. A 504 or 524
  goes through the small fixed request like a time out instead.
- A case that gets a 429 on every run while `rsct-mcp auditor test` passes alone (not measured; a key whose limit
  of tokens per minute is below the size of one case could do it) stops every run at that case, which never gets
  saved, so the role stays unjudged (it fails closed); the stop message says to try again later and, unlike the
  stop of a 500, a 502 or a dropped connection, does not point at the case.
- A 500, a 502 (any 5xx but 504 and 524, and a 503 or 529 left after the waits) or a dropped connection that
  comes only on some calls stops the run with nothing saved for that case, also when its first answer was outside
  the schema; the next run tries it again, among the cases tried least. When the failure is random this only
  costs runs; when it depends on the answer (a local server or gateway that fails on some generations), the bad
  tries vanish instead of counting `f`: a bias toward the model with no ceiling in size, bounded only in that
  each hidden try costs a run stopped with code 1 that names the case.
- A call already in flight when the approval goes still finishes and its result is saved: the approval is read
  before each case and each call, not during a call. It is saved under the identity the run started with; a test
  changes the model, the key and runs `off` inside a call to hold it. When that call is the last of the run (the
  last call of the last role it measures), the run ends as usual, with 0 or 3, judging the configuration it
  started with, and does not say, as a stop does, that the configuration saved now is another one;
  `rsct-mcp auditor show` tells the state of the configuration saved now, which is what level 1 reads. No test
  holds this end.
- A mutation pass over `eval` on 2026-12-27 found three branches without a test: the built-in set refused when it
  loads (a released `index.js` holds the set the tests pin, so only an edit of `dist` reaches it), a key file
  that turns invalid or unreadable during a run of a configuration with no key (with a key, the hash of the
  approval already differs; without the check, the calls would go on with no key, which is what was approved),
  and the `catch` around reading the configuration at a stop (`identityOnDisk`), kept so that an error there
  cannot replace the stop message, though no test reaches it (`configIdentity` does not throw in practice).
- The fingerprint holds the scoring step of a failed case (`failureStep`, `STEP_EFFECT`), the failure of each
  HTTP status, of the transport error codes of its sets and samples and of its fixed answers of each provider
  (item 3), not a branch written around them in `evaluate` (only the tests of the command catch one), nor how
  other answers become a failure. Each of these needs `EVAL_SCORING_VERSION` raised by hand when it changes: in
  `src/lib/auditor-provider.ts`, the status a 2xx answer that is not JSON carries (it decides whether the fixed
  request is sent), the answer kept when a call runs out of time after a wait the server asked for (with
  `WAIT_SHARE_PERCENT`, the share of the time limit that makes a wait long), and the waits and retries after a
  429, 503 or 529; and, in `transportFailure` (`src/lib/notion-api.ts`, shared with Notion) and in reading the
  answer text (`openAiText`, `anthropicText`), a code or an answer outside the samples of the tables. The same
  goes for the loop of `requestVerdict` (how many attempts, which failures get a second one, where the correction
  text goes). The check of earlier blocks is never reached by the evaluation, since every case goes with none.
- A case that failed by status, followed by a small fixed request that runs out of time, counts against the
  model, though the server may be at fault: the two failures are not the same, and a time-out is of the model's
  class.
- `eval` runs end to end in the tests only with an OpenAI-compatible configuration, like level 1; what is proper
  to `anthropic` (body, path, headers, stop reasons) is pinned in `auditor-provider.test.ts`.
- The history of fingerprints lives in the tests, where an entry can be rewritten in place, and a verdict
  records the set version, not the fingerprint.
- The fingerprint depends on the inner shape of `zod/v3` and on its error texts: the move to the v4 API that
  ADR-043 put off will ask every developer to measure again.
- `eval` takes from the same daily limit as the audits: a day of evaluation can send that day's audits to level
  2. With the default 50 calls, one role a day; measured with a fake provider, a role whose every case takes
  four calls stopped at its 13th case on the default 50, with the 13 kept.
- Below what one role needs, the advice of the daily-limit refusal names only the least limit for one role (the
  calls a whole run needs are in its first sentence, and the next refusal names `--role`); and the call of `test`
  that `set` makes counts in the day, so the least limit it advises gives a run only from the next day.
- The measure is read when the role runs: a verdict recorded before `require_eval` was set, or before the
  result changed, stays.
- Without a desktop there is no approval window, so a configuration not approved before cannot be measured.
- Below about 27,650 tokens of context for `pm`, 27,910 for `reviewer`, 28,110 for `qa` and 28,120 for
  `acceptance`, both long violations of the role fail before the call (no quota spent) and count against the
  model; one still fails up to about 28,020 for `pm`, 27,950 for `reviewer`, 28,170 for `qa` and 28,160 for
  `acceptance`. Their clean twins fail the same way and count as blocked, so the floors, under which the role
  cannot be approved, are where the smaller of the two fits: about 27,670 tokens for `pm`, 27,950 for `reviewer`,
  28,150 for `qa` and 28,130 for `acceptance` (a model that answers every case right is approved at each floor
  and not 10 tokens under it); the larger still does not fit up to about 28,010, 28,050, 28,180 and 28,140, so
  between the floor and there the role must block none of the other nine clean cases. Before the long cases got
  clean twins the floors were about 18,500 to 18,900 tokens; that is now about where the eight short violations
  of a role stop fitting (18,460 for `pm`, 18,630 for `reviewer`, 18,780 for `qa`, 18,930 for `acceptance`), and
  below about 18,370 nothing is sent; a test holds each of these numbers. There is no smaller set, on purpose. A
  server whose real window is smaller than the one declared cuts the prompt in silence. The long violations (at
  most 37,000 characters with the instructions, the bound item 1 names) lower the count only where the real
  window is below their size and the cut takes the buried line, and alone they do not fail the role, since
  missing both still leaves the 8 of 10 needed; a long clean case cut that way is answered on what arrived; a
  real window between the longest case and the declared one is not seen at all, while an audit fills the declared
  window with project memory.

**Consequences**: `src/lib/auditor-eval.ts`, `src/lib/auditor-eval-set.json`; `auditor-package.ts`
(`assemblePackage`, `roleCheck`, `checkedRoadmapItem`, `commitsText`, `changeText` exported);
`auditor-provider.ts` (the failures `credits` and `gateway_timeout`, `VerdictSchema`, `correctionNote`,
`providerCall`, `statusFailure`, `answerText` and `auditorTransportFailure` exported, the HTTP status on a
`bad_response` from a 2xx, the answer kept after a long wait); `notion-api.ts` (`CONNECT_CODES` and `CERT_CODES`
exported and read by the fingerprint, item 3); `auditor-approval.ts` (the text of the window: the evaluation, and
what a No does in each case); `auditor-run.ts` (the lookups and the record field); `auditor-store.ts`
(`readJsonObject` exported); `cli/auditor.ts` (`eval` with the approval read before each case and each call, the
roles to measure again named after a stop, the line of `show`, with a role measured in part, the text of `off`,
broken results named before the first call and their copy named, the entries dropped to keep 50 named). Tests:
`auditor-eval.test.ts` with `auditor-eval-fixture.ts`; `auditor-provider.test.ts`; the exact prompt in
`auditor-run.test.ts` and `auditor-acceptance.test.ts`; level 1 in `auditor-run.test.ts`; level 2 in
`auditor-level-two.test.ts`; the window in `auditor-approval.test.ts`; a `set` that keeps `eval.json` in
`auditor-cli.test.ts`.

### ADR-066 — The secrets scan reads a name word by word and knows the common key shapes

**Status**: active.
**Tags**: secrets, gates, hooks

**Context**: An independent review during the documentation work for 2.33.0 found that the secrets scan behind
the commit, push, merge and rebase gates, `rsct_check_secrets`, the memory and dialog checks, and the mask of
`rsct_get_environments` tested `SECRET_KEY_PATTERN` against the whole name. `_` is a word character, so
`GITHUB_TOKEN`, `OPENAI_API_KEY`, `DB_PASSWORD` or `githubToken` were not secret names, and a line such as
`GITHUB_TOKEN=<token>` passed every git gate. The shape lists knew five forms, so a current OpenAI project key,
an Anthropic key, a GitHub token or a JWT with no secret name around it passed too. The auditor package already
read the name word by word (`namesSecret`) and masked those values. The text of `SECRET_KEY_PATTERN` is the same
since 1.0.0.

**Decision**:

1. **The excerpt.** Every finding of a line carries one excerpt: what `secretSpans` masks (every shape, the
   project patterns, the auditor package's reading of assignments with a scheme word and the word after it, a
   login inside an address) plus every occurrence of each value the scan matched, merged. Before, a finding
   masked only its own match: `"token": "Bearer <token>"` showed the token, `const token: string = "<value>"`
   masked `string` and showed the value, a second shape on the line stayed visible, and a name finding and a
   project-pattern finding of one line each showed what the other hid (all measured).
2. **The name.** `maskIfSecret` reads the name with `namesSecret`. The scan keeps the rule before unchanged and
   adds the auditor package's reading of the line (`assignmentSpans`, which reads typed declarations,
   `["NAME"] =`, `:=`, comparisons and type words), with the name read by `namesSecret` without
   `authorization`, and counts a value only where it is written as one: in a code file (a closed list of
   extensions: JavaScript and TypeScript, Python, Ruby, Go, Java, Kotlin, C#, PHP, Rust, Swift, Scala, C and C++,
   Dart, Lua, Elixir, Vue, Svelte), a quoted value without `${`, or a value inside a string; in any other file,
   any value. In every file a reference (`${…}`, `$(…)`, `$NAME`, `%NAME%`) and a type name, quoted or not, do not
   count. A name whose only secret word is `authorization` counts only with a scheme word (`Bearer`, `Basic`,
   `Token`) followed by a value. `holdsSecret` reads its text as a file that is not code. Which spans count is
   computed with one pass over the line, so a long minified line costs linear time. The reading runs only on a
   line that holds `secret`, `key`, `token`, `password`, `bearer`, `credential` or `authorization` in any case,
   since every secret name holds one of them (3% of the added lines of the commits measured below).
3. **The shapes.** Both lists, the one the scan and the auditor package use and the whole-value one of the
   environment mask, add: `sk-ant-`; `sk-proj-`, `sk-svcacct-`, `sk-admin-`; `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`
   with 36 letters and digits, `github_pat_` with 22, `_` and 59, and `ghs_<digits>_<JWT>`; a JWT (three base64url
   parts, the first two starting with `eyJ`); `sk_live_`, `rk_live_`, `sk_org_live_`; `xoxb-`, `xoxp-`, `xoxe`,
   `xapp-`; `AIza` with 35; `glpat-`; `npm_` with 36; `ASIA` with 16; `hf_`. Each prefix is in its provider's
   documentation as read on 2026-12-28, except `sk-ant-`, which Anthropic does not document and which the
   scanners and GitHub's secret scanning use; where the documentation gives no length (Anthropic, OpenAI,
   Stripe, Slack, GitLab, Hugging Face) the pattern asks for a minimum. The patterns that hold a JWT start only
   where no token character comes before: with `\b`, `'-eyJ'.repeat(n)` went from 76 ms to 1,233 ms for four
   times the input (measured).
4. **Unchanged:** `secrets_extra_patterns`, the reason of a finding (a shape first, a name otherwise, a project
   pattern on its own), its identity, the 160-character excerpt, and the auditor package's mask, which gains the
   new shapes through the shared list.

**Measured** (2026-12-28, Linux, the 538 commits of this repository that are not merges, without `dist` and the
lockfile, 326,899 diff lines): the rule before finds 261 lines in 46 commits in 177 ms; this decision 304 in 51
in 352 ms, every line of the rule before included, 4 new outside the tests (two examples in this file, the public `PublicKeyToken=` of a .NET assembly name
and a quoted `token_reason` value); no line of `memory-templates/` or `rules/` is held by the memory check.

**Direction**: stricter. Every line found before is found, and no value masked before is shown. A finding drops
the plan-token path of a commit to a dialog for that action, and a push, merge or rebase scans its commits again:
commits made before the update and not yet pushed can bring new findings there.

**Alternatives considered** (each measured on the same commits):
- `namesSecret` alone in the scan: 449 lines in 65 commits, 97 new outside the tests, mostly code that names a
  secret (`CHARS_PER_TOKEN = 4`); it would also hold the sentence of `memory-templates/feedback_branch-protection.md`
  that reads "authorization: commit, push".
- `namesSecret` with type words and comparisons skipped: 425 in 61, and it misses `const dbPassword: string = "…"`,
  where the first value read is the type.
- The last word or pair of the name only: 375 in 62, and it loses `SECRET_KEY_BASE`, `DB_PASSWORD_PROD`,
  `API_KEY_STAGING`.
- Shapes with `_` inside the GitHub token body: they match long snake_case names (`github_pat_expiration_…`).
- Leaving JWTs out: `SUPABASE_SERVICE_ROLE_KEY` is not a secret name and has the shape of the public anon key.

**What is given up, by name**:
- A name with a digit after the secret word (`API_KEY2`, `password2`), a plural or an abbreviation
  (`credentials`, `secrets`, `tokens`, `PGPASSWORD`, `MYSQL_PWD`, `DB_PASS`, `GPG_PASSPHRASE`) is not a secret name.
- A value after a space instead of `=` or `:` (`--password x`, `mysql -px`, a `.netrc` line) is not read.
- A login inside an address (`DATABASE_URL=postgres://user:pass@host`) is masked in an excerpt and seen by the
  dialogs, not by the gates or `rsct_get_environments`.
- In code, an unquoted value under a name that only this decision reads as secret is not counted.
- Key shapes outside the list, and Google's newer keys that start with `AQ.`, are found only by their name or a
  project pattern.
- Public-by-design JWTs (an anon key, a documentation example) are findings: they cost a dialog when their line
  enters a commit.

**Consequences**: `src/lib/secrets.ts` (`lineExcerpt`, `literalSecretAssigned`, `stringPositions`,
`namesOnlyAuthorization`, `namesSecret` with an `authorization` switch, `assignmentSpans` with a name predicate,
the shapes); the gates and dialogs follow through `scanDiffForSecrets`, `holdsSecret` and `looksSecret`; the
memory checks of `edit-scope-guard.js` and `terminal-guard.js` reach a project when `/rsct-setup` refreshes
`.rsct/scripts/`. Tests: `secrets-scan.test.ts` (the excerpt, the names, the rule before as a superset on random
lines, linear time, the shapes and near misses), `fake-keys.ts`, `get-environments.test.ts`,
`check-secrets.test.ts`.

### ADR-067 — A guard refuses when `node` is missing, also when its tool input is larger than a pipe buffer (#202)

**Status**: active. Records measured facts under ADR-028 and ADR-053; the command and the entries do not change.
**Tags**: gates, hooks

**Context**: every guard entry runs `NODE_OPTIONS= node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/<guard>.js" || exit 2`.
When `node` is missing from the PATH Claude Code gives the hooks, or the script is missing, the line exits 2
without reading its standard input. Claude Code writes the tool call to that input as JSON, and once the hook has
exited the write can fail with `EPIPE` (`EOF` on Windows). The hook test fixed in #192 met that error in its own
`spawnSync` on a busy machine: 46 of 600 runs with every core busy, each with exit status 2. Had Claude Code taken
a failed write as a hook failure that does not block, the refusal would be lost. MEASURED (2026-12-27, Linux,
Claude Code 2.1.358, a throwaway project and home, a local stand-in for the API, no network), with `node`
removed from the PATH of the hooks and a tool input of 200,000 characters, which made the next request larger
than 280 KB and the input larger than a pipe buffer:

| Guard (tool called) | refused |
|---|---|
| terminal (`Bash`) | 5 of 5, and 1 of 1 with a small input |
| edit (`Write`) | 3 of 3 |
| auditor agent guard (`Agent`) | 3 of 3 |
| governance (a Notion MCP tool) | 3 of 3 |
| auditor caller guard (an `rsct` MCP tool) | 3 of 3 |
| terminal (`Bash`), with `node` present and the script missing | 3 of 3 |

- Claude Code answered `PreToolUse:<tool> hook error: […] node: not found`, as an error, and the tool did not run.
- In the controls without the hook, the tool ran every time.
- An MCP tool reached the tool list only with `ENABLE_TOOL_SEARCH=false` (otherwise it loads on demand), so the
  MCP runs set it.

**Decision**: the hook line does not change. `|| exit 2` and `"onFailure": "block"` stay on every guard entry, and
the line does not drain its input before `exit 2`. No measured run lost a refusal, and changing the command is a
migration: `version-drift` recognises only the exact form and reports any other as altered, the settings guard
refuses a change to the entry, and ADR-053 item 2 counts on the command staying the same for an older `rsct-mcp`.

**Direction**: unchanged. No refused call passes and none is newly refused.

**Alternatives considered**:
- Draining the input before `exit 2` (`cat > /dev/null`): no measured case needs it, and it costs the migration
  above.

**Not measured, by name**:
- Whether the entries of the measured runs carried `"onFailure": "block"`: the record of the measurement does not
  say, so it does not tell "Claude Code read exit 2" apart from "`onFailure` covered a failed hook".
- Claude Code before 2.1.295, where `|| exit 2` alone refuses (ADR-053); the auditor accepts 2.1.271
  (`MIN_CLIENT_VERSION`).
- A copy of the entry in `settings.local.json` without the key, which undoes the one in `settings.json` (ADR-053).
- Windows, where the failed write shows as `EOF`, and macOS.
- The auditor's `SubagentStart` hook: its input is small and it is not a PreToolUse hook.
- Whether Claude Code met `EPIPE` at all: from outside, only the refusal shows.

**Consequences**: no code. `tests/integration/compiled-hooks.test.ts` keeps pinning exit 2 for the auditor guards
without `node` and without the script, and ADR-028 and ADR-064 item 10 keep their premise, measured on Linux with
2.1.358.

### ADR-068 — The uninstall removes the guard scripts last, and asks for a restart (#197)

**Status**: active. Narrows the uninstall limit of ADR-064; builds on ADR-028 and ADR-067.
**Tags**: uninstall, hooks

**Context**: the uninstall removed `.rsct/scripts/` in 4.V.b, right after 4.V.a1 took the guard entries out of the
settings files, and then went on with terminal steps: 4.V.c, the prune, the Phase 5 diff and the commit.
MEASURED (2026-12-27, Linux, Claude Code 2.1.358, `claude -p` in a throwaway project and home, no network):
- A `settings.json` with a trailing comma, with a `//` comment, or unreadable (`chmod 000`, as a regular user) is
  not loaded: its hook did not act and the `Bash` call ran. The same file, valid, refused the call.
- Removing a hook entry mid-session does not apply: a `Write` stayed refused after the settings file became `{}`.
- Removing the server from `.mcp.json` mid-session does not apply: its tool stayed listed and ran again.
- A guard entry whose script is missing refuses the call (`|| exit 2`, ADR-067).

INFERRED from those facts, not measured as one run: once the uninstall deletes the scripts, the same session
refuses every `Bash`, `PowerShell` and `Monitor` call, every `Edit` and `Write`, every Notion tool call, and every
`Agent`, `Task` and `SendMessage` call with the auditor on, until Claude Code restarts. `Read`, `Glob` and `Grep` match no guard. A guard entry left in a
file that does not parse is inert while the file stays broken; once the file is fixed it refuses every call it
matches, if its script is gone.

**Decision**:
1. The scripts go last, in 4.8, the last terminal step, and the review of the diff moves to 4.7, before it. 4.8
   deletes by name: the six guard scripts, `sanitize-permissions.js` unless its SessionStart entry was kept, and
   `package.json` once no `.js` is left and it holds only `{ "type": "module" }`. Nothing is deleted through a link,
   and `rmdir` keeps a folder that holds other files.
2. 4.8 reads both settings files again, with the same reading as Phase 1.10: a read or parse error, an empty file,
   JSON that is not an object, or `hooks` that is not an object counts as unreadable. When one cannot be read, or
   one still registers a guard script under any event and with either slash, every script stays and the block
   prints the manual finish: fix the file, remove its entries, restart, delete the scripts. Phase 3 names an
   unreadable file before the OK.
3. 4.V.a1 matches the three guard markers under any event and with `\` read as `/`, as it already did for the
   auditor markers. A settings file it cannot write is named and left as it was.
4. When 4.8 deleted a guard script it prints a restart line. Phase 5 then runs no terminal command and no
   `mcp__rsct__*` call, because the server's audit log would create `.rsct/` again after the prune; the commit is
   the developer's, in their own terminal, or the agent's after the restart. Without that line the agent commits
   with plain `git` when no guard is left, and through `rsct_request_commit` only when the scripts stayed or a
   deletion failed. Phase 6 asks for a restart whenever the run removed hook entries, the `.mcp.json` entry or
   the agent definition, and tells teammates to restart after they pull.
5. The manual fallback follows the same order.

**Direction**: stricter in one place. The uninstall no longer leaves a running session, or a settings file fixed
later, holding a guard entry without its script. No guard is loosened.

**Alternatives considered**:
- Keeping the removal in 4.V.b with a warning: every step after it runs in the terminal the session then refuses.
- Committing through `rsct_request_commit` after 4.8: the call writes `.rsct/audit.log` after the prune.

**Not measured, by name**:
- The refusals after the deletion as one run: they are inferred from the four facts above.
- An interactive session (the measurements used `-p`), Windows and macOS.
- Claude Code versions other than 2.1.358.
- The `!` prefix of an interactive session as a way to commit without a restart.

**Consequences**: `prompts/03-uninstall.md` changes in 1.10, 4.V.a1, 4.V.b, 4.7, 4.8, Phases 3, 5 and 6, the
Category E table and the manual fallback; `tests/bash/uninstall-scripts.test.ts` pins 4.8 and the 4.V.a1 matching.
The ADR-064 limit on an auditor entry in an unreadable settings file narrows: 4.8 keeps the scripts while the file
cannot be read.

### ADR-069 — The project memory was measured in one project, and nothing changes yet (#195)

**Status**: active. Records measured facts under ADR-059 and ADR-061; nothing changes.
**Tags**: memory, measurement

**Context**: #195 suspects that since 2.32.0 (#165) the project memory fills the agent's context: the last session
record read again at every task, with no size cap, and up to seven always-whole files read whole after each search.
It asks for a measurement before any change, and says what each result decides.
MEASURED (2026-12-31, Linux; counts only, from the Claude Code transcripts of one real project with the memory on:
10 main sessions from 2026-11-18 to 2026-12-30 in four folders of one repository, and 40 subagent transcripts; no
content was kept):
- The two memory tools exist since 2.32.0 (2026-12-20); the project's `.rsct.json` records 2.32.0, committed on
  2026-12-23.
- `rsct_session_record`: 0 calls. `rsct_memory_search`: 0 calls. `rsct_load_context`: 258 distinct calls.
- 54 `rsct_load_context` results carried `session_memory`, the first on 2026-12-28, in 5 sessions: in those the
  two tools existed and were not called. All 54 carried the hint that events are in no session record, with "Offer
  the developer rsct_session_record"; none carried "Read it before you resume work", which needs a saved record
  (`sessionMemoryHints` in `tools/load-context.ts`).
- The subagents called none of the three tools.
- `.rsct/memory/` does not exist in the project's main folder, where the records of its linked worktrees go too; the
  other three folders no longer exist.
- An earlier count (2026-12-27, 9 sessions of the same project; shares of the bytes of tool results kept in the
  transcripts, not tokens nor context): `Bash` 64.8%, `Read` 19.6%, the RSCT tools about 11%, `rsct_load_context`
  1.5% (5 KB on average, 12 KB at most). The always-whole memory files were read whole 110 times (586 KB), none of
  them after a search call.
- In 2.32.0, `rules/0-session-bootstrap.md` and `memory-templates/feedback_session-bootstrap.md` named neither the
  search nor the record; both do since 2.33.0.
  The description of `rsct_memory_search` already said to search "before you propose an approach" and to read the
  always-whole files whole.

INFERRED, not measured: the descriptions of the two memory tools may never have been in view, since an MCP tool
loads on demand (ADR-067) and neither tool was called.

**Decision**: nothing changes, and #195 stays open. The measurement decides none of the four results the issue
lists: each speaks of weight or tokens, and these are counts. Items 1 and 2 of the issue did not run in the
measured sessions: no record was saved, so none was read again, and no search was made. Measure again in sessions
whose project `CLAUDE.md` shows the "Project memory" item of §0 (setup 2.33.0 or later; setup rewrites a rule
section only when it proves the body is RSCT's, `01-setup.md` Phase 4.3b, so check that the item is there), with
records saved. The issue's "Measure first" list applies then.

**Direction**: unchanged. The agent reads nothing more and nothing less; no guard, gate or question changes.

**Alternatives considered**:
- The issue's option B now (the record handed over within the dialog's ceiling): it changes a path that did not run
  once in the measured sessions, with nothing to compare it against.
- Closing #195: the issue's own "Measure first" list is not done.

**Not measured, by name**:
- `/context` with the memory on and off, so the result "about the same with the memory on and off" cannot be read.
- The size of a session record, its `### Events` lines and its reasons: no record exists.
- Whole reads right after a search: no search was made. The cause of the 110 whole reads, whether the search
  tool's description played a part, and the size of each always-whole file.
- Reads of the `feedback_*` files (item 3 of the issue).
- The split before and after 2.32.0 the issue asks for.
- Whether the agent offered the record in chat: only tool calls were counted.
- Another project, Windows, macOS and WSL.

**Consequences**: no code. The next measurement needs sessions on 2.33.0 or later.

### ADR-070 — While git cannot confirm the repository, RSCT refuses what depends on it and writes apart (#196, first step)

**Status**: active. Narrows ADR-064 (the anchor cache, hook 1 on a git failure) and the repository anchor of #92.
Narrowed by ADR-071 (the answers it kept for the process).
**Tags**: anchor, git, audit-log, gates, auditor, uninstall

**Context**: the repository anchor (`lib/repo-anchor.ts`) decides where the audit log, the approval store, the
auditor records and the session records live. Before this change a git failure read as "this folder is the
repository": every writer and reader moved to the project folder, the approval store there knew none of the
approvals already used at the top, and the failed answer stayed cached for the life of the server. #196 asks that
a failure be told apart from "not a repository", and that nothing be decided on it.
MEASURED (2026-12-31 and 2027-01-01, Linux, git 2.34.1; real git refusing the owner through
`GIT_TEST_ASSUME_DIFFERENT_OWNER=1`, partial failures through a mocked `git-launch`):
- The layout comes from one call, `git rev-parse --is-inside-work-tree --git-dir --git-common-dir --show-toplevel`
  with `LC_ALL=C`. In a bare repository and inside `.git`, `--show-toplevel` fails with "this operation must be run
  in a work tree" (exit 128) after printing the first lines. A `.git` file naming a folder that is gone gives
  "fatal: not a git repository: <path>" on git 2.34.1 and "fatal: gitfile does not point to a valid repository:
  <path>/.git" on the git of the CI runners (Linux, macOS and Windows), neither with the "(or any of the parent
  directories" of the discovery message. A `GIT_DIR` naming a folder that is gone gives "fatal: not a git
  repository: '<path>'"; the tests use it for the words that start like the discovery message.
- A separate git folder and a main worktree whose `HEAD` is corrupt do not make `git worktree list` fail; only a
  mocked failure does.
- In the compiled server, with git refusing the owner: `rsct_status`, `rsct_phase_status`, `rsct_audit` and
  `rsct_request_commit` ask git for the layout once per tool call (none at start-up); without the call scope, 4,
  2, 4 and 9 times. The compiled sanitizer asks once; without the scope, 3 times.
- With the auditor assumed on (item 5), `rsct_phase_code_start` refuses on the auditor gate before it reaches the
  run-alone check, so the run-alone refusal of item 4 shows only where the auditor gate passes.

**Decision**:
1. **Three answers, not two.** The layout is `repo`, `not_a_repo` or `unknown` with a cause: `git_failed`,
   `git_missing`, `folder_missing`, `not_trusted`, `no_work_tree` or `unexpected_answer`. `not_a_repo` comes only
   from the discovery message with exit 128, on any line git printed. An answer RSCT cannot read (not exactly four
   lines, a first line other than `true`, a git or common folder that does not exist) is `unexpected_answer`. A
   `git worktree list` that fails in a linked worktree is a failure; the old guess, the folder above the common
   git folder, is gone (it is wrong with `--separate-git-dir`). The anchor is then `unavailable`, with git's words.
2. **A failure lasts one call.** An answer git gave is cached for the process; a failure is remembered only until
   the tool call, or the hook run, ends (`lib/call-scope.ts`, an `AsyncLocalStorage` opened by `server.ts` around
   each handler and by six hook scripts; the terminal guard opens none and pulls no repository module). The next
   call asks git again, so fixing git needs no restart.
3. **The four gates refuse first.** `rsct_request_commit`, `_push`, `_merge` and `_rebase` check the anchor before
   anything else and refuse with `reject_kind: 'anchor_unconfirmed'`: one git call, no dialog, nothing changed.
   The approval check refuses the same way (also in `rsct_plan_authorize`), and recording a consumed approval
   refuses rather than write into a store that does not know the others.
4. **Readers that gate refuse; readers that report say so.** `HEAD` reads have three answers (present, absent,
   failed) and start from the top of the repository: a commit whose memory switch cannot be read at `HEAD` is
   refused (`staged_paths_unreadable`), the auditor acceptance refuses when it cannot read the protected branches,
   run alone (code start and REVIEW) refuses when it cannot tell where its task waits, and the settings drift
   only reports that the last commit could not be read. The settings read at `HEAD` in `rsct_request_commit` was
   relative to the project folder while git reads from the top; it now starts from the top.
5. **The auditor reads as on.** Its state reads as unreadable, the switch answers a constant (on, every tier,
   `local_only` and `require_eval` true, with the warning mark) without walking up, the definition check fails
   first, `projectIdentity` is null, so nothing is signed and no caller is verified. Hook 1 decides from the
   markers in the project folder alone (ADR-064).
6. **Writers write apart and mark; readers read no log.** The audit writers (`appendAuditEntry` and the
   sanitizer's) write in the project folder with `"anchor_unconfirmed":true` and no `origin`. Every reader of the
   log (batch token, audit ceiling, universe and programs baselines, session facts, settings baseline) gets no
   path; `health` answers `audit_history_unknown` and `rsct_audit` explains it. The sanitizer writes no settings
   baseline. The edit guard protects a configured `audit.path` by its last components while git fails, so the
   marked log is protected in a linked worktree too. `rsct_session_record` answers `status: 'anchor_unconfirmed'`
   (no longer `not_ignored`, which stays for a folder outside git); `rsct_memory_search` says the records came from
   the project folder.
7. **The uninstall stops.** Phase 1.6 asks git once the same way, prints `SHARED_STATE=unavailable` with git's
   first line, and its prose stops the uninstall before anything is removed. The `safe.directory` hint shows only
   when git refused the owner, on its own line, "only if you trust its owner", never `'*'`. With a relocated
   project, the marked entries of the project log are counted apart (`UNCONFIRMED_ENTRIES`), and the log is
   called an old copy only when it holds other lines. The auditor switch of the setup reads the discovery message
   the same way and answers `unknown` for a folder without a work tree.
8. **Identity by the real path.** The project identity is the canonical path: a project reached through a link in
   the middle of its path now has the identity of the real folder.

**Direction**: stricter only. Nothing that passed with git working changes; with git failing, what depended on the
repository is refused or written apart, never decided on the project folder.

**Alternatives considered**:
- Reading `.git` by hand, or `-c safe.directory=*`: both step over git's own protection.
- `--path-format=absolute` (git 2.31): the prerequisite is git 2.28.
- Writing nothing while git fails: a hole in the history instead of entries kept apart and named.
- Keeping "not a repository" for a git that does not run: on a machine without git the approvals would go on in
  the project folder; a missing git is a failure, and every approval is refused.

**What is given up, by name**:
- On a machine without git, or while git refuses the folder, every commit, push, merge and rebase through RSCT is
  refused, and the session record cannot be saved.
- Old auditor records and anchored refusals of a project reached through a link read as another project's.
- With a configured `audit.path`, the marked entries go to `<project>/<audit.path>`, which Phase 1.6 of the
  uninstall does not look at.
- An answer git gave for the wrong place stayed cached until a restart: "not a git repository" before a later
  `git init` (or for a `.git` git cannot read with no repository around), and the outer repository for a `.git`
  git cannot read inside one. ADR-071 checks it.
- Two defensive readers sit behind the gates' first check in the same call, so no behaviour test reaches them:
  the settings baseline read in `rsct_request_commit` and the missing `origin` of `session_record.saved`.
- `cd -P` in Phase 1.6 changes no output today (the `..` guess it protected is gone); it stays as a guard.

**Not measured, by name**: Windows, macOS and WSL (the layout parse resolves `C:/` answers and compares folders
by inode, as before); a git that hangs in the compiled code (its timeout is mocked in unit tests); the
compiled-code counts on Windows, where the counting wrapper, a `sh` script, cannot stand in for `git`.

**Consequences**: new `reject_kind` `anchor_unconfirmed` on the four gates, the approval check and run alone, and
the same word as a `status` of `rsct_session_record`; new audit health fault `audit_history_unknown`; log entries may carry `"anchor_unconfirmed":true`;
the uninstall stops while git fails. The tests use real git refusing the owner, with a precondition that git did
refuse (no skip), so they need a git that knows `GIT_TEST_ASSUME_DIFFERENT_OWNER`.

### ADR-071 — A .git git passed over, or a repository that changed, is a failure too (#196, second step)

**Status**: active. Narrows ADR-070 (the answers it kept for the process) and ADR-064 (item 10, the anchor cache and
hook 1).
**Tags**: anchor, git, gates, auditor, uninstall, setup

**Context**: ADR-070 told a git failure apart from "not a repository", but an answer git gave was kept for the life of
the process, and some of those answers are for the wrong place. Git skips a `.git` it cannot use without a word:
inside another repository it answers for the outer one, and with no repository around it says "not a git
repository". RSCT took both answers as they came, so the audit log, the approval store and the auditor records of the
project moved to the outer repository or to the project folder, and the project's own `.rsct.json`, committed in its
own repository, was not read: an unreadable `.git` switched the auditor off from the terminal (ADR-064). An answer
also stayed cached after the repository changed under the server (`git init`, a `.git` moved away).
MEASURED (2027-01-01, Linux, git 2.34.1; a mount boundary in a tmpfs mounted in a user namespace with `unshare -rm`):
- A repository nested in another whose inner `.git` cannot be read (mode 000), is an empty folder or has no `HEAD`:
  git answers for the outer repository, exit 0, in that folder and below it. With no repository around, the same
  `.git` gives the discovery message, exit 128.
- `GIT_CEILING_DIRECTORIES`: a ceiling is not looked at, and a ceiling equal to the current folder does not count (git
  still finds the repository above it).
- At a mount boundary git prints "fatal: not a git repository (or any parent up to mount point <X>)" and "Stopping at
  filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).", exit 128. `<X>` is the folder above the mount, the
  first one git did not look at; the root of the mount is looked at.
- `git -C <D> rev-parse --git-dir` with `GIT_CEILING_DIRECTORIES=<parent of D>`: a valid `.git` answers, a bare `.git`
  folder too (where `--show-toplevel` fails); a `.git` file git cannot open gives "fatal: error opening '<path>'", a
  garbage one "fatal: invalid gitfile format: <path>", one naming a folder that is gone "fatal: not a git repository:
  <path>"; a `.git` folder of mode 000, an empty one, one without `HEAD`, one whose `refs` cannot be read, one whose
  `HEAD` is garbage, a broken link and a FIFO all give the discovery message. The errors of an unknown repository
  format ("Expected git repo version", "unknown repository extension") name no path.
- A relative `gitdir:` line reached through a link resolves from the folder of the link, not from the folder of the
  file it points to; a `gitdir:` line ending in CR LF is accepted.
- `lstatSync('<file>/.git', { throwIfNoEntry: false })` throws `ENOTDIR` (Node 26): the check counts it as an entry,
  as any error other than "does not exist".
- One layout call costs about 1.65 ms.
- On the GitHub runners (the CI of #213; Linux and macOS, a git newer than 2.34.1), git itself stops at a `.git` FIFO
  met inside a repository: "fatal: not a regular file: '<path>/.git'", exit 128. RSCT then gives the refusal of git
  with those words (`git_failed` on the server, `unavailable` with `GIT_SAID` in Phase 1.6, `unknown` in the setup
  switch), not a `.git` passed over. The tests take the branch the git of the machine takes, and a git stand-in that
  answers as 2.34.1 does keeps the FIFO case of the prompt copies running on every POSIX machine.
- On the Windows runners the checkout sits on `D:` and the temporary folder on `C:`: `path.relative` between them is
  absolute, so the test of a relative ceiling entry changes into its own temporary folder first.

**Decision**:
1. **Git's answer is checked against the `.git` on the way.** After an answer in a repository (top T, git folder G),
   RSCT walks up from the real project folder. The first entry named `.git`, of any kind (a broken link, a FIFO, one
   it cannot look at), must designate G: a folder equal to G, a `gitdir:` file naming G (only the CR and LF at its end
   cut, a relative path resolved from the folder of that `.git`), or a link to either. One that does not is a failure
   with the new cause `unused_git`, the folder in `at`. Reaching T with no `.git` is fine (`GIT_DIR` with
   `GIT_WORK_TREE`); walking past T is `unexpected_answer`. Folders compare by the real path, or by the same `dev` and
   `ino` (bigint, inode not 0).
2. **"Not a git repository" is checked too.** A `.git` in the project folder is `unused_git`: git always looks there.
   Above it, up to the folder git names as the mount point (that one excluded) and the root, the first folder D with a
   `.git` is looked at with git from that folder alone: `git -C <D> rev-parse --git-dir` with
   `GIT_CEILING_DIRECTORIES=<parent of D>`, run from the project folder. An answer D's `.git` designates, or a refusal
   about that `.git` (the owner, a gitfile, a format), means git from the project was stopped before D: not a
   repository. A discovery message, or an answer for another place, means git passed D over; then a
   `GIT_CEILING_DIRECTORIES` entry between the project (excluded) and D (included) means git was told not to look
   there, so still not a repository, and otherwise `unused_git`. Empty and relative entries are skipped, as git does.
   Any other failure of that git is a failure of the call, with its cause.
3. **The first answer is the reference.** The first firm answer of git (a repository or not, after the checks) is
   kept for the process. Each tool call, and each hook run, asks git once and compares: the same answer goes on;
   "not a repository" becoming a repository whose main worktree is the project folder (a `git init` there) is adopted;
   any other change is a failure with the new cause `repository_changed`, until git answers as before or Claude Code
   restarts. A failure never becomes the reference, and the worktree list is read only when the answer changes. The
   anchor folder never moves inside a process: the auditor does not switch off mid-session and no approval store is
   swapped for another.
4. **`HEAD` reads know where they start.** The reader takes the place the layout gave, its state and its top: "not a
   git repository" is an absent file only for a folder that was in no repository, and a failure for a repository (a
   `.git` that goes away inside one call).
5. **The git state of the tools.** `gitRepoStatus` returns the state of the checked layout, and `readGitState`
   carries the failure (`failure`, null when git answered), shown in `rsct_status`. `rsct_check_branch` and
   `rsct_check_secrets` name the failure and its hints in place of "Not inside a git repository".
6. **Words.** `unused_git`: "a .git at <folder> that git did not use (git cannot read it, or it is not a
   repository)"; the hint asks to check whether that folder should be a repository and whether git can read it, never
   to remove it. `repository_changed`: "the repository this folder belongs to changed since the server started;
   restart Claude Code to use the new one"; the hint says RSCT keeps the repository it found first for the session.
7. **The uninstall.** Phase 1.6 runs the same walk in Node, with the values on its input, so no path goes through the
   argument conversion of Git Bash. A `.git` passed over stops the uninstall with `UNUSED_GIT <folder>` (not
   `GIT_SAID`: git said nothing about it); a missing Node, or an answer the block cannot read, stops it too. The block
   is now longer than the Bash tool sends inline on Windows (about 8,000 characters): it is marked `▶ Run from a
   file`, and the uninstall states that rule as the setup does.
8. **The setup.** Both copies of the auditor switch ask `--git-dir --show-toplevel` in one call, read exactly two
   lines, and run the same walk, the same text as the uninstall's (a test keeps the three copies equal): a `.git`
   passed over, or a `.git` above that git could not look at, is `unknown`. The switch of Phase 1.10 is marked to run
   from a file, as the one of 4.V.e3 already was.

**Direction**: stricter only. An answer git gave for the project's own repository passes as before; an answer for the
wrong place, or a change under a running server, refuses instead of moving the state.

**Alternatives considered**:
- A signature of the `.git` by `lstat` and a `HEAD` that opens: it misses `refs/` or `objects/` without read
  permission and a garbage `HEAD` (measured), and asking git again and adopting the new answer switches the auditor
  off mid-session.
- Adopting any new answer of git in the process: the auditor switches off, and an approval can be used again in the
  window.
- Looking only at the project folder on "not a repository": a monorepo package under an unreadable `.git` at the top
  reads the auditor as off.
- Judging by hand whether a `.git` "is a repository": it reimplements git and errs on the loose side.
- An exact emulation of the ceiling as the main rule: git's details (an empty entry, links, `//`) give false refusals.
  The probe decides almost everything; the tolerant emulation covers only a `.git` above the project that git passed
  over.
- The boundary by the device `stat` gives: git's message already says where it stopped, and `sh` has no portable
  `stat`.
- The walk in `sh` in Phase 1.6: `dirname /c` is `/` in Git Bash, UNC paths, and the ceiling separator in two forms.

**What is given up, by name**:
- After a `git init` in a folder above the project, a `.git` moved away or put back, or any other change of the
  answer, every gate refuses until git answers as before or Claude Code restarts. Each hook run is its own process,
  so there the reference lasts one run.
- The probe's own ceiling is defense: in the measured cases git from the folder above passes over the same folders
  the layout call did, the setup's switch keeps the developer's ceiling, and a test that drops it finds no
  difference. The folder the probe runs from changes nothing either (`-C` decides); it stays the project folder, so
  that Windows never looks for `git.exe` in a folder above.
- The readers that ask git for the top on their own keep its answer: `nearestGitDir` of the governance source,
  `git-programs.ts`, `comment-sweep/git-reads.ts`, `contract-facts.ts` and `universe-sync.ts` (none found to loosen a
  lock). `--separate-git-dir` and the worktrees of a bare repository stay as ADR-070 left them.
- With `core.worktree` pointing above the `.git` folder, the `HEAD` read from the top fails: the server reads the
  auditor as on, the setup's switch as `unknown`, before and after this change.
- `cd -P "$P"` before Node in Phase 1.6 changes nothing today (the shell is already there); it stays, like the other
  calls of the block.

**Not measured, by name**: Windows, macOS and WSL. The comparison by `dev` and `ino` is for the letter case of
`/mnt/c` in WSL, where `realpath` does not fold it (ADR-022); on Linux the real paths already match, so no test tells
it apart, and on Windows the `dev` of a path `stat` is not a volume identity (ADR-022). The mount point comes from a
real mount only in the measurement: the tests fake git for it, because the CI runners refuse a user namespace
without root. The argument conversion of Git Bash that the input of Node avoids was not measured here.

**Consequences**: new causes `unused_git` (with `at`) and `repository_changed` in the anchor, the
`anchor_unconfirmed` refusals and the words of the tools; `rsct_status` shows `git.failure`; one git call per tool
call in the server; the uninstall stops with `UNUSED_GIT`; the setup reads the switch as `unknown`; Phase 1.6 and
Phase 1.10 run from a file. One table of `.git` cases (`mcp-server/tests/bash/lib/passed-over-cases.ts`) runs on the
server and on the prompt copies.

### ADR-072 — Four duplicated blocks fold into one each; the rest of #173 stays as it is (#173)

**Status**: active. Internal consolidation: no tool answer, audit line or hook bundle changes.
**Tags**: duplication, refactor, audit, measurement

**Context**: #173 listed code written in more than one place, measured on 2.27.2, and asked for a new measurement, a
choice of the groups worth folding, one group per change, and no refusal that turns into a pass or loses its reason,
hints or audit fields. The universe discovery lists it also named were fixed in #211; the probe of `06-universe.md`
Phase 1 is another list and did not change. Two measurements, kept apart because they count different things:
- By hand (the issue, 2.27.2): about 600 lines of real duplication, blocks with the same behaviour, in 40,507 lines
  and 137 files.
- By a detector, MEASURED 2027-01-01 on `a547bc4` (Linux): 1,853 of 42,697 counted lines (4.3%), in 198 files of
  57,713 lines. Method, to run again: every `.ts` under `mcp-server/src`; each line trimmed and its inner whitespace
  collapsed; lines that are empty or start with `import `, `export {`, `//`, `}`, `)` or `]` are not counted; a
  counted line is duplicated when it falls in a run of 6 consecutive counted lines whose text appears at least twice
  in `src`, in the same file or another. Most of it is the same shape with different behaviour, not duplication in
  the issue's sense. After this change (MEASURED 2027-01-02): 1,730 of 42,667 (4.1%), in 199 files of 57,690 lines.
- The outside sees two texts, and both show key order: a tool's answer (`JSON.stringify(result, null, 2)` in
  `server.ts`) and an audit line (`JSON.stringify` in `audit-log.ts`). The tests before this change read field by
  field: `toEqual` ignores key order, `AuditEntry` takes any key, and the repository has no snapshot.

**Decision**: four groups fold, each in its own commit, after tests that pin their text:
- The `pre_merge_ack` refusal audit payload, identical in `rsct_request_merge`, `_push` and `_rebase`, is built by
  `preMergeAckAuditPayload` in `lib/pre-merge-ack.ts`: the same keys in the same order, `failing` only when the
  checklist is incomplete, `files_unswept` only when paths were left unswept.
- The parser setup and teardown of `scanSymbols` and `scanTree` (`lib/comment-sweep/tree-engine.ts`) is the local
  `withParsedTree`, which hands the tree to a reader and frees it when the reader returns: the same failure reasons
  in the same order, the walk's cursor, then the tree, then the parser freed. The reader must be synchronous, or it
  would read a freed tree; the type parameter of `withParsedTree` requires an ok result, which a promise is not, so
  `tsc` refuses an async reader even when the type argument is inferred.
- The `project` block of `rsct_status` and `rsct_load_context`, type and value, comes from `lib/project-block.ts`, in
  the same place of both answers.
- The failure result of `gitMerge`, `gitRebase` and `gitSquash` (`lib/git.ts`), identical in the three, is built by
  the local `mutationFailed`: the same fields in the same order (`ok`, `sha_before`, `sha_after`, then `stderr`,
  `stdout` and `error` when git gave them), `stderr` and `stdout` trimmed, `error` as it came, and no git call after
  the failure.
The pins (`tests/unit/pre-merge-ack-audit-pin.test.ts`, `tree-engine-lifecycle-pin.test.ts`,
`project-block-pin.test.ts`, `git-mutation-failure-pin.test.ts`) compare `JSON.stringify` of what came out with an
object literal written in the expected key order, the values that vary per run injected. The `git.ts` pin also reads
the `mutation_failed` audit line and reason of `rsct_request_merge` and `rsct_request_rebase`, where `error` wins over
`stderr`. The review added two: what the tree engine constructs and frees, in order (`tree-engine-free-pin.test.ts`:
the cursor, the tree and the parser, and no parser before the language loads), and the project block with extra
protected patterns and a repeated branch (`project-block-protected-pin.test.ts`). Each pin names the mutation it
catches and failed against it; the pins written before the folds failed against their mutations before and after
them, and the two added later pass on the base's code as well. None changed after its commit. Three of the groups
reach no hook bundle. `lib/git.ts` is read by six of the seven, but none of them uses the three functions, so the
build drops them with the helper: the tracked `dist/scripts/*.js` are byte-identical to the base (compared with
`cmp`), and the helper appears only in `dist/index.js`. The bundle sourcemaps, which carry the text of `git.ts`, are
not tracked (`mcp-server/.gitignore`), so a clone carries none; an install from a tree where the build ran copies them
with `dist` (`scripts/install.sh`), and nothing reads them.

**Stays as it is**, by class:
- Different behaviour, not the same code written twice: the audit log readers (`\r` handled three ways, `trim` in
  some, the anti-reuse reader resolves its path with `decideAuditPath`, the failure values differ); the failure
  results of `gitPush` (another field order, no SHAs) and `gitCommit` (no `stdout`); the preambles of
  `rsct_request_commit` and `_rebase` (commit puts the install advisory first; rebase evaluates it, which writes an
  audit entry, after the checklist); the `reject` helper of each `request-*` tool (different answer shapes); their
  `RejectKind` unions (each lists what its tool refuses; the shared parts already are `GateRejectKind`,
  `AcceptanceRejectKind` and `RoadmapCheckRejectKind`); their `Internal` types (the merge one takes a
  `universeFetcher`); the `--wsl` PATH, tool and destination checks and `read_or_default` of `install.sh` and
  `uninstall-framework.sh` (the checks already live in `rsct-lib.sh`: `rsct_linux_path`, `rsct_tool_is_windows`,
  `rsct_wsl_unsafe_destination`; what repeats are the calls and their messages, which differ in words and stop with
  `exit 1`, which no function of `rsct-lib.sh` does: they return and the caller exits; the install's reader also
  handles a closed stdin); the word lists of `personas.ts` and `classify-task.ts` (different purposes).
- By the rule of this change (the code of a hook bundle or a key order would change): `bufferOrStringToString` (the
  `git.ts` copy is in the code of five hook bundles and the `os-dialog` copy also takes `null`, so one copy means
  widening the bundled one; a shared copy cannot live in `os-dialog`, which no hook bundle carries); the
  `settings-write-guard` preamble; `q()` and the constants of `cmd-reading` and `cmd-strict` (terminal guard, which
  needs the full cycle); `plan_token_invalid` and the failed reservation in `rsct_request_commit` (they write another
  key order or other fields).
- Left out for extra care: the refusals of `rsct_request_commit` for the message check, a task run alone that is not
  approved, the staged comment sweep, staged dead code and a refused dialog, and the 4 early exits of
  `rsct_phase_verification_start`: the commit gate and the start of V are the most sensitive points. The same holds
  for the install advisory call of `rsct_request_merge` and `_push` and for the forced dialog with its refusal in
  `_merge`, `_push` and `_rebase`: the logic already is one function (`evaluateInstallAdvisory`, `gateRequest`), and
  what repeats is each call's argument list, with texts per tool (rebase puts its advisory hints first).
- Not worth it in this change: the other refusal literals of the issue's first group (`rsct_phase_code_start`,
  `phase-machine`, `rsct_phase_verification_complete`, `rsct_capture_issue`, `rsct_plan_authorize`,
  `rsct_phase_abandon`, `lib/run-alone`); `TIER_VALUES` in three tools and `TIER_RANK` in `phase-scope.ts` (the only
  shared list, `AUDITOR_TIERS`, means the auditor's tiers; `TIER_RANK` is a rank map, not a list, in a file five hook
  bundles read); the installers' one-liner and their flag loop (about 5 and 7 lines; no test reaches the one-liner's
  callers).

**Direction**: unchanged. No guard, gate, question, answer or audit line changes.

**Alternatives considered**:
- Folding the refusal objects of the first group through `rejectWith` and its kin: their key order was not pinned by
  any test, and they sit at the commit gate; left out for extra care.
- Leaving the `git.ts` fold out because six bundle sourcemaps carry the text of `git.ts`, so any edit changes them:
  the maps are not tracked and nothing reads them, so only the tracked `.js` count, and those did not change.
- Proving "no change" by reading the diff only: a key order, an extra field or a hint would pass unseen.
- A comparison script outside the repository: it would not stay, and would run on one system, outside the test
  sandbox.

**Not measured, by name**: real WSL (the CI simulates it); the branch of the parser setup where a parse returns no
tree (no test source produces it); Windows and macOS on a local machine (the CI runs them).

**Consequences**: one new file, `lib/project-block.ts` (`projectBlock`, `ProjectBlock`); one new export,
`preMergeAckAuditPayload`; local `withParsedTree` and `ParseFailure` in `tree-engine.ts` and `mutationFailed` in
`lib/git.ts`; six pin test files. `tree-engine-free-pin.test.ts` counts parsers through `Parser.prototype.initialize`,
which web-tree-sitter 0.25.10 marks internal and calls from its constructor: an upgrade that renames it makes the spy
throw, so the test fails instead of passing unseen. zod and JSON Schema written twice stay (ADR-043).

## Anti-decisions (tried, rejected, do not retry)

### AD-001 — Do not detect stale comments by diff heuristic
Issue #33: 163 findings, zero true positives, over four real commits. The diff the
approach needs does not exist (`getStagedDiff` / `getUnstagedDiff` pass `-U0`, so there are
no context lines for "adjacent to a changed line" to mean anything), and dead-code
detection is static analysis in a language-agnostic framework — the only import-graph tool
is hard-coded to JS/TS and yields zero findings forever in a Java project while charging
its runtime at every REVIEW. ADR-001 removes the need for the heuristic rather than
improving it.

### AD-002 — Do not add the `_start` tools to `trust_allowed_for`
Trust matches on the tool **name** (`request-gate.ts`), not on the action, so listing
`rsct_phase_code_start` would pre-authorise every code start rather than the bypass. The
bypass forces the dialog instead (premise #2).

### AD-003 — Do not use `git rev-parse --path-format=absolute`
It requires git ≥ 2.31 and the project declares no minimum git version anywhere, so a
capability failure would fail closed and brick every commit. The bare form returns a
relative `.git` for a plain repository and an absolute path elsewhere; resolving it against
the root yields the identical answer with no version floor.

### AD-004 — Do not use tree-sitter-html for the comment sweep
`tree-sitter-html` 0.20 and 0.23.2 report `<!-- -->` inside a quoted attribute value and
inside `<textarea>` as comments; removing them would cut real content. parse5 7
(spec-compliant) gets both right.

### AD-005 — Do not use tree-sitter-sql for the comment sweep
`tree-sitter-sql` 0.3.11 (no published WASM; built with `emscripten/emsdk:4.0.4`, 2.4 MB)
fails to parse 655 of 927 real `.sql` files, fails dollar-quoted bodies, nested block
comments, MySQL `#` and backtick identifiers, and reports
`-- inside body $$ LANGUAGE sql; -- real1` as one comment — deleting code. Comments in SQL
are lexical but dialect-specific: `#` only in MySQL, nested blocks only in PostgreSQL, MySQL
`--` needs a following space (`SELECT 1--1` is arithmetic), `/*! … */` is executable
code in MySQL, and 84 of 927 real files carry `--` inside dollar-quoted function bodies.

### AD-006 — Do not decide dead code by searching for the name
MEASURED on this repository: "named anywhere else in the project" produced **348 findings, 1 true
positive** — "else" drops the only evidence that keeps a module-private helper alive. Corrected to
"anywhere, own file included", a name still collides with an unrelated symbol of the same name, a word
in a comment or a string (`walk` occurs 113 times, `'walk through'` among them), and cannot see
through an alias or a re-export. MEASURED by mutation: an injected dead `walk` escaped, and a dead
callee hid behind its dead caller. ADR-018 resolves references instead.

### AD-007 — Do not copy the companion into npm's global tree
`npm install -g . --install-links=true`, and `npm pack` + `npm install -g <tgz>`, both leave a real
folder under npm's global `node_modules`. MEASURED on npm 10.9.2 (Linux) and 11.1.0 (Windows), in
isolated prefixes: npm then resolves that package BY NAME against the registry. `npm update -g`
exits 1 with `E404 rsct-mcp` and updates none of the machine's other globals; with a link it exits 0
and they update. A copied local package whose name exists on the registry is REPLACED by the
registry's on `npm update -g`, even as a downgrade (local 99.0.0 → registry 3.0.1, local files
gone); a link is never replaced. The companion is not distributed through npm, so a registry package
carrying its name would not be this project's — and the server that enforces the gates must never be
replaceable that way. A temporary staging folder adds a second failure:
an npm that ignores the flag (6.14.18, 7.24.2, 8.7.0) links to the stage, which is then deleted.
ADR-021 keeps the link and moves its target.

### AD-008 — Do not let a module decide at load time whether it is the program being run
`if (fileURLToPath(import.meta.url) === resolve(process.argv[1])) { main(); process.exit(…) }` at
the bottom of a module that is also imported. MEASURED (#114): bundled into another entry with
`splitting: false`, `import.meta.url` is the importing bundle's file, the check is true there, and
the imported module's `main` runs first and exits — 25 releases shipped an edit guard that ran the
sanitizer instead of itself, with every unit test green because they imported the functions and
never launched the file. Launched by hand through a link, the same equality is false and the
program does nothing, silently. ADR-022 removes the check: a file under `src/scripts/` always
runs, and exports nothing that could tempt an import.

### AD-009 — Do not cut premise-check findings by changing which words count or the threshold
MEASURED on two real pt-BR projects (#79, 2026-10-27): 317 answered premise findings over 38 specs,
a median of 9 per spec, 35 of them useful. Replayed against the real `checkPremise`: pt-BR grammar
stopwords take the bill from 317 to 314 and send 5 useful findings to another entry; ignoring tokens
present in 20% of the entries takes it to 304; requiring a rare shared token leaves it at 317;
`MIN_SCORE = 3` takes it to 269 and drops 6% of the useful findings, `4` to 202 and 14%, `5` to 138
and 43%. A claim matches a median of 26 entries, so removing words moves the finding to another
entry instead of removing it. Every option that cuts what must be answered either barely moves the
bill or drops useful findings, and cutting what must be answered makes the V gate more permissive.
2.25.0 shipped the visibility instead: the score and shared words in the finding and in the audit
log, the right decision named, and no finding from the shipped placeholders (ADR-046). Revisit only
with a labelled corpus that shows an option removing coincidence findings with no useful finding
gone or moved elsewhere, an English corpus included, and a developer decision to change what V
requires.

---

## Measured facts worth not re-deriving

- **The Claude Code Bash tool on Windows cuts a command at about 8,186 characters** (2.11.1).
  The tool sends `eval '<text>'` with every `'` written as `'"'"'` (four characters more), and
  the argument reaching Git's `bash.exe` stops there; a cut inside the quote reports
  `unexpected EOF while looking for matching` a quote and nothing runs. Counter-test: a
  quote-free 8.8k-character command fails the same way. The limit counts characters, not
  bytes. Five `01-setup.md` blocks were over it, so they carry `▶ Run from a file` and
  `mcp-server/tests/bash/block-size.test.ts` refuses a new oversized block without that mark
  (threshold 7,000, `'` costing 5). Linux and macOS were not measured.
- **A `git rev-parse` subprocess costs ~32 ms on Windows 11.** The first resolution spent
  four of them, about 130 ms; since #196 (ADR-070) the layout comes from one call with four
  options, and a linked worktree adds one `git worktree list`. `resolveAuditPath` runs on
  every audit write, so the anchor cache in `repo-anchor.ts` is a requirement, not an
  optimisation: since ADR-071 each tool call asks git for the layout once and compares it with
  the first answer, and the worktree list is read again only when that answer changes.
- **Paths must be canonicalised before comparison, and its absence broke 4 of 6 CI cells.**
  On macOS `tmpdir()` returns `/var/folders/…` while git returns `/private/var/folders/…`
  (`/var` is a symlink); on Windows `C:\Users\RUNNER~1\…` versus `C:\Users\runneradmin\…`
  (8.3 short name). Linux passed, which is why this had to be caught by CI rather than
  locally. `realpathSync.native` is required for the Windows case — the JS implementation
  does not expand 8.3 names.
- **Canonicalisation decides equality only.** Returning the realpath'd form to callers
  changed `resolveAuditPath`'s output for every project on macOS and reddened five
  pre-existing tests unrelated to that change.
- **`deriveAuditCeiling` full-scans the audit log**: 2.1 ms at 1k lines, 15.1 ms at 10k,
  87.5 ms at 50k. ADR-024 bounded the one writer that fired on every call and every edit, and
  ADR-025 keeps the file to about ten days of routine history, so the scan stays small; it is
  still a whole-file read — several on an approved commit, and retention adds one for the dialog
  forecast and one after the commit, two when it cuts. Any new reader of the log should ride an existing
  pass rather than add one — and must add its event to the keep rule in
  `lib/audit-retention.ts`, or a cut will drop what it reads (`tests/unit/audit-anchors.test.ts`
  catches a comparison of `event` against a name the rule would drop, not every shape a reader
  can take). The config-violation check cannot ride a pass — it runs in the config loader, before
  any — so it reads the last 64 KB instead of the file.
- **Replacing a file that other processes append to loses lines unless the old file keeps a
  name** (2.14.0, Node 22.14, four writers at ~600 lines a second each). Read, write a temp,
  rename: 5,042 of 10,000 lines lost on NTFS, 7,312 on ext4. Copying over what arrived before the
  rename still lost 35–45 per ~500 rewrites on NTFS and 10–12 per ~340 on ext4. A hard link to the
  old file, read once more after the rename: 0 lost on both. On Windows `renameSync` over a target
  ANY process holds open — for read or for append, this process included — fails with `EPERM`
  (libuv 1.49.2); on Linux it succeeds and an open descriptor keeps writing to the old inode.
  `linkSync` is `ENOTSUP` on a `//wsl.localhost/` share reached from Windows and works on
  `/mnt/c` reached from WSL.
- **What an audit log holds in the field** (19 logs, one machine on 2.12.3, 2026-10-10): 33,072
  lines, 9.38 MB. `settings.baseline` 11,416 lines (the per-edit defect fixed in 2.13.0);
  `verification.finding` and `verification.action` 8,653 between them; `review.sweep_stamped`
  1,707; `approval.consumed` 1,167; the `override_invoked` events of commit, push and merge
  1,202 (none for rebase); `classify.verdict` 343; `rsct_json.*` 3. No line without a usable stamp, and no old line below a recent one — a
  log is chronological in practice.
- **`fast-uri` executes but is not exposed.** With every export instrumented and the SDK's
  own Ajv configuration fed the 40 tool schemas read from the running server, `parse` runs
  81 times — over exactly two constant strings, `""` (80×) and
  `"http://json-schema.org/draft-07/schema"` (1×). No RSCT tool schema declares `format`,
  `$ref`, `$id` or `$schema`, and the one server-side path that hands a third party's schema
  to Ajv is elicitation, which this server never calls. A schema declaring `$id` and `$ref`
  does move the counters, so the zero is a measurement rather than a probe that never ran.
- **Only 21 packages reach `dist/index.js`** (2.11.0; 18 before the comment engines).
  Measured from the sourcemap: `ajv`, `zod-to-json-schema`, `zod`, `pino`,
  `@modelcontextprotocol/sdk`, `pino-std-serializers`, `thread-stream`, `fast-uri`,
  `ajv-formats`, `tsup`, `fast-deep-equal`, `json-schema-traverse`, `@pinojs/redact`,
  `quick-format-unescaped`, `atomic-sleep`, `sonic-boom`, `on-exit-leak-free`,
  `safe-stable-stringify`, `web-tree-sitter`, `parse5`, `entities` (BSD-2-Clause). The
  grammar WASMs are not bundled; they ship beside `dist/` in `grammars/`. A dependency advisory matters
  to users only if the package is on that list; everything else is build- or test-time.
  Counting a package's name in the bundle text does not work — "nanoid" appears 13 times as
  a zod validator name.
- **What `npm install -g .` does depends on the npm version, and the default flipped twice** (#74).
  Link on 6.14.18, 8.7.0, 9.6.4, 10.0.0, 10.9.2 and 11.1.0; COPY on 9.0.0 and 9.4.1, where
  `install-links` defaulted to `true`. With `--install-links=false` all eight link, without a
  warning on the versions that predate the flag. Node 20.0.0 ships npm 9.6.4, so the copying
  versions are below `engines`.
- **`rm -rf <link>/` with a trailing slash empties the link's target** (#74). Measured on Git Bash
  with a junction and on Linux with a symlink: the link survives and the target's files are gone.
  Without the slash only the link is removed, and removing a folder that contains a link leaves the
  target alone. No `rm -rf` or `mv` in the scripts may end in a slash.
- **npm for Windows cannot install from a network path** (#74). With the current directory on
  `//wsl.localhost/…`, `npm install -g .` exits 0 and leaves a link to `C:\wsl.localhost\…`; the
  `--install-links=true` form gives `ENOENT`; the UNC path as the spec, and `npm pack`, give
  `ERR_INVALID_URL`. `cp -R` to a local folder first works, which is what the installer's copy does.
- **Inside WSL the Windows PATH comes along** (#74, #110). In a plain login shell `rsct-mcp`,
  `claude` and `npm` resolved to the Windows shims under `/mnt/c/…` with nothing installed on the
  Linux side, and `node` was not found.
- **On Windows the npm shim picks its own version from the global prefix** (#74). With
  `npm_config_prefix` pointing at an empty folder, `npm --version` printed the 10.9.2 bundled with
  Node; without it, the 11.1.0 installed in the real prefix. A run that pins the prefix is a run on
  the bundled npm, whatever `npm --version` says outside it.
- **Inside a vitest worker on Windows, npm's own variables arrive in UPPER case** (#74). Started by
  `npm test` or `npx`, the worker's `process.env` holds `NPM_CONFIG_PREFIX`. An override spelled
  `npm_config_prefix` is then a second key, and the child process received the inherited one: the
  installer tests' sandbox pin had never constrained a real npm. A pre-flight `npm root -g` caught
  it before anything was installed; `overlayEnv` now drops every spelling of a key before setting it.
- **Of the exit codes of a `PreToolUse` hook, only 2 refuses the tool call** (#114, Claude Code
  2.1.173 on Windows, headless `-p`). Exit 1 — what node returns when the command line was split
  at a space — lets the write happen. The same client honours exit 2 for the matcher `Bash` as
  well. A hook can also answer with a JSON decision; that route is not used here and was not
  measured.
- **What the client hands the hook as `file_path`** (#114, same client). An absolute path in the
  letter case the model typed. A relative name, a `~/…` path and a Git-Bash-style `/c/Users/…`
  all arrive already expanded to `C:\Users\…`; a `\\localhost\C$\…` path arrives as typed, and
  the client then holds that write for manual approval on its own ("suspicious Windows path
  pattern"), `--allowedTools Write` notwithstanding. Interactive and bypass-permission modes, and
  other client versions, were not measured — the guard still resolves a relative path itself.
- **Inside WSL, `realpath` does not fold letter case on the Windows disk** (#114, WSL2, Node
  22.14). `realpathSync.native('/mnt/c/USERS/…')` returns the path as typed, while `statSync`
  reports the same `dev:ino` for `/mnt/c/USERS/…` and `/mnt/c/Users/…` and a different one for the
  parent folder. On Windows itself `realpath` folds the case.
- **On Windows `dev` from a path `stat` is not a volume identity** (#114, Node 22.14, NTFS). A
  plain local folder reads `dev=0`; a junction pointing straight at it reads the volume serial
  with the same `ino`; so does a loopback share path. The drive root reads `ino` 0x5000000000005
  — the root record of every NTFS volume — so a project at `D:\` and the folder `C:\` cannot be
  told apart by number.
- **Windows path resolution, as Node reports it** (#114, Node 22). `realpathSync.native` resolves a
  `subst` drive to its target and folds `\\?\C:\…` to `C:\…`, but keeps `\\localhost\C$\…` as it
  is. On a share that does not exist (`\\localhost\<name>\a\b`) the walk up to an existing ancestor
  took 4.9 s; on a host that does not resolve, 0.13 s. `statSync` through the loopback share
  returns the same `ino` and a different `dev`.
- **`path.relative` answers `..env.ts` for a file of that name directly under the root** (#114). A
  test for "outside the root" must be `=== '..'` or a `..` followed by the separator, never a bare
  `startsWith('..')`.
- **The field never saw the edit guard work** (#114, 19 real projects, read with the developer's
  OK). 13 of 13 installed guard copies were the inert build; 421 code phases were recorded, none
  with an empty `scope_globs`, and 316 of them left `progress_<slug>.md` out of the list. The
  sanitizer riding on every edit wrote 9,938 `settings.baseline` lines out of 30,644 audit lines,
  up to 430 in one day. Of 663 commits, none used the dialog-free lane.
- **How Claude Code runs a PreToolUse hook** (ADR-028, 2026-10-17, Claude Code 2.1.173, Windows,
  hooks in Git Bash, `claude -p` with haiku in throwaway projects). Exit 2 refuses the call and the
  model reads the stderr, under `--permission-mode bypassPermissions` and
  `--dangerously-skip-permissions` too (control without the hook: the commit landed). Exit 1, a
  missing script and a crashing script let the call run, with or without `onFailure: "block"`;
  `node "<script>" || exit 2` refused all three. From 2.1.295 on, `onFailure` works (ADR-053). `Bash`, `PowerShell` and `Monitor` each run
  commands and each carries `tool_input.command`; a matcher on `Bash` alone let the other two
  commit with the hook never called. The command text arrives verbatim, multi-line. A hook entry
  written to `.claude/settings.json` mid-session runs from the next call on. Removing one mid-session does not
  apply, nor does removing a server from `.mcp.json`, and a settings file that does not parse or cannot be read is
  not loaded (ADR-068, 2026-12-27, 2.1.358, Linux, `-p`). The same command under
  WSL Ubuntu's `/bin/sh` (dash, node 22.14), WSL combination 1 (project in `/tmp` on the Linux
  disk): `git commit` 2, `git status` 0, a missing script 2.
  WSL combination 3 (the registered commands run by Git Bash with `CLAUDE_PROJECT_DIR` under
  `//wsl.localhost/Ubuntu/…`, in both the `//` and the `\\` spelling; not through the client):
  `git commit` 2, `git status` 0, an edit outside the list 2 and inside it 0. Windows git treats
  that repository as unsafe until the share is a `safe.directory`: before, an alias in its local
  config is unknown to git and to the guard alike; after, the guard resolves it (`alias=commit` 2).
- **Which `powershell.exe` Node runs on Windows** (ADR-027, 2026-10-16, Node 22.14). A copy of
  another program named `powershell.exe` in the working directory was not run by
  `execFileSync('powershell.exe', …)`; the same copy in a folder placed first in `PATH` was (exit 1,
  the copy's own; counter-test: the copy run by its path exits 1 too). This machine's `PATH` had no
  user-writable folder before `WindowsPowerShell\v1.0`.
- **An environment variable carries dialog text verbatim to PowerShell `$env:`** (ADR-027,
  2026-10-16, Windows PowerShell 5.1): 21 of 21 texts — every quote character, `%PATH%`,
  `$env:PATH`, LF and CRLF, accents, CJK, emoji, the empty string, a leading `-`, 30,000 ASCII and
  30,000 CJK characters. Node refuses an environment value that holds a NUL
  (`ERR_INVALID_ARG_VALUE`). zenity 4.0.1 (Ubuntu 24.04) lists `--no-markup` for `--question`.

---

## Module notes (migrated from source comments, #62)

Constraints and measurements that lived beside the code until the 2.11.0 REVIEW swept
those files. Keyed by module and symbol; restatements of what the code says were dropped.

### `lib/version.ts`

- `RSCT_MCP_VERSION` is written by `npm run sync-version` from `/VERSION`, together with
  `mcp-server/package.json` and the lock; never edit it by hand. `version-source.test.ts` and the
  installer's two-axis report catch a drift. CAP-15 (0.7.0): the two drifted (0.6.7 against 0.2.1)
  and `npm install -g` reported "up to date" against a stale package. (Moved from the file's
  docstring in the 2.24.0 REVIEW.)

### `lib/git.ts`

- **A failed git read keeps what git said, for the call that made it** (#104, 2.12.1). The store is
  an `AsyncLocalStorage` opened by `computeWorkingSweep` and by the dead-code `analyse`, so two
  tool calls in one process never read each other's failures and nothing survives the call —
  MEASURED (Rv #104 lens 1): with one module-global store, a concurrent check wiped the message and
  a refusal named another repository's path. What reaches the refusal is filtered: a read that
  failed without writing anything is not recorded (`rev-parse -q --verify <sha>:<new file>` fails by
  design for every added file and would otherwise spend the five slots), the newest five are kept,
  git's first line is cut at 200 characters and quoted, and the command is shown with at most four
  arguments — a `git config` value an agent controls is echoed by git verbatim, and unquoted it
  reads as framework voice (MEASURED, Rv #104 lens 2).
- Piping stderr instead of ignoring it makes it count against `maxBuffer` (64 MB): a read whose
  stderr passes that budget now fails where it used to succeed. Direction: stricter, a refusal, and
  it needs tens of megabytes of stderr.
- **`isSafeRevisionToken`** is an injection guard, not a validity check. Rules: no leading
  `-`, no control characters (a NUL makes `execFileSync` throw; a newline would split the
  JSONL audit record that echoes the rejected revision). Measured: an option-shaped token
  in the range reader is an unapproved arbitrary-path write —
  `git diff --name-only -z --diff-filter=d "--output=SIDEEFFECT...HEAD"` exits 0 and
  creates that file — and it runs before `gateRequest`, so no dialog would show. A 30-token
  battery found only the option shape doing anything but resolve-or-fail (`feat:main`,
  `main..feat`, `+feat`, `a b`, `feat.lock`, `feat/` all fail cleanly with 128/129).
  An earlier draft that also rejected `~ ^ : ? * [ .. @{` and bare `@` was refuted:
  `HEAD~1`, `HEAD^`, `HEAD@{0}` and `@` resolve, and since merge/rebase fail closed a false
  reject is a hard stop with no override. An `/^[A-Za-z0-9._/-]+$/` allow-list was rejected for the
  same reason: it refuses a branch whose name is not ASCII. Rejected alternatives, both measured:
  `--end-of-options` needs git ≥ 2.24 (no minimum is declared, so older git would fail every
  read); `--` reclassifies the token as a pathspec and returns rc 0 with empty output — an
  attack turned into a silent pass.
- **`unsafeOperand`** is the second, process-side barrier, independent of the `--` sentinel
  each mutating helper also passes; `--` behaves differently per subcommand and no minimum
  git version is declared. Measured on git 2.45.1: `git push --exec=<program> -- <branch>`
  runs the program, so in `gitPush` the `--` goes before the remote (with it first,
  `git push -- --exec=X main` is refused as a strange hostname); `git rebase "--exec=<p>" main`
  executes the program while `git rebase -- "--exec=..."` is refused; `merge -m x -- --no-verify`
  is refused while `merge --no-ff -m x -- feat` merges.
- **`RangePathsResult`** is three-way on purpose: `unsafe_revision` (an input-validation
  event) and `unavailable` (git could not answer) must stay distinguishable in the audit log.
- **`getRangePaths`** uses `--diff-filter=d`, which drops deletions and also the old side of
  a rename git did not detect (`diff.renames=false`, or the silent `diff.renameLimit`
  fallback whose warning is discarded). An explicit `-M` was tried and removed: it produced
  byte-identical output. There is no MCP-substitutable override (the A2/INV-6 lesson: a public
  diff override is an enforcement bypass); tools carry a test-only reader seam.
- **`splitNulPaths`** rewrites `\` to `/`. Git emits `/` for `-z` on every OS, so it only fires
  on a Linux/macOS filename containing a backslash, where it is lossy; kept identical across
  the staged and range readers because divergence would be worse.
- **`getStagedStats` / `parseNumstatZ`**: numstat renders `-\t-\t<path>` for binary files.
  Parsed as integers that is `NaN`, which poisons cumulative counters
  (`JSON.stringify(NaN) === "null"`) and makes `lines > cap` always false. A `-` counts 0
  lines but the file still counts; every numeric is `Number.isFinite`-guarded.
- **`GIT_READ_TIMEOUT_MS` (30 s)** bounds the local reads because `execFileSync` blocks the
  event loop and a test timeout cannot interrupt a synchronous body. Not applied to
  `defaultGitExecutor`, which carries pushes to slow remotes.
- **`getHeadSha` vs `getHeadShaFull`**: short sha is the reporting format shared with
  `readGitState`'s `sha_before` on reject paths (one field must not carry two widths); full
  sha is the identifier for anything stored or compared (an abbreviation's width tracks object
  count and `core.abbrev`). `getHeadShaFull` is one spawn (~64 ms warm on Windows) against
  `readGitState`'s four.
- **`readWorktreeInfo`** detects a linked worktree by the `/worktrees/<name>` tail of
  `--git-dir`. Comparing absolute `--git-dir` with relative `--git-common-dir` as strings
  false-positived a subdirectory of the main worktree (git resolves symlinks and 8.3 names,
  `resolve()` does not).
- **`gitIsTracked`** treats any ambiguous git error as tracked, so a git failure can never
  green-light deleting a plan artifact. **`gitBranchMerged`** is blind to squash and rebase
  merges; the `gh pr list` signal covers those.

### `lib/free-commit.ts`

- `deriveAuditCeiling` makes one pass over the audit log and reconstructs the tier ratchet
  (`auditTierMax` = MAX over `classify.verdict` tiers) plus the review decision sets
  (unverified decisions, dead-code keeps, public-API approvals). It is the shared,
  wipe-resistant source the ceremony evidence gate and the REVIEW/dead-code gate read.
- The tier ratchet is a MAX over the whole log, never "since the last `classify.verdict`" —
  classify is ungated, so a counting boundary there would be a reset primitive. A wiped
  phase-state cannot lower the audit-recorded tier (`higherTier(state, audit)`).
- MEASURED for ADR-025 (2.14.0): since #80 removed the free-commit lane, no gate decision reads
  that MAX. It reaches `tier_max_recorded` in the evidence gate's output and nothing else; the
  downgrade guard in `tools/phase-code-start.ts` reads `last_classify.tier_max` from phase-state.
  The presence of a `classify.verdict` entry is what the evidence gate uses.
- `isFreeTier`/`higherTier` are the tier helpers the evidence gate uses to decide which tiers
  skip ceremony (`trivial`/`small`) and which do not.

### `lib/phase-machine.ts`, `lib/phase-scope.ts`

- **`StartPhaseInternal.patch`** merges extra state into the transition's single write: a
  second `writePhaseState` would race a background `rsct_status` (the lock serialises writes,
  not read-modify-write cycles). A mutator, because callers must also remove keys, which a
  spread cannot express under `exactOptionalPropertyTypes`.
- **`isStaleVerificationLabel`** is exactly `phase === 'verification' && completed_at != null`
  (#15) and must not be widened; exported so `rsct_phase_verification_start` asks it instead
  of retyping it (#27). Overwriting a completed label emits its own audit record after the
  write, carrying the previous spec context.
- **`CompletePhaseInternal.dialogDetail` / `forceDialog`** live on the internal struct so
  `CompletePhaseInput` and `DialogOptions` stay unchanged (a third dialog field would be a
  cross-OS change to `os-dialog.ts`).
- Closing the terminal phase (`nextPhase === null`, now `review`) arms `context_stale`.
- **`PHASE_STATE_PRESERVED_ON_ABANDON`** is an allowlist (#53): a new `PhaseState` key is
  dropped by an abandon unless listed. `context_stale` is listed because wiping it let an
  agent the edit guard had blocked unblock itself by abandoning an unrelated phase.
  `review_sweep` and `review_drift` are listed because they describe bytes, not the work.
- **Phase-state lock**: exclusive create (`wx`); a lock older than 30 s is stale and
  overwritten; a busy lock returns `locked` with its age; released in `finally`.
- **`matchesAnyGlob`** relativises by prefix strip on normalised forms, not `path.relative`
  (platform-bound, silently no-ops on mixed styles). Case-sensitive except the drive letter;
  not symlink-resolved.
- **`readThenStampBootstrap`** evaluates the marker before stamping (a post-stamp read is
  always "fresh") and skips the stamp on an unparseable file, whose write would otherwise
  replace every other key with `bootstrap_at` alone. **`truncateForHint`** takes `unknown`
  because `bootstrap_at` comes from unvalidated JSON (`{"length": 999}` would throw).
- `rsct_status` stamps `bootstrap_at` but only `rsct_load_context` clears `context_stale`.
- `headStaleness` marks, never rejects; `null` means "cannot tell".
- `readPlanDisposition` enforces the slug match on read, so a `delete` recorded for plan A is
  never applied to plan B.
- `PhaseVerificationBlock.head_sha` is nested in the block, not top-level, so it goes with the
  work on abandon.

### `lib/pre-merge-ack.ts`

- The four booleans are self-attestations; `plan_complete` is not cross-checked against the
  plan file's status (that produced a systematic false positive on every non-final merge of a
  multi-phase plan). Teeth: presence, reject-on-false, the `progressHasOpenItems` contradiction
  and the `files_swept` coverage check, which verifies the carried paths were claimed, not that
  a sweep happened.
- Every field is optional in the Zod schema so a partial ack is a clean `rejected`, never a
  throw; the schema is shared verbatim by the integration tools (lesson V-P1·PH-1).
- `PRE_MERGE_ACK_ITEMS` excludes `files_swept` because it is emitted as the
  `pre_merge_ack_self_attested` audit label, which must keep meaning "the booleans attested".
- `MAX_FILES_SWEPT` caps the first unbounded agent-supplied array echoed into the audit log;
  enforced in the evaluator, not as Zod `.max()`, to stay a clean rejection.
- Path comparison normalises NFC (macOS lists NFD, git stores NFC), separators, `./` and a
  trailing `/`; case is not folded (folding would pass on Windows/macOS and fail on Linux).
- The coverage check runs independently of the booleans and is skipped on an unreadable or
  empty range; merge and rebase fail closed on an unreadable range (measured: unrelated
  histories, rebase onto an orphan ref), push fails open.

### `tools/request-merge.ts`, `tools/request-rebase.ts` (migrated in the #91 REVIEW)

- The pre-merge ack is checked before the approval dialog: a missing ack is refused in chat
  without a dialog, and the approval is neither validated nor consumed on that path. A merge, a
  rebase and a squash are always integration events, so the ack is always required.
- The carried paths are read from git, never supplied by the caller. Merge reads
  `HEAD...<source>` — `HEAD`, not the branch name, because this runs before the detached-HEAD
  refusal, where `rev-parse --abbrev-ref HEAD` returns the literal `HEAD`. Rebase replays this
  branch onto `ref`, so `ref...HEAD`; squash stages `ref`'s changes here, so `HEAD...ref`. In the
  rebase range `ref` is agent-controlled and leads the token, the only one of the four ranges
  where that holds, so `getRangePaths` checks both endpoints with `isSafeRevisionToken` before it
  composes the range; composing it in the tool would skip that check.
- Both fail closed on an unreadable range, MEASURED: `git diff HEAD...<orphan>` exits 128 while
  `git merge --no-ff --allow-unrelated-histories <orphan>` exits 0 and lands. The range is read
  after the ack is evaluated, so a call with no ack is told that first.
- One exemption, on merge: `allow_unrelated_histories` with an `unavailable` range. Unrelated
  histories have no merge base, so for exactly the input that flag serves the read can never
  succeed. It is not a hole the agent can drive: the flag is refused without
  `dev_approval.override_protected_branch`; a merge of related histories reads fine and never
  reaches the exemption; an `unsafe_revision` result still fails closed. A merge that lands under
  the exemption says that the coverage check did not run.
- The coverage result is audited on the integration that landed, not only on refusals.
- The install-drift line goes into the OS dialog, the channel the agent cannot rewrite, as well as
  `hints[]`, and is drained on every return path. The #92 relocation notice rides every return
  too; a caller's own hints cannot drop it, and a headless run has no dialog to carry it.
- The carried-path reader is a test seam that takes a reader, not a path list, so a test can
  assert the base and head that were passed; it is not an MCP input.
- After a completed plan the cleanup is suggested, never performed (`rsct_plan_dispose`).

### `lib/install-advisory.ts` (migrated in the #91 REVIEW)

- One helper for every §C-gated mutating tool (#25): the severity check, the audit payload and the
  message live in one place, because copies drift and this is a security claim. Before it the
  warning reached only `hints[]`, which the agent relays at its discretion, and push and merge —
  the outward-facing, hard-to-reverse calls — carried none.
- The dialog line is one short line on purpose: the dialog is a decision surface, and a wall of
  text there trains the developer to dismiss it unread.
- The audit entry is written at evaluation time: it records that a mutation was attempted under
  degraded enforcement, whether or not the attempt then succeeded.
- It never blocks and never throws: a drift check that could fail a push would be a worse bug than
  the drift it reports.

### `lib/reverse-dep-walk.ts`

- An empty importer set means either "nothing depends on this" or "the walk could not look" (#54).
  `WalkCoverage` says which, keyed on the declared seeds (file type, inside the root), never on a
  path shape, so the verdict cannot differ between operating systems. Every early return is
  `not-run`, the zero-seed case first, so `uncovered` is never vacuously true.
- `seedIsCoverable` needs both halves: on POSIX an out-of-tree seed relativizes to `../…`, on
  Windows a different-drive seed to an absolute `D:/…`. A seed inside an excluded directory stays
  coverable on purpose (importers of `dist/x.js` are discoverable). It is exported so a test reaches
  the `isAbsolute` half, which no POSIX `relative()` produces.
- Only a relative `.js`/`.mjs`/`.cjs` specifier that resolves to nothing counts in
  `unresolved_js_specifiers`: `isAbsolute` is platform-bound (`'C:/vendor/x.js'` is absolute on
  win32 and bare on POSIX), so counting it would make the number, and the hint it selects, differ
  by OS. The hint fires on any non-zero count — "nearly empty reads as complete" is the same defect
  as "empty reads as clean".
- A `project_root` that is a FILE passes `existsSync`, then `readdirSync` throws ENOTDIR into the
  walk's swallow and yields `files_scanned: 0`, identical to an empty project — hence the explicit
  "is not a directory" refusal (a directory that exists but cannot be read is not addressed).
- Directory exclusion probes a virtual child (`<dir>/probe`) so `**/node_modules/**` matches the
  directory itself.
- Facts about the walk go to `hints` and reach every caller; V-phase advice comes from
  `coverageHints`, which the caller gates, because a tier-skipped V phase still runs the walk. Each
  advisory line states an observation and lists candidate causes without picking one; the
  uncovered-seeds line drops its closing sentence when the zero-scan line fires, so two long
  paragraphs never repeat each other.

### `tools/request-commit.ts`

- The message-length check (#20) and the REVIEW gate run before authorization, so a commit
  they refuse never costs a dialog or a token action; the REVIEW gate runs again right before
  the token reserve. Branch protection, secrets and the contract gate run after authorization.
- `internal.*Override` seams (staged diff, paths, stats, git state, audit writer, approval
  recorder) are test-only; the MCP dispatch passes no `internal`, closing the fabricated-diff
  hole (A2).
- #17: `.claude/settings.json` drift is reported, never staged or discarded; the audit keeps a
  redacted excerpt only.
- Token path: the action is debited before the commit and refunded on failure; if the refund
  write fails the action stays spent (tightens, never loosens). Since 2.17.0 (ADR-030) the reserve
  and the refund re-read the state and write only while the stored token is the one they read, and
  nothing re-arms the token.
- INV-7 contract gate diverges only on a confirmed multi-repo topology, and a confirmed
  multi-repo commit where it could not enforce says so at commit time (RV3).
- CAP-33 bootstrap and CAP-53 plan-tracking notices are advisory, never rejections.

### `tools/phase-review-start.ts`, `tools/phase-status.ts`

- Declared finding ids must be distinct at the door: coverage counts distinct ids, so a repeat
  would let one action close several findings.
- Restarting with no findings clears the stale set and audits `review.findings_replaced` —
  without it the log cannot tell "found nothing" from "erased five", the one move that makes the
  gate fail open.
- A run id or evidence mix is advertised only for a baseline that was actually persisted; `null`
  (not `[]`) where nothing landed, so the mix reads unmeasurable rather than a clean zero.
- `rsct_phase_status` lists open finding ids (a resumed session needs them to answer) and feeds
  the baseline itself, not a `?? []` fallback, for the same reason.

### `tools/classify-task.ts`

- Lexicons mix English and pt-BR; translation at runtime was rejected (external dependency,
  non-determinism). CAP-29 upgrades to complex at 3+ distinct concern categories, and at 4+
  numbered steps; step matching requires a line start or whitespace so `node 1.2.3` does not
  count. A real 2026-06-09 task (DTO + service + listener + template + test) returned standard
  before CAP-29 and skipped V.
- The verdict is persisted with a `tier_max` ratchet and emitted as `classify.verdict` to the
  audit log, the positive evidence the ceremony evidence gate and the tier ratchet require;
  both writes are best-effort.
- The PH-3 worktree nudge stays conditional because classify runs before the plan exists.

### `tools/plan-authorize.ts` (migrated in the #101 REVIEW)

- Since 2.17.0 (ADR-030) the pre-conditions (no branch, protected branch, an unsafe `plan_slug`, no
  `plan_` file, fewer than two phases) are checked BEFORE the gate, so the dialog can name the
  plan, its phases, the count and the expiry; a refusal there shows no dialog and consumes
  nothing. Up to 2.16.0 they ran after the gate.
- FV4: the emitting approval is consumed only once the token is persisted. A failed persist leaves
  it unconsumed. Since 2.17.0 the `plan_authorize.authorized` audit line is written before the
  token, and a failed audit write mints nothing.
- The sliding window of plan-lifecycle-v2 (block 1.4) — a re-arm of `expires_at` on each
  successful commit, under an absolute cap of 24 h by default and 7 days at most — is removed in
  2.17.0 (ADR-030): the lifetime is fixed from the approval, 8 hours at most, and
  `tokenExpiryMs` caps a token an older server wrote.

### `tools/phase-abandon.ts` (migrated in the #101 REVIEW)

- `preserved_keys` on the `phase_abandon.complete` audit line is what actually survived on disk, so
  a reader can tell a preserved session marker from a key the allowlist stopped carrying. It is
  empty on a failed write: nothing was replaced, so nothing was preserved BY that call.
- A set `context_stale` survives the abandon on purpose, and the hint says so at the call site
  instead of leaving the developer to find out at the next blocked edit. It reads the flag through
  `readContextStale`; the edit guard tests `state?.context_stale` for truthiness, and the two agree
  for a set, an absent and a `null` flag.

### `tools/audit.ts` (migrated in the #101 REVIEW)

- **`rsct_audit` deliberately bypasses `evaluateInstallAdvisory`** (#55) and must stay that way.
  That helper APPENDS an `install.drift_detected` entry when the severity is `security`, to record
  that a mutation was ATTEMPTED under degraded enforcement. `rsct_audit` attempts no mutation;
  routing it through the advisory would write false attempt records into the log the
  anti-rollback ceiling is re-derived from (append-only until ADR-025; `install.drift_detected` is
  one of the events whose newest entry a cut keeps). `getInstallDriftNotice` itself only reads.
- Honest scope of that guarantee, MEASURED by running the real handler (#55): it keeps the tool from
  writing a FALSE `install.drift_detected` entry; it does not make the handler write-free.
  `resolveProjectRoot` appends a config-violation entry when `.rsct.json` is present but rejected —
  normally once per hour for the same violation (ADR-024) — creating the log if absent.
  `rsct_status` and `rsct_load_context` do the same on the same input —
  the behaviour is the shared resolver's (#80). The tool description and the returned coverage
  boundary say so rather than claiming "no writes".
- The coverage boundary ships in the OUTPUT, not only in the docs: "is this project's process
  healthy?" is a completeness claim the tool cannot make, and a clean report is not a clean project.
- `explainHealth` answers a corrupt or torn signal FIRST, so a real fault is never described in
  the same breath as a fresh install; `audit_history_absent` alone is not a fault. `rsct_audit`
  surfaces this as `mechanical_health` {ok, faults, explanation}; `evaluateMcpHealth` (`lib/health.ts`)
  is its only consumer now that the dialog-free lane is gone (ADR-023). `audit.enabled: false` is
  unreachable (the schema is `z.literal(true)`), so a project cannot be stuck reporting "no history"
  forever.
- Install drift is reported ONLY in the structured field, never pushed into `hints[]` (decision of
  2026-08-21, shared by #53/#54/#55): one advisory surface, one dedup rule per overlapping pair.
  `rsct_status` owns the install-drift hint; repeating it would show the same line twice.
- Open-phase age: the V phase keeps its `started_at` inside the verification block, every other
  phase at the top level. Reading only the top-level field would leave V — the phase most likely to
  sit open for days — as the one phase whose age cannot be reported. Both fields are optional and
  the absent case is reachable (a stranded `verification` label), so a missing timestamp reports
  `null`, never a fabricated age.
- `rsct_installed: false` collapses three states: no `.rsct.json`, an unreadable one, and one
  present but REJECTED as malformed or out of bounds. The report tells them apart with a plain
  `existsSync`, because the rejected case is the one the bounds check exists to catch — a config
  edited to disable enforcement.
- Report only: no line may recommend a state-mutating remedy; an open-phase age does not point at
  `rsct_phase_abandon`. The reason written at the time — an abandon replaced the whole state with
  `{}` — stopped being true with the #53 allowlist; the rule stays, because a report must not route
  the reader into a mutation.

### `lib/edit-guard.ts`, `lib/edit-scope-hook.ts`, `tools/check-edit-scope.ts` (#114)

- **`judgeEditScope` tests `context_stale` before the empty-list short-circuit.** Closing a plan
  wipes `scope_globs` in the same write that arms the flag, so the other order would answer
  `unknown` for exactly the state the flag exists to refuse.
- **The network-style check runs twice.** Once on the path as typed, so a foreign share is refused
  without a disk or network round trip (4.9 s measured on a missing share); once on the resolved
  path, for a link or a mapped drive that lands on one.
- **`ScopePathDeps`** exists so the Windows rules run on the Linux and macOS cells as well
  (`path.win32`, a recording `canonical`, a scripted `identity`); production passes nothing.
- **`matchesAnyGlob` is called without a project root** on purpose: given one, it also tries the
  absolute path as a candidate, which is what let a folder above the project satisfy `**/x/**`.
- The identity walk runs only for a path that already reads as outside, so an edit inside the
  project costs no extra `stat`. It stops at once when the path and the project root do not share
  a top folder (another drive, another share): without that, a project at a drive root matched the
  root of every other NTFS drive. Where the separator is a backslash `dev` is not compared.
- `nativeScopePaths` is exported for one test, which keeps the real `stat` reader and swaps only
  the path resolver: no ordinary disk on the CI cells offers a second spelling `realpath` leaves
  alone, so without it nothing would run the production reader.
- A refusal for a file the list does not cover carries `judged_as`, the path below the root in
  the spelling that was matched — the only clue when the list and the disk differ in letter case.
- **What exits 2.** The hook exits 2 for `out_of_scope`, `stale_context`, `claude_settings` and
  `guard_failed` (the last two since 2.15.0, ADR-028). Empty or malformed stdin, a payload with no
  `file_path` / `notebook_path`, an unmanaged project (no `.rsct.json`) and an unreadable
  phase-state (`infra_error`) exit 0.
- `phase_state_override` of `rsct_check_edit_scope` carries `context_stale` so a what-if call can
  ask about a stale context.

### `lib/sanitize-permissions.ts` (migrated in the #114 REVIEW)

- **What it is for (INV-2.3).** The §C tools need an out-of-band approval; a standing
  `Bash(git commit:*)` in a settings file lets the agent run git directly. The sanitizer strips
  such entries from `permissions.allow[]` of `.claude/settings.json` and
  `.claude/settings.local.json`. The verb set is the ops that bypass a §C-gated outcome: commit,
  push, merge, and — since #91 — rebase, cherry-pick, revert (git verbs, in the git-globals /
  path-prefixed / shell-wrapped shapes) and `gh pr merge` (its own pattern, direct or
  path-prefixed), plus the wildcards that cover them; every other entry is preserved. Recovery
  forms (`git rebase --abort`) are stripped too, consistent with the existing `git merge --abort`
  strip (MEASURED: the sanitizer stripped `git merge --abort`/`--continue` before #91). Left on
  purpose (named limits; the terminal guard, ADR-028, refuses the merge itself): a broad `Bash(gh pr:*)` / `Bash(gh:*)` grant
  is NOT stripped — mirroring git's `git:*` catch-all would over-strip read-only `gh pr view` /
  `gh issue` / `gh api`; and the Hole-1 user-scope settings file and Hole-3 wrapper forms
  (`env git`, `git.exe`, shell-wrapped `gh`) are untouched.
- **It never blocks a session.** It never throws and exits 0 on a malformed file, reporting to
  stderr and, best effort, to the audit log.
- **Node builtins only, transitively** — it runs before the server exists. MEASURED after #92
  folded the shared audit-path resolver in: 19 KB, zero `zod` occurrences in the bundle (17 KB
  since #114, when the comments esbuild carried inside its literals went)
  (`audit-log.ts` reaches only `io-utils` and `repo-anchor` → `git.ts` at runtime; its
  `project-root` import is type-only). `audit.path` is read with a bare `JSON.parse`, which is what
  keeps zod out. There is ONE resolver because `settings.baseline` is written here and read by
  `rsct_request_commit`: a second copy of the path logic is a baseline written where nobody reads.
- **Git global options (#32).** Every pattern assumed the subcommand came right after `git`, but
  `git -C <path> commit` is valid and commits in ANOTHER repository; five forms walked past.
  Value-taking options accept a quoted argument (`git -C "C:\Program Files\repo" commit`). The
  option class excludes `:` and `*`, so a wildcard standing where the subcommand belongs
  (`Bash(git -C:*)`) is not swallowed as an option. `(?![\w-])` after the verb keeps
  `commit-graph`, `merge-base` and `merge-tree`: a hyphen is not a word character, so `commit\b`
  matched them before.
- **Path-prefixed git.** A lazy `[^)]*?` lets the path hold spaces without sliding past the last
  separator, and `git\s+` pins the basename: `git-credential-store` is another binary.
- **`isAbsoluteEntry`** also tests a drive-letter pattern, so `C:/x` is flagged on a POSIX Node,
  where `isAbsolute('C:/x')` is false.
- **Machine paths inside `allow[]` (#12).** Those entries are command strings that may EMBED a
  path, so a start-anchored test is useless: MEASURED 0 of 21 real entries, every real leak
  included. "An absolute path anywhere" is worse, because a false positive DELETES a working
  permission from the file the team shares — measured on `WebFetch(domain:https://github.com)` and
  `Bash(curl -s https://registry.npmjs.org/)` (`//host` reads as POSIX absolute) and on
  `Bash(sed "s:/opt:/srv:")` (the `:` reads as a drive letter). So the match is on HOME shapes:
  `C:\Users\` (case folded by an explicit class, because the POSIX branches must stay
  case-sensitive); `/home/<u>/` and `/Users/<u>/` only at the start of a token — unanchored they
  matched `Read(src/pages/home/**)` and `Bash(gh api /users/octocat)`, found in REVIEW because the
  first corpus had no path-style entry; capital `U` is load-bearing (macOS against an API path);
  `/mnt/<d>/Users/`; and `//wsl.localhost/` in both slash spellings (CAP-41 field report).
  `Read(/etc/hosts)` carries no user name and is the same on every machine — moving it would only
  make teammates approve it again.
- **Migration.** Verbatim: the command text is never rewritten and the path never made generic.
  Local-write-first: entries reach `settings.local.json` before they leave `settings.json`, and the
  run stops with the source untouched when the local file is malformed or unwritable; a re-run
  retries the strip and the dedup prevents duplicates. One engine for both keys and one result per
  file — `migration_skipped` dominates, since nothing moved.
- **Order.** Migration first, then the poison-pill loop over both files. An entry can be both
  (`Bash(git -C "C:\Users\me\repo" commit)`): the loop's second iteration strips it from the local
  file in the same run. Reversed, a live §C bypass would sit in the file nobody reviews until the
  next session.
- **`settings.baseline` is written last (#17).** It records the file as the framework leaves it;
  taken before the strip it would freeze the entries this run removed, and the next commit would
  report the framework's own cleanup as drift.
- **BOM (#12).** A UTF-8 BOM used to make the file `malformed`: the strip never ran and a
  `Bash(git commit:*)` entry survived while every surface reported healthy. Tolerated on read,
  never written back.

### `lib/version-drift.ts` (migrated in the #114 REVIEW)

- **Two axes.** Version (`normal`): the project's `rsct_version` is older than the running
  binary. Component: is enforcement running — the script is there AND its hook is registered
  (#24: a byte-perfect script with no hook entry enforces nothing and used to read as healthy).
- **What escalates to `security`.** `absent`; `unregistered`, only for a script that could be
  seen (`current` or `stale`), as are `altered` (ADR-028) and `dropped` (ADR-053); and since #114
  `inert`. `unreadable` never does: a script that
  could not be read, or settings that could not be parsed, is absence of evidence.
- **`stale` does not escalate.** The scripts are bundles — `edit-scope-guard.js` embeds the whole
  config layer, so one unrelated `.rsct.json` key changes its bytes. Ranked as security it would
  fire in every project on almost every release, and a signal that is always on is one nobody
  reads. Comparing content answers "is it the same build", never "is a fix missing". The wording
  is "differs from", never "outdated": `.rsct/scripts/` is committed, a teammate on an older
  binary can hold a NEWER script, and the comparison has no direction.
- **The body is compared, not the stamp.** Line 2 carries the release version, the same axis as
  `rsct_version`, so "project behind" would always imply "stamp behind". `STAMP_RE` is anchored at
  the line start (a bundler line containing `v=1` is not a stamp), requires a leading digit
  (setup's `v=unknown` yields no version) and is exported so the bash test asserts the writer
  against the pattern itself. Whether line 2 IS a stamp is a separate question: `v=unknown` is
  still a stamp and still left out of the body, while a pre-stamp install carries source there.
- **Normalisation.** CRLF is folded: the directory is not gitignored, so `autocrlf` checks out
  CRLF while the shipped copy is LF. Trailing newlines are dropped: setup builds the file inside
  `$( … )`, which strips them, and writes it back with `printf '%s\n'`, while the shipped bundle
  ends at its sourceMappingURL with none. An empty body on either side is never `current` — two
  empty bodies would compare equal, a fail-open in the very case the check exists for.
- **Registration.** `registered` on a marker match under the canonical event in any project
  settings file — for the three PreToolUse guards only in the canonical form, matcher and command
  (ADR-028), `altered` when the marker is there in any other form, and `dropped` when a guard entry
  of that file has an `onFailure` value Claude Code rejects (ADR-053); `unregistered` only when
  every candidate was parsed or is provably absent (an absent file holds no hook — the fresh-clone
  case of #24); `unknown` otherwise, and when there is no candidate at all. Five states, because
  `null` would have to mean both "could not read" and "no canonical event". The event is required: a sanitizer wired under `PreToolUse` does not run
  at session start. Backslashes are folded on the parsed command — setup writes forward slashes,
  so this matters only for a hand-edited Windows path, where a miss would be a false security
  claim; the bash side does not fold and must not be "fixed" to. The marker is stored literally,
  not derived from the name: the setup and uninstall prompts hardcode the same string. A hook
  declared at user or enterprise level is invisible here, so the sentence names the files that
  were searched, taken from the reader's own list.
- **Enumeration.** Data-driven over `.rsct/scripts/*.js`. `ENFORCEMENT_SCRIPTS` is the only
  hand-kept list, and a `Map`, because names come from `readdirSync` and `'constructor' in {}` is
  true. Its names are reported even when the directory lacks them. A directory that does not exist
  is positive evidence (`absent`); any other failure (ENOTDIR, EACCES, a stalled share) is
  `unreadable`. Registration is reported whatever the file state, so the audit log can tell an
  entry left behind after the scripts were deleted from one never written. Settings are read once
  per sweep. With no shipped directory to compare against (running from source) there is no
  verdict.
- **Reporting.** `absent` wins over `unregistered` in the sentence — an absent script is always
  unregistered too. Every component that is not running is named. `affected_components` (renamed
  from `stale_components` in #24, since it also carries `current` entries) is stored verbatim in
  the `install.drift_detected` audit payload. A hand-typed leading `v` in `rsct_version` is
  stripped for display. The check is local — no network, no cache, no switch — and separate from
  `update-check.ts`, which has one.
- **Suggest-only.** An unreadable script, an unresolvable shipped reference, a missing or
  unparseable `rsct_version`, an equal version, or a project newer than the binary all degrade
  quietly; `isNewer` is false for anything it cannot parse.

### `prompts/01-setup.md`

- **Hook registration (#114, #91, #164).** The quote character is built with `String.fromCharCode(34)`
  inside `node -e`, for the reason the backslash is (MSYS rewrites escapes). For the SessionStart
  sanitizer (4.V.c) the rewrite is keyed on the exact legacy command, not on the marker: the marker
  also matches a command the developer edited. For the three PreToolUse guards (4.V.d, 4.V.e, 4.V.e2) any
  entry carrying the marker that is not the canonical one is replaced (ADR-028): a guard entry in
  another form is reported as enforcement not running.
- The `.rsct/reports/` backfill (#62) follows the #73 clause: whole-file exact-line guard,
  block-scoped splice right after `.rsct/phase-state.lock` (the CAP-25 clause just before it
  guarantees that line exists), LF out, and a sanity check inside the markers.
- `sql_dialect` is validated three times on purpose — Phase 3, the CREATE render (the shell
  does not persist between phases, so the value is re-declared) and the UPDATE splice — and
  an existing invalid value is repaired in place, because it rejects the whole config.
- **4.V.a (migrated in the 2.19.0 REVIEW).** On Windows `npm root -g` answers a native path
  (`C:\Users\…\node_modules`); `[ -f ]`, `dirname` and `tail` worked on it only through Git Bash's
  tolerance of mixed separators, so it goes through `cygpath -u`. Linux and macOS have no `cygpath`,
  so the value is kept as it is. The hook scripts are taken only when `<root>/rsct-mcp` answers
  `[ -L ]` (ADR-032): MEASURED 2026-10-21 in Git Bash, npm's Windows junction answers true and a
  package folder from the registry answers false; on Linux and macOS npm links with a symlink.

### `scripts/install.sh` (migrated in the #74 REVIEW)

- **WSL guard.** `/proc/sys/kernel/osrelease` matching `microsoft|wsl` covers WSL1 and WSL2 (the
  test pins one string of each). A WSL shell would install into `/home/<user>/.rsct/`, which a
  Claude Code running on Windows never reads. Since 2.19.0, `--wsl` installs for a Claude Code that
  runs inside WSL (ADR-032); the check stays inline, ahead of sourcing `scripts/rsct-lib.sh`.
- **`read_or_default`.** `read -r` returns non-zero at EOF and `set -e` turns that into an abort, on
  purpose. An unconditional EOF fallback was measured in the #73 REVIEW: `bash scripts/install.sh
  </dev/null` without `RSCT_ASSUME_YES` ran a FULL install, because `Proceed? [y/N]` displays N and
  passes a coded default of `y`. The fallback is opt-in through a fourth argument, and only the
  removal-consent prompt passes it (default `n`). `read` assigns a partial last line, so only an
  EMPTY reply falls back. The stderr line exists because the abort used to be silent.
- **Host config path (`HOST_CFG`, #73).** `claude mcp add/remove` is a Node program: it honours
  `CLAUDE_CONFIG_DIR`, else `os.homedir()` — `USERPROFILE` on Windows, not bash's `$HOME`. The script
  resolves the same file through node (`rsct_host_config` in `scripts/rsct-lib.sh` since 2.19.0) and
  falls back to `${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json` only when node is absent or prints
  nothing. While it read `$HOME` and the CLI wrote elsewhere, detection missed a live user-scope
  entry and recorded `project` over it.
- **Every `node -e` body is single-quoted.** In a double-quoted body bash collapses `\\` (`\\b`
  becomes a backspace) and `$`/backticks go live; that is POSIX double-quote semantics, the same on
  Linux and macOS, and `bash -n` does not flag it. A backslash is built with
  `String.fromCharCode(92)`.
- **Scope marker (#71).** The menu default is derived from `~/.rsct/mcp-scope`; while it was the
  literal `1`, Enter or any unattended run rewrote a recorded `project` to `user`. The read is an
  `if`, not `[ -f … ] && VAR=…`: under `set -e` an `&&` chain as the LAST statement of a function or
  script body aborts (measured; as the last statement of an `if` block it does not). `tr -d '\r'`
  covers a hand-edited CRLF file, `head -1` bounds a corrupt one.
- **`MCP_SCOPE_KNOWN`, not `MCP_SCOPE_RECORDED`, gates "press Enter to keep it".** KNOWN is set only
  on an exact match; a marker with a stray space, another case or a BOM is non-empty but unmapped.
  `skip` is legacy: readable, displayed as resolving to `[1]`, never acted on by an unattended run —
  the README once told every teammate of a project-scope team to pick `[3]`, and a silent user-scope
  registration there masks the `.mcp.json` they share.
- **Empty reply at the menu** is resolved at the call site: inside `read_or_default` it would flip
  `Proceed? [y/N]` to proceed-on-Enter.
- **A `3` keypress** is normalised to `[1]` with a notice that is NOT gated on a recorded scope: on a
  fresh machine the gated one prints nothing.
- **Version markers (#44).** `~/.rsct/VERSION` (protocol, from `/VERSION`) and `~/.rsct/VERSION-CODE`
  (from `version.ts`). The code read is anchored on `^export const RSCT_MCP_VERSION` AND uses
  `sed -n …p`; either alone still yields the version, reverting both reproduces #44 (a docstring line
  went into the marker and the drift report read "same" forever). `sed` is last in the pipeline so a
  no-match exits 0 under `set -e`. A marker holding non-version text reads back as `unreadable` —
  distinct from the incoming axis's `unknown` and from the empty "no marker", which must keep reading
  as a fresh install. Markers are read through `tr -d '\r'`: `~/.rsct` can be copied between machines,
  and on Linux/macOS `2.6.1\r` differs from `2.6.1` on every run; Git Bash strips a trailing CR in
  command substitution, so a Windows run cannot see it.
- **`RUNTIME_DIRS`** is the list of what ships to `~/.rsct`; the WARN for a source-root directory in
  neither list keeps a new directory from being skipped in silence. The two retired command stubs
  (`rsct-init-universe`, `rsct-canonical-source`) are deleted on every install.
- **Project scope takes effect or is not recorded (#73).** A user-scope entry wins a name collision:
  the project entry's process is never spawned, approved or not. `SCOPE_EFFECTIVE` starts empty,
  every arm assigns it, the marker is written last from it; `unattended` has its own arm (the one
  legitimate no-write) and an empty value prints an INTERNAL error. An unattended run never removes a
  user-scope entry and never rewrites the marker.
- **The CLI's exit code is diagnostic only.** After `claude mcp add` / `remove` the host config is
  re-read unconditionally: exit codes differ across the Windows wrappers (the PowerShell `.ps1`
  returns 1 on "not found", the Git Bash stub returned 0), and a CLI that acted and then exited
  non-zero must be believed by the probe. Detection parses the top-level `mcpServers.rsct`:
  `claude mcp list` in a pipe includes project-scope entries, `claude mcp get` is exit-code-unreliable.
- **`claude … </dev/null`** keeps the CLI from eating the answer to a later prompt. No prompt follows
  the removal today, so no test can pin it; it turns load-bearing when a third question is added.
- **Pending-projects report.** A project resolves rsct at project scope only when its `.mcp.json`
  registers it AND `.claude/settings.local.json` approves it; both kinds are listed, because the
  removal breaks the registered-but-unapproved ones.
- The epilogue's effective-scope line reads `HOST_CFG`, so it cannot disagree with the CLI.
- **Companion step (#74).** On a global npm folder that needs elevated rights (measured on Linux,
  npm 10.9.2, a read-only prefix): the first `npm install -g .` fails with `EACCES`, which is the one
  place a `sudo` command is printed; once the link exists, a later run exits 0 without it, so updates
  need no `sudo`; `npm uninstall -g` of a package that is not installed exits 0 there too. The
  identity check can prove "this is the copy" and nothing else — behind a version manager's shim it
  says "could not be confirmed", never "is not".

### `scripts/rsct-lib.sh` (2.19.0, #110)

- MEASURED 2026-10-21 in WSL2 (Ubuntu, kernel `5.15.167.4-microsoft-standard-WSL2`, bash 5.2.21):
  `wslpath -w` answered `\\wsl.localhost\Ubuntu\home\<user>` for the home, `\\wsl.localhost\Ubuntu\tmp`
  for `/tmp`, `C:\Users` for `/mnt/c/Users` and for a link inside `/tmp` that points there. PATH
  held 47 entries, 38 of them under `/mnt/`; `node` had no Linux copy while `npm`, `claude` and
  `rsct-mcp` answered the Windows programs.
- `rsct_wslpath_side` reads only the prefix: a share named `\\wsl.localhost.example\…`, a `\\?\`
  path, an upper-case `\\WSL.LOCALHOST\` and an empty answer are the Windows side, so a doubtful
  answer stops a `--wsl` run instead of letting it write.
- `rsct_path_side` refuses a `.` or `..` segment before asking: the walk up to the deepest existing
  folder is lexical, the kernel's `..` is not, so `HOME=/home/u/missing/../../../mnt/c/x` was judged
  by `/home/u` while `mkdir -p` wrote under `/mnt/c/x` (found in the 2.19.0 REVIEW). The walk uses
  `${path%/*}`, not `dirname`: with every PATH entry dropped, `dirname` is not found, the path stays
  empty and the loop never ended (reproduced in the same REVIEW). In Git Bash `[ -e ]` resolves `..`
  by the text alone, so the reproduction needs a Linux kernel. A path that is not absolute is
  refused instead of being joined to `$PWD` (second REVIEW: `C:\Users\…` was judged by the current
  folder and passed), and so is a link whose target is gone, which `wslpath` would judge by the
  link's own place. The `MZ` test reads two characters with `read -n 2`, a builtin, so it does not
  depend on a `head` being on the rebuilt PATH.
- `rsct_linux_path` keeps no entry that is not absolute (`.`, `bin`, `node_modules/.bin`), because
  `rsct_path_side` answers `unknown` for it: after the installer's `cd` into a clone on `/mnt/c`,
  such an entry would resolve there (reproduced). It splits on `:` with `IFS` local to the
  function and `set -f`, so an entry with a space stays whole and an entry with `*` is not
  expanded; `set +f` afterwards. The callers do not run with `noglob` on purpose (the uninstaller
  turns it off before its wipe loop anyway).
- Contract under `set -e`: `rsct_tool_is_windows` is a yes/no function, called only in `if`;
  every other function prints its answer and returns 0, so `X=$(…)` never stops a script.
- `rsct_host_config` builds the backslash with `String.fromCharCode(92)` inside a single-quoted
  `node -e` (CLAUDE.md, cross-OS rule 4, MED-16/CAP-20) and turns it into `/` on Windows only: on
  Linux and macOS a backslash is part of a file name, and Claude Code there keeps it. Without node
  it falls back to `${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json`.

### `scripts/uninstall-framework.sh` (migrated in the #74 REVIEW)

- The companion is asked about separately because a developer may keep the server for projects wired
  through `.mcp.json` after removing the framework files; `--skip-mcp` asks nothing and touches
  neither the global install, its files, nor a user-scope registration — and the plan line says
  "left untouched" rather than "will ask separately".
- User-scope detection parses the host config's top-level `mcpServers.rsct`: `claude mcp list` in a
  pipe includes the project-scope entries of any `.mcp.json` in the cwd ancestry, and would offer a
  removal the user-scope command cannot perform. Since 2.19.0 (#82) the file is resolved like the
  installer's `HOST_CFG` (`rsct_host_config` in `scripts/rsct-lib.sh`), detection needs node but not
  `claude`, and the entry is re-read after `claude mcp remove`, whose exit code is not used. The
  re-read exits 0 (still there), 1 (gone) or 2 (unreadable), so a file the CLI damaged or deleted
  is reported as not confirmed instead of removed.
- Both scripts compute `SCRIPT_DIR` with `CDPATH= cd --`: with an exported `CDPATH` holding `.`,
  `cd` prints the folder and the command substitution captured it twice, so sourcing
  `rsct-lib.sh` failed (found in the 2.19.0 REVIEW; the uninstaller had no `SCRIPT_DIR` before).
- The removed-command list keeps the two retired names so old stubs are cleaned.
- `set +f` precedes the wipe loop: with `noglob` inherited from the environment the loop ran over the
  literal patterns, removed nothing and still printed "Removed" (measured).
- No line prints an `rm -rf` to paste. Every "later" path says to run the uninstaller again, which
  finds the folder with no command on PATH and finishes the job; an unquoted `rm -rf $HOME/…` hint,
  pasted with a space in the user name, was measured deleting another folder.
- `claude mcp remove … </dev/null`, as in the installer: without it a run with stdin left open hung
  on the test stub, which drains stdin.

### `lib/verification-checklist.ts` (migrated in the #79 REVIEW)

- **Every checklist finding gets its evidence class at ONE door** (`evidenceForSource`), not at the
  nine emission sites: the `RawFinding` a site builds has no `evidence` field, so a site cannot
  forget to classify (#75). The table is TOTAL — the `default` arm returns the WEAKEST class and
  names the offending `source` literal, so a literal added later degrades safely and loudly.
  `source` stays typed `string` on purpose (narrowing to a union ripples through every consumer and
  is not riding this feature), which is why the `default` arm and `coerceEvidence`'s own fallback
  both stay; `tests/unit/verification-evidence.test.ts` asserts no emittable source reaches
  `default`.
- **The V phase has no agent-declared findings** — `phaseVerificationStartInputSchema` is
  `.strict()` with no `findings` field, so every finding is machine-produced; the framework must
  classify its own, and `also_explained_by` is person-authored and reviewer-checked, not producible
  by an agent under queue pressure (#75).
- **`DiscoveredImporter` is aliased from `lib/reverse-dep-walk.ts`** (the producer and owner), not
  redeclared — the two had stayed in sync by luck (#10).
- **The org contract graph is injected by the caller** (#75 Part B), so this module still takes only
  a project root and a test can hand it a graph with no universe on disk. No dependency on #54:
  `contractsTouchingPaths` already returns the shape in-process; #54 would add persistence and a
  query tool, neither needed here.
- **Four of the five `contract_graph` states are no-ops, each reported, never collapsed** into one
  silent "raised nothing". `no_manifest` is the DEFAULT state of every universe — `contracts.json`
  is hand-written and no installer creates it — so an empty graph is the common case, not an edge. A
  contract with no consumers gates nothing: reporting it would charge a mandatory action for a
  dependency nobody declared.
- **Finding ids carry a `v-` prefix** so V-phase ids stay distinguishable from REVIEW-phase ids in
  the shared audit trail, where `findings_actions[]` reference them by hand.
- **The `knowledge-category:*` source set is exported** so the exhaustiveness test derives it from
  the keys rather than a hand list that would go stale silently; the match is by prefix because the
  source is interpolated per category.
- **"No findings against the corpus" is claimed only when every corpus file was actually read**
  (#49/#58): a clean pass over a present-but-unreadable file is the same silent zero those issues
  removed, and this checklist closes the V phase, so the miss is worse one phase later. The
  empty-findings path returns an empty literal, never the unclassified `RawFinding[]`, so the
  central-classification door stays the only exit.
- `affected_paths[1]` is the doc; `[0]` is the declared path that matched it.
- **The premise-check findings show `score N, shared: …` (#79)** — the match carries them and the
  developer needs them to triage by strength; display-only, the gate baseline never reads `detail`.

### `lib/contracts.ts`, `tools/phase-verification-start.ts` (migrated in the 2.24.1 REVIEW)

- **`contracts.json` is hand-written at the universe root and the server only reads it.** No
  installer writes it, so the no-reformat rule for managed files does not apply to it. Surface
  matching reuses the phase-scope glob matcher (`*`, `**`, `?`, `\` read as `/`). A missing,
  malformed or oversize file reads as the empty graph and never throws; the size cap keeps a
  multi-MB file out of memory for a small graph. A contract whose surface normalizes to an empty
  list can never match a path, so it is counted in `note` (RV4) instead of silently never gating.
- **Matching is producer-side only (V FV8)**: a consumer touching the producer's surface does not
  match. The gate compares `c.producer === app` exactly — case-sensitive, no trim — so
  `unregisteredNames` reports `unregistered` (no registered app matches in any case) and
  `case_mismatch` (only the case differs; the suggestion is the registered spelling). A name with
  stray whitespace is really unregistered and warns (§9.C); an empty registered set makes every
  name unregistered (§9.D, callers cap the list); on a case-insensitive collision the first
  registered name in input order wins (§9.B); the output keeps input order without duplicates.
- **`findings_run_id` (#40)** identifies the set of findings; `rsct_phase_verification_complete`
  echoes it back, so an answer set prepared before a re-run is refused as stale. It is `null` when
  nothing was stored (a skipped tier or a failed write): a run id for a baseline that does not
  exist would have the agent answer against nothing. On a trivial or small tier the audit record
  is the only thing the run leaves.
- **`walk_coverage` (#54)** says how much of `declared_paths` the reverse-dep walk could look at
  and travels on every return path, as `walk_stats` does, unlike `discovered_importers`, which is
  zeroed where no phase started. Hints are not audited, so the audit record carries the numbers
  that tell an empty, unavailable and incomplete graph apart (`discovered_count: 0` reads the same
  for all three, and the seed counts miss a resolver that dropped every edge), the contract-graph
  state the run saw (#75 Part B: "no adjacent app depends on this" and "nobody wrote the manifest"
  look the same as a finding count), and each finding's evidence class (#75). The coverage
  advisory goes before the walk's and the checklist's hints: it qualifies the checklist's "no
  findings" sentence and would be read after it if appended. It is emitted only on non-skipped
  paths.
- **This tool refuses to overwrite a different active phase (#27).** It owns its plumbing (the
  checklist and the walk differ from `startPhaseGeneric`) and used to write
  `phase: 'verification'` over any label with no gate, approval or audit, so an agent mid-Code
  could reach Test without `code_complete`. The check sits after the `skipped_tier` return, so
  that path still writes no state. `startPhaseGeneric`'s stale-label exception is not mirrored: it
  needs `existingPhase === 'verification'` while the guard it excuses needs
  `existingPhase !== input.phase`, and here `input.phase` is `'verification'`, so a mirror would
  be dead code. The live case is reopening a completed V, which gets its own audit line (it is
  the transition #15's exception leans on), emitted after the write so a locked or failed write
  never leaves the log claiming a transition that did not land.
- **HEAD is read at the start (#75 Part C)**, one git spawn, full sha, so the record says what
  HEAD was when the findings were produced. Outside a repository the field is absent, not `null`
  (`exactOptionalPropertyTypes`).

### `lib/plan-authorization.ts`, `lib/plan.ts` (migrated in the 2.17.0 REVIEW)

- The token functions are pure: they never throw and never touch the file system; the tools own
  the reads and writes through the locked `writePhaseState`. The token carries no overrides, so it
  never passes INV-5 or INV-6.
- `validateToken` returns the first failing reason in a fixed order — absent, not covered,
  expired, unrecorded, branch, plan gone, plan complete, exhausted — so the caller can name the
  cause. A hand-edited token without `covers` reads as not covered instead of throwing. The caller
  hands it the token's own plan, found by its `plan_slug`, never the newest plan by mtime (FV1):
  touching an unrelated plan file mid-session must not change what the token is checked against.
- TTL and `max_actions` resolve as tool input, then the config default, then the built-in default.
  Both inputs are bounds-checked upstream (zod, `RsctApprovalModesSchema`); the token clamps again
  so no later caller can mint an out-of-range window, and a non-finite value takes the default.
- `findPlanBySlug` takes `plan_<slug>.md` first and `spec_<slug>.md` as the fallback;
  `findPlanFileBySlug` (2.17.0) takes `plan_` only, and only a name the directory listing returns.
  `phaseSpecExists` checks the `spec_` form only — one spec per phase in a multi-phase plan (PH-1).
  The active-plan lookup accepts `spec_` as an alias of `plan_`, as rules/B does (CAP-53).
- `findPlanByBranch` keys the integration gate's plan-complete check on the plan whose `Branch` row
  is the branch being integrated, so touching an unrelated completed plan to win the mtime race
  cannot pass the check (plan-lifecycle-v2, HOLE A). Since 2.18.0 (ADR-031) both sides go through
  `branchKey` (no `refs/heads/` or `heads/`, NFC, lower case), and the tools ask
  `branchPlansHaveOpenItems` for the branches they integrate.
- `isPlanComplete` reads the plan's `Status` row with English and pt-BR completion words, starting
  on a word boundary so "incomplete" is not "complete"; a plan it reads as finished ends that
  plan's batch token (`plan_complete`). Its only caller is `validateToken`.
- Progress checkboxes inside fenced code are ignored; CRLF is normalised; indented items and `*`/`+`
  markers count. `progressHasOpenItems` is lenient — an absent file has no open items; it only
  refuses a `plan_complete: true` that visible open items contradict. The destructive cleanup uses
  `progressCompletionState`, where only `all_closed` (at least one closed item, none open) counts:
  the absence of open items never clears an unfinished plan for deletion.
- `listPlans` (#55) orders by the plan file's mtime, and since 2.18.0 (ADR-031) a tie by the NFC
  file name in code-unit order. The table's `Last update` row is reported
  and never sorts: two recency sources disagree as soon as someone forgets to edit the row. `slug`
  comes from the file name and is the resolution identity; the `Slug` row is reported as
  `declared_slug` and never resolves a plan (#57). `slug` is not unique in the list — `plan_x.md`
  and `spec_x.md` can coexist and share `progress_x.md`. Since 2.18.0 `findActivePlan`,
  `findPlanByBranch` and `findNewestPlanFile` filter the same enumerator, pinned by
  `plan-lookup-spellings.test.ts` with ten mixed-case names of one mtime.
- Metadata rows are read from a markdown table within the first 60 lines.

### `lib/update-check.ts` (migrated in the 2.17.0 REVIEW)

- Consult by default (#38). "May I ask GitHub" (opt-out) and "do you want this release" (per tag,
  `declined_tags`) are separate decisions; a decline silences that release only.
- Cached in `~/.rsct/update-check.json` for 24 h, fail-silent and suggest-only: it never downloads
  or updates anything. `rsct_status` reads only the cache; a stale cache fires a background refresh
  whose result lands for the next call, so the status adds no network latency.
- Off switches, in precedence order: `RSCT_UPDATE_CHECK=off` (the only one reachable before a
  session exists — CI, headless, a machine that must never send the request), `rsct_status` with
  `update_check: "off"`, and the cache's `consent` field. Any present `consent` other than `"yes"`
  is off: testing for the literal `"no"` would fail open on every hand-edit variant (`"No"`,
  `false`, `0`, `null`), and hand-editing was the only opt-out older versions had. The refresh
  never writes `consent` — recording a "yes" nobody gave erases what the opt-out notice depends on.
  The variable outranks the file, so a caller reports `isUpdateCheckKilled` instead of promising an
  effect. Turning the check off spends the opt-out notice; turning it on restores it.
- A one-shot notice is a count, not a flag: a hint may never be relayed, and a flag burned when the
  hint is generated is spent unread. A notice is emitted only when its increment persisted — on a
  read-only home a counter that never lands would nag on every call.
- The cache is shared by every project and every installed version, so every field is optional and
  unknown fields are kept: writes spread the fresh read instead of listing fields, and the write
  after the network await reads again first, so a decline or an opt-out recorded during the request
  is not erased.
- Unreadable is not absent. An unreadable file fails closed and is never overwritten: a transient
  OneDrive or antivirus lock, or a root-owned `~/.rsct`, would otherwise send a request the
  developer opted out of and overwrite the recorded choice. Only `ENOENT` means absent. A BOM is
  tolerated, or a file saved by a Windows editor would silence the check for good. Writes go
  through a pid-suffixed temp file (two processes share one global binary) and report whether they
  landed.
- Staleness is measured from the last attempt, not the last success: a failing network never
  advances `last_checked`, and measuring success would send a request on every call. An in-process
  memo keyed by home bounds the attempts when the disk write never lands, and is stamped before the
  request so the calls inside one request window do not each start their own. A stamp in the future
  (wrong clock, VM restore) is stale, never fresh for ever; an unparseable `last_attempt` falls
  through to `last_checked`.
- Tags are normalised (`v`/`V`, whitespace) on the offer and the decline path alike — one capital
  letter in a hand-made tag would otherwise silence that release. An unparseable version is never
  a false "update available".
- A decline must name the release being offered (cached, newer than the running version, not
  declined), which refuses a mistyped tag, a release never offered and a release that does not
  exist yet. Accepting a tag that is not newer than the running version lets a decline swallow a
  real future release: decline v2.6.0 on a 3.0.0 branch, go back to 2.5.1, and v2.6.0 is silenced.

### `tools/request-push.ts` (migrated in the 2.17.0 REVIEW)

- The install-drift advisory is evaluated before every pre-gate check and prepended on every return
  path (#25): a push is outward-facing and hard to reverse, so degraded enforcement matters more
  here than at commit.
- The remote must be a configured remote of the repository (#62 B5). MEASURED: `git push
  <bare-path> main` lands the repository in a foreign one, `git push -- <path> main` is still rc 0,
  and `git push --mirror -- origin` is rc 0 and deletes remote branches, so the `--` sentinel is
  not enough on its own. Strict by decision: only an unreadable list (outside a repository) skips
  the check; an empty list refuses, because a repository with no remotes is the shape a path remote
  exploits. Pushing to a URL or a path stopped working on purpose; the schema always documented
  the field as a remote name.
- The destination is resolved before the protection check (#62 B5). `isProtectedBranch` is an exact
  compare, and `+main`, `HEAD:main`, `refs/heads/main`, `heads/main` and `@` all landed on the
  remote's `main` with no ack and no override (measured, git 2.45.1). Option-shaped, glob and empty
  destinations are refused; a glob force-updated a protected `main` while the plain push of the
  same state was refused (measured).
- The ref store's answer is added to the string candidates, never put in their place: it answers
  for the local ref store while the push writes the remote, and a clone with no local `main` still
  moves the remote's `main` with `HEAD:refs/heads/main`. It is trusted only when the output starts
  with `refs/`, never on the exit code. MEASURED: `rev-parse --symbolic-full-name` is rc 0 with
  empty output for `HEAD@{0}`, echoes `HEAD` on a detached HEAD, and on failure still echoes its
  argument; taking that into the set can make a branch protected that is not, a hard stop with no
  override.
- That `rev-parse` call has no `--`, and that is load-bearing (Rv-A). With `--` it echoes the
  operands (`--`, then `main`), the arm was dead, and `git push origin HEAD` from a protected branch
  skipped the ack, the coverage check and the override while the audit recorded `protected: false`.
  The refspec parse makes this safe: it refuses a destination starting with `-` before the call. A
  "refuse multi-line output" guard is not a second barrier — `rev-parse --symbolic-full-name --all`
  returns one line in a repository with one ref.
- The coverage range is `<remote>/<destination>...<source>`: what is on the remote, and what is
  sent. Using the raw branch for both composed `origin/feat/x:main`, git's `<rev>:<path>` tree
  syntax. Two shapes name no range and degrade: a delete refspec (`:main` carries no files, and
  `origin/main...` would be another range) and a destination still spelled `HEAD` (`<remote>/HEAD`
  is the remote's default-branch symref — confidently wrong). They get different advice: a named
  range that does not read is a fetch problem, an unnameable one is not; the audit tells them apart
  by `range_base: null`.
- Push fails open on an unreadable range, the only one of the three. MEASURED: `git push origin
  main` succeeds with `origin/main` never fetched, so the range is rc 128 on an ordinary first push
  of a `--single-branch` clone. The push is protected by the remote allow-list, the refspec parse,
  INV-5 on the resolved destination and `override_protected_branch`; a readable range is still
  checked.
- The pre-integration ack is required only for a protected destination (MCP-P1-D): a feature push
  to trigger CI must not force a dishonest attestation. It is checked before the dialog, so a
  missing ack refuses in chat and spends no approval. On a push that is not protected,
  `path_crosscheck` is left out rather than labelled — the check did not apply.
- The cleanup advisory after a completed plan appears only on a protected push, the only push that
  carries the plan-complete ack; the plan is found by branch, then the active plan. It is
  suggested, never performed.

### Tests and build

- The dialog tests of 2.20.1 (ADR-034) never open a window: the unit tests hand `runWindowsDialog`,
  `runMacDialog` and `runLinuxDialog` a recording executor, and the Windows integration test runs the
  real PowerShell with the dialog call replaced by an echo (the no-desktop case also replaces the
  check with `$true` on top of the echo, so a script that went past the check would still open no window). Each case exists for one mutation, all
  killed: a Windows failure, an unexpected Linux ending or unexpected macOS output counted as no
  channel; the no-desktop word matched loosely or with a failing exit; the desktop check inverted;
  the script written through a cmdlet or with module autoloading left on; a missing program read
  from the message instead of the error code; the error code not copied by `normalizeExecError`; any
  macOS failure, or a stopped osascript, read as a decline; the Linux display check dropped or
  reading the message; the zenity exit codes not passed; the gate trusting an unknown answer, a
  forced failure reported as a missing channel, the reason losing its trust note; run-alone's start
  not recording `dialog_failed` as declined; the REVIEW reason for a failure saying "could not be
  shown". The gate's non-forced cases pin `fabrication_signals` as empty: with an `action_scope`
  that does not match the tool, a scope signal forces the dialog, and the first version of those
  cases tested the forced path by mistake (the gate mutation survived until the scope was fixed).
  After the REVIEW, also killed: the no-desktop word accepted as a prefix (a case appends `Yes` to
  it); the forced path refusing only `failed` (an unknown answer also runs forced); the script's last
  statement written another way (the whole script is pinned, so Linux and macOS cells catch it too);
  the zenity error code not passed; the no-desktop branch not ending the script — the real
  no-desktop case runs on top of the echo, so that mutant fails the test instead of opening a window
  (the first version replaced only the check, and only `exit 0` stood between it and a real dialog).
  MEASURED on the release CI (PR #141, Node 20 cells red on all three systems, Node 22 green): on
  Node 20 `execFileSync` hands `stdout` and `stderr` as `null` for a program that does not exist, and
  the old `bufferOrStringToString` called `toString` on it, so a missing dialog program threw instead
  of returning "no channel" (an older defect: the code was the same before 2.20.1). It now reads
  `null` as empty. That makes Node 20 follow the documented rule — no dialog program means no
  channel, where `trust_allowed_for` applies — which is more permissive than the crash for that one
  case; the maintainer decided it (2026-10-22, "Ok para A"). The test that calls `defaultExecutor`
  on a missing path is what catches it, on the Node 20 cells only.

- The #82 tests of 2.20.0 (ADR-033) run the real prompt blocks. `tests/bash/lib/chain-harness.ts`
  runs several blocks in one folder, each in its own shell as the agent does, with node steps
  between them standing in for the agent's edits. `HOME` is the project folder by default; the
  CREATE steps point it at a separate folder so the template never lands in the project's `.rsct/`.
  The git helpers set `commit.gpgsign=false` and `core.hooksPath`, as `tests/sweep-repo.ts` does, so a
  signing or hook setup in the developer's global git config cannot fail them. The symlink cases
  create the link through bash with `MSYS=winsymlinks:sys`, so they run on Windows without symlink
  rights too (a native link on Linux and macOS). Each case exists for one mutation, all killed in
  the T phase: setup — the 4.3 refusal off; a folder or a blank file without node counted as
  empty; Step E without the fence check, with `RSCT_APP:` anywhere, without the byte-order mark,
  without the first-heading fallback; Phase 1.5 searching keywords inside RSCT blocks, counting the
  placeholder lines, taking a mid-line marker; Phase 1.0 back to `rev-parse HEAD` (the anchor of
  that test is the `echo` line, because the first anchor sat inside the mutated text and the test
  failed for not finding its block). Uninstall — every body as framework text; an unclosed BEGIN
  accepted; a mid-line BEGIN; the byte-order mark dropped; the scope ignored; the placeholder search
  inside the filled section; 4.3b with sections left, removing an edited pointer, keeping the blank
  line before the pointer or after the header; 4.3c without `--full-tree`, reading the blob from the
  root, template lines as framework text in UPDATE, an old file counted as framework text without a
  header, the dry run honouring markers, the real run ignoring them, the restore skipped, any hash
  taken as a commit; 4.6 splicing every match; 4.V.c replacing an existing ignore file; 4.7
  removing an edited one or one next to a kept log, and keeping an empty `.claude/`; 1.6 without
  the linked-worktree check or comparing paths as text; 1.3 reporting uncommitted as committed.
  Server — the helper acting at `same`, replacing a file, throwing, writing `*`, and each of the
  six call sites removed. The two calls of a consumed approval cover each other, so each case makes
  the other write fail: a folder where the log should be, or where the store should be. After the
  REVIEW fixes, each in turn: every symlink guard off (4.2 sections, placeholder, canonical, 4.3b,
  4.3c — the 4.3b case links to a file with no section left, since with sections 4.3b writes
  nothing anyway, and the chain case adds a canonical section to the target so the canonical guard
  is reached); the slot and canonical markers matched mid-line again (both lines of a pair, which is
  what the old code did; one line alone leaves the pair unclosed and refused); an unreadable file
  at the commit counted as absent; 4.3c applying by default; the worktree count dropped; the store
  removed in a shared main worktree, and kept everywhere; Phase 1.6 ending on a false test; the
  retention call with no log, and removed. MEASURED on the first CI run of the release (PR #140),
  green on Windows only: the uninstall 4.4b left a blank line where the block had been in a CRLF
  `.gitignore` on Linux and macOS, where awk sees the `\r` (anti-pattern #4); it now pipes through
  `tr -d '\r'`, and the test expects LF exactly on every system — on Windows that case cannot fail,
  since awk there never sees the `\r`. And `mktemp` with no argument does not fail on macOS when
  `TMPDIR` names a missing folder, so the unreadable-file case deletes the blob's loose object
  instead (made writable first: git stores objects read-only).

- `tests/bash/lint.test.ts` (migrated in the 2.19.0 REVIEW) is the static bash lint (T0.a): `bash -n`
  over every prompt block and script (the V2 regression gate), the AP1–AP7 detectors over the real
  corpus with no ERROR finding allowed, one self-test per detector (it must flag a known-bad and
  pass a known-good: a detector with no proof it fires is a silent pass), and the CI guard that
  fails when `RSCT_REQUIRE_BASH=1` and bash is missing. The block counts guard against an extractor
  that lints nothing. No `scripts/*.sh` may be skipped by the illustrative-sentinel heuristic: it
  exists for prompt blocks that show a "❌ NÃO usar" example, but `loadScriptBlocks` runs the same
  `skipState` over whole scripts, so one comment with ❌, PROIBIDO or "NÃO usar" would switch off
  every detector and the `bash -n` gate for that file, and the skip is only logged (#73: the
  install.sh comments of the time cited anti-pattern #5 by name). The skipped-block report is
  informational, not an assertion. The `bash -n` gate spawns about 70 synchronous bash processes,
  slow under Git Bash on Windows CI, hence its 120 s timeout. The AP5 self-test's known-bad parses
  and re-stringifies a whole file; its known-goods are the documented `.mcp.json` exception and a
  per-value text splice. AP6 is off by default.
- `verification-checklist.test.ts`: the clean-pass suppression is scoped to the corpus MISS, not to
  a small corpus — the cases use only `decisions.md` with no `knowledge/` directory, because a
  present knowledge category emits `forgotten` prompts that would lift the count above zero and skip
  the branch for an unrelated reason; a directory AT a category path is "present but unreadable".
  The #58 case pins that a clean pass over an unread file is the V-closing silent zero; the #79 case
  pins the `score N, shared: …` detail (mutation: drop the append).
- `tsup.config.ts`: runtime deps are bundled (`noExternal`) so `dist/index.js` runs with no
  `node_modules` (the 2026-06-22 "no mcp__rsct__* tools" incident); pino's dynamic
  `require('node:os')` needs the `createRequire` banner, with the shebang kept on line 1.
  `dist-standalone.test.ts` copies the bundle outside the repo so Node cannot resolve the
  repo's `node_modules`; `spawnSync`, because the stdio server exits 0 on EOF and
  `execFileSync` would drop stderr.
- `block-smoke.test.ts`: blocks are extracted from the real prompts by anchor. Marker-range
  assertions exist because `toContain` passes on the alias comment that contains `plan_*.md`.
  The `.gitignore` clauses use a whole-file guard and a block-scoped splice — a block-scoped
  guard duplicated a line a dev already had, an unscoped splice landed in the dev's section
  where uninstall cannot remove it. In the MCP-approval block, `exec 2>&1` is the test: without
  it, deleting the type guard survived mutation because stdout, exit code and file bytes are
  identical and only the stderr refusal differs. Version-stamp and hook-registration tests run
  the real block against the real reader (`STAMP_RE`, `readScriptRegistration`) so the bash
  writer and the TS reader cannot drift with a green suite; the hook idempotency key is the
  marker, which only a second run catches.
- `findings-gate.test.ts`: every negative assertion is seeded so the guard under test is the
  only thing producing the result (the #38 review found three that passed against a broken
  build). The run-id producer is exercised through the real `_start` (M16 survived when tests
  seeded the id by hand). `how_to_falsify` is matched on a fragment, not `expect.any(String)`,
  which accepts `''`.
- `review-evidence.test.ts`: the dialog-detail spread-order test must inject a competing
  `dialogDetail`; injecting only `promptFn` passed under both orders (measured, 8/8 green under
  the mutation). Evidence stays optional in the declared-finding schema; making it required would
  break recovery of findings stored before #75.
- `phase-machine.test.ts`: the #15 exception is tested mostly through negatives — a stale
  `code` label carries no completion evidence and has no claim on it.
- `phase-abandon.test.ts` (#53): the abandon writes an allowlist copy
  (`PHASE_STATE_PRESERVED_ON_ABANDON`) instead of `{}`; the tests pin it in both directions, since a
  list that only gains keys is how a live batch token would survive. Every test asserts
  `status === 'abandoned'` and a cleared control key first — a rejected §C gate returns without
  writing, so a failing fixture would pass every "this key survived" assertion. The `context_stale`
  fixture must carry `phase`: `completePhaseGeneric` deletes `phase` in the same write that arms the
  flag, and the abandon early-returns without writing when `phase` is absent. State is read from
  disk, never through `phase_state_override`.
- `audit-anchor.test.ts` (#92): each case exists for one mutation — the default path based on
  `projectRoot` again; always relocating to the parent; a missing identity treated as a
  relocation; a configured path honoured unconditionally (MEASURED: it moves the audit-log anchors
  away from the CORRECT root); every configured path refused; `isInside` as a bare `startsWith`
  (a sibling whose name extends the base reads as inside); a second copy of the path logic in the
  hook; the legacy-log migration skipped (the audit-log ceiling resets to 0);
  `renameSync` in place of `copyFileSync`; the legacy file appended to an existing target; the
  `sameDirectory` guard dropped (a plain repository would rewrite its own log on every process).
- `check-edit-scope.test.ts`: the root-relative cases pin PH-1 — an absolute `file_path` never
  matched a root-relative glob. The matcher itself stays case-sensitive (a lower-case glob does not
  match a differently-cased body); the absolute path is built from the root the handler resolves,
  because macOS turns `/var` into `/private/var`.
- `sanitize-permissions.test.ts`: the machine-path corpus IS the spec — real entries from the #17
  field report plus common permission shapes — and its negatives matter as much as its positives,
  since a false positive deletes a teammate's permission. The `git -C` relocation case was pinned
  as a documented gap in 2.5.0 and inverted by #32.
- `compiled-hooks.test.ts` (#114) launches the files in `dist/scripts/` the way a project holds
  them: shebang, stamp line, body, a `package.json` with `"type": "module"`, an explicit
  `CLAUDE_PROJECT_DIR`. Unit tests that import the functions cannot see what the bundle does when
  it is run — that is how 25 releases shipped the inert guard. `RSCT_TEST_HOOK_DIST` points the
  same rows at another build; against the released 2.12.3 files 10 of the 11 launch rows fail
  (the plain sanitizer row is the one that passes). Every allow row has a block row on the same
  state. The link case asserts that the link and the real path differ before it trusts its
  result, and does not skip. A row that needs a literal `..` builds the string by hand:
  `path.join` folds it away, and two rows once tested `README.md` under that name.
- `hook-registration.test.ts` (#114) runs the registered command LITERALLY through `bash -c` in a
  project whose path has a space; asserting the string alone would pass with the quotes in the
  wrong place.
- `request-merge.test.ts`, `request-push.test.ts`, `request-rebase.test.ts` (migrated in the 2.17.0
  REVIEW): `tmpRoot` is not a repository, so the default range reader returns an empty but
  readable range (`ok`, never `unavailable`); the fail-closed path has its own test. The reader is
  a spy, so a test can assert which range was asked for — a swapped base and head is a real defect
  class, and rebase and squash move in opposite directions. The ack schema parity tests derive the
  keys from the Zod shape: a hard-coded key list stayed green while a field missing from the JSON
  mirror (`additionalProperties: false`) would block every merge, protected push and rebase. Each
  refusal case has a control that an always-refuse version cannot pass (an ordinary ref, a
  configured non-default remote, an overridden protected push). The drift-advisory tests count the
  advisory's own lines, not the whole message, which #92 grew by naming the repository.
- `request-push.test.ts`: where the argv is under test, the git fake throws on an argv it does not
  model — the permissive one let 21 of 22 argv sites go stale. A block runs a real repository and
  the real executor, with only `push` intercepted, because a stub had fed the `rev-parse` arm output
  real git cannot produce for that argv, and the arm's mutant died against a wrong fixture.
- `request-rebase.test.ts`: the unsafe-revision test asserts that the token appears in the reject
  text. The earlier "git was never invoked" assertion was vacuous, measured by deleting
  `isSafeRevisionToken` with the test still green: the real reader runs through another seam. The
  exec-side barrier is pinned against a real repository in `git.test.ts`.
- `tests/setup.ts` (migrated in the 2.24.1 REVIEW) turns the update check off with the switch
  shipped to users (`RSCT_UPDATE_CHECK=off`). The check consults by default (#38) and
  `statusHandler` reaches it through `getUpdateNotice()`, which resolves `$HOME` and a real `fetch`
  when nothing is injected: sixteen call sites in the status, load-context, topology and universe
  tests would call api.github.com (six CI cells against the 60-per-hour anonymous limit) and
  rewrite the contributor's real `~/.rsct/update-check.json`, consent included. Tests that exercise
  the check pass `env: {}` to opt back in against a temporary `$HOME`. The same file points git at
  the committed fixture config (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`, an absent
  `XDG_CONFIG_HOME`): the programs list read the machine's own `filter.lfs` and
  `credential.helper`, and a per-process temporary config leaked folders because vitest workers end
  without an `exit` event.
- `tests/bash/lib/block-harness.ts` (migrated in the 2.24.1 REVIEW) finds a prompt block by a
  substring of its `CHECKPOINT:` line, so a test always runs the shipped block. Blocks run without
  `set -e`, as the agent runs them, and assertions read file state, not the exit code. A test that
  needs node fails instead of skipping when node is missing. The bash path is resolved and
  classified, not thrown (#78): the catch would turn a throw into a result whose assertions fail on
  missing files. `HOME` is the temporary folder unless the test overrides it. `execFileSync` blocks
  the worker thread, so vitest's per-test timeout cannot fire on a block that never exits; the
  harness bound is the only one. It is 120 s per block and 600 s per test (`bash-bounds.ts`) since
  2.24.1: the old 30 s bound tripped `conduct-rules` with `ETIMEDOUT` on a loaded machine, against
  blocks that normally take 1–3 s.
- `request-commit-free.test.ts` (migrated in the 2.24.1 REVIEW): an empty `.rsct/scripts` reads as
  install drift at the `security` tier, so a healthy install needs the scripts present; under
  vitest the shipped reference does not resolve, so they read `unreadable`, which escalates on
  neither axis. Drift at `security` does not refuse: it costs one dialog, the out-of-band channel
  that carries the warning where hints cannot. The baseline is appended like the real SessionStart
  writer, because `healthyProject()` rewrites the audit log and an overwrite would make the result
  depend on call order. An auto-appended, unstaged settings file (#17) is reported, never blocked;
  a project whose SessionStart hook never ran is unmeasured, not drifting.

### `tests/bash/script-install.test.ts` (migrated in the #74 REVIEW)

- **The sandbox is structural.** `runScript` pins HOME, USERPROFILE, CLAUDE_CONFIG_DIR and npm's
  prefix by default and refuses to reach the companion branch without a stub dir and pins that hold
  the sandbox prefix `rsct-install-`. Under #71 the worst reachable call was an additive
  `claude mcp add`; under #73 it is `claude mcp remove rsct --scope user`, which de-registers rsct in
  every project on the machine. The guard tests `!env.RSCT_SKIP_MCP`, not `=== undefined`: `''` is how
  a contributor writes "clear it", and bash's `[ -n ]` reads it as cleared too. The pin check accepts
  ANY sandbox, because the `CLAUDE_CONFIG_DIR` case points at a second one on purpose.
- `USERPROFILE` is pinned because `os.homedir()` reads it on Windows, not HOME (measured).
  `RSCT_SKIP_MCP: undefined` clears the variable — Node drops undefined values; omitting the key
  would inherit a contributor's exported one. `tsc` covers this file since #78, but the env type
  accepts both forms, so it cannot tell an omitted key from one set to `undefined`.
- `read -r` on a closed stdin returns non-zero and `set -e` kills the script at the first prompt, so
  an interactive case needs a real pipe (`input`).
- **The kill timeout is the only bound.** `execFileSync` blocks the vitest worker, so vitest's own
  per-test timeout can never fire. 45 s against runs that take 1–3 s; the real-npm case passes 240 s,
  because on a machine at 100% CPU one real-npm installer run was measured at 78 s. A kill reaches
  only the top bash: its subshell and a real npm carry on, inside the sandbox.
- Measured at #78: on the Windows CI cell (node 20) the file takes about 136 s for 87 tests, the slowest
  11.3 s (the real-npm case); on Linux 11 s, the slowest 1.25 s. The budgets above stay.
- **Stubs.** `npm` identifies itself and its cwd so a case can prove the stub won `command -v` and
  where it ran. `claude` performs the real edit on `$CLAUDE_CONFIG_DIR/.claude.json`, because the
  installer re-reads the host config after every add/remove — an inert stub sends every case down
  the "did not land" arm. Its knobs: `STUB_CLAUDE_FAIL` (non-zero, no action), `STUB_CLAUDE_LIE`
  (exit 0, no action — kills "drop the re-verify"), `STUB_CLAUDE_ACT_THEN_FAIL` (acts, then exits
  non-zero — a probe gated on the exit code falsifies success but never failure). Every call is
  appended to `stub-claude.log`, since the installer redirects the CLI's stdout. It drains stdin so a
  missing `</dev/null` at a call site eats the next answer, and takes `rc=$?` first: a POSIX `if`
  whose condition is false and has no else completes with status 0. `rsct-mcp` is stubbed too (#74):
  without it a case resolved, and one mutation away would have started, the machine's own install.
  That stub logs how many bytes it read from stdin, which is what pins `</dev/null` on the start.
- `node` is NOT stubbed: an `exit 0` stub prints no version, so `MCP_INSTALLABLE=no` and the menu
  never runs. The `claude` stub must stay even though CI has no Claude CLI — without it the CI cells
  take "claude CLI not on PATH" while a dev machine takes the registering arm.
- **Pre-flight.** bash resolves PATH with `access(X_OK)` and skips an entry that fails it; on a
  `noexec` TMPDIR the stub is skipped and bash walks on to the real binary. Resolution is checked
  before the dir is handed to `runScript`.
- **`expectMenuRan` is a positive proof.** The marker is written only inside the menu, so any
  short-circuit before it leaves a seeded value untouched and a marker assertion passes with the fix
  reverted. `Choice [1/2] (default: N)` proves reachability and the recorded→default mapping at once.
  The AC 1 case does not call it, so restoring `[3]` reddens there on its own.
- **Honest coverage.** A trailing CR is stripped by MSYS in command substitution, so on Git Bash the
  CRLF-marker case passes with or without `tr -d '\r'` (measured); it bites only on the Linux and
  macOS cells. An interior CR survives `$( )` everywhere, which is why the scope fixture is
  `pro\rject`. The unattended-arm case asserts WHICH ARM RAN: a seed that already reads `project`
  let `SCOPE_EFFECTIVE="project"` and a deleted assignment both survive.
- **Identity fixture (#74).** A stub dir holding `rsct-mcp` plus `node_modules/rsct-mcp` → a link to
  the sandbox's `~/.rsct/mcp-server`, made with `symlinkSync(…, 'junction')` before the copy exists;
  it satisfies the Windows form of the identity check on all three OSes. The POSIX form needs a
  symlinked command and is skipped on win32. `FOREIGN_COMMAND` is the machine's own `rsct-mcp`: two
  cases run only where there is none, and the real-npm case expects "still on PATH" where there is.
- **Real-npm case (#74).** One case drives a real npm: prefix, cache, user and global config in the
  sandbox, offline, and `install-links=true` so that only the explicit flag produces the link. It
  asks `npm root -g` first and refuses to run unless the answer is inside the sandbox — the check
  that found the upper-case variables (see "Measured facts").
- **Architectural boundary case.** The scan is parameterised on the directory and run against a
  seeded tree as well: a scanner only ever pointed at the tree it must find nothing in cannot be
  shown to find anything. The extension filter is applied to `rel`, which is backslash-joined on
  Windows.

### `lib/os-dialog.ts`

- The dialog is drawn by the desktop, not by Claude Code's tool-result channel; that is what makes
  an approval out of band (INV-2.1) and what the §C contract leans on against a fabricated
  `dev_approval`. Tests cannot open real dialogs, so every platform helper takes an injectable
  `executor` and `gateRequest` takes `promptFn` (ADR-027).
- **`promptYesNo`** is synchronous underneath (`execFileSync`) but returns a Promise, so an
  asynchronous backend (DBus, a native module) can replace it without changing its callers.

### `lib/audit-log.ts`, `lib/gate-dialog.ts`, `lib/repo-anchor.ts` (migrated in the 2.18.0 REVIEW)

- `auditFields` sits beside `AuditAppendResult` because 15 tools had each declared an identical
  private copy (#10). A disabled audit maps to `{null, null}`; only a write failure sets
  `audit_error`.
- `appendAuditEntry` stamps `ts` over any caller value, appends one line, creates the parent
  folder, and never throws: a mutating tool must go on when the log cannot be written, and reports
  `write_failed` instead.
- `decideAuditPath`'s base is the repository the action lands in, not the caller's `project_root`
  (#92): a crafted subdirectory resolves back to that repository, so it cannot present a fresh
  ceiling, lock or history. A configured path outside the base is ignored and reported (`escaped`)
  because, MEASURED, an absolute `audit.path` moved the anchors away from the right root.
  `isInside` compares through the anchor's own normalisation — a raw `startsWith` disagrees with
  `sameDirectory` on a trailing separator, on `/` against `\` and on drive-letter case — and the
  `sameDirectory` call covers a path equal to the base, which has no trailing separator to match.
- `migrateLegacyLog` (AUDIT-2) carries an existing log to a relocated base: without it the first
  run after the upgrade in a monorepo package or a nested project finds no log, and a spent approval
  would become replayable. It copies, never moves (the old file stays as evidence and a half-done
  copy cannot destroy the only one), skips when both exist (two histories merged blind would count
  twice), runs once per root per process, and never throws — a failed copy leaves the new place
  empty, which fails closed at the history signal.
- `gateDialogFooter` (#92 defects A and F): MEASURED, before it no gated dialog named the
  repository — every message named a branch, a commit message or refs, so in the crafted-root probe
  the developer read "Authorize batch commits for this plan on 'main'?", true and useless, while
  every anchor sat in the crafted folder. Tools pass `config` only where they gate on branch
  protection; the narrowing notice is noise elsewhere. `anchorHints` carries the same facts in
  `hints[]`, because with no dialog channel the footer is never rendered. A relocation is reported,
  never refused (D1): refusing breaks the monorepo-package and nested-project setups measured
  legitimate.
- `repo-anchor.ts` (#92): MEASURED, an `rsct_request_commit` with `project_root` at a crafted
  subdirectory committed into the parent repository while the parent's log recorded nothing. The
  field is not rejected — the sanctioned registration passes no root, installs default to user
  scope, and the fallbacks are unreliable under WSL-from-Windows, so the per-call field is the last
  resort where they fail; the shared anchors resolve at the repository the mutation lands in
  instead. The derivation is global (one log per repository); only the reporting is scoped to the
  gated tools. `LOCAL_ANCHORS` stay per checkout.
- `canonicalPath` resolves the nearest existing ancestor and re-attaches the rest, since a
  containment candidate often does not exist yet; when nothing resolves (a `//wsl.localhost/` path
  that throws) it returns the plain absolute form, so a comparison degrades instead of failing.
  Normalising for comparison: `resolve()` already absorbs a trailing separator, forward slashes and
  `./` (MEASURED by mutation: removing the explicit strip reddened nothing; it remains for a drive
  root). Case is folded on Windows only — a candidate that does not exist keeps the caller's
  spelling, which on Windows names the same file, and folding on Linux would call two different
  folders equal.
- The anchor cache keeps the first answer git gave as the reference for the process, and each
  tool call compares git's answer with it: a change under it (`git init` inside it, or `.git`
  removed) is a failure until git answers as before or a restart (ADR-071). A new worktree is a
  new key. A failure is kept only for the tool call or hook run (ADR-070).
- `resolveRepositoryAnchor`: a linked worktree resolves to its main worktree (`--show-toplevel`
  names the worktree), a submodule to its own toplevel (`dirname(common-dir)` points inside
  `.git/modules`), everything else to its toplevel; a linked worktree of a bare repository to the
  first entry `git worktree list` gives. Before #196 a list that failed fell back to the common
  dir's parent; it is a failure now (ADR-070). `--path-format=absolute` is not used (AD-003). `repositoryDialogLine` names the target in
  the one channel the agent cannot forge but could aim.
- `protectRelocatedState` (2.20.0, ADR-033): every writer of a shared file calls it with its own
  write — after it; the retention cut before it writes its working files, and only when a log or a
  pending cut exists (MEASURED in the REVIEW: called unconditionally, it created the folder with no
  log, because `candidatesFor` always names one or two logs). A read reaches it only through the
  migration copy, which writes. It acts only for `relocated`: at `same` the project's `.gitignore` block
  already covers the files, and at `not-applicable` or `unavailable` there is no repository to keep
  them out of. `wx` keeps a developer's file, and the empty `catch` keeps the result of the write it
  follows. A consumed approval calls it after the audit line and again after the store: when one
  of the two writes fails, the other still protects the folder. It lives in
  `repo-anchor.ts` because the SessionStart sanitizer bundle must stay free of zod. The content is
  built from `SHARED_ANCHORS`; that list is pinned to the real writers by tests that check `git
  status` stays clean after an append, a consumed approval and a migration copy.

### `lib/settings-drift.ts`, `tests/unit/settings-drift.test.ts`, `tests/unit/repo-anchor.test.ts` (migrated in the #196 REVIEW)

- `.claude/settings.json` drift (#17): the Claude Code harness appends approved permissions to the versioned
  file on its own, so neither the agent nor the developer wrote those lines and the file stays dirty with
  entries nobody owns. The sanitizer records a baseline at SessionStart and `rsct_request_commit` reports a
  later change; it never blocks, commits, discards or edits an entry, because committing entries nobody
  reviewed would be worse than the dirt.
- The baseline is a `settings.baseline` entry in the audit log, not a file of its own: a new file under
  `.rsct/` would need a line in the canonical `.gitignore` block, a backfill for existing installs and
  inventory, removal and report handling in the uninstall, and without each it is born untracked and outlives
  the uninstall. The reader takes the log text, not a path, and the last entry wins; no baseline means
  silence, never a report.
- The hash drops a BOM and every `\r`: a Windows `autocrlf` checkout of the committed file holds CRLF where
  Linux holds LF, and raw bytes would report drift across every platform boundary (anti-pattern #4 applied to
  a hash).
- Only `permissions.allow[]` is compared, the array the harness appends to; comparing the whole file would
  report every theme or model change. The new entries are listed verbatim and in order, so the developer reads
  what appeared. A change elsewhere in the file says so instead of listing entries it did not find. A staged
  file is not reported: staging it is the ownership the report asks for.
- MEASURED (#92): a plain `===` on the five spellings of one root (absolute, trailing separator, forward
  slashes, lower-case drive letter, `./.`) passes only 2 of them, so the spelling test fails without the
  normalisation.
- MEASURED (#92): the lock of `.rsct/phase-state.json` does not wait or retry; a second writer is refused
  outright. Relocating that file would put two parallel worktrees on one lock, so it stays per checkout
  (D2), and `LOCAL_ANCHORS` is pinned to the names the code keeps local, since a list that drifts from the
  code reads as enforcement.

### `lib/dev-approval.ts` (migrated in the 2.20.0 REVIEW)

- The consumed-approval audit event records `action_scope` and `timestamp`, never `reason`: the
  store omits it too, it is free developer text, and the log must not carry free-form payload
  that may hold a secret.
- The `dev_approval` schema is strict: unknown keys are rejected, so a fabricated payload cannot
  carry extra "trust" markers. Each override block carries a `reason` that lands in the audit log,
  so every waiver is attributable. The contract-surface waiver (T2/INV-7) has no token path: under
  a plan token a commit touching a surface stays blocked until a per-action approval.
- `approvals_store_absent` (#92): MEASURED, `loadStore` reports `corrupt: false` for a missing file,
  so `rm .rsct/approvals-seen.json` looked like a fresh project. It is raised only when the audit
  log shows this project consumed approvals before — raising it on absence alone fired on the first
  approval of every new project and, because any signal forces the dialog, broke the headless
  `trust` fallback in CI. It stays a signal, not a rejection: a fresh project has no store either,
  and the audit half of the union is what catches the replay.
- `auditConfig` is forwarded by every gated call site so the audit half reads the file the
  consumption was written to; without it a configured `audit.path` would split the two halves from
  the rest of the log.
- `EXPECTED_SCOPE_TOKEN` is the per-tool prefix `action_scope` must start with (the token before
  the first `:`); a tool not in the map skips `scope_mismatch`.
- The timestamp skew default is 180 s, raised from 60 s in the M2 gate run: MEASURED, 78–155 s passed
  between the timestamp capture (through the Bash tool) and the tool call when each step raised a
  Claude Code permission prompt. `approval_modes.timestamp_skew_seconds` overrides it.
- The store follows the repository, not the declared root (#92): MEASURED before the change, the
  same payload was rejected as reused at the real root and accepted at a crafted subdirectory of
  the same repository, and on a host with no dialog channel then approved through `trust` with no
  fabrication signal.
- "Consumed" is the union of the store and the append-only, repository-bound audit log: the store
  alone is defeated by `rm`, the log only by an edit its shape makes visible, so one witness is
  enough and a partial write failure degrades to safe. REFUTED before it was written: deriving the
  union from the log as it was — no event carried `action_scope` or `timestamp`, so recording them
  is what makes it possible. The scan pre-filters lines that are not approval records (it runs on
  every gated validation); an unreadable log leaves the store as the only witness and never invents
  a reuse.
- `validateDevApproval` is a pure read; `recordConsumedApproval` runs after the mutation lands, so a
  failed mutation does not burn the approval, writes the audit witness first and independently of
  the store (a store failure cannot leave the approval unrecorded on both sides), writes the store
  through a temporary file and a rename, and never throws.

### `tools/capture-issue.ts` (migrated in the 2.18.0 REVIEW)

- Labels: a preference list per severity, matched without case against what the host repository
  offers; the first match wins; with none the issue is created unlabeled, which always succeeds.
  The framework never creates a label or a type in someone else's repository. An explicit label is
  used as written (the developer may know one discovery cannot see) and an unknown one is warned
  about, never dropped — dropping would hide a typo, and gh reports the real error; after a
  `failed` call the hint names it as the likely cause.
- Host-repository discovery waits until the call is in create mode and carries a `dev_approval`: it
  runs gh, two authenticated API reads included, and no gated tool may cause an external effect
  before its gate. Draft mode never discovers ("no external mutation"). Paths before authorization
  describe only what the caller asked.
- A label gh is about to refuse is named in the dialog, not only in the hints: approving a call
  already known to fail spends the approval on nothing. The chosen mapping is stated in the hints.

### `tools/load-context.ts`, `tools/status.ts` (migrated in the 2.18.0 REVIEW)

- `rsct_load_context` is the §0 entry point. It reports how the open findings are known (#75)
  because it is the first thing a resumed session reads; `measurable: false` means no baseline
  could be read, not that nothing was raised. The bootstrap marker is evaluated before it is
  stamped (#53 — a read after the stamp describes the stamp) and the write is reported. Only this
  tool clears `context_stale` (plan-lifecycle-v2 D4), in the same write as the marker, so a failed
  write says the re-bootstrap obligation is still there; the check is truthiness, the predicate the
  edit guard uses.
- Plan reconciliation (plan-lifecycle-v2 2.4) is local only (no gh round trip on every bootstrap)
  and runs only once the session has left the plan's branch, since a branch still checked out
  cannot be integrated; a squash or rebase merge is invisible to `git branch --merged` and is
  caught when the developer runs `rsct_plan_dispose` (a residual).
- An escalated sanitizer state is recorded at every bootstrap, not only at the commit gate: it
  means a `Bash(git commit)` allow survived, commits can bypass `rsct_request_commit`, and the
  window would leave no trail. `adrs_count: 0` comes with a warning (#49) because a parse or read
  miss would otherwise read as "no decisions" for the whole session; a resumed REVIEW gets its own
  steer (#40).
- Both report the protected list the gates enforce (`effectiveProtectedList`, #50), not the raw
  key, and only when the project is managed.
- `rsct_status` accepts loose values while its advertised schema is strict: it is the bootstrap
  tool documented to always succeed, and its parse is unguarded, so a `z.enum` would turn a
  paraphrased `update_check: "On"` into a failure that also loses git state, topology and the
  install-drift hint; `coerce` turns a `true` into `"true"`, ignored with a hint. Unknown keys
  still reject. Its `deps` argument is a test seam, not MCP surface — without it the suite would
  call api.github.com and rewrite the contributor's `~/.rsct`.
- The update-check mutations run before the read, so turning the check off is not followed by a
  notice on how to undo it and a decline silences the hint being answered; the environment switch
  outranks the file, so a confirmation never contradicts it on a CI image. Caller input echoed
  into hints is bounded. In a linked worktree the phase state (`phase-state.json`, a batch token)
  is that worktree's own, while the approval store and the audit log are the repository's, kept
  in the main worktree (#92) — an approval spent in one worktree is spent in all; the status says
  so (corrected in 2.20.0, ADR-033: the text claimed the store was per worktree too).
- The bootstrap verdict strings are per tool, not shared: `evaluateBootstrapMarker`'s own hints
  tell the reader to run both tools, which is self-referential from inside either. Every
  "recorded" claim depends on `recorded`.
- `statusHandler` takes `deps.gitStateOverride` (#78), the seam the request tools have.
  `status.test.ts` injects a no-git state, so its hints no longer follow the branch and the
  cleanliness of the clone running the suite; one test pins the override, another the real read.

### `tools/phase-verification-complete.ts` (migrated in the 2.18.0 REVIEW)

- `evidence_mix` (#75) is counted from the stored baseline, never from `findings_actions` (an
  action records a decision, not what it rested on), and is a required field so every return path
  carries it; `null` reads as `measurable: false`, not as zeros. A block of another spec is not
  weighed. The mix rides the dialog line, the hints and the audit entry — the dialog is absent on a
  run with no dialog channel. `head_stale` (#75 C) is reported, never acted on.
- A findings-gate rejection lists every finding still awaiting an action (#40); otherwise the only
  way back is re-running `_start`, which rewrites the baseline. The unknown-id check runs after the
  spec match and before the block check, and every rejection is audited. Gating recorded decisions
  on a non-empty baseline was considered and rejected: the log is agent-written anyway, and dropping
  a decision the developer made deletes information.
- The completed verification block is kept (CAP-28), so `rsct_phase_code_start` can see that V ran
  for this spec; the prune is an allowlist — spec, tier, start and completion times and `head_sha`
  stay, findings and importers go (they are in the audit log). The phase label is always cleared
  once `completed_at` is stamped: the old `clear_phase: false` stranded a label no tool could clear
  without destroying the record. A `clear_phase` passed anyway is reported in the hints as
  deprecated, so the caller learns it did nothing instead of finding out from the state; the other
  top-level fields of the state survive the completion, and a rejected completion leaves the state
  as it was (the test file's comments, migrated in the 2.20.1 REVIEW). `PhaseVerificationCompleteInput`
  stays exported where importers expect it (#19).

---

### `lib/universe.ts`, `tests/unit/universe.test.ts` (migrated in the 2.24.2 REVIEW)

- **One source for the universe block.** `getUniverse` is what `rsct_status` and `rsct_load_context`
  both call, so their outputs cannot drift (V #6). Everything in the module is fail-graceful: an
  error degrades to a sane block and never throws into bootstrap. No `.rsct.json` → no universe
  block, as before (an identity is needed to test registration against). The governance index
  (slugs only, content read on demand by `rsct_get_universe`) is computed only on the found and
  readable path, and a defensive size cap keeps a multi-MB file out of memory.
- **`.universe.json` and `applications/` disagreeing** is reported as a reconciliation note; the
  folders are the ground truth, the JSON the index (V #7). `isUniverseDir` never opens the file: a
  broken universe is claimed and reported unreadable downstream, and discovery must agree — a parse
  there would be a third definition of "is this a universe", the drift #65 removed.
- **`normalizeOrg` strips `-\d*$`**, mirroring the prompt's `sed 's/-[0-9]*$//'` exactly (`-\d+$`
  diverges on a bare trailing dash). It neither trims nor lowercases: the resolver builds folder
  names from it and must keep the case; callers that need a case-insensitive match key fold
  themselves.
- **Candidate order is load-bearing.** `universeCandidates` is the one list: siblings
  `../<base>-universe`, then the org-blind `../universe`, then each `$HOME` folder with every
  basename. Appending `../universe` instead of placing it between would flip a shipped precedence
  (a project with both `../universe` and `$HOME/projetos/<org>-universe` resolves to the former).
  Pinned by a unit test.
- **The two bash probes copy that list (#173).** `01-setup.md` Phase 1.9 and
  `02-canonical-source.md` Phase 1.2 probe the 11 candidates the resolver builds when `.rsct.json`
  names no universe (basenames inferred, then raw; `includeOrgBlind` true), in its order. They take
  a folder only when it holds a `.universe.json` file (`isUniverseDir` checks only that the name
  exists), and set the org with
  `: "${ORG_SLUG:=…}"`, so a test can give it before the block. `tests/bash/universe-probe.test.ts`
  builds the candidates from `universeCandidates` and runs both blocks, so a change to the list or
  to either copy fails it. Both keep `../universe` on purpose, though pre-install discovery skips it
  (next item): they always did, `01-setup.md` routes its offers by the detector (Phase 1.9b), and
  02 shows the path it found before the developer's OK. `/rsct-universe` has its own probe
  (`06-universe.md` Phase 1), a different list that does not follow this one.
- **Resolver and pre-install discovery share the list but differ on purpose** — do not make them
  symmetric: (1) `universe.local` bypasses the candidates in the resolver only (discovery has no
  config, and its branch is unreachable when `local` is set); (2) only the resolver has a
  `universe.name` basename; (3) discovery never probes `../universe` (`includeOrgBlind` false): with
  an identity only inferred from a git remote, another org's shared folder would be adopted. Both
  build basenames inferred, then raw — an org `acme-23` may sit beside `acme-universe` or
  `acme-23-universe`, and an inferred-only discovery misses the second (a fixture pins that tree).
- **Basenames are case-exact** on every layer (the resolver, the bash probes of `01-setup.md` Phase
  1.9 and `02-canonical-source.md` Phase 1.2). A lower-cased probe was withdrawn: discovering a
  universe `02-canonical-source.md` cannot re-find ends in "not found locally — create one?", #65's
  own failure one prompt later. A case-variant org misses consistently instead.
- **A basename is untrusted input.** The raw org can come from a git remote (`parseGitRemoteOrg`
  returns the first URL segment verbatim) and becomes a path component for the first time here: one
  with `/` or `\` (a separator on Windows), `.` or `..` is dropped, and so is the empty string
  `normalizeOrg('-9')` returns (it would probe `../-universe`); `orgKey?.trim() || null` stops null,
  empty and blank keys first. Each guard's test fixture holds the folder the guard would wrongly hit,
  or the assertion passes with the guard removed.
- **A repository named `<org>-universe` never discovers itself**; the `is_universe_repo` guard owns
  that case. Path equality is case-folded on case-insensitive file systems (Windows, default macOS);
  the flag is declared in this module because importing it from `onboarding-detect.ts` would close an
  import cycle.

### `lib/decisions.ts`, `lib/anti-decisions.ts`, `tools/get-topology.ts` (migrated in the 2.25.0 REVIEW)

- **Why the id-token flags exist (#49, #58).** `has_decision_ids` / `has_entry_ids` say the body
  carries a token shaped like an id (`ADR-NNN` or `#N`; `AD-NNN`). With an empty parse that is a
  parser miss, and it must be reported: a clean zero reads as "no decisions", which is how dozens
  of real ADRs stayed invisible. The flag is deliberately narrower than "the file is non-empty": a
  file holding only section headings has no entries, and warning on every bootstrap would train the
  reader to ignore the warning. Nothing upstream reads `anti-decisions.md` except the premise check
  and the V checklist, so for that corpus a clean zero is the last word anyone gets. Since 2.25.0
  both flags read the body with the skipped placeholder blocks removed (ADR-046).
- **The anti-decision id token is `AD-\d+`, not `\w+`,** so the template's `AD-NNN`, `AD-XXX` and,
  since 2.25.0, `AD-EXAMPLE` do not count as ids; it does not match `ADR-\d+` (after `AD` comes `R`).
- **`read_error`.** The file exists but could not be read (a directory at the path, mode 000, a
  Windows lock): content is unknown, so zero entries proves nothing, and it is reported.
- **Line scan, not an end-anchored regex.** An entry's body runs from its heading to the next H3, H2,
  `---` or end of file. A JS regex has no end-of-input anchor; an earlier version used `\z`, which
  parsed as a literal `z` and worked only by accident of fixture shape.
- **Heading shapes (#49, #58).** Both parsers accept `##` or `###` and every separator in
  `ENTRY_HEADING_SEPARATOR` (`lib/markdown.ts`, shared so the two parsers cannot drift); §H
  prescribes one shape to write. The section terminator is deliberately not relaxed: both heading
  branches `continue`, so a matched `##` entry never reaches it, and dropping `^##\s` from it would
  stop a trailing `## Out of scope` from closing the last entry of a file written without `---`.
  Known and stated: a `##` entry followed by `###` sub-headings closes at the first sub-heading, so
  `Related` / `Captured` written as sub-headings go unread; the template and §H prescribe bullet
  fields. Closing it needs a level-aware terminator.
- **Excerpt windows.** Decisions use the defaults (3 lines / 280 characters) and skip the
  `**Status**` / `**Tags**` lines. Anti-decisions use 4 lines / 320 characters on purpose (#10): an
  anti-decision carries the rationale for abandoning a path, and a 3-line window cuts it
  mid-sentence.
- **`rsct_get_topology` hints.** `detectTopology` is the single source of the topology block, the
  universe root and the inactive-gate hint (multi-repo confirmed but no universe or no manifest).
  A confirmed non-multi-repo mode that contradicts a high-confidence multi-repo inference turns the
  gate off, so it is surfaced: a silently-off gate is never silent. A repo that only consumes
  contracts is told the gate is producer-side, so it never blocks there. Name-mismatch warnings
  fire in any mode when the graph and the universe are readable: the gate compares names with `===`,
  so an unregistered or mis-cased producer, consumer or `app.name` never gates; the registered names
  are the union of `applications/` and `registered_apps[]`, mirroring `this_app_registered`; an
  empty registry gives one summary hint instead of one per name; for `app.name` only a case
  mismatch is a bug, since an unregistered name is just not registered yet.

### `catalog.ts` (migrated in the 2.30.0 REVIEW)

- **Why the tool catalog is its own module (#55).** `index.ts` ends in a module-scope `main()` that
  connects a `StdioServerTransport`: importing it from a test would start an MCP server inside the test
  process and hold the event loop open. The catalog touches no file, network or stdio at import time;
  the tool modules it pulls in only define schemas and export handlers. `tests/unit/tool-count.test.ts`
  imports `TOOLS` from here to compare the counts written in the documents with the live catalog.
- `ToolHandler` stays unexported: it has no importer.

### `lib/onboarding-detect.ts` and its test (migrated in the #164 REVIEW)

- The detector only reads, uses Node and no shell, and never throws into the bootstrap: any failure
  degrades to a verdict. The first matching situation wins.
- `is_universe_repo` is one fact: `.universe.json` at the root of the repository, the same test the bash
  guard of `01-setup.md` makes.
- A sibling counts toward the offer to create a universe only when its `.rsct.json` names the same org. A
  repository that only shares the org in its git remote (`git_remote`) is listed and never enough. A
  `.rsct.json` with another org settles it, and the remote is not tried.
- The org of a remote is the first segment of the path, also with GitLab subgroups. `file://`, local paths
  and `insteadOf` rewrites give none, and an scp-like remote needs `@` or a dot in the host, so
  `C:\...` is not read as one. In `.git/config` the keywords match in any letter case, the name of the
  remote only as written, `origin` goes before the others, and the CR is stripped first, since the
  expression ends in `$`.
- Paths are compared without letter case on Windows and macOS, or a case variant of the project's own path
  lists the project as its sibling. The parent folder goes through `realpath` once: macOS keeps its temp
  folder behind a link (`/var` to `/private/var`) and Windows has short names, and comparing a resolved
  path with one that is not skipped every sibling. `lstat` does not report a Windows junction as a link,
  so the real path of each entry has to be a direct child of the parent.
- The scan stops at 400 entries looked at, skipped ones included, or 50 siblings. Finding the universe is
  a separate step for that reason: inside the scan, a universe that sorts late is missed, and so are the
  ones under the home folder, and the scan skips links that `isUniverseDir` follows.
- Before `.rsct.json` exists `getUniverse` returns early, so a fresh project beside an existing universe was
  told to create a second one (#65). What discovery finds goes to `discovered_universe_path` and never
  into `universe.available` or `universe.local_path`, which keep what the resolver returned. The route
  `offer-link-existing` is reached from both, each with one of the two fields filled, so its hint reads
  both: reading one prints "A universe was found at null".
- An org made of digits and dashes normalizes to an empty text, which is reported as `null`.
- In the tests, every case passes an empty home, or the developer's own universe leaks in. The case of the
  universe that sorts late names its siblings `acme-NN`: with `app-NN` the universe is read first and the
  test passes under its own mutation. In the case of the guard against discovery, the root is not itself
  a candidate name, for the same reason.

### `tsconfig.test.json`, `tests/unit/typecheck-config.test.ts` (#78)

- `npm run typecheck` runs two programs: `tsc --noEmit` on `tsconfig.json` (`src/` only, `rootDir: ./src`),
  then `tsc --noEmit -p tsconfig.test.json` (the same options, `rootDir: .`, `include: tests/**/*`). Checking
  `src/` alone first keeps a barrier: `rootDir: ./src` reports TS6059 when a file under `src/` imports from
  `tests/`, even with `--noEmit` (measured). One program over both would drop it to save about 3 s.
- The test config sets its own `exclude`: the one it would inherit lists `tests`, and tsc then stops with
  TS18003 ("No inputs were found"). `--noEmit` is repeated in the script, so a config that loses `noEmit`
  still writes nothing into the tracked `dist/`.
- The second program also takes `vitest.config.ts` (imported by `tests/unit/vitest-config.test.ts`) and the
  `src/` files the tests import, 186 of 195 at #78; the first program covers the rest of `src/`.
- `typecheck-config.test.ts` reads both configs through the TypeScript API (`readConfigFile`,
  `parseJsonConfigFileContent`) instead of starting tsc. `tsc --listFilesOnly` costs about 1 s and does not
  see a loosened option or a script that swallows the failure. Paths are compared with `/`, because tsc
  reports them that way on Windows too.
- Measured when the check was turned on (`e6da5c5`): 92 errors in 35 test files, none in `src/`, most of them
  `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. Dialog stubs answered with channels RSCT never
  returns (`'linux'`, `'env-override'`; the Linux dialog answers `'linux-zenity'`) and once with
  `{ ok, answer }`, and three dead-code REVIEW tests joined `DialogOptions.detail`, which does not exist, into
  the text they checked. The typecheck went from about 3 s and 540 MB to 11 s and 865 MB on Linux under load.

### Test files touched by #78 (migrated in the #78 REVIEW)

- `tests/bash/lib/bash-lint.ts`, the lint behind `tests/bash/lint.test.ts`: the regex detectors are pure
  Node, so they run the same on every OS; only the `bash -n` gate starts bash. The detectors are
  conservative, since a noisy linter gets ignored: AP2 and AP7 are errors (real runtime failures), the
  heuristic ones are warnings. They read lines with the trailing `\r` stripped, and they skip comment-only
  lines, which document the anti-patterns inside a block. AP4 and AP6 are block-local and skipped for whole
  scripts, where variables are set across the file and CRLF is handled in one place. AP6 is off by default
  because prompt blocks share variables across phases: a block-local scan reports dozens of variables set by
  an earlier phase, and a corpus-wide run needs a cross-phase allowlist first. AP5 trips only on parsing the
  whole file (`JSON.parse` over `readFileSync`) and re-serializing it (`JSON.stringify(obj, null, 2)`);
  per-value use is the safe text-splice idiom. AP4 exempts a block that defines `sha256_compute()`: it only
  dispatches to `sha256sum`, `shasum` or `openssl`, and its callers pipe `tr -d '\r'` into it.
- `bashAvailable()` in the same file reports false on a `wrong` resolution (Windows resolving `bash` to WSL),
  so the `describe.skipIf(!BASH)` blocks skip instead of failing: 33 blocks and 189 tests when this was added,
  71 of which failed on the issue, each with "No such file or directory". The skip is explained, because the
  ungated test in `resolve-bash.test.ts` fails at the same time and names the cause. On Windows it trusts
  the resolver's `uname -s` probe, which ran under a timeout. A second, unbounded `--version` spawn was a
  hole: on a `none` verdict `bashBin()` falls back to the literal `bash`, so a binary the bounded probe gave
  up on could answer `--version` and hand every gated test a bash nothing had checked, while the ungated
  guard stayed green (`none` is not `wrong`). On POSIX the resolver returns `ok` without probing, which is
  the cross-OS guarantee, so the `--version` spawn is the only thing that knows bash exists.
- `assertBashPolicy()` takes the resolution as a parameter only so both messages can be asserted: the
  `wrong` branch needs a host whose bash is wrong, where `resolve-bash.test.ts` is already red. MEASURED in
  the REVIEW that added it: the branch mutated to `&& false` left the suite green. The message used to say
  "`bash` was not found on PATH" in every case. That is false when Windows resolves to WSL, and the wrong
  cause sent two sessions looking for a regression in the prompts.
- `tests/unit/head-staleness.test.ts` (#75 Part C): a claim about repository state carries the commit it was
  made against, and a tool that receives one marks it stale and never acts on it. HEAD moving between
  declaring findings and completing is the normal case (the fixes get committed), so it is reported, never
  rejected. `getHeadSha` stays short for its eight callers in `lib/git.ts` (the `sha_before`/`sha_after` of
  `gitCommit`, `gitPush`, `gitMerge` and `gitRebase`); the first attempt widened it on a false premise. The
  stamp case runs in a real repository: an earlier version stamped a sha into a non-repository and got
  `null`.
- `tests/unit/capture-issue.test.ts`: no unit test reaches the real gh. Machine auth and the network showed
  up as intermittent 5 s timeouts, so every create-mode test stubs discovery. "Creates UNLABELED" came from a
  hardcoded default label that made `gh issue create` fail on any repository not seeded by hand. Personal
  repositories have no issue types, so the type flag is not passed.
- `tests/unit/template-paths.test.ts` (#52): `rules/` and `memory-templates/` ship into the project, where a
  project-relative `doc-templates/` path resolves to nothing (`install.sh` copies the templates to
  `~/.rsct/`; `/rsct-setup` never places them in the repository). So every reference to a template file
  carries the install root or the source-clone form. The match is anchored on `.template`, so prose naming
  the folder is not swept. The count is exact (8), not a floor: an addition and a deletion at once would
  keep a floor while a guarded reference disappeared.
- `tests/unit/commit-message.test.ts`: blank and whitespace-only lines do not count against
  `commit_message_max_lines`. Paragraph spacing is layout, and counting it would push authors toward walls
  of text to stay under the cap.
- `tests/unit/pre-merge-ack.test.ts` (#62): `hygiene_swept` sits in the `attestedPositive` disjunction so the
  note requirement names it; no verdict depends on it, since a passing ack already needs `adr_confirmed`. A
  `files_swept` larger than the carried range passes, because only missing paths reject. An unavailable
  range (`null`, `undefined`) and an empty one both skip the check here, and the caller tells them apart in
  its audit. The hint lists at most `MAX_UNSWEPT_LISTED` names so it stays readable in chat, while `unswept`
  carries the whole gap to the audit. The Unicode case builds the NFD and NFC forms with `.normalize()`, so
  the assertion does not depend on how the test file is encoded. `describeCrossCheck` has four states: an
  empty range is not `enforced` (nothing was checked), and a refused revision is not `degraded` (a crafted
  input and an unfetched ref are different events). The unsafe-revision refusal has no override, so its
  message names the revision.
- `tests/unit/load-context.test.ts` (#49, #50, #53): the `sample-rsct-universe` fixture has a `.rsct.json`
  without `protected_branches`, and the reported list is pinned literally to the enforced defaults, so it
  agrees with `rsct_status` and the §C gates, and a change to the defaults is a deliberate act. The report
  field and the hint are two separate reads of the list: covering only the field lets the hint go back to
  the raw config with the suite green. The #53 block is the twin of the `rsct_status` one and uses only
  fresh `mkdtemp` projects, because other tests stamp the phase state of the fixture copy (#78). The stale and
  fresh arms share one test: the silent arm alone passes with the feature deleted. On a parse error the
  test asserts the surviving bytes, since a hint-only assertion passes even when the write lands. A lock
  path made into a directory is the portable forced write failure (EEXIST on `wx`, then EISDIR on the
  stale-lock overwrite) on all three systems. The clear-on-success case is the positive control: with
  `opts` dropped in `readThenStampBootstrap`, 83 tests across four files stayed green while every managed
  edit stayed blocked. The not-managed case uses a fresh directory: on the shared `no-rsct` fixture an
  unguarded evaluate stamps it during an earlier test and the case passes under its own mutation (measured
  on the `status.ts` twin). The parity case uses two identical projects, one per tool, because each tool
  stamps and the second would read the first's write; it compares the verdict and the age, never the text,
  since the wording is set per call site.
- `tests/unit/git-failure-capture.test.ts`: the detail quotes the repository folder, `(in <root>)`, so its
  length followed `TMPDIR`; the old cap of 400 counted the folder and failed from a `TMPDIR` of about 110
  characters (the macOS working directory alone is about 68). The test asserts the folder is quoted and
  caps the rest at 300 (290 at #78); the mutation it catches is `CAPTURED_MESSAGE_MAX` raised from 200
  to 250.
- `tests/bash/lib/env.ts`: `overlayEnv` left `script-install.test.ts` so that `block-harness.ts` and the
  three environment spreads of `dist-standalone.test.ts` use it too. They spread `process.env` and then
  their overrides, which on Windows leaves the inherited spelling of a key next to the override (see
  "Inside a vitest worker on Windows, npm's own variables arrive in UPPER case"). Its unit test catches a
  case-sensitive comparison.
- `tests/unit/status.test.ts` (#38, #50, #53): the update check reaches `rsct_status` only through
  `deps.update`, never `process.env.HOME` or the real fetch, so the suite cannot touch the contributor's
  `~/.rsct` or api.github.com; `env: {}` opts back in past the `RSCT_UPDATE_CHECK=off` of `tests/setup.ts`.
  That switch is the only barrier between the suite and both, and nothing else fails if the setup file is
  deleted or renamed, so one test pins it. The case-insensitive case seeds `consent: 'no'` so it cannot pass
  on the seed. The environment switch outranks the file, so confirming "turned ON" while it is set would say
  the opposite of the truth on a CI image that exports it. The worktree hint is tied to the reported state,
  not pinned to `false`: the fixture sits inside this repository, so the literal made the suite fail from a
  linked worktree, which the rules recommend for parallel work; the tie also catches a hint that fires
  outside one and one that fails to fire inside one, and `git.test.ts` pins `readWorktreeInfo` itself. The
  drift case relies on the sample fixture's `rsct_version` 1.0.0; with the versions equal, a project without
  `.rsct/scripts/` must still get the SECURITY hint from the component axis.
- In the same file, the #53 block uses fresh `mkdtemp` projects: the sample fixture's verdict depends on
  which earlier call stamped it, since `statusHandler` stamps at the top of the handler (a report built from
  the read after the stamp is always fresh). The stale and fresh arms share one test, because the silent arm
  alone passes with the evaluate moved after the stamp or the feature deleted. The stale seed is 5 h old, not
  4, since staleness is a strict `>` against `BOOTSTRAP_STALE_MS`, and relative to `Date.now()`, since a
  literal date makes every arm stale once it passes. `evaluateBootstrapMarker` returns `missing` for an
  unparseable value too, with `bootstrap_at` set, which must not read as "never recorded". The phase-state
  schema is forgiving and nothing validates `bootstrap_at`, so `truncateForHint` must take any value: an
  object with a numeric `length` reaching `.slice()` throws out of a tool documented to always succeed, and
  an array slips the length check. `stampBootstrapMarker` builds its write from `existing.state ?? {}`, so a
  write over an unparseable file would keep only `bootstrap_at` and drop any authorization or budget in it;
  the test asserts the surviving bytes, since a hint-only assertion passes when the write lands. The locked
  case seeds a fresh marker, so the lock hint is the only bootstrap hint, and a live `locked_at`, because
  `tryAcquireLock` overwrites a lock older than 30 s or with an unparseable time. The forced write failure
  is the lock path made into a directory, as in `load-context.test.ts` (the stale-lock peek cannot read a
  directory either); `phase-state.json` made into a directory would take the parse-error path instead.
  Hints are matched on a phrase unique to each, never on `⚠` (a report can carry two) or on the errno text
  (per OS, with an absolute path). Over a fresh marker a failed write changes nothing the gates see, so the
  "keep reporting bootstrap as missing or stale" clause is false there; over a missing marker it is true,
  which the write-failure case covers. The not-managed case uses a fresh folder: against
  the shared `no-rsct` fixture it passed under its own mutation, because an earlier call had stamped the
  fixture (the mutated run left a `phase-state.json` in it).

### `vitest.config.ts`, `tests/unit/vitest-config.test.ts` (migrated in the #78 REVIEW)

- `testTimeout: 60_000`. Vitest's default is 5000 ms, and much of the suite is bound by process starts, not
  computation: the bash harness starts bash per test, and status, load-context, git and request-commit each
  start git. Measured on Windows, idle: about 133 ms for a bare `bash -c true`, which lands in wall clock, what
  the timeouts measure. 60 000 matched what `block-smoke` and `section-reconcile` set on each test (73 and 11
  tests), while `canonical-source-slot` set nothing, so its 35 tests (32 of them starting bash) sat on
  5000 ms. A timeout on a test still overrides it.
- The default is suite-wide, not scoped to `tests/bash/`, because the class is not: when it was set, 1361 of
  the 1471 tests sat at 5000 ms, 68 of them under `tests/bash/`, and the slowest outside it,
  `status.test.ts`, measured 4494 ms (an 11% margin) across 10 full runs.
- It does not bound a hang: a synchronous test body is never interrupted, only failed once it returns, and
  every bash test is a synchronous `execFileSync`. A hang is bounded by a timeout on the process start itself
  (`safeGit`, the bash harness) and by `timeout-minutes` in CI.
- `hookTimeout: 30_000`: hooks have their own budget, which `testTimeout` does not reach. `git.test.ts` runs 5
  git starts one after another before each test and `load-context.test.ts` 6; at about 133 ms each on
  Windows under load they sat against vitest's 10 s default.
- A wrong key in the config is silent: vitest 4.1.8 accepts unknown keys without a warning, and when the
  tripwire was added `tsc` did not see the file (`tsconfig.json` includes only `src/`, checked with a bogus
  key); since #78 the second typecheck program takes it. The tripwire has two assertions because each alone
  has a hole: the resolved value catches a config the runner ignored but passes if the guard test itself is
  given `}, 60_000)` (the form 107 tests in `tests/bash/` used then); the declared value catches a broken key
  even then but passes if the runner never read the file. A deliberate change of the timeout changes the
  constant too.

### `tests/global-setup.ts`, `tests/setup.ts`, `tests/sandbox.ts` (#78)

- One folder per run (`r…` under the system temp, made by the global setup) and one per test file inside it
  (`t…`, made by the setup and set as `TMPDIR` on every OS, since the MSYS `mktemp` reads it). `TEMP` and
  `TMP`, which Node's `tmpdir()` reads on Windows, are the file's folder on Linux and macOS and the run
  folder on Windows (next bullet). The file's folder goes in a `finally` of its `afterAll`; the run folder
  goes in the global teardown. Measured when added: a full Linux run left about 236 folders (`rsct-onb` 80, `rsct-uni` 57,
  `rsct-block` 32, …) and now leaves none, at about the same duration (103 s against 106 s, 6 workers).
- Git Bash mounts `/tmp` with the fstab type `usertemp`: the folder is the `TEMP`/`TMP` of the process that
  creates the user's Cygwin shared memory region, and every MSYS process alive shares that mount. Measured in
  the first CI run of the sandbox, when `TEMP` and `TMP` were per file on every OS: on windows node 20,
  `rsct-lib.test.ts` ("rebuilds PATH entry by entry") got an empty answer. The expected path, made by an
  earlier bash with `cygpath -u`, was `/tmp/rsct-lib-…`, which `cygpath` gives only while `/tmp` is that
  file's folder; an empty answer is what a missing `wslpath` stub gives, so the next bash, with the same
  environment, most likely saw another file's folder as `/tmp` (stderr is not kept on success, so this is
  inferred, not observed). Windows node 22 and 24 passed the same commit; the file passes on `main`. With one value for the whole run every MSYS process mounts the same `/tmp`. A Git Bash the developer
  opened outside the run can still hold the region with their own `TEMP`, which is consistent while it stays
  open. `sandbox.test.ts` checks on Windows that `cygpath -w /tmp` is the run folder or outside it, never a
  test file's folder. Sources: the `usertemp` commit (cygwin-cvs, 2015 Q4) and Cygwin's `user_info::initialize`,
  which reads the mount table once per user region.
- The parent of the run folder (the system temp folder) is the first entry of `GIT_CEILING_DIRECTORIES`.
  Measured on git 2.34.1: with the working directory equal to the ceiling itself, git still climbs and finds
  the repository above; one level below, it stops. That is the documented behaviour, not a defect of one
  version: `man git` says the list "will not exclude the current working directory". So the ceiling is never
  a test folder, not even the run folder, which is `tmpdir()` on Windows and the working directory of the
  tests that use `tmpdir()` itself (`governance-cli`, `test-git-isolation`, `dist-standalone`). It goes first
  because an empty entry in the user's value turns off symlink resolution for the entries after it (`/var` →
  `/private/var` on macOS), the order `governance-source.ts` also uses. The global setup refuses to start when
  `git rev-parse --show-toplevel` answers from the run folder; measured with `TMPDIR` inside a scratch
  repository, the run folder as the ceiling makes it refuse.
- Run without the global setup (`RSCT_TEST_RUN` unset), the setup file takes the system temp folder as its
  base and puts first the parent of the folder `tmpdir()` then returns: the base on Linux and macOS, where
  `tmpdir()` is the file's folder, and the parent of the base on Windows, where `tmpdir()` is the base itself.
  Before this, the Windows path put the ceiling at `tmpdir()` and git climbed from it. `vitest.config.ts`
  always declares the global setup, so the suite never takes this path. Both paths live in `enterFileFolder`
  (`tests/sandbox.ts`), which takes the platform as an argument, so `sandbox.test.ts` checks the Windows
  branch on every OS against a scratch repository.
- Why a global setup and not only the per-file hook: vitest 4 runs each test file in its own process, and the
  setup file's `afterAll` does not run for a file whose tests are all skipped (`describe.skip`, only `it.skip`
  or `it.todo`), a file that fails to import, or a file whose own `afterAll` throws; `process.on('exit')`
  never fires, because the worker is ended without it (all measured). The run folder catches what those
  leave. In vitest 4 the `afterAll` callback gets the file as its second argument, and the first must be a
  destructuring pattern (`({}, suite) => …`); a plain parameter fails every file with FixtureParseError.
- Hooks run in vitest's default `stack` order, so the setup's `afterAll`, registered first, runs after the
  file's own: a file that cleans up in its `afterAll` is not reported. `tests/unit/vitest-config.test.ts`
  fails if `sequence.hooks` is set, and pins the global setup, the setup file, `TMPDIR` inside the run
  folder, and the run folder's parent as the first ceiling.
- Exit codes of a global setup, measured: an error thrown in the setup exits 1; an error thrown in the
  teardown prints "error during close" and exits 0; `process.exitCode = 1` in the teardown exits 1. The run
  check uses the last.
- What the guard records: for each file, `lstat` size, `mtimeMs`, `ctimeMs` and `mode`; for each folder,
  `mtimeMs`, so a file created and deleted again inside a folder still shows. No content hash: it doubles the
  reads (each one scanned by antivirus on Windows) and misses a rewrite with the same bytes. Linux file times
  move in coarse ticks of a few milliseconds, so a change inside the tick of the recorded value is invisible;
  the unit tests age their files with `utimes` and wait 50 ms before a change that only moves `ctime`.
- It records `tests/fixtures`, `.rsct` and `mcp-server/.rsct` of the clone and of the main clone, which the
  global setup finds once with `resolveRepositoryAnchor` (a linked worktree resolves to the main one, where
  RSCT puts shared state) and passes in `RSCT_TEST_GUARDED_ROOTS`. Without the global setup the setup falls
  back to the clone itself. The setup imports nothing from `src/`: a module it loads is cached before a test's
  `vi.mock` runs.
- Test files run in parallel, so the file a change is reported on is not always the writer. Measured when the
  guard was first run: 14 files flagged in one run, 3 of them writers (`load-context`, `status`, `universe`).
  The message lists the paths, says so, and points at running the file alone. The guard sees what a file
  leaves behind, not a write the same file undoes.
- `fixtureCopy()` copies all of `tests/fixtures`, because `sample-rsct-universe` points at
  `../sample-universe`, without runtime state: `phase-state.json`, `phase-state.lock`, `audit.log`,
  `approvals-seen.json(.tmp)`, `.gitignore`, `reports/`, `auditor/` and `memory/sessions/` under a `.rsct/`
  (the product's lists in `repo-anchor.ts` and `auditor-hash.ts`; `scripts/` stays, it is tracked). A unit
  test fails when the product adds an anchor the list lacks.
- The leak this closed: the fixtures sit inside this repository and have no `.git`, so RSCT resolved their
  repository to this one. `<repo>/.rsct/audit.log` had 806 lines of `install.drift_detected`, written by
  `rsct_load_context` on the fixtures between 2026-12-06 and 2026-12-29, next to a `.rsct/.gitignore`, and
  `phase-state.json` appeared in two fixtures.
- The setup also drops `RSCT_PROJECT_ROOT` and `CLAUDE_PROJECT_DIR`, from which `project-root.ts` takes the
  project, and `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY` and `GIT_COMMON_DIR`: run
  from inside a git hook, the ceiling does not stop those.

### Tree-sitter grammar limits (#78)

- The TypeScript grammar RSCT ships (tree-sitter-typescript 0.23.2, the latest; tree-sitter-javascript 0.25.0
  has the same scanner) inserts no automatic semicolon before a line that starts with `in` or `instanceof`
  followed by `_`, `$` or a digit, or with a bare `in`, in an interface, a statement or a class field (`inX`,
  `ins`, `as_x` parse). It also cannot read `f<typeof import('x')>()` or a `\x` inside a tagged template.
  Such a file is unreadable: the comment sweep marks it `unverified`, which the REVIEW sends to the developer,
  and the dead-code scan withholds its verdict on the symbols that file might reference.
- In this repository the five members that hit it end the line before with `;` (`impact-scope.ts` before
  `in_working_tree`, `check-branch.ts` and `check-secrets.ts` before each `in_git_repo` of their two
  interfaces); the parser reports only the first error of a file, so the second point of each file showed
  only after the first was fixed. The emitted bundle is identical with or without them. With them, the
  self-scan of 457 files reads every `src/` file; it still cannot read 12 test files, 9 with `typeof import`
  and 3 with `\x`. `dead-code-self-scan.test.ts` pins both: no `src/` file unreadable, and the exact list of
  the 12, so a file that becomes readable or unreadable changes the list on purpose. Measured: symbols left
  unknown 113 → 111, and "withheld a verdict" 47 → 45 symbols. A workaround in the engine is not done.

### `.github/workflows/ci.yml` (migrated in the #78 REVIEW)

- `npm run typecheck` runs before the build. vitest transpiles without checking types and `tsup` builds with
  `dts: false`, so neither `npm test` nor the build catches a call site missed by a signature change: it runs
  and returns the wrong shape. Before the build, a type error fails the cell early.
- `verify:dist` runs in one cell, ubuntu node 22, for cost, not for correctness: the bundle is
  byte-reproducible across OSes, as CONTRIBUTING describes under "The `rsct-mcp` binary ships prebuilt", and
  the other eight cells would repeat the same build. That was recorded in 2.5.0 (#34) for three bundles built
  on Windows; `dist/` holds eight bundles today, all tracked `100755`, plus the auditor's `.md`. Two causes
  of a failure on an identical build are documented: a CRLF file in tracked `src/`, which the `eol=lf` of
  `.gitattributes` keeps out unless bypassed, and a bundle whose index mode is not `100755` (CONTRIBUTING).
- `RSCT_REQUIRE_BASH=1` on `npm test` makes the bash lint's `bash -n` gate fail instead of skipping when a
  runner has no usable bash; all three runner images ship one (Git Bash on Windows). Other bash suites read
  it too (`block-smoke`, `section-reconcile`, `setup-claude-md`, `block-harness`), some to require `node`.
- `timeout-minutes: 60` per job, against the default of 360: twice the slowest cell of the 40 runs measured
  in the #78 research (29.0 min, Windows node 20; medians about 21–22 min on Windows, 8.5 on macOS, 3 on
  Ubuntu). It is checked again before 2.34.0. A macOS job cancelled after exactly 15 minutes with no step run
  ("The job was not acquired by Runner of type hosted even after multiple attempts") failed in the queue,
  not on this timeout; re-running the cancelled jobs is the answer.
- `matrix.include` with `wsl_sim: '1'` adds the key to the existing ubuntu node 22 cell, with no new cell and
  no new check name, and the other cells get an empty `RSCT_REQUIRE_WSL_SIM`. Why that cell: the next
  section.

### The simulated WSL in `tests/bash/script-install.test.ts` (#145)

- CI has no WSL and GitHub-hosted runners offer no WSL2, so the `--wsl` path runs inside a Linux namespace
  without root that looks like WSL to the scripts, which do not change. `unshare -r -m --propagation private`
  opens it. Inside, a file holding a WSL2 kernel release is bound over `/proc/sys/kernel/osrelease`; a
  read-only overlay lays a folder holding a `wslpath` stub over `/usr/bin` (`RSCT_WSLPATH` is fixed at
  `/usr/bin/wslpath`, and a bind mount needs a target that exists); a tmpfs on `/mnt` is an empty C: drive,
  with `/mnt/c/Users/u/bin` for the programs a case puts on the Windows side. `unshare --map-user --map-group`
  then gives the run the caller's own ids back, because as uid 0 npm and the scripts take other paths, and
  `env -i` runs the script with a fixed environment and `PATH`. After the run, still inside, it counts what
  appeared under `/mnt/c` outside that bin folder; every case expects nothing.
- The `wslpath` stub answers `-w` the way the scripts read it (`rsct_wslpath_side`): `/mnt/<letter>/…`
  becomes `<LETTER>:\…`, any other absolute path `\\wsl.localhost\Ubuntu\…`, anything else exits 1. A
  Windows program is modelled by its place under `/mnt/` or by an `MZ` header on the Linux side, the two
  things `rsct_tool_is_windows` checks. The `npm` stub of the companion cases also answers `npm prefix -g`
  with `npm_config_prefix`, because the `--wsl` destination check reads it.
- The cases skip outside Linux, inside a real WSL (where the refusal tests run instead), when the repository
  or the temporary folder is under `/mnt/` (the tmpfs would hide them), and when the namespace does not open.
  `RSCT_REQUIRE_WSL_SIM=1` (exactly `1`) turns that skip into a failure that shows the reason and the stderr
  of the probe. The ubuntu node 22 CI cell sets it, because node 20 and 22 are the required checks of the
  branch ruleset and node 24 is not, so every pull request and every push to `main` carries a WSL run. Ubuntu
  24.04 blocks unprivileged user namespaces through `kernel.apparmor_restrict_unprivileged_userns=1`
  (actions/runner-images#10443); the CI step sets it to 0 with `sudo` when the key exists and says so when
  it does not. `ubuntu-latest` is ubuntu-26.04 since the October–November 2026 migration, and that image
  restricts them too. In the first CI run of the cases (2026-12-30), the key existed there and the step set
  it, and the ten cases ran in the ubuntu node 22 cell; in the node 20 and node 24 cells, which skip the step
  on the same image, the namespace probe failed and the ten cases skipped (12 skipped in
  `script-install.test.ts` against 2).
- Measured on Linux (kernel 6.8, AppArmor restriction off): the ten cases take about 1.2 s. Each of these
  script mutations, applied alone, failed at least one case: the closing uninstall line without `--wsl`; no
  `wslpath` check; the PATH rebuild keeping the `/mnt/` folders; no `MZ` check; no destination check; the
  uninstall hint naming a bare `claude`; no `claude mcp remove`; the Windows `rsct-mcp` never noticed; an
  osrelease pattern that no longer matches. With the namespace probe forced to fail, the cases skip without
  the variable and the control case fails with it.
- What it is not: no Windows interop, no drvfs semantics on `/mnt`, no real `wslpath`, and no WSL1 or WSL2
  difference. A run inside a real WSL is still a manual step.

## How to contribute new decisions

- Firm premise: append under "Firm premises", sequential numbering.
- ADR: append at the end of the ADR section, sequential `ADR-NNN`. Never rewrite an
  existing ADR — record a revision as a new one and set the old one's **Status**.
- Anti-decision: append under "Anti-decisions", with the measurement that killed it.
- Chronological history lives in `git log`, not here. This file is current state.
