# Getting started

This is the **single-repo (mono) happy path**: install once per machine, restart
your IDE, run `/rsct-setup` in a project. Three steps, one restart. If your
organization spans several repos and you want cross-repo contract governance,
finish this page first, then read [Multi-repo & contracts](multi-repo.md).

## Prerequisites

- **Git** (2.28+ for `git init -b`).
- **Node.js 20+ and npm** — needed for the `rsct-mcp` companion server (the
  mechanical enforcement layer). You can skip it (`--skip-mcp`) and still get the
  passive `CLAUDE.md` rules, but the gates won't be enforced.
- **Claude Code** (VSCode extension, desktop, web, or the CLI). RSCT relies on
  Claude Code reading `CLAUDE.md` and per-project memory at session start.
- **On Windows: Git Bash** — not PowerShell, not WSL. The install scripts are
  POSIX shell and must write to the Windows-side `~/.rsct/` that Claude Code
  reads. See the Windows note in the [root README](../README.md#installation).
  If your Claude Code runs **inside WSL** instead, run the installer from a shell
  in that distro with `bash scripts/install.sh --wsl` (Claude Code's CLI installed
  inside WSL; node and npm there too, or the companion is skipped).

## Install (once per machine)

```bash
git clone https://github.com/raphaelfnds/rsct-framework ~/dev/rsct-framework
cd ~/dev/rsct-framework
bash scripts/install.sh
```

The installer copies the runtime to `~/.rsct/`, registers the four `rsct-*`
slash commands, copies the `rsct-mcp` companion into `~/.rsct/mcp-server` and
links the global `rsct-mcp` command to that copy. The clone is needed again only
to update (`git pull`, then run the installer again) or to uninstall. It then
asks where to register the companion. The choice
is binary: **[1]** solo developer (user scope, the simplest) or **[2]** team
(project scope, a committable `.mcp.json`). Pick **[2]** if your repo shares a
`.mcp.json` — a user-scope entry masks project scope on the whole machine. For
unattended/CI installs and the details, see the
[root README](../README.md#installation).

## Restart your IDE — the #1 gotcha

Slash commands and MCP servers load **at IDE startup**. After installing (or
after any `claude mcp add`/`remove`), fully close and reopen Claude Code. If you
type `/rsct-setup` and see *"No matching commands"*, that's the symptom — a
restart fixes it.

## Set up a project

From inside any project on the machine:

```
/rsct-setup
```

At a goal level, `/rsct-setup`:

1. **Discovers** your stack (a handful of questions).
2. **Shows you a plan** you must approve before anything is written.
3. **Writes** the governance files (see below).
4. **Offers** — only if relevant — to connect or create an org universe and to
   confirm your repo topology.

It is **idempotent**: re-running detects what already exists and only adds or
updates what changed.

### What `/rsct-setup` writes (in this repo)

| Artifact | What it is |
|---|---|
| `CLAUDE.md` | The governance rules the AI reads at session start, plus five conduct rules (§I–§M: critical review, short answers, questions in the chat, verify before claiming, an RSCT reference in commits, ADRs and issues). All five are on; setup asks once which to switch off, and later you can ask in the chat to switch any of them off or on. |
| `documentation/` | Roadmap, requirements, architecture, decisions, knowledge, and impact templates you fill over time. Start with the roadmap: plans name its items. |
| `.rsct.json` | Project config — protected branches, topology, the `install` block (the uninstall marker). |
| Memory entries | Under `.claude/projects/.../memory/` — durable facts for the agent. |
| `.claude/settings.json` | The SessionStart sanitizer hook and the three PreToolUse guards — edit scope, terminal and Notion governance (only if you opted into `rsct-mcp`). |
| `.gitignore` | A marker-wrapped block for the branch-local plan-tracking files. |
| `.rsct/scripts/` | The four enforcement scripts the hooks above point at. |
| `.mcp.json` | Only when you chose the project registration scope at install time. Setup also approves it for you, in `.claude/settings.local.json` — a `.mcp.json` does not spawn until approved. |
| `CONVENTIONS.md` | Optional, and only if you say yes — the standing code conventions. |

Setup also creates a `chore/sync-rsct-rules` branch to hold the changes, so nothing
lands on your protected branch.

Every artifact carries a reversibility marker, so [`/rsct-uninstall`](commands.md#rsct-uninstall)
can remove it cleanly, ask before touching a generated file you edited by hand, and
list what it keeps. A `CLAUDE.md` you already have is never replaced: setup adds its
sections between markers and leaves your text where it is.

### One thing that leaves your machine

Setup prints a short notice about it, and it is the only request RSCT sends by itself
(git also reaches the remotes you configured, the [universe](multi-repo.md#keeping-the-universe-up-to-date)'s
included, and `gh` reaches GitHub when you ask for an issue):
once a day, at session start, it asks GitHub for the **latest release tag** so it can
tell you a new version — a security patch, say — exists. Unauthenticated, cached,
suggestion-only: nothing is downloaded or installed for you.

**No project data, no code, no file names, no telemetry.** GitHub sees your IP, the
time, and a `User-Agent` naming RSCT and the version you run.

To turn it off, set `RSCT_UPDATE_CHECK=off` in your environment, or ask Claude to
call `rsct_status` with `update_check:"off"`. To refuse just one release, Claude
records that with `decline_update:"<tag>"` and a newer one asks again. Full detail in
[README § Update check](../README.md#update-check-what-leaves-your-machine-and-how-to-turn-it-off).

## First-project walkthrough (5 minutes)

Try RSCT on a throwaway repo before pointing it at production code. If any step
misbehaves, that's a bug worth filing.

1. **Make a sandbox repo:**
   ```bash
   mkdir -p ~/tmp/rsct-trial && cd ~/tmp/rsct-trial
   git init -b main && echo "# trial" > README.md && git add . && git commit -m "init"
   ```
2. **Open it in Claude Code.** If you installed in this session, fully restart
   first (slash commands load at startup).
3. **Run `/rsct-setup`.** Expect a few discovery questions, then a plan to
   approve, then the files above written under your OK.
4. **Ask Claude to commit something.** With `rsct-mcp` installed, Claude proposes
   `rsct_request_commit`. Every commit pops a native OS dialog for you to confirm
   out-of-band before it lands, unless you have minted a plan-scoped batch token
   (`rsct_plan_authorize`) for a longer run. The audit trail goes to
   `.rsct/audit.log` — at the **git repository the commit lands in**, which is the
   same folder in the normal case and one level up in a monorepo package, a project
   nested inside another repository, or a linked worktree. When it differs, the
   approval dialog says so. Routine entries stay there for 10 days; the entries a
   gate can still use and the override and skip records stay for good (see "Audit
   log" in `mcp-server/README.md`). A plain `git commit` from Claude's terminal is
   refused by the terminal guard, which names the RSCT tool to call; you can still run
   it yourself in your own terminal. The same guard refuses commands that change a
   database (a migration, a reset, a client statement that writes) and, in a Laravel
   project whose tests are not pointed at a disposable database, the test run — those
   are yours to run. Without the companion, a commit triggers a
   reauthorization request per the `CLAUDE.md` rules.
5. **Reverse it.** `/rsct-uninstall` removes what RSCT added to *this
   project* and lists what it keeps; `bash ~/dev/rsct-framework/scripts/uninstall-framework.sh` removes
   the framework from the machine. It asks about the companion separately: keep
   it and `~/.rsct/mcp-server` stays.

## What RSCT does to a task

Beyond scaffolding files, RSCT runs every non-trivial change through a fixed
engineering cycle, enforced by the `rsct-mcp` phase tools:

**R → S → V → C → T → REVIEW** — Research → Specification → **Verification** →
Code → Test → **REVIEW**.

- **V (Verification)** audits the *spec/plan* **before** any code is written — a
  reverse-dependency and gap scan against the approved spec.
- **REVIEW** audits the *code and its tests* **after** the suite is green — a
  correctness / security / regression pass over what actually changed, plus a
  mechanical sweep that removes every comment from the files you touched.

They're distinct: V checks the plan, REVIEW checks the diff. REVIEW is mandatory
at every tier — a commit that carries code no completed REVIEW covers is refused.
Anything the sweep cannot read with certainty (an unsupported language, a generated
file, an undeclared SQL dialect) goes to a dialog that only you answer. You don't
memorize the phases; the tools prompt you through them.

The cycle is bracketed by a **plan-tracking gate**: for `standard`/`complex`
tasks the **Code** phase won't start until the plan is written to disk
(`plan_<slug>.md` + `progress_<slug>.md`), so the work stays anchored to an
approved plan. The agent writes these at the planning step, so a well-behaved
flow never trips the gate (`trivial`/`small` tasks skip it).

Before that, the **Specification** phase closes only when `plan_<slug>.md` is on disk,
at every tier above `trivial`, and says in one line which item of
`documentation/roadmap.md` it advances or completes, or that it is outside the roadmap
and why. You see that line in the approval dialog.

## Next steps

- The full per-command detail → [Command reference](commands.md).
- Want a duplication / scalability / dependency sweep before refactoring →
  [`/rsct-clean-code`](commands.md#rsct-clean-code).
- More than one repo in your org? The universe, topology modes, contracts, and
  [which session edits which repo](multi-repo.md#which-session-edits-which-repo)
  → [Multi-repo & contracts](multi-repo.md).
- Directors and managers write the org's rules in Notion? →
  [Governance in Notion](multi-repo.md#governance-in-notion).
- Something not working → [Troubleshooting](troubleshooting.md).
