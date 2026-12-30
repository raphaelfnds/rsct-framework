# RSCT Framework

Operational implementation of the [RSCT Workflow Framework](https://medium.com/@raphael.fnds/rsct-workflow-framework-turning-ai-into-a-real-engineering-copilot-2f4a44bd7117) as governance protocols for AI-assisted engineering.

> **TL;DR** — RSCT turns an AI coding agent into a disciplined engineer. It reads
> your project's memory at the start of every session and is *mechanically*
> prevented — via a companion MCP server — from skipping the plan, committing
> without your OK, or drifting from your conventions. The cycle is
> **Research → Specification → Verification → Code → Test → Review**, with
> guardrails at every phase.

**Why it exists.** LLM coding agents are capable but undisciplined: they skip
plans, lose context between sessions, reuse stale authorizations, and quietly
drift from a project's standards. RSCT addresses this at two layers:

- a **passive** layer — project memory + the §0–§M rules in `CLAUDE.md` that the
  agent reads at session start;
- a **mechanical** layer — `rsct-mcp`, an MCP server that *enforces* the rules
  (authorization gates, phase machine, branch protection) instead of trusting
  the model to follow them.

## What this is

A file structure that turns RSCT theory into concrete AI behavior rules for real projects.

**Built for Claude Code.** The framework relies on Claude Code's native
behavior of reading `CLAUDE.md` and per-project memory entries at session
start. Other AI tools (Cursor, Copilot, Codex) do not currently load
`CLAUDE.md` automatically — supporting them with auto-generated
`.cursorrules` and `.github/copilot-instructions.md` is planned for a future release.

```
Research → Specification → Verification → Code → Test → Review
```

Each phase has guardrails that prevent common AI failure modes:
scope creep, missing reversibility, skipped tests, accidental commits.
The **Verification** phase (V) shipped in M3 (`v0.3.0`) — it runs
between spec-approval and code-edit, walking reverse dependencies +
running a four-category checklist (gap / breakage / redundancy /
forgotten) against the project's institutional context. Tier table:
trivial+small skip V; standard+complex run V. The **Review** phase
(code and tests reviewed together, after Test) is mandatory at every tier since
2.11.0: `rsct_request_commit` refuses code that no completed review stamped, on
every authorization path. The review removes every comment from the touched
files — a measured fact moves to the decisions file first — and anything it
cannot verify goes to a dialog only the dev answers. There is no flag to skip it.

Both phases **bind on their findings**: every finding raised needs a
decision (`block` / `address-now` / `capture-as-issue` / `defer` /
`accept`) before the phase closes, and `block` aborts it. Answering an id
the phase never raised is refused. V's findings come from its checklist;
the Review's are the ones the agent declares, so that half is a
commitment the agent makes rather than one the machine can impose.

**Decisions bound to code (2.26.0).** A decision or anti-decision can name the
files it governs with an `**Applies to**: <glob>, <glob>` line: V lists it when a
plan declares those paths, and the Review dialog when a change touches them. It
only adds visibility; a decision without the line still applies everywhere.

**Roadmap and requirements (2.29.0).** Every project has `documentation/roadmap.md`
(vision, out of scope and numbered items) and `documentation/requirements.md`
(functional and non-functional, each with how it is checked). Every plan above the
trivial tier is written to `plan_<slug>.md` before the spec phase closes, and names
the roadmap item it advances or completes, or says it is outside the roadmap and why.
A merge, a rebase, a squash and a push to a protected branch are refused when the
roadmap was not updated to match. A merge done on GitHub is not seen by RSCT. See
ADR-054 in [docs/decisions.md](docs/decisions.md).

**Impact docs bound to code (2.27.0).** The impact files you write in
`documentation/impact/` can carry the same line, and V reads them at HEAD and in
the working tree, so deleting one does not hide it. Each planned file counts every
file the import walk finds importing it, even one shared with another planned
file, and `rsct_get_topology` with `impact: true` shows those importers and the
impact docs outside a phase.

**The auditor (#166).** A second model, one you choose, can check the agent's work
before a phase closes. A project turns it on with `"auditor": { "enabled": true }` in
`.rsct.json` (`/rsct-setup` asks once); `tiers` picks the tiers it covers (`small`,
`standard` and `complex` by default), `local_only` accepts only a model on `localhost`
or on a host marked as local (which can be another machine on your network), and
`require_eval` only a model that passed the evaluation set. Both apply only to the auditor
set up on the machine: when it is refused for them, the role falls to the `rsct-auditor`
subagent, and the package goes to the model of your Claude Code session. Each machine points at the
model in the developer's own terminal with `rsct-mcp auditor set` (an OpenAI-compatible
API, which a server on your machine can serve, or the Anthropic API), and the first time RSCT uses that
configuration a dialog asks you to approve it. `rsct-mcp auditor test` checks the
connection with a fixed request and no project data, and `rsct-mcp auditor eval`
measures the model on the public cases of the evaluation set built into RSCT, which
`require_eval` needs. With it on, in the tiers it covers, V, T and REVIEW close only with a verdict of their role (from the auditor or, when it cannot run, from
the fallbacks below), and a merge, a push to a protected branch (to another branch, only for a plan with no open items), and a rebase or squash of a protected branch need its acceptance of each
plan whose commits they bring. Only you release a rejection, in a dialog:
`rsct_auditor_release` for a phase, the dialog of the merge, push or rebase for an
acceptance. What leaves the machine: the project documents (roadmap, requirements, decisions, architecture, business rules,
anti-decisions, `CONVENTIONS.md`), the universe's governance and `contracts.json` (the Notion text when governance lives there), the plan and the
change (with the project memory on, also the recorded facts that match it), values that look like credentials masked,
to the address you configured ([full list](SECURITY.md#network-behaviour)). When the auditor cannot run, the
`rsct-auditor` subagent of Claude Code and then the agent's own review take the role,
said as such. See
[the auditor on this machine](mcp-server/README.md#the-auditor-on-this-machine--rsct-mcp-auditor-166)
and ADR-062 to ADR-065 in [docs/decisions.md](docs/decisions.md).

## Documentation

The end-user guides live in [`docs/`](docs/):

- **[Getting started](docs/getting-started.md)** — prerequisites, install,
  restart, `/rsct-setup`, and a 5-minute first-project walkthrough (the
  single-repo happy path).
- **[Command reference](docs/commands.md)** — a per-command manual for all four
  slash commands.
- **[Multi-repo & contracts](docs/multi-repo.md)** — the T2 layer: topology
  modes, the org universe, contracts & surfaces, producer-vs-consumer, and a
  step-by-step multi-repo walkthrough.
- **[Troubleshooting](docs/troubleshooting.md)** — common failures and fixes.

The companion server's tool-by-tool reference is in
[`mcp-server/README.md`](mcp-server/README.md).

## Installation

One-time, per machine. Installs runtime files to `~/.rsct/`, registers
Claude Code slash commands at `~/.claude/commands/rsct-*.md`, and — unless you
skip it — copies the `rsct-mcp` companion into `~/.rsct/mcp-server` and links the
global `rsct-mcp` command to that copy. What runs is the copy, never the clone: to
update, `git pull` and run the installer again.

This installer, run from a clone, is the only way the companion is distributed. It is
**not on npm**: a registry package named `rsct-mcp` is not this project's — see
[SECURITY.md](SECURITY.md#rsct-mcp-is-not-distributed-through-npm).

> ⚠️ **On Windows: open Git Bash, not PowerShell, and not WSL** — unless
> your Claude Code itself runs inside WSL (see below).
>
> The install/uninstall scripts are POSIX shell. PowerShell can invoke
> `bash`, but Windows ships with several different `bash` binaries
> (Git Bash, WSL bash, Cygwin) and they mount Windows drives at
> different paths (`/c/...` vs `/mnt/c/...`). By default the scripts
> refuse to run under WSL because that would install to
> `/home/<user>/.rsct/`, which Claude Code on the Windows side does not read.
>
> Open **Git Bash** from the Start menu (or right-click a folder →
> "Git Bash Here") and run the commands below from there. The prompt
> will look like `MINGW64` followed by your path.
>
> **Claude Code inside WSL.** If you run Claude Code from a WSL distro
> (its CLI installed inside that distro), install from a shell in that
> distro with `bash scripts/install.sh --wsl`, and uninstall with
> `bash scripts/uninstall-framework.sh --wsl`. The installer needs Claude
> Code's CLI installed inside WSL, and node and npm there for the companion
> (without them only the companion is skipped). With `--wsl` the scripts drop every
> Windows-side folder from PATH, stop if `node`, `npm` or `claude` is still a
> Windows program, and stop before writing or removing anything when a folder
> they would touch (`~/.rsct`, `~/.claude/commands`, Claude Code's config file and folder,
> npm's global folder) is on the Windows side (`/mnt/c/...`) or cannot be
> checked. A Windows install, if you also have one, is not touched. `--wsl`
> outside WSL stops. The limits are listed in ADR-032
> ([docs/decisions.md](docs/decisions.md)).
>
> This applies to the install and uninstall scripts above. If you are
> *contributing* to the framework, Git Bash matters for the test suite
> too — but there the harness locates it for you, from whichever shell
> you start. See [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
git clone https://github.com/raphaelfnds/rsct-framework ~/dev/rsct-framework
cd ~/dev/rsct-framework
bash scripts/install.sh
```

> ⚠️ **Restart your IDE / Claude Code after install.**
> Slash commands are loaded at IDE startup. New `rsct-*` commands installed
> while the IDE is running will not appear in the chat autocomplete until
> you fully close and reopen the VSCode/Claude Code window. If you type
> `/rsct-setup` and see *"No matching commands"*, that's the symptom —
> restart fixes it.

After install (and restart), four slash commands are available in **any**
project on this machine — no path needed.

### Unattended / non-interactive install (CI, provisioning)

Both `install.sh` and `uninstall-framework.sh` accept a non-interactive mode:

```bash
# Framework files only — no prompts, no rsct-mcp companion, no global side effects:
RSCT_ASSUME_YES=1 RSCT_SKIP_MCP=1 bash scripts/install.sh
# equivalently: bash scripts/install.sh --yes --skip-mcp
```

- `RSCT_ASSUME_YES=1` (or `--yes` / `-y`) — answer every prompt with its default.
- `RSCT_SKIP_MCP=1` (or `--skip-mcp`) — skip the rsct-mcp companion entirely
  (no copy into `~/.rsct/mcp-server`, no global `npm install -g`, no
  `claude mcp add`; a companion already installed is left as it is). Omit it and the companion is
  always **installed** globally without prompting; whether it is also
  **registered** depends on `~/.rsct/mcp-scope` (#71):

  | Recorded scope | What an unattended run does |
  |---|---|
  | `user`, or no marker at all | runs `claude mcp add rsct rsct-mcp --scope user`, verifies it landed, and records `user` only if it did |
  | `project`, **no** user-scope entry present | records `project` — `/rsct-setup` writes and approves the `.mcp.json` in each project later |
  | `project`, **with** a user-scope entry present | **removes nothing and rewrites nothing.** Removing it would de-register every project on the machine unattended; recording `user` would destroy a deliberate `project`. Re-run interactively to switch. |
  | `skip` (legacy) | registers nothing, marker left as `skip` |
  | an unreadable marker | registers nothing until you pick from the menu |

  Because `~/.rsct/` survives `/rsct-uninstall` and gets copied between machines,
  an imaged or inherited home carries its scope with it — and an inherited
  `project` marker now also means `/rsct-setup` will create a `.mcp.json` in
  every project you run it in. To force a deterministic first-install default in
  a provisioning script, delete the marker first: `rm -f ~/.rsct/mcp-scope`.

The same flags work for `uninstall-framework.sh` (`--skip-mcp` there leaves the
global companion, its files in `~/.rsct/mcp-server` and any user-scope
registration untouched). Both scripts also take `--wsl`, for a Claude Code that
runs inside WSL (see the Windows note above).

The uninstaller finds a user-scope registration in the file Claude Code uses
(`$CLAUDE_CONFIG_DIR/.claude.json` when that is set, otherwise `.claude.json` in
your home folder), removes it with `claude mcp remove rsct --scope user`, and
re-reads the file to confirm. When it cannot remove it (no `claude` on PATH, or the
entry is still there afterwards), it names the file and how to remove the entry, and its
closing line says the registration is still in place — as it also does when you keep it
(answering `n`, or `--skip-mcp`). When the file can no longer be read after the removal,
the closing line says the removal is not confirmed. Detection needs node;
without it the closing line says the registration was not checked.

Under `--wsl`, a run where the Windows `rsct-mcp` still comes first on PATH
installs the companion inside WSL but registers nothing and leaves the recorded
scope as it was, whatever the table above says; the message names the folder to
put first.

### Registering rsct-mcp with Claude Code

The install script (`scripts/install.sh`) asks where to register the
MCP server during the install run. It is a **binary** choice:

| Choice | What actually happens | Where to use |
|---|---|---|
| **1. Solo developer — user scope** *(recommended)* | `claude mcp add rsct rsct-mcp --scope user`, then **verified** in the host config before the choice is recorded | One-time per machine. `mcp__rsct__rsct_*` tools become available in every project after IDE restart. |
| **2. Team — project scope** | asks to remove the user-scope entry (it would mask project scope everywhere), then `/rsct-setup` writes **and approves** a `.mcp.json` in each project | Commit the `.mcp.json` so teammates pick it up. Teammates should pick **[2]** as well. |

**`[3] Skip` was removed in #73.** A scope you never register is not a scope,
and the old menu recorded a `[2]` choice that never took effect. A `skip`
already written to `~/.rsct/mcp-scope` by an older release is **still read**: it
resolves to the documented default **[1]** for the menu, and an unattended run
(`RSCT_ASSUME_YES`) registers **nothing** and leaves the marker alone.

Your choice is recorded in `~/.rsct/mcp-scope`, and since #73 it records what is
**true on the machine**, not what was asked for — if the user-scope entry
survives (you declined the removal, or the CLI failed), the marker says `user`.
Pressing **Enter** takes **[1]** on a first install, or **whatever the marker
records** on any later run (#71), so re-installing never silently resets a
`project` choice.

### Manual steps the install can never automate

| Step | When |
|---|---|
| **Restart IDE / Claude Code** | After install, **and** after any `claude mcp add/remove`, **and** after `/rsct-uninstall` in a project. Slash commands + MCP registrations load at IDE startup, and a session keeps the hooks it read then: once the uninstall deletes the guard scripts, it refuses terminal commands, edits and Notion tools until the restart. |
| **`/rsct-setup` inside each project** | Once per project, to write `CLAUDE.md`, `documentation/`, memory entries, and the enforcement hooks (SessionStart sanitizer + PreToolUse edit-scope, terminal and Notion governance guards), plus, when the project turns the auditor on, the `rsct-auditor` subagent and its three hooks. |

For the typical solo-dev path: `bash scripts/install.sh` → choose User
scope → restart Claude Code → run `/rsct-setup` in each project.
Three steps, one restart.

### Project scope detail (when to use option 2)

When you pick **Project scope** during install, the installer records the
choice in `~/.rsct/mcp-scope`. The next time you run **`/rsct-setup` in a
project**, it AUTOMATICALLY creates / updates a committable `.mcp.json` in that
project root (CAP-48) — no manual step needed. The installer also **reads** the
marker on every later run and offers it as the menu default, so re-installing
and pressing Enter keeps the scope you chose instead of resetting it to
user scope (#71). You can still register manually
with `claude mcp add rsct rsct-mcp --scope project`. Either path writes:

1. **`.mcp.json` in the project root**:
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
   No hardcoded path and no `${workspaceFolder}` placeholder — the server
   auto-detects the project root (its cwd, or `CLAUDE_PROJECT_DIR` which Claude
   Code sets). That keeps the committed file portable across every teammate's
   checkout (nothing machine-specific). Each teammate still needs `rsct-mcp`
   installed (the binary on PATH) for it to connect — see **Team onboarding**
   below.

   > **CAP-49:** an earlier version wrote `args: ["--project-root",
   > "${workspaceFolder}"]`. Claude Code does **not** expand that placeholder,
   > so the server received it literally and reported `rsct_installed: false`.
   > Re-running `/rsct-setup` auto-migrates a committed file that still carries
   > it back to `args: []`.

2. **Should you commit `.mcp.json`?** YES if you want your team to
   share the config — add it to git:
   ```bash
   git add .mcp.json && git commit -m "chore: register rsct-mcp project scope"
   ```
   Teammates who pull will pick up the registration automatically on
   their next Claude Code session (after restart). If you keep it
   uncommitted (or `.gitignore` it), the registration is local to
   your clone only.

3. **Approval — the step that used to be missing from these docs.** A project
   `.mcp.json` does **not** spawn until that project has approved it. Until
   then `claude mcp list` reports:
   ```
   rsct: rsct-mcp - ⏸ Pending approval (run `claude` to approve)
   ```
   `/rsct-setup` now does this for you: it writes
   `<project>/.claude/settings.local.json` with
   `"enabledMcpjsonServers": ["rsct"]`. That file is **per-developer** — the
   RSCT `.gitignore` block ignores it, so the approval never travels with the
   repo. Each teammate approves on their own machine, either by running
   `/rsct-setup` or by answering the prompt Claude Code shows on first open.

   If you previously answered **no** to that prompt, the refusal is recorded in
   `disabledMcpjsonServers` and **wins** over any approval. `/rsct-setup` will
   not override it — remove the entry yourself if you change your mind.

4. **Verify the registration:**
   ```bash
   claude mcp list
   # Expect a line like:
   #   rsct: rsct-mcp - ✓ Connected
   ```
   Run this from inside the project directory (so the project scope
   is picked up). If `rsct` does not appear, the `.mcp.json` is
   missing, malformed, or the `rsct-mcp` binary is not on PATH. If it appears
   as **⏸ Pending approval**, see step 3.

5. **User scope MASKS project scope — they do not coexist.** If you have both
   `~/.claude.json` `mcpServers.rsct` (user scope) AND
   `<project>/.mcp.json` `mcpServers.rsct` (project scope), the **user-scope
   entry wins**, in that project too. Measured with two distinguishable
   processes: only the user-scope one is ever spawned, and the project entry
   never executes. Approving the project entry does not change it.

   > Earlier releases of this README claimed the opposite ("Claude Code uses
   > the project-scope entry for that project only"). That was wrong, and it
   > contradicted both the `CHANGELOG.md` CAP-47 entry and the installer's own
   > warning. Corrected in #73.

   So project scope is only *effective* on a machine with **no** user-scope
   `rsct` entry. Choosing **[2]** in the installer now offers to remove it for
   you — see [Installation](#installation).

6. **Remove project scope later:** `/rsct-uninstall` scrubs **both** halves
   automatically — the `rsct` entry from `.mcp.json`, and the `rsct` approval
   from `.claude/settings.local.json`. Both by key/value, preserving anything
   else in either file, and each file is removed only if it held nothing but
   the RSCT entry. A refusal you recorded in `disabledMcpjsonServers` is left
   alone. Or do it manually:
   ```bash
   claude mcp remove rsct --scope project
   # then commit the removed .mcp.json change if it was tracked
   # (the approval is local and gitignored — nothing to commit there)
   ```

7. **Troubleshooting** — if `rsct_*` tools do not appear after IDE
   restart:
   - Check `~/.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json` when that is
     set) and `<project>/.mcp.json` for the `rsct` entry (both are JSON,
     editable by hand if needed).
   - If `claude mcp list` says **⏸ Pending approval**, the project has not
     approved the entry — see step 3. Re-run `/rsct-setup`, or answer the
     prompt Claude Code shows on first open.
   - Confirm the binary: `where rsct-mcp` (Windows) or `which rsct-mcp`
     (macOS/Linux) should print a path.
   - Confirm the boot smoke: `cmd /c "rsct-mcp < NUL"` (PowerShell)
     or `rsct-mcp < /dev/null` (Git Bash / macOS / Linux) should
     print the ready log on stderr.
   - Fully close all Claude Code windows + reopen. Slash commands +
     MCP registrations load at IDE startup only.

**Team onboarding — the `.mcp.json` shares the *registration*, not the
*binary*.** The committed `.mcp.json` only points Claude Code at the `rsct-mcp`
command; the binary itself must exist on each machine's PATH. So:

- **First dev (owner):** install with **[2] Team — project scope**, run
  `/rsct-setup`, commit `.mcp.json` (plus `CLAUDE.md`, `documentation/`).
- **Every other teammate:** clone (they get `.mcp.json` from git), then run the
  installer to get the `rsct-mcp` binary and pick **[2]** as well.

  > **This changed in #73.** The old advice was to pick `[3] Skip`, on the
  > reasoning that the registration had already arrived via git. That was
  > wrong twice over: `[3]` no longer exists, and picking `[1]` instead would
  > add a **user-scope** entry that *masks* the committed `.mcp.json` in every
  > repo — the team's shared registration would silently never run. `[2]` is
  > the only correct answer on a teammate's machine.

  Picking `[2]` also lets the installer offer to remove a user-scope entry they
  may already have from a solo install. Then **restart Claude Code**, and the
  project's `.mcp.json` is approved either by `/rsct-setup` or by the prompt
  Claude Code shows on first open → connected.

So: the binary is per-machine (everyone installs it), the **registration** is
shared via git, and the **approval** is per-developer and never committed.

To uninstall the framework from the machine (different from removing RSCT
from a project):
```bash
bash scripts/uninstall-framework.sh
```
(That script also offers to remove the global `rsct-mcp` install — keep it and
its files stay in `~/.rsct/mcp-server` — and walks you through the per-project
`claude mcp remove rsct` step.)

### Windows line endings (the `LF will be replaced by CRLF` warning)

On Windows with `core.autocrlf=true` (Git for Windows' default), `git`
prints `warning: LF will be replaced by CRLF` for every artifact
`/rsct-setup` generates (`CLAUDE.md`, `.rsct.json`, `documentation/`,
memory entries). **This is harmless** — RSCT idempotency never depends on
the on-disk line ending: every SHA the framework computes strips `\r`
first (`tr -d '\r'`), so a CRLF round-trip never flips a file from SKIP
to a spurious UPDATE.

If you'd rather silence the warning, add a `.gitattributes` in the
project root pinning the RSCT artifacts to LF:

```gitattributes
# RSCT-generated artifacts — keep LF so the framework's SHA markers stay stable
CLAUDE.md            text eol=lf
.rsct.json           text eol=lf
documentation/**     text eol=lf
```

This is optional and `/rsct-setup` never writes it for you (it won't
touch a file the dev owns) — add it yourself if the warnings bother you.

## How to use

After installation, from inside any project on the machine. The stubs below are
quickstarts — the full per-command manual (preconditions, outputs, consent
gates, recovery) is in **[`docs/commands.md`](docs/commands.md)**.

### New project (no existing CLAUDE.md)
```
/rsct-setup
```
Creates CLAUDE.md, documentation/ structure and memory entries from scratch.

### Existing project (update)
```
/rsct-setup
```
Same command — detects what exists and only adds what is missing.

### Create/adjust the org universe and/or link this project — `/rsct-universe`
```
/rsct-universe
```
One idempotent command that detects the current state and does the right thing:

- **No universe yet** → bootstraps a skeleton universe repository (`CLAUDE.md` §0,
  `docs/governance/` — LGPD/DNS/naming/retention, `docs/diagrams/` `.drawio`
  placeholders, `applications/`, `hosts/`) in a folder you confirm, by default
  `~/projetos/<org>-universe/` (an existing one is also looked for under `~/projects/`,
  `~/dev/` and `~/workspace/`),
  **and links this project to it in the same run** — one command takes
  you from nothing to linked. In a folder where `/rsct-setup` never ran, it creates the
  universe and stops before the link. Templates carry TODO placeholders you fill as the
  org grows. It asks where the org's governance lives: in the universe (the default) or
  [in Notion](docs/multi-repo.md#governance-in-notion), where directors and managers edit it.
- **Universe exists but this project isn't linked** → adds the
  `## 0. Canonical architectural source` section to `CLAUDE.md`, pointing at it.
- **Inside the universe repo** → adjusts/refreshes the skeleton (adds only
  what's missing), and changes where the governance lives.
- **Already linked** → refreshes the link.

> Replaces the older `/rsct-init-universe` and `/rsct-canonical-source`
> commands, which are **removed on upgrade** (their engine prompts live on
> internally). Only `/rsct-universe` appears to you.

### Universe app registration

Once a project is linked to a universe (via `/rsct-universe`), re-running
`/rsct-setup` offers to **register this app in the universe** (consent-gated): it
renders an app README into `applications/<app>/` and appends the app to the
universe's `registered_apps[]` index. It writes only to the universe repo and never
commits or pushes there — you review and commit those changes yourself.

From then on, `rsct_status` and `rsct_load_context` surface a `universe` block
describing the universe and whether this app is registered, and emit a one-line hint
to register it when it is not yet linked. See
[the `universe` block](mcp-server/README.md#the-universe-block) for the field/state
reference.

> **Multi-repo org?** Topology modes, contracts & surfaces, the producer-vs-consumer
> gate, and which session edits which repo are covered in
> **[`docs/multi-repo.md`](docs/multi-repo.md)**.

### Uninstall RSCT from a project
```
/rsct-uninstall
```
Reverses what `/rsct-setup` and `/rsct-universe` created or modified in the
project, and lists, before you say OK, everything it keeps on purpose. Documentation
and memory files you edited are detected by SHA256 and left to your decision. In
`CLAUDE.md`, your text outside the RSCT markers stays; a framework section goes
whole, with any edit you made inside it (the report says so, and says whether git
has a copy); the file itself is deleted only when git proves setup created it. State
that a linked worktree or a monorepo package shares with its repository is named in
the report and never removed. Supports full uninstall and selective scopes
(memory-only, specific rules, docs-only, etc.).

### Clean-code sweep
```
/rsct-clean-code
```
A **read-only, advisory** sweep (by module, or the whole repo if small) through
three lenses — **duplication / centralization** (several implementations of the
same thing that could collapse into one), **scalability** risks, and **dependency
hygiene** (pinned-version drift / loose ranges, reported offline only). It
**debates** each finding with you (code may be that way for a real business
reason) and proposes keep / refactor / defer — it never mutates on its own; any
change goes back through the plan cycle. The same duplication/centralization lens
is also folded into `/rsct-setup`'s §B Research so it surfaces during normal
planning.

### Invoking the prompts directly (without install)

If you prefer not to install — useful for one-off use or testing — you can
invoke each prompt by its path in the cloned framework:
```
@/path/to/rsct-framework/prompts/01-setup.md
@/path/to/rsct-framework/prompts/06-universe.md
@/path/to/rsct-framework/prompts/03-uninstall.md
@/path/to/rsct-framework/prompts/05-clean-code.md
```

## First project walkthrough (5 minutes)

After install, try the framework on a sandbox project before pointing it
at production code. The walkthrough below is the smell test — if any
step doesn't behave as described, that's a bug worth filing.

1. **Make a sandbox repo:**
   ```bash
   mkdir -p ~/tmp/rsct-trial && cd ~/tmp/rsct-trial
   git init -b main && echo "# trial" > README.md && git add . && git commit -m "init"
   ```
2. **Open it in Claude Code** (or VSCode with Claude Code). If you
   just installed in this session, fully restart — slash commands load
   at IDE startup.
3. **Run `/rsct-setup`** in the Claude chat. Expect:
   - 5–10 discovery questions about your stack (Phase 3).
   - A structured plan you must approve (Phase 3) before any file is
     written.
   - Created: `CLAUDE.md`, `documentation/`, memory entries under
     `~/.claude/projects/<project>/memory/` (in your home folder, not in the
     repository), `.rsct.json`, and
     `.claude/settings.json` with the SessionStart sanitizer hook, the
     PreToolUse edit-scope guard, the PreToolUse terminal guard and the
     PreToolUse Notion governance guard wired up
     (if you opted in to `rsct-mcp` during setup — recommended).
   - Asked once, with `rsct-mcp`: whether to turn on the project memory and the
     auditor. The answers go in `.rsct.json`, a "no" included. With the auditor on,
     setup also writes `.claude/agents/rsct-auditor.md` and three more hooks; if
     the next audited phase does not find the subagent, or a notice says the
     auditor subagent failed, declared by the agent (`no_caller` in the audit
     log), restart Claude Code.
4. **Ask Claude to commit** something. Expected behavior:
   - A `git commit` (or `push`, `merge`, `rebase`, `cherry-pick`, `revert`,
     `am`, `gh pr merge`) run from Claude's terminal — the Bash, PowerShell or
     Monitor tool — is refused by the terminal guard, which names the RSCT
     tool to call instead (a PR you merge yourself, on GitHub). You can still
     run any of them yourself, in your own
     terminal. Without `rsct-mcp`, the rules in `CLAUDE.md` ask Claude for a
     §C reauthorization instead.
   - The same guard refuses commands that change a database — a client
     statement that writes, a migration, seed, reset or wipe, `docker compose
     down -v` — and, in a Laravel project whose `phpunit.xml` does not force a
     disposable test database, the test run. You run those yourself;
     `database_guard: false` in `.rsct.json` switches these rules off, and
     `database_test_guard: false` only the Laravel check.
   - With `rsct-mcp` installed: Claude proposes
     `mcp__rsct__rsct_request_commit` instead. Every commit pops a native OS
     dialog to confirm out-of-band before it lands — with no dialog channel the
     commit is refused — unless the dev has minted a plan-scoped batch token
     (`rsct_plan_authorize`) for a plan with two or more phases, valid 8 hours at
     most from that approval. Push, merge and rebase always show their own
     dialog. Each dialog lists the hooks and configured programs git will run
     inside the operation, marking what is new since your last approval.
     Audit trail goes to `.rsct/audit.log`.
   - Claude's editor tools cannot change git folders, git configuration,
     any `.rsct/` folder (the one in your home holds the installed server),
     the `rsct-mcp` launchers, `.mcp.json`, `.claude.json`, hooks or keys that
     run commands in `.claude/settings*.json` (or in the folder
     `CLAUDE_CONFIG_DIR` names), hooks and `!` lines in skills, commands and
     agents, or an agent's MCP servers: those are your own edits.
5. **Reverse it.** `/rsct-uninstall` removes what the framework added to
   *this project* and lists what it keeps (markers find the framework text; SHA256
   finds your edits to documentation and memory files). Then
   `bash ~/dev/rsct-framework/scripts/uninstall-framework.sh` removes
   the framework from your machine (slash commands + `~/.rsct/`; the companion
   in `~/.rsct/mcp-server` goes too unless you choose to keep it). That includes
   `~/.rsct/keys/` — the Notion key, the auditor's configuration and its
   approvals — which the script names before you confirm and, under `--yes`,
   deletes without asking: copy them elsewhere first if you still need them.

You can also invoke the prompts directly without installing — see
[Invoking the prompts directly](#invoking-the-prompts-directly-without-install)
above. That mode is useful for kicking the tires before committing
to a machine-wide install.

## How reversibility works

Every artifact created or modified by RSCT is marked, so it can be removed cleanly:

| Artifact | Marker | What `03-uninstall.md` does |
|---|---|---|
| Sections in `CLAUDE.md` | `<!-- RSCT-§X-BEGIN v=1.0.0 source=... sha256-body=... -->` ... `<!-- RSCT-§X-END -->` | Excises by marker pair at column 1, preserves surrounding content, refuses a nested or unclosed pair. A section whose `source=` says the body is your text (`migrated-from-ptbr-preserved`, `hand-merged`) keeps its body; a framework section goes whole, edits included. The body hash lets `/rsct-setup` refresh a section whose rule changed while provably preserving one you edited |
| Canonical source section | `<!-- RSCT-CANONICAL-SOURCE-BEGIN ... -->` ... `<!-- RSCT-CANONICAL-SOURCE-END -->` | Same — clean excision |
| Canonical source slot (unfilled placeholder) | `<!-- RSCT-CANONICAL-SOURCE-SLOT-BEGIN ... -->` ... `<!-- RSCT-CANONICAL-SOURCE-SLOT-END -->` | Excised with the sections. Present only while the project is not linked to a universe; `/rsct-universe` replaces it in place |
| `CLAUDE.md` header lines and conventions pointer | `<!-- RSCT_VERSION: … -->`, `<!-- RSCT_APP: … -->`, `<!-- Generated by RSCT Framework … -->`; `<!-- RSCT-CONVENTIONS-REF -->` … `<!-- /RSCT-CONVENTIONS-REF -->` | Removed once no section is left; an edited pointer is kept |
| The `CLAUDE.md` file itself | `install.setup_commit_sha_before` in `.rsct.json` | Deleted only when git shows setup created it (no `CLAUDE.md` at that commit, or one with only framework text) and only framework text is left; restore offered when an older CREATE replaced your file; otherwise kept. A symlinked `CLAUDE.md` is never changed |
| Files in `documentation/` | First line: `<!-- RSCT-GENERATED v=1.0.0 created=<date> sha256-body=<hex> -->` | Computes SHA of current body; if matches → safe delete; if differs → asks dev |
| Memory entries | Same marker format | Same SHA256-based protection |
| `.rsct.json` | The `install` block itself is the marker | Always safe to delete |
| `.gitignore` block | `# RSCT-BEGIN … source=01-setup.md/4.4b` … `# RSCT-END` | Excised; a kept `.rsct/audit.log` gets a `.rsct/.gitignore` so it stays out of git |
| Hooks in `.claude/settings.json` and `.claude/settings.local.json` | The `.rsct/scripts/<name>.js` path in the hook's command | The three guards and, when installed, the auditor's three hooks are removed from both files; the sanitizer from `settings.json`, unless you choose to keep it; your own hooks stay |
| `Read(~/.rsct/keys/**)` in `permissions.deny` | The exact value | Removed by value; `deny` and `permissions` go only when nothing else is left in them |
| `.claude/agents/rsct-auditor.md` (auditor on) | The `rsct_version:` line in its front matter, plus a text an RSCT version shipped | Removed only when both hold; an edited copy, one RSCT did not write, or a link is kept and named |
| The `rsct` entry in `.mcp.json` and its approval in `.claude/settings.local.json` | The `rsct` key under `mcpServers`; the `rsct` value in `enabledMcpjsonServers` | Removed by key and by value; each file goes only when nothing else is left; a refusal in `disabledMcpjsonServers` stays |
| State in `.rsct/` | file names (`audit.log`, `approvals-seen.json`, `phase-state.json`, `scripts/`, `reports/`, `memory/`, `auditor/`) | Removed, except the audit log (kept by default), the session records (always kept) and `approvals-seen.json` and `auditor/` while linked worktrees use them; in a linked worktree or a monorepo package the repository-wide part is named, never removed |
| Pre-setup PT-BR content in `CLAUDE.md` | `install.setup_commit_sha_before` in `.rsct.json` | Offers `git checkout <SHA> -- CLAUDE.md` to restore |

The setup commit captured in `setup_commit_sha_before` IS the backup —
no separate backup files needed.

## Repository structure

```
rsct-framework/                    # dev/source — version controlled in git
├── README.md
├── scripts/
│   ├── install.sh                 # copy framework + companion to ~/.rsct/, register slash commands
│   ├── uninstall-framework.sh     # remove ~/.rsct/ + slash commands (machine-level); asks about the companion
│   └── rsct-lib.sh                # functions both scripts share (the --wsl checks, the Claude Code config path)
├── prompts/
│   ├── 01-setup.md                # main: setup or update project
│   ├── 02-canonical-source.md     # internal engine (link project), invoked by 06-universe.md
│   ├── 03-uninstall.md            # reverse setup in a project (full or selective)
│   ├── 04-init-universe.md        # internal engine (create/adjust universe), invoked by 06-universe.md
│   ├── 05-clean-code.md           # sweep duplication/scalability/dep updates; route via cycle
│   └── 06-universe.md             # unified /rsct-universe dispatcher (routes to 02 + 04)
├── rules/                         # individual rule files (inserted into CLAUDE.md)
│   ├── 0-session-bootstrap.md
│   ├── A-bug-mode.md
│   ├── B-architect-plan.md
│   ├── C-reauthorize.md
│   ├── D-branch-protection.md
│   ├── E-secrets-leak.md
│   ├── F-state-reversibility.md
│   ├── G-testing.md
│   ├── H-adr-learning.md
│   ├── I-critical-review.md       # §I–§M: conduct rules, each one can be switched off
│   ├── J-short-answers.md
│   ├── K-questions-in-chat.md
│   ├── L-verify-before-claiming.md
│   └── M-rsct-reference.md
├── memory-templates/              # memory entries for the governance rules (with marker)
├── doc-templates/                 # per-project documentation/ templates
│   ├── CLAUDE.md.template
│   ├── architecture.md.template
│   ├── decisions.md.template
│   ├── roadmap.md.template
│   ├── requirements.md.template
│   ├── CONVENTIONS.md.template      # optional project-root CONVENTIONS.md (prescriptive coding standards; dev-owned)
│   ├── documentation-index.md.template
│   ├── setupdeveloper.md.template
│   ├── rsct.json.template
│   ├── tests-readme.md.template
│   ├── modules/_module.md.template
│   └── impact/
│       ├── README.md.template
│       └── _impact.md.template
├── universe-templates/            # per-organization universe templates
│   ├── CLAUDE.md.template
│   ├── README.md.template
│   ├── universe.json.template
│   ├── docs/
│   │   ├── INDEX.md.template
│   │   ├── governance/ (5 templates + retention README)
│   │   └── diagrams/README.md.template
│   ├── applications/ (README + _app.md.template)
│   └── hosts/ (README + _host.md.template)
└── examples/
    ├── java-spring/               # partly filled example for Java/Spring stack
    └── react-ts/                  # planned example, not filled yet
```

After running `scripts/install.sh`, the runtime layout on the machine is:

```
~/.rsct/                           # active installation — read by Claude Code
├── VERSION
├── VERSION-CODE                   # rsct-mcp code version — the second axis the
│                                  #   installer reports, so a code-only change
│                                  #   cannot hide behind an unchanged protocol version
├── mcp-scope                      # user | project (skip = legacy, still read) — records what is
│                                  #   EFFECTIVE on the machine (#73), not what was asked
│                                  #   for. Read by /rsct-setup AND by install.sh on every
│                                  #   later run, which offers it as the menu default (#71)
├── update-check.json              # release-check cache: consent, declined releases,
│                                  #   last check. Machine-global; NOT removed by
│                                  #   /rsct-uninstall (it records your choices)
├── mcp-server/                    # the rsct-mcp companion: package.json plus what its
│                                  #   `files` field lists (dist/, grammars/, …). The global
│                                  #   `rsct-mcp` command is an npm link to THIS folder, so
│                                  #   the clone is not what runs. Kept by the uninstaller
│                                  #   for as long as you keep the companion
├── keys/                          # created when RSCT first stores a key or an auditor
│   │                              #   secret. In a project set up by /rsct-setup, Claude
│   │                              #   Code is denied Read here and the terminal guard
│   │                              #   refuses the commands it recognizes as reaching it
│   ├── notion/                    # the Notion key (rsct-mcp notion-key) and saved page lists
│   └── auditor/                   # the auditor's configuration, key, signing secret, approvals
│                                  #   and evaluation results (rsct-mcp auditor)
├── prompts/                       # copy of prompts/ from source
├── rules/                         # copy of rules/ from source
├── doc-templates/                 # copy of doc-templates/ from source
├── memory-templates/              # copy of memory-templates/ from source
└── universe-templates/            # copy of universe-templates/ from source

~/.claude/commands/                # Claude Code slash command pointers
├── rsct-setup.md                  # @~/.rsct/prompts/01-setup.md
├── rsct-universe.md               # @~/.rsct/prompts/06-universe.md
├── rsct-uninstall.md              # @~/.rsct/prompts/03-uninstall.md
└── rsct-clean-code.md             # @~/.rsct/prompts/05-clean-code.md
```

The source and the installed copy are decoupled — you edit the source, run
`install.sh` to push the changes to the active install. That holds for the
companion too: a `git pull` or a branch switch in the clone does not change the
`rsct-mcp` your projects run until the installer runs again.

## RSCT → Development phases mapping

The full cycle is **R → S → V → C → T → REVIEW**:

| RSCT Phase | Real development | Guardrails |
|---|---|---|
| Research | Requirements + reuse analysis + impact | §A (bug mode), §H (ADR) |
| Specification | Plan with 2+ options + approval | §B (plan), §F (IDA/VOLTA), §G (tests in plan) |
| Verification | Audit the approved spec — reverse-dep walk + gap scan, before any code | §B (plan); enforced at code-start |
| Code | Execution | §C (reauthorize), §D (branches) |
| Test | Automated or manual + approval | §G (testing) |
| REVIEW | Review of code and tests on a green suite — correctness / security / regression, plus a mechanical sweep that removes every comment from the touched files | §G (testing); mandatory at every tier, enforced at every commit |
| — | Commit + Push | §C, §D, §E (leak review) |

**Run alone (optional).** When you want to step away, ask the agent to start the
code phase with `run_alone`: an OS dialog asks you whether the agent may run code →
tests → review on its own and stop before the commit. Code and tests then close with
no dialog. When you are back, `rsct_phase_review_complete` asks you to approve each of
them, in order, then the REVIEW; nothing is committed before that. A No sends the work
back to that phase. See ADR-029.

## Versioning

RSCT carries **two distinct version axes** — keep them separate:

- **Display / release version** — the framework release a project was last set up
  with (e.g. the current release). It is stamped, on both CREATE and UPDATE, into the `CLAUDE.md`
  header (`<!-- RSCT_VERSION: -->` and the `Generated by RSCT Framework v…` line) and
  the `rsct_version` field of `.rsct.json`, sourced from the installed
  `~/.rsct/VERSION`. This is the version you see; it tracks the release.
- **Marker schema id** (`v=1.0.0`) — a STABLE identifier carried by every RSCT marker
  (`RSCT-…-BEGIN`, `RSCT-GENERATED`, the `.gitignore` block, `RSCT_TEMPLATE_VERSION`).
  It keys idempotency (re-running `/rsct-setup` recognizes prior markers by this id),
  so it changes only when the marker *format* changes — NOT on every release. It is a
  schema id, not the product version.

The framework's first stable release is **`v1.0.0`** (tagged `v1.0.0`,
published on `main`). It consolidates the full stack — **M1 Recall + M2
Enforcement + the M3 R→S→V→C→T phase machine** plus L3 personas, the Tutor,
issue capture, the bilingual EN+pt-BR vocabulary, the content-SHA memory
classifier, the prebuilt-`dist/` toolchain-free install, and the cross-OS
correctness sweep (Windows / WSL / Linux / macOS). See
[CHANGELOG.md](CHANGELOG.md) for the complete CAP-by-CAP history.

Adding an **optional** field that no existing reader requires is *additive* and does
NOT bump the id — that is how `sha256-body=` reached the `RSCT-§X` section markers in
v2.7.0 without disturbing anything. The id bumps only when a change would break an
existing reader: a renamed or removed field, a changed delimiter, or a changed marker
name. (The section-excision path in `/rsct-uninstall` matches the marker by prefix at
column 1 and never anchors on `-->`, so extra fields pass through it untouched — pinned
by a test.)

The `v=` marker schema id is intentionally held at `1.0.0` across releases:
bumping it would make existing installs re-emit duplicate marker blocks on the next
`/rsct-setup` (a field-report-proven idempotency property). The user-facing version
(the `CLAUDE.md` header + `.rsct.json rsct_version`) is separate and is re-stamped to
the current release on every `/rsct-setup` run — so a project no longer appears stuck
at `1.0.0` while the framework moves ahead.

The `install` block in `.rsct.json` also records when the framework was applied
and the git SHA of the pre-setup state — both required for `03-uninstall.md` to
work safely.

## Update check (what leaves your machine, and how to turn it off)

`rsct_status` can tell you that a newer RSCT release exists. Since **v2.6.0 this
is ON by default** — a framework that knows about a security patch and says nothing
is not doing its job. It only ever *suggests*: nothing is downloaded, installed or
changed for you.

**What is sent.** No project data, no code, no file names, no telemetry, and nothing
identifying you. The check is a single unauthenticated

```
GET https://api.github.com/repos/raphaelfnds/rsct-framework/releases/latest
```

with `Accept: application/vnd.github+json` and `User-Agent: rsct-mcp/<version>`. As
with any HTTPS request, GitHub sees your IP address, the time, and that User-Agent —
which names the RSCT version you are running. Networks between you and GitHub can see
that you connected to `api.github.com`. That is the whole exchange.

**When.** At most once per 24 hours, at session start. `rsct_status` reads only the
local cache, so it adds no network latency: a stale cache fires a background request
whose result lands on the *next* call. Every failure mode is silent — an offline
machine, a rate limit, a corrupt cache: no hint, no error, never a broken session.

**Where it is cached.** `~/.rsct/update-check.json`, shared by every project on the
machine. Declining a release in one project therefore silences it everywhere.

**Declining a release.** You are asked per release, not once forever. Tell Claude you
are not taking this one and it calls `rsct_status` with `decline_update:"v2.6.0"`:
that version is never raised again, and when a *newer* one ships you are asked once
more. Declines accumulate — you are never asked twice about the same release. Only
the release named in the hint is accepted; any other tag is rejected and nothing is
recorded, so a mistyped decline cannot quietly swallow a future security patch.

**On a machine that never decided**, RSCT states the posture — what the check does
and how to switch it off — in up to three sessions, then goes quiet.

**Three ways to turn it off**, in precedence order:

| How | Scope | Use when |
|---|---|---|
| `RSCT_UPDATE_CHECK=off` in the environment (`0`, `false` and `no` also count as off) | that process | CI, headless runs, or a machine that must never emit the request at all — this is the only one that applies *before* a session exists, and it **overrides** the file |
| Ask Claude to call `rsct_status` with `update_check:"off"` | the machine | day to day; reversible with `"on"` |
| `"consent": "no"` in `~/.rsct/update-check.json` | the machine | scripted provisioning |

Any value in that file other than `"yes"` counts as off, so a typo or a `false`
cannot accidentally re-enable it — but *deleting* the key does, since an absent
setting means "never decided" and that is what consult-by-default is for.

If you turned the check off before v2.6.0 — or if `/rsct-setup` recorded "no" because
the question went unanswered, which is what it did by default — it stays off. RSCT
mentions in up to three sessions that the setting exists and is reversible, then goes
quiet for good.

**Other outgoing traffic (opt-in).** The update check is the only request RSCT sends
in every project. The others leave the machine only when a project or a command calls
for them:

- **Git and `gh`**: in a project linked to a universe that has a remote, RSCT runs
  `git fetch` in the universe's folder at session start and, in a `multi-repo`
  project, before each commit, push and merge; it only reads, and none runs before you
  approve that address in a dialog (ADR-055). `rsct_request_push` sends
  the push after your Yes (before its dialog, a `git push --dry-run` when a protected
  branch has no remote-tracking ref);
  `rsct_capture_issue` in `create` mode runs `gh` to read the labels and issue types before its dialog
  and to create the issue after it; and `/rsct-universe`, when it links a project with remote-only access, runs `gh api` to read the universe's `.universe.json`.
- **Notion**, when the org keeps its governance in Notion: RSCT calls `api.notion.com`
  with the key you saved. `rsct-mcp notion-key` walks the governance tree to save its
  page list; Claude reads the governance with `rsct_get_universe`; a Notion tool call
  that would write to a page outside the saved list is looked up, so the governance guard can
  tell whether to refuse it; and, with the auditor on, the whole governance text is read
  for the auditor's package. See
  [Governance in Notion](docs/multi-repo.md#governance-in-notion).
- **The auditor's model**, when the project turns the auditor on: the project documents
  (roadmap, requirements, decisions, architecture, business rules, anti-decisions, `CONVENTIONS.md`),
  the universe's governance and `contracts.json` (the Notion text when governance lives there), the plan and the
  change of the phase (with the project memory on, also the recorded facts that match
  it), values that look like credentials masked
  ([full list](SECURITY.md#network-behaviour)), go to the address set with `rsct-mcp auditor set` on this machine, over
  `https`, or `http` only for `localhost` or a host marked as local, which can be
  another machine on your network that then receives the package unencrypted.
  `rsct-mcp auditor set` and `test` send a fixed request with no project data, and
  `rsct-mcp auditor eval` the public cases of the evaluation set built into RSCT. When
  the `rsct-auditor` subagent does the role, RSCT opens no connection for it: the
  package goes to the model your Claude Code session already uses (with the governance
  in Notion, it is still built from a read of `api.notion.com`). If the machine's
  auditor was tried first and failed after the call, the package may already have reached
  its address too.

The Notion and auditor calls go through `HTTPS_PROXY` (or `ALL_PROXY`) unless
`NO_PROXY` covers the host; a local auditor never goes through a proxy. Git traffic
you start yourself, to the remotes you configured, is not RSCT's.

## Roadmap

### Future

- **Memory housekeeping** — with the project memory on, the AI already asks before
  it writes a memory entry, a decision or a knowledge file. A future release will
  surface a space/eviction list when storage gets crowded
- **Two-pass audit before proposing plans** — strengthen §B item 2 to enforce
  re-read of relevant context before submitting options
- **Cursor support** — auto-generate `.cursorrules` pointing to `CLAUDE.md`
  so Cursor reads the same governance protocol
- **GitHub Copilot support** — auto-generate `.github/copilot-instructions.md`
  with the same content
- **OpenAI Codex / other tools** — as their native config conventions stabilize
- **Any AI in any role** — today RSCT governs Claude Code as the agent. The
  direction is provider-neutral: RSCT driving another model as the main agent
  (ChatGPT, for example) with Claude as the auxiliary, or the reverse, and a
  local model in either role. The auxiliary AI (#166) is the first piece built
  that way: no role is tied to a provider

### Done (shipped in v1.1.0)

- **Universe-aware `rsct-mcp`** — `rsct_status` and `rsct_load_context` now resolve,
  read, and surface the org-level universe as a `universe` block (with a registration
  hint when the app is not yet linked). See
  [the `universe` block](mcp-server/README.md#the-universe-block).
- **Auto-registration of applications in the universe** — `/rsct-setup` detects a
  linked universe and offers (consent-gated) to register the current project in
  `applications/<app>/`. See [Universe app registration](#universe-app-registration).

### Done (shipped in v1.0.0)

- Content-SHA update detection for memory entries (4 states: CREATE /
  UPDATE / SKIP / PRESERVE_WITH_WARNING) — implemented in `01-setup.md`
  Phase 4.6. Compares the user file's body SHA against the
  resolved-template SHA, so every body change in source templates
  propagates on next `/rsct-setup` run without requiring a protocol
  version bump (case observed in v0.6.4: feedback_*.md body edits were
  being skipped by re-runs because `v=1.0.0` matched on both sides)
- Recommended option mandatory in plans (§B item 1)
- Active branch verification at task boundaries (§D)
- Plan tracking files `plan_<slug>.md` + `progress_<slug>.md` generated
  at project root after every approved plan (§B item 6); branch-local via
  `.gitignore` patterns added by `/rsct-setup`. `spec_<slug>.md` is an
  accepted alias of `plan_<slug>.md` (same gitignore rule, same template)
  when the dev prefers the M3 "spec" wording
- **`rsct-mcp` companion MCP server** (in [`mcp-server/`](mcp-server/README.md)) —
  the mechanical recall + enforcement layer: **48 tools + 5 resources** spanning
  Recall (M1), Enforcement (M2: §C-gated commit/push/merge + the SessionStart
  sanitizer hook + the `.rsct/audit.log` trail, whose routine entries are kept 10 days), the
  **R→S→V→C→T→REVIEW** phase machine + 6 personas + Tutor (M3 + DX-4), multi-repo
  topology & the contract-surface gate (T2), guided onboarding (DX-1), and
  plan-authorization batch tokens (T3). The per-tool catalog, the boot-log tool
  list, and the full milestone history live in
  [`mcp-server/README.md`](mcp-server/README.md) — the single source for the
  field-level reference (this README does not restate it).

## Trying rsct-mcp locally

For contributors. This **links** the global `rsct-mcp` command to your clone
(npm links a folder install), so the branch you have checked out becomes the
server of every project on the machine. `bash scripts/install.sh` does the
opposite — it installs a copy — and running it again is how you go back. See
[CONTRIBUTING.md](CONTRIBUTING.md#running-your-working-tree-as-the-machines-rsct-mcp).

```bash
cd mcp-server
npm install && npm run build && npm install -g . --install-links=false
# Choose ONE registration scope:
#   user (recommended, works in every project on the machine):
claude mcp add rsct rsct-mcp --scope user
#   OR per-project (commits .mcp.json for the team):
#   cd <each-project> && claude mcp add rsct rsct-mcp --scope project
# Then restart Claude Code.
```

If you went through `bash scripts/install.sh` the script already
prompted you for the scope choice. See **[Project scope detail](#project-scope-detail-when-to-use-option-2)** above for what `--scope project` writes,
whether to commit `.mcp.json`, how to verify, and how to undo.

Quick smoke (once registered): in any project, ask Claude to call
`rsct_status` — you should see `rsct_installed`, the active branch,
the effective protected list, and a warning if any of the four
enforcement hooks (sanitizer, edit scope, terminal, governance), or with the auditor
on one of its three, is missing from `.claude/settings.json` (or
`settings.local.json` — either file counts), if a guard entry is not in
the form setup writes, or if every hook is switched off. From there `rsct_load_context`
gives Claude the curated read of the project at session start
(including `active_phase` when a phase is in flight). For
**non-trivial tasks** the canonical entry point is
`rsct_classify_task` — pass the task description, get back a tier
(trivial / small / standard / complex) + the recommended RSCT phase
sequence.

The validation guides in [`mcp-server/README.md`](mcp-server/README.md)
walk the surface end-to-end:
- **M1 — Recall:** 7 read-only tools + 5 resources.
- **M2 — Enforcement:** 7 tools — 3 pure-query checks + 4 §C-gated mutating ops
  (commit / push / merge + `rsct_request_rebase`) + SessionStart sanitizer +
  the PreToolUse edit-scope, terminal and Notion governance guards + cross-platform OS dialog + audit log.
- **M3 — Phase machine + V phase + personas + Tutor + issue capture:**
  17 tools across the RSCT cycle.
- **Post-M3 — multi-repo, onboarding, REVIEW, plan-lifecycle-v2 (T1c/T2/T3 + DX), project memory & the auditor:**
  17 more — `rsct_get_universe`, `rsct_universe_sync`, `rsct_get_topology`, `rsct_detect_onboarding`,
  `rsct_plan_authorize`/`_revoke`, `rsct_phase_review_start`/`_complete`,
  `rsct_plan_dispose` (keep|delete disposition for a plan's artifacts),
  `rsct_session_record` (a short record of the work, saved on this machine only after your
  Yes; off until the project turns its memory on, which also makes the AI ask before it writes a
  decision, a knowledge file or a Claude Code memory entry), `rsct_memory_search` (finds, by words,
  what `documentation/knowledge/` and those records already say; read-only, off with the memory), and `rsct_audit` (a report that never gates: install drift, mechanical-layer health,
  open-phase age, and every plan at the project root; it writes only what the shared
  loaders do — the log line of a rejected `.rsct.json`, and the one-time copy
  of an old audit log to the repository), `rsct_auditor_run` (a second model, set up by the developer
  on this machine, checks the work of the current phase against the project's rules; off until the
  project turns the auditor on), `rsct_auditor_self_review` (the agent does that role itself, the last
  resort when the auditor fails; recorded as such, never as a verdict), `rsct_auditor_release` (asks
  the developer, in a dialog, to release a rejection of the auditor), and `rsct_auditor_package` and
  `rsct_auditor_verdict` (used only by the `rsct-auditor` subagent, which does the auditor's role when
  the auditor fails and the project has the subagent mode installed; `/rsct-setup` installs it when the
  project turns the auditor on).

That's **7 + 7 + 17 + 17 = 48 tools**. Smoke: ask Claude to call
`rsct_classify_task` with any task description and confirm the returned tier +
`recommended_phases[]` is sensible.

## Manual uninstall (no install record)

If a project has no `install` block in `.rsct.json` (set up before 1.0.0, the file
edited or deleted, or already uninstalled by an older version that left lines
behind), `03-uninstall.md` removes nothing: it lists what an earlier install left,
read-only, and stops. The easy route is to run `/rsct-setup` (it adopts what is there
and updates a `CLAUDE.md` with your text in place) and then `/rsct-uninstall`, which
then removes those leftovers too. The manual steps are at the end of
`prompts/03-uninstall.md`.
