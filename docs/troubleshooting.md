# Troubleshooting

Common failures and their fixes. If something here doesn't match what you see,
it may be a bug worth filing.

## `/rsct-setup` (or any `rsct-*` command) shows "No matching commands"

Slash commands load at IDE startup. You installed (or updated) while the IDE was
running. **Fully close and reopen Claude Code / VSCode** — not just the chat
panel. The command appears after the restart.

## The `rsct_*` MCP tools don't appear

The companion server isn't registered or connected.

1. Confirm it's registered: `claude mcp list` from inside the project — expect a
   line like `rsct: rsct-mcp - ✓ Connected`.
2. **`⏸ Pending approval`?** The entry is registered but the project has not
   approved it — a `.mcp.json` never spawns until it does. `/rsct-setup` writes
   the approval into `<project>/.claude/settings.local.json`
   (`"enabledMcpjsonServers": ["rsct"]`); so does answering the prompt Claude
   Code shows when you first open the project. That file is per-developer and
   gitignored — each teammate approves on their own machine.
   If you once answered *no*, the refusal sits in `disabledMcpjsonServers` and
   **wins** over any approval; remove it there yourself.
3. If it's missing entirely, re-run the installer and pick a scope. Beware the
   manual shortcut: `claude mcp add rsct rsct-mcp --scope user` registers at
   **user scope**, which *masks* any project `.mcp.json` on the whole machine —
   on a team setup that silently disables the registration your repo shares.
   Use `--scope project` inside the project instead, or let `/rsct-setup` do it.
   Then **restart**.
4. Confirm the binary is on PATH: `which rsct-mcp` (macOS/Linux/Git Bash) or
   `where rsct-mcp` (Windows). If it prints nothing, re-run the installer
   (`bash scripts/install.sh`, answer **Y** to the companion). It says whether the
   `rsct-mcp` on PATH is the copy it placed in `~/.rsct/mcp-server` and whether it
   started.
5. Confirm it boots: `rsct-mcp < /dev/null` (Git Bash/macOS/Linux) or
   `cmd /c "rsct-mcp < NUL"` (PowerShell) should print a one-line ready log on
   stderr and exit cleanly.

If the tools were there before and vanished, the global `rsct-mcp` command may
still be linked to a clone that has since moved or switched branch (how the
companion was installed before it got its own folder), or `~/.rsct/mcp-server` may
have been removed by hand. Re-run the installer: it puts a fresh copy there and
links the command to it.

## "This project was set up with RSCT vX; the installed rsct-mcp is vY"

An **install-drift** notice: the framework in this project is older than the
`rsct-mcp` binary running against it, so newer rules, prompts and markers are not
applied here yet. It is a suggestion, never a block.

Fix: re-run `/rsct-setup` in the project. Nothing is lost — setup is idempotent
and preserves your answers.

## "⚠ SECURITY: RSCT enforcement is not running in this project"

The scripts under `.rsct/scripts/` are what actually enforce things:
`sanitize-permissions.js` strips permission entries that would let the agent
commit without asking you, `edit-scope-guard.js` blocks edits outside the
current task's scope, `terminal-guard.js` refuses a `git commit`, `push`,
`merge`, `rebase`, `cherry-pick`, `revert`, `am` or `gh pr merge` the agent runs
in its own terminal, and `governance-guard.js` refuses a Notion write on the
org's governance. This message means one
of them is not doing its job. It never blocks anything.

With the auditor on, setup also installs the three scripts of its subagent mode:
`auditor-agent-guard.js`, `auditor-caller-guard.js` and `auditor-subagent-start.js`.
This message never names them: a problem with them follows it, or comes alone,
as a suggestion (see "Every Agent call is refused by the hook of the subagent
mode" below).

The message says which failure mode it found:

- **"every Claude Code hook is switched off ("disableAllHooks": true in …)"** —
  a settings file turns every hook off, every RSCT one included (four, seven with the auditor on). Claude Code
  reads `.claude/settings.local.json` first, then `.claude/settings.json`, then
  `~/.claude/settings.json` (RSCT does not read a user folder moved with
  `CLAUDE_CONFIG_DIR`); the message names the file whose value wins. Remove
  the setting yourself and restart the IDE.
- **"`X` is installed, but its hook entry is not in the form this rsct-mcp
  installs"** — the entry exists but its matcher or command differs from the one
  `/rsct-setup` writes. Every project set up with 2.13.0 to 2.14.1 shows this for
  `edit-scope-guard.js` until `/rsct-setup` runs again, because the command
  gained `NODE_OPTIONS=` and `|| exit 2`; any other time it means the entry was
  edited.
- **"`X` is installed, but Claude Code 2.1.295 and later drop the whole settings
  file its hook entry is in"** — a guard entry there has an `onFailure` other than
  `"block"` or `"continue"`, and no hook of that file loads. RSCT checks only the
  entries of the edit, terminal and governance guards and the three of the
  auditor: the same mistake in a hook of your own drops the file too,
  and Claude Code reports it as a Settings Error when an interactive session starts.

- **"`X` is not installed"** — the file is not under `.rsct/scripts/`. Usually
  the project was set up before that script existed, or before the `rsct-mcp`
  companion was installed. If a guard's hook entry is still there, every edit,
  terminal command or Notion tool it covers is refused — see "Every terminal
  command, every edit, or every Notion tool is refused" below.
- **"`X` is installed, but no `<event>` entry pointing at it was found"** — the
  file is there, but nothing runs it. A script without its hook enforces exactly
  nothing, which is why this ranks the same as a missing file. Usually a
  `.claude/settings.json` that was reset, hand-edited, or resolved to one side of
  a merge conflict after setup ran.
- **"`edit-scope-guard.js` is installed, but it is a build that cannot block an
  edit"** — the project holds a copy written by `rsct-mcp` 2.2.0 to 2.12.3.
  Every one of those builds exited before reaching its own check, so the edit
  guard never refused an edit in any project set up with them. Every project
  installed before the fix shows this until `/rsct-setup` is run again.

Fix, for all but the first:

1. Run `/rsct-setup` — it installs the scripts and registers their hooks. It
   also replaces a guard entry in any other form with the one it installs (the
   commands older setups registered without quotes were split by the shell in a
   project whose path contains a space, and no hook ran there).
2. **Fully restart the IDE.** The running server compares against the copy it
   ships; until it restarts you may still see the old message.
3. Confirm with `rsct_status` that the message is gone.

If it survives that:

- `ls .rsct/scripts/` should list `sanitize-permissions.js`,
  `edit-scope-guard.js`, `terminal-guard.js`, `governance-guard.js` and a small `package.json`
  (with the auditor on, also `auditor-agent-guard.js`, `auditor-caller-guard.js` and
  `auditor-subagent-start.js`). If they are missing,
  `/rsct-setup` could not find the `rsct-mcp` companion to copy them from — it
  takes them only through the link the installer creates in `npm root -g`, so a
  server registered by absolute path, run via `npx`, or present there as a plain
  folder is not used. Run the installer (`bash scripts/install.sh`, with
  `--wsl` when Claude Code itself runs inside WSL) and re-run `/rsct-setup`.
- If the message is about registration, `.claude/settings.json` should hold a
  `hooks.SessionStart` entry whose command contains
  `.rsct/scripts/sanitize-permissions.js`, and three `hooks.PreToolUse` entries:
  matcher `^(Edit|Write|MultiEdit|NotebookEdit)$` with
  `NODE_OPTIONS= node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/edit-scope-guard.js" || exit 2`,
  matcher `^(Bash|PowerShell|Monitor)$` with the same command for
  `terminal-guard.js`, and matcher `[Nn][Oo][Tt][Ii][Oo][Nn]` with the same command for
  `governance-guard.js`, all with `"onFailure": "block"`. With the auditor on, three more in the
  same form: `hooks.PreToolUse` matchers `^(Agent|Task|SendMessage)$` for `auditor-agent-guard.js`
  and `^mcp__rsct__rsct_auditor_(package|verdict)$` for `auditor-caller-guard.js`, and a
  `hooks.SubagentStart` entry, matcher `[Rr][Ss][Cc][Tt]-[Aa][Uu][Dd][Ii][Tt][Oo][Rr]`, for
  `auditor-subagent-start.js`. Any of them may live in `.claude/settings.local.json`
  instead — RSCT accepts both.

**"The hook entry has no "onFailure": "block""** is a suggestion, not this
message: the guard runs and refuses what it judges. Without the key, a call goes
through when the guard reaches its timeout or its shell is killed. Claude Code
2.1.295 and later honour the key; older versions ignore it. The hint names the
file:

- `.claude/settings.json` — run `/rsct-setup` again; it adds the key and keeps
  the rest of the entry. A project set up with 2.15.0 to 2.27.2 shows this until
  then.
- `.claude/settings.local.json` — `/rsct-setup` does not write there, and Claude
  Code uses that entry over the same one in the shared file. Add the key to it in
  your own editor.

**While the message is up** the commit, push, merge, rebase and
batch-authorization dialogs carry a warning line, and each of those calls — and
each `rsct_load_context` — adds one `install.drift_detected` line to the audit
log. Nothing is refused.

**What the edit guard does once it runs.** Two refusals, for `Edit`, `Write`,
`MultiEdit` and `NotebookEdit`:

- After a plan closes, **every** edit is refused, whatever the path, until the
  context is reloaded (`rsct_load_context`; `rsct_status` alone does not clear
  it).
- Otherwise, while a phase has declared a list of files (`scope_globs`), an edit
  outside that list is refused. The list is matched against the path below the
  project root; entries are relative to it and compared, case-sensitively, with
  the resolved spelling — the refusal names the path it judged, which is
  the place to look when an entry "should have matched" (on Windows and macOS
  that is the on-disk spelling; inside WSL on `/mnt/c` it is the spelling you
  typed, so match the case there). Three things are let
  through here:
  the plan-tracking files at the project root (`plan_*.md`, `progress_*.md`,
  `spec_*.md`), a path outside the project, and everything when no phase has
  declared a list.

It does not watch the terminal: a shell command that writes a file is not seen.
In a project the framework does not manage — no `.rsct.json`, or one it
rejected — the guard lets scope through, while `rsct_check_edit_scope` still
answers from the recorded list. Two refusals hold everywhere: a Claude Code
settings write that would switch every hook off, change or remove an RSCT hook entry, leave such a file unparseable, or add,
change or remove any `env` entry (`claude_settings` — make that edit yourself; since 2.23.0 every key, not only
`NODE_OPTIONS`, `PATH` or `BASH_ENV`),
an edit of `.rsct.json` that sets `database_guard` or `database_test_guard` to
`false` (`rsct_config`, since 2.22.0 — make that edit yourself), an `Edit` of
either file whose old text is not in the file exactly as written (since 2.22.0 —
the guard cannot tell what it would write; quote the file exactly),
and a fault inside the guard (`guard_failed` — the edit did not run; make it
yourself, and if every edit is refused see "Every terminal command, every edit,
or every Notion tool is refused" below).

Since 2.24.1 more refusals hold everywhere, and a malformed `.rsct.json` no longer turns them off, for `Write`, `Edit`, `MultiEdit` and `NotebookEdit`:

- `protected_path` — a file in a git folder (`.git/` in any letter case, or a folder git uses as
  its repository wherever it is, such as one `git init --separate-git-dir` made), a git
  configuration file (`.gitconfig`, `git/config`, `git/attributes`, `etc/gitconfig`), anything under
  a `.rsct/` folder — since 2.24.2 the one in your home too, which holds the installed server and the
  hook scripts each project copies (update it with the installer) — an `rsct-mcp` launcher of any
  extension or an `rsct-mcp` package folder (since 2.24.2), and a configured audit log. Since 2.24.2
  each path is judged as written and as its real path, so a link does not change the answer;
- `rsct_config` — a write that turns a `.rsct.json` the server accepts into one it rejects (outside its schema), or leaves it unparseable where it parsed before, or that changes its `audit` key;
  since #165, one that switches the project memory off (`memory.enabled`); since #166, one that switches the
  auditor off, takes a tier out of it, or changes its `local_only` or `require_eval`; and, since #164, one that takes a
  Notion governance root out of `universe.notion_roots`, or changes a list there that RSCT cannot read;
- `claude_settings` — `.mcp.json`, `.claude.json`, managed settings and plugin files, whole; any hook
  entry, or a key that runs a command or loads servers or plugins (`statusLine`, `apiKeyHelper`,
  `enabledPlugins`, `enableAllProjectMcpServers` and the rest), in `.claude/settings.json` and
  `.claude/settings.local.json`; hooks or `` !`command` `` lines in a skill, command or agent file,
  and an agent's `mcpServers`. A front matter change that holds a backslash, or a front matter with
  no closing `---` line, is refused the same way; edit it yourself. Since 2.24.2 the folder
  `CLAUDE_CONFIG_DIR` names counts as a `.claude` folder for all of these (an empty value counts as
  unset; a relative one is read against the hook's folder and the project folder). Since #164, also
  a write that takes `Read(~/.rsct/keys/**)` out of `permissions.deny`, changes it, or leaves a file
  that held it unreadable: that rule keeps the agent out of the keys saved for RSCT. Since #166, with
  the auditor on, also any write to `rsct-auditor.md` under a `.claude/agents` folder (the definition
  of the auditor subagent), and to an agent, skill or command file whose front matter names
  `rsct-auditor` before or after the write.

Make those edits yourself: adding an MCP server, a plugin, a hook or a status line is the
developer's own edit.

One refusal can surprise on Windows: a network-style path (`\\server\share\…`)
on a different host than the project is refused while a list is active, because
the guard cannot tell it apart from a path that points back into the project.
Use the file's path under the project root, or a path on a local drive.

**Every edit is refused with `stale_context` and there is no `rsct_load_context`
to call.** The guard is a file in the project and works without the server; the
flag it reads (`context_stale` in `.rsct/phase-state.json`) can only be cleared
by the server. So a project whose last plan was closed keeps refusing edits when
`rsct-mcp` is not connected in the session, or was removed from the machine with
`scripts/uninstall-framework.sh` while the project kept its hooks. Two ways out:

- You still use the framework: install or reconnect `rsct-mcp` (run the
  installer, restart the IDE) and let the session call `rsct_load_context`.
- You do not: remove the entries whose command contains `.rsct/scripts/`
  from `hooks` in `.claude/settings.json` (and `.claude/settings.local.json`, if
  they are there), then delete `.rsct/scripts/` — in that order: a guard entry
  left without its script refuses every edit, every terminal command, or every Notion tool.

## "[rsct] Terminal command blocked"

The terminal guard refused a command the agent ran through its Bash, PowerShell
or Monitor tool. The message names the reason:

- **A git or GitHub command that goes around an approval** — `git commit`,
  `push`, `merge`, `rebase`, `cherry-pick`, `revert`, `am`, `gh pr merge`,
  however it was written (`env git`, `git -C`, `bash -c "…"`, `wsl …`, an alias,
  a `node -e` that calls git). The agent should call the RSCT tool the message
  names, which shows you the approval dialog. If you want the command done by
  hand, run it yourself in your own terminal: the guard sees only the agent's
  tools. `--abort`, `--quit`, `--continue` and `--skip` of merge, rebase,
  cherry-pick, revert and am pass when nothing else follows the verb
  (`git merge -m --abort x` is a merge, and is refused). Since 2.17.0 the guard
  also refuses `git commit-tree`, `filter-branch`, `fast-import`, `quiltimport`
  and `replay`, and every `git pull` except `git pull --ff-only` with plain
  options (`-q`, `-v`, `--prune`, `--tags`…), every word written out, from a
  repository not spelled as a path (`.`, `../x`, `/x`, `C:…`, `file:`);
  `git fetch` passes. A pull that would merge or rebase is yours to run.
- **"a command name built from a variable, a substitution or a brace or glob
  pattern …"** — the guard cannot tell which program `"$G" commit` runs; write
  the program name out. **"a command run from an unquoted variable,
  substitution or brace or glob pattern …"** — the shell splits `$C` or
  `{git,commit}` into a whole command line; write the program name out, or
  quote the variable when it holds only a program path (`"$PY" script.py`).
  **"a git subcommand built from …"**, **"a gh subcommand built from …"**
  (also `git co$X`, `git {commit,}`, `git [c]ommit`),
  **"Invoke-Expression with code built from a variable …"**, **"a PowerShell
  command built from a variable …"** and **"code passed to … from a variable
  or a substitution …"** — the same: the guard cannot read what will run;
  write the command out.
- **"a gh alias that runs `gh pr merge` or a refused git verb is refused"** —
  the alias would merge or commit outside the approval; the developer merges
  on GitHub or in their own terminal.
- **"the git alias '…' could not be resolved"** — the guard asks git what the
  alias means and git failed or did not answer in 3 seconds; **"… expands
  through too many other aliases"** — the alias is one of a chain of more than
  five. Either way, use the full command.
- **"a command that mentions disableAllHooks"** — switching Claude Code hooks
  off is your edit, not the agent's.
- **"a command that names the folder where RSCT keeps keys (~/.rsct/keys) is
  refused"** and **"'…' here would read, copy or pass on what is under a folder
  that holds RSCT's keys folder"** (#164) — the agent must not read the keys
  saved for RSCT. The second one also refuses a recursive search of your home
  folder (`grep -r x ~`, or `grep -r x` run there): name the folder you mean,
  such as the project. A `{}` (`find -exec`, `xargs -I{}`, `parallel`) in a
  command run from your home folder stands for any name there, `.rsct`
  included: run it from the folder it works in
  (`cd ~/Downloads && find . -name '*.pdf' -exec mv {} ~/Docs/ \;`). A listing
  of your home folder (`find ~ -name x`) passes
  only while its list goes to the screen; in PowerShell, also only when it is
  the whole command. If you need the command as it is, run it in your own
  terminal.
- **"a change of folder into ~/.rsct is refused"** (#164) — from there the keys
  folder is one relative path away. Name the file you need under `~/.rsct` from
  where you are.
- **"a command whose wrapper options can be read in more than 64 ways is
  refused"** (#164) — options written together (`xargs -tI {}`) and some
  `xargs` options can take the next word as a value or leave it as the program,
  and so can each `NAME=value` after `sudo` or `time`; the guard judges each
  reading. More than 64 words read as programs or wrappers only that way get
  this message (more than 64 programs in an argument line), and so does a
  database command that unwraps into more than 256 programs, or a word that
  unwraps into more than 64 with the 64 words after it.
  Write each option apart with its value (`xargs -t -I {}`).
- **"… so it is refused from the terminal: the developer runs it in their own
  terminal where a database change is their decision"** (since 2.22.0) — the
  command changes a database, or the guard cannot read what it would run: a
  client statement that writes, a statement from a file, stdin, a pipe or a
  variable, a migration, seed, reset, wipe or restore, a console fed from a pipe,
  a volume removal. Run it yourself if you mean it. A read-only form passes
  (`psql -c "select …"`, `migrate:status`, `--sql`), so the agent can check
  state without you. To switch these rules off in a project, set
  `database_guard: false` in `.rsct.json` yourself.
- **"this Laravel test run is refused: the guard cannot confirm it uses a
  throwaway test database …"** — a test suite with `RefreshDatabase` recreates
  whatever database it connects to. Add to the `<php>` block of the
  `phpunit.xml` PHPUnit loads:
  `<env name="DB_CONNECTION" value="sqlite" force="true"/>` and
  `<env name="DB_DATABASE" value=":memory:" force="true"/>` (or force a
  database whose name is a test one, such as `app_test`). Only `force="true"`
  counts: without it a value from your environment wins, and `.env.testing` is
  not read for the same reason. The message names the lines set without
  `force="true"`, a `DB_URL`/`DATABASE_URL` in `.env` that would override them,
  or `--no-configuration`. `php artisan dusk` is always refused (Dusk swaps in
  its own environment file). To switch only this check off, set
  `database_test_guard: false` in `.rsct.json` yourself.
- **"a command that mentions database_guard or database_test_guard"** —
  switching the database rules off is your edit of `.rsct.json`, not the
  agent's.
- **"'…' here would run commands it reads from a pipe or from another command's
  output"** (since 2.22.0) — `… | sh`, `curl … | bash`, `… | iex`; the guard
  cannot read piped code. Write the commands out.
- **"the package.json script '…' that this command runs is refused"** (since
  2.22.0) — the script `npm run`, `yarn`, `pnpm`, `bun` or `composer` would run
  does something the guard refuses; the reason follows. Run it yourself, or call
  the RSCT tool for the git step.
- **"a command over 64 KiB is refused"**, **"a single command with more than
  2048 words is refused"**, **"could not finish judging this command in time"**
  (since 2.22.0; since #164 also a long command whose wrapper options can be read
  in dozens of ways) — write long input to a file with the Write tool and run a
  short command.
- **"the command nests shells or substitutions too deeply to be read"** — more
  than eight levels of shells, substitutions or `Start-Process`; write it out
  plainly. **"could not read the tool call"**, **"names no tool"**, **"carries
  no command text"** — the call itself was malformed; nothing ran.
- **"the terminal guard failed (…), so nothing ran"** — the guard itself broke
  on that command. Run what you need in your own terminal; if every command is
  refused, see below.

**Every terminal command, every edit, or every Notion tool is refused.** A guard that cannot run
blocks rather than lets everything through: its entry ends in `|| exit 2` and
carries `"onFailure": "block"` on purpose. The usual causes are a script missing from `.rsct/scripts/` (deleted,
or cleaned away before it was committed), a machine where `node` is not on the
PATH Claude Code gives its hooks (a teammate who has Claude Code but not Node),
or a guard that breaks on every call (`guard_failed`, "the terminal guard
failed", "the governance guard failed"). "timed out; blocking because onFailure is "block"" is Claude Code saying
the guard did not answer in time. When the script or Node is missing, the message is Node's or the
shell's own error, not an `[rsct]` line.

The agent cannot repair this: its commands go through the same guard, and the
edit guard refuses a settings edit that changes or removes an RSCT hook. Repair it
yourself:

1. In your own editor, remove the `hooks.PreToolUse` entries whose command
   contains `.rsct/scripts/` from `.claude/settings.json` (and
   `.claude/settings.local.json`, if they are there). If only the scripts are
   missing and they are committed, `git checkout -- .rsct/scripts` in your own
   terminal restores them instead.
2. Run `/rsct-setup` again. It installs the scripts and registers the entries.

If the guard breaks on every call even after that, `/rsct-setup` has put the
same build back: leave the entry out, update `rsct-mcp` with the installer, and
report it as an issue. On a machine without Node, install Node: the guards
need it to run. When
removing RSCT from a project, take the entries out first, then delete
`.rsct/scripts/`.

**Windows without Git Bash.** Claude Code then runs hook commands in
PowerShell (from the documentation; not measured), which cannot run
`NODE_OPTIONS= node … || exit 2`. With `"onFailure": "block"` on Claude Code
2.1.295 and later, every edit, every terminal command and every Notion tool is then
refused; on an older version, Windows PowerShell 5.1 does not parse the command, so the guards
would not run and `rsct_status` cannot tell. Install Git for Windows.

**One blind spot worth knowing.** RSCT only reads this project's
`.claude/settings.json` and `.claude/settings.local.json`. A hook you registered
in your user-level `~/.claude/settings.json` really does run, but RSCT cannot
tell it apart from one registered for a different project, so it reports the
hook as not found here. Moving the entry into the project is the fix; it is also
what lets your teammates get the same enforcement.

**`git config`, `git init`, `git clone` or `git remote` is refused (since 2.24.1).** The guard
refuses `git config` writes — set, add, replace, unset, rename or remove a section, `--edit` — in
the sections whose keys can make git run programs inside RSCT's approved calls (`core`, `filter`, `credential`, `remote` and the like);
`git init` or `git clone` with `--template`, `--separate-git-dir` or such a key in `-c`/`--config`, or in a command that sets git's template or configuration variables or a home folder (`HOME`, `XDG_CONFIG_HOME`, `USERPROFILE`); and `git remote add`/`set-url` with a URL that runs
a transport helper (`<x>::…`, or a scheme git does not handle itself). Reads pass (`git config
<key>`, `--get`, `--list`). Run the change yourself, in your own terminal.

Since 2.24.2 those variables are looked for in every part of the command `git init` or `git clone`
runs in — nested shells, `eval` texts and the package scripts the command starts — also when the name
is split by quotes or escapes, a home folder variable `read`, `for` or `printf -v` sets, and in
PowerShell when it is joined from quoted strings or set through `Env:`; `git init-db`, `gh repo
clone` (and `fork`/`create --clone`), `scalar clone` and `git-init` get the same check. In bash, a
command that runs `git init` or `git clone` is also refused when it glues part of a git or home folder
variable name to a variable, a substitution, or a brace or glob pattern; write the name out.

## "[rsct] Notion write blocked"

The governance guard (#164) refused a Notion tool call. It acts only when a universe of the
project keeps its governance in Notion, `.rsct.json` names a root in `universe.notion_roots`, or
this machine keeps a Notion key or id list for a root under `~/.rsct/keys/notion/`; otherwise
every Notion call passes. The claude.ai connector's reads and personal tools (favourites,
sidebar, calendar, uploads) pass on Claude Code 2.1.274 or later. The message names the reason:

- **"would change the org's governance in Notion"** — the call names the root, a page in the
  saved id list, or a page the root's saved key can see. Make the change in Notion yourself. The
  agent must not reach it another way (the browser, Claude in Chrome, computer use, the Notion
  API, a terminal command or an artifact); the message says so.
- **"could delete, move or rewrite page …, which holds the governance root"** — the page or
  database right above the root. Editing it passes while the call does not name the root; deleting,
  moving or trashing it, restoring a version, or rewriting it with `allow_deleting_content` does
  not. A `replace_content` there has to keep the tag of the root page, which names it, so it is
  refused too: change the other text with `update_content`. Move the root to the top of the workspace where you can;
  `rsct-mcp notion-key` says when it is not there.
- **"no walk of governance root … is saved on this machine"**, **"no Notion key for governance
  root …"** — the guard cannot look a page up. Run `rsct-mcp notion-key` in your own terminal
  (RSCT must be installed there). Until then, a write that names a page outside the saved list is
  refused; a page or database created without a parent passes when it names no governance page.
- **"the saved list of governance ids for root … could not be read"** — run
  `rsct-mcp notion-key --refresh` until it completes a walk: a list moved aside (`.corrupt-…`) with
  no new one beside it counts as unreadable too. The guard never moves the file. For a root of an organization
  you no longer work with, delete `~/.rsct/keys/notion/<root id>*` in your own terminal.
- **"it names a comment"**, **"a discussion"**, **"a view"**, **"a folder"**, **"a suggested
  edit"**, **"an upload"**, a meeting note tied to a calendar event or without a parent — RSCT
  cannot tell which page that touches. Make it in Notion. A root this machine keeps for another
  organization is enough for this one, in any project.
- **"it names N pages, more than the 12 RSCT checks in one call"** — split the call.
- **"Notion did not answer in time, or answered in a way RSCT cannot read"** — the lookup has
  5 s and 24 requests; a 401, 403, 429 or 5xx counts as not answered. Try again; if it keeps
  failing, check the key with `rsct-mcp notion-key --refresh`.
- **"a version of the universe's .universe.json says the governance lives in Notion, but its
  link is not one RSCT can read"**, **"`universe.notion_roots` in a version of .rsct.json is not
  a list of Notion ids RSCT can read"** (a link instead of an id, or a file a merge left
  unparseable), **"git could not read every version of the universe"** — fix the
  file, or see `rsct_status` for what git said.
- **"This Claude Code does not say which server a tool comes from"** — update Claude Code to
  2.1.274 or later. Until then every Notion tool counts as a write.
- **"This tool does not come from the claude.ai Notion connector"** — another Notion server (a
  local MCP server, a plugin). Its tools all count as writes; read the governance with
  `rsct_get_universe`.
- **"reading the universe took too long"** — git took over 10 s; try again.
- **"the governance guard failed (…)"** — see "Every terminal command, every edit, or every
  Notion tool is refused" above.

A root page the org no longer uses keeps its protection: the developer takes its id out of
`universe.notion_roots` in `.rsct.json`, in every project, and commits (the agent is refused), then
deletes `~/.rsct/keys/notion/<old id>*`.

A teammate who opens the project without RSCT installed still runs the committed guard, with
Node. It knows the governance lives in Notion only from a clone of the universe it can find or
from `universe.notion_roots` in `.rsct.json`. With one of them and no saved key, their Notion
writes that name a page are refused; they install RSCT and run `rsct-mcp notion-key`. With
neither, the guard has nothing to protect on that machine and every call passes.

## `/rsct-universe` stops on where the governance lives

It writes nothing until the source is clear (#164). The message names the reason:

- **"rsct-mcp was not found or is older than this prompt"** — the universe names a source, or you chose
  Notion, and only a current server reads and records it. Run `bash scripts/install.sh` from the
  framework's clone, then `/rsct-universe` again.
- **"the universe has a governance choice RSCT does not follow yet"** — the `.universe.json` in your copy
  differs from the version RSCT follows. If the change is already merged into the default branch of the
  universe, let the agent run `rsct_universe_sync` and run the command again; if not, commit and merge it
  first. If it is not yours, undo it. (When the default branch says the governance is in git, Notion only
  in your copy, as an edit or a commit, does not stop it, unless something fetched from the remote
  since the last sync changes the choice too: it links the project to git and says so.)
- **"is not one RSCT can use"** — the `governance` in your copy has a link or a value RSCT does not accept.
  Fix or undo it, and do not commit it: merged, it would leave the whole org with no source.
- **"This folder has no .universe.json"** — run `/rsct-universe` inside the universe to create it.
- **"the developer fixes .universe.json first"** — the file is not JSON, or `governance` is not a source
  RSCT knows. `{ "source": "universe" }` and `{ "source": "notion", "notion_url": "<link>" }` are.
- **"that is not the link of a Notion page"** — use "Copy link" on the page itself. A link opened in a side
  peek (`?p=`), a public `notion.site` page and a bare id are refused.
- **"git could not read every version of the universe"** — see `rsct_status` for what git said (a folder of
  another user, a broken worktree).
- **"has an empty name, local or remote"** — an empty value makes RSCT reject the whole `.rsct.json`, as if
  the project did not use it. Take the key out.
- **"link NOT finished"** — the root page is not in `.rsct.json`, so a machine without the universe would
  not protect it, or section 0 of `CLAUDE.md` still has the git sections. Fix the cause and run the block
  again before you commit.

`rsct_load_context` says to run `/rsct-universe` in a project when its section 0 still points at
`docs/governance/`, or its `.rsct.json` does not name the root page.

## "This project's RSCT enforcement scripts are not the ones rsct-mcp vX ships"

Lower-key than the message above, and usually harmless: the scripts are present,
they just are not byte-identical to the copies the running server carries. Almost
always it means the project has not been re-synced since a framework update.

It does **not** mean a fix is missing. Those scripts are bundles — they embed
config and helper code — so an unrelated change elsewhere in the framework
changes their bytes. RSCT only reports that they differ, because that is all it
can prove locally.

Fix: run `/rsct-setup`, then restart the IDE.

Two cases where the message is expected and fine:

- `.rsct/scripts/` is committed to the repo, so a teammate whose global
  `rsct-mcp` is older than the committed scripts will see it until they update
  the binary. Update `rsct-mcp` — do not re-run setup to "fix" it, that would
  push the scripts backwards. With an `rsct-mcp` of 2.12.3 or older, "backwards"
  means back to an edit guard that cannot block.
- You updated the binary and ran `/rsct-setup` but have not restarted the IDE
  yet.

## "commit message has N non-empty lines; the limit is N"

`rsct_request_commit` rejected the commit before asking you to approve anything —
nothing was committed and no approval was spent. Rewrite the message shorter and
call it again.

The rule: say what changed and why. The diff already shows the file-by-file
detail, and a long body encodes a session narrative that ages badly and makes
`git log` unscannable. Blank lines are not counted, so paragraph spacing is free.

If your project genuinely wants longer messages, set a number in `.rsct.json`:

```json
{ "commit_message_max_lines": 30 }
```

Note the value is a **number**, not a string — `"30"` in quotes is ignored, and
the default of 15 applies.

## A commit is refused with `secrets_unreadable`, `staged_paths_unreadable`, `staged_state_unreadable` or `staged_changed`

Since 2.23.0 `rsct_request_commit` reads exactly what git is about to commit and refuses a commit
it could not read, instead of letting it through unchecked (ADR-039, ADR-040). Nothing was
committed.

- **`secrets_unreadable`, `staged_paths_unreadable`, `staged_state_unreadable`**: git failed, did
  not answer in time (120 s for the secrets scan, 30 s for the list of staged paths and for the
  staged tree, HEAD and branch), or could not tell whether the folder is a repository. The reason
  quotes git when it said something. Another git process holding `.git/index.lock` is waited for
  about a second before `staged_state_unreadable`.
  - Retry once.
  - If one very large file keeps failing the read, split the commit.
  - Otherwise commit that change by hand in your own terminal.
- **`staged_changed`**: what is staged, HEAD or the branch changed between the approval dialog and
  the commit, or the branch changed while the commit was being prepared. Something ran `git add`,
  `git commit`, a checkout or a branch switch meanwhile. Look at
  `git status` and ask again, so the dialog shows what will be committed.

## A commit, push, merge or rebase is refused with `anchor_unconfirmed`

Git could not confirm which repository the project belongs to, so RSCT cannot check the approval
against the ones already used nor find the audit log of the repository (ADR-070). Nothing was
changed and no dialog was shown. The reason quotes the first line git printed.

- **`detected dubious ownership`**: git refuses a folder that another user owns. Add the folder git
  names to git's `safe.directory` only if you trust its owner, and never as `'*'`.
- **"git could not be started"**: git is not installed or not on the PATH of the process that runs
  Claude Code. Install it (2.28+) or fix the PATH, then restart Claude Code so it sees the new PATH.
- **"git found no work tree here"**: the project folder is a bare repository or sits inside `.git`.
  Open the project from its working folder.
- **a `.git` git cannot read** (a linked worktree whose main folder was moved or deleted, a broken
  `.git` file): repair it with git; for a moved main worktree, `git worktree repair` from its new
  place (git 2.30+).
- **"git answered in a form RSCT cannot read"**: an unusual git or a wrapper around it. Run
  `git rev-parse --is-inside-work-tree --git-dir --git-common-dir --show-toplevel` in the project and
  check that it prints four lines, the first `true`.
- **"a .git at <folder> that git did not use"**: git passed over a `.git` on the way (ADR-071). It
  cannot read it (its permissions, a broken link, something that is not a folder or a file), or it
  is not a repository (an empty folder, a `.git` without `HEAD`), so git answered for a repository
  around it, or for none. Check whether that folder should be a repository: if it should, repair its
  `.git` so git can read it; if it should not, that `.git` is a leftover for you to decide on. RSCT
  never removes it.
- **"the repository this folder belongs to changed since the server started"**: git now answers
  otherwise than when the server started — a `git init` in a folder above the project, a `.git`
  moved away or put back, the project folder moved into another repository. RSCT keeps the
  repository it found first for the whole session (ADR-071): put things back as they were, or
  restart Claude Code to use the new answer. A `git init` in the project folder itself, when it was
  in no repository, is taken with no restart.

Once git answers as it should, the next call works: RSCT keeps a failure only for the call that met
it, so no restart is needed, except for a changed repository. Meanwhile the same cause shows elsewhere: `rsct_phase_code_start` with run alone
and the REVIEW of pending phases refuse, `rsct_session_record` answers `anchor_unconfirmed`, the
auditor reads as on, `rsct_audit` reports `audit_history_unknown`, and `/rsct-uninstall` stops in
Phase 1.6. The entries written meanwhile sit in the project's own `.rsct/audit.log` (or its
`audit.path`), each with `"anchor_unconfirmed":true`; no reader takes them, and the uninstall names
them as `UNCONFIRMED_ENTRIES`.

## A commit returns `committed_with_drift`

The commit that landed is not exactly what you approved. Its tree or parent differs from the one
recorded before the dialog — most likely a git `pre-commit` hook that staged more or rewrote a
file. The hints list the paths that changed and how many secret findings they carry, and the audit
log records `request_commit.tree_drift`.

- Check those paths in the commit (`git show --stat HEAD`) before any push.
- To take the commit back, `git reset --soft HEAD~1` undoes it and keeps everything staged (on a
  first commit, `git update-ref -d HEAD`).
- If the hints say the commit landed on another branch, a hook switched the branch during the
  commit: find the commit (`git log --all --oneline -3`) and undo it on the branch that has it.
- If a code file the hook changed is among them, the next commit is refused with `review_drift`
  until `rsct_phase_review_start` / `_complete` covers it. Other files (a README, a JSON file) are
  reported only: a REVIEW stamps code files, so it could not clear a lock on them.
- A hook that only reformats code files the REVIEW already accepts does not trigger the lock.
- The same status, with "RSCT could not compare the commit", means git committed but RSCT could
  not read the commit back. Check it the same way.

## A commit returns `mutation_failed` and says HEAD moved or the branch changed

`git commit` reported a failure, but HEAD now points at a commit RSCT did not check, or at another
branch — most likely a git hook. The audit entry carries `head_moved_to` or `head_ref_now`. The
approval counts as used and a plan token's action is not refunded.

- Look at what is there before any push: `git show <sha>`, or `git log --all --oneline -5` when
  the branch changed.
- Undo an unwanted commit on the branch that has it (`git reset --soft HEAD~1` keeps its changes
  staged; on a first commit, `git update-ref -d HEAD`), then switch back to your branch.
- Then fix or remove the hook, and ask for the commit again with a fresh approval.

Since 2.24.0 what landed on the approved branch is checked as a successful commit would be: when
it carries code no REVIEW covers, or a secret finding no dialog showed, `review_drift` is armed and
the hint names the paths. Run a REVIEW over them (or undo the commit) before anything else.

## A push, merge or rebase is refused with `review_drift`

A commit landed code no REVIEW covers, or a commit, merge or rebase landed a secret finding no
dialog showed you. Since 2.24.0 an armed `review_drift` lock refuses pushes, merges
and rebases as it refuses commits. The refusal names the paths. Look at them, then run
`rsct_phase_review_start` / `_complete`: a REVIEW that releases a lock armed by secret findings lists
them in its dialog. Or undo the commit that brought them.

## A push is refused with `secrets`, `secrets_unreadable` or `push_url_unreadable`

Since 2.24.0 every commit a push carries is scanned on its own, so a secret added in one commit and
removed in a later one is still found — the history carries it.

- `secrets` — the refusal's `secrets_check.findings` names each finding (file, line, rule and
  commit). Remove it from history before pushing (`git rebase -i`, or `git commit --amend` for the
  last commit), or, for a known test value, ask again with `dev_approval.override_secrets_check`:
  the dialog lists the findings with that reason.
- A push whose push URL names another repository than the fetch URL (a fork), or with another
  remote named `<remote>/…` (in any letter case), reads the whole history; if older commits carry secret-like test data,
  that needs the override.
- `secrets_unreadable` with "is not a commit" — the push sends a tree, a blob, or a tag on one,
  which RSCT cannot scan. Push it by hand.
- `secrets_unreadable` — the scan could not finish (for example, a very large first push). Push by
  hand in your own terminal.
- `push_url_unreadable` — `git remote get-url --push --all` failed. It needs git 2.7 or newer.

## A tag no longer goes out with my push

Since 2.24.0 `rsct_request_push` runs with `--no-follow-tags`, so `push.followTags` cannot send a
tag the dialog did not show. Push the tag on its own: `branch: "refs/tags/<name>"`.

## A push is refused because of a submodule

When the repository config would push or check submodules (`push.recurseSubmodules` set to
`on-demand`, `only` or `check`, or `submodule.recurse` true), RSCT runs the push with
`--recurse-submodules=check`: git refuses when a submodule commit the push refers to is not on a
remote-tracking branch of that submodule. Push the submodule first (a commit reachable only from a
tag does not count), then push again.

## A merge, rebase or push is refused with `source_moved`, `target_moved` or `push_url_changed`

The source branch (merge) or `ref` (rebase) is pinned to its commit before the dialog, and git runs
on that commit. `source_moved`: it moved after the dialog (another session, an IDE auto-fetch).
`target_moved`: HEAD is on another branch or commit than at the dialog. `push_url_changed`: where
the remote pushes changed after the dialog. In each case the operation would not be the one you
approved — ask again. `source_unreadable`: git could not resolve the name to a commit; check it.

## The dialog lists "Programs git runs inside this …", or a call is refused with `programs_unreadable`, `programs_changed` or `programs_moved`

Since 2.24.1 commit, push, merge and rebase list every file in the hooks folder git runs and every
configured key that runs a program (ssh command, credential helper, filters, merge drivers,
signing, remote programs, transport helpers, the gc hook), with where each comes from, and for a push to a
local path that repository's own. A merge, rebase or squash also lists the hooks it brings into a
hooks folder kept in the work tree. Since 2.24.2: a hook only the incoming side changed is listed in
that exact version, and a rebase also lists each version the replayed commits carry; a hook changed
on both sides, that differs between the merge bases, that git may fill with content moved in from
another file or folder, or that a rebase merges (the upstream changed it, even back again, or a merge
sits among the replayed commits) is listed as merged while git runs, because its content is not known
before git runs it — read both versions before you approve; a hooks folder the incoming side changes
(another letter case, a tracked link pointed elsewhere) is listed too; with `merge.autoStash` or `rebase.autoStash` on, each tracked hook is also listed as committed at
HEAD. `NEW OR CHANGED` marks what your last approved call did not
list; the first call after the upgrade marks everything. If you did not add an entry, find out who
did before you approve.

- `programs_moved` — the list changed between the dialog and git; ask again.
- `programs_unreadable` — git could not read the repository or its configuration (for example a
  `dubious ownership` refusal), or a file in the hooks folder could not be read, or a push URL names a local path git cannot read as a repository (or another user's home, `~name/…`, or a relative `file://` URL, which RSCT does not resolve). Fix that, or run
  the operation by hand.
- `programs_changed` — a plan token never covers a new or changed entry: commit with a per-action
  `dev_approval` once, so the dialog shows the list. A protected push whose remote-tracking ref is
  missing is also refused with it when its coverage dry run would run a program the list marks new;
  an approved commit, push, merge or rebase records the list, or push by hand.

## A plan-token commit is refused with `universe_changed`

Since 2.24.1 the contract gate compares what it reads with the last approved commit: the
universe folders, the gate mode, the app name, each universe's history and its contracts. A
change, or a first read in a multi-repo project, needs one commit with a per-action
`dev_approval`, whose dialog shows what changed.

## A plan-token commit is refused with `memory_changed`

The project memory is on and the commit carries a decision or a knowledge file, which a batch
authorization never covers. Commit it with a per-action `dev_approval`; its dialog lists the files, and the
token keeps its actions for the other commits. If you turned the memory off by hand, it counts as on until
the commit that carries that change to `.rsct.json`.

## A plan-token commit is refused with `auditor_changed`

The commit switches the auditor off or loosens it in a `.rsct.json` (takes a tier out, or changes
`local_only` or `require_eval`), which a batch authorization never covers. Commit it with a per-action
`dev_approval`; its dialog names the change.

## `rsct_phase_code_start` is refused with `auditor_plan_changed`

The auditor is on, and the V of this `spec_ref` named another master plan than the `plan_slug` you passed.
Pass the `plan_slug` the message names, or run the V again with the other plan.

## A phase is refused with `auditor_verdict_missing`

The auditor is on and covers the task's tier, and the role of this phase has no record for the plan or change
as it is now (`pm` at the end of V, `qa` at the end of T, `reviewer` and the `qa` of the change the REVIEW
started from at the end of REVIEW; the `pm` again at the code start). Call `rsct_auditor_run`; when it answers
`fallback`, do the role with `rsct_auditor_self_review`. A record covers exact bytes: a file changed after the
audit needs a new one. "The code changed after the T" means the REVIEW started from code the `qa` never saw:
run the T again with its audit, then start the REVIEW again.

## A phase is refused with `auditor_rejected`

The auditor rejected the role with blocks that quote the project's rules. Fix each block and call
`rsct_auditor_run` again; the next audit says whether each was resolved. If the developer decides to go on with
a block open, `rsct_auditor_release` asks them in a dialog; with no desktop dialog there is no release. In the
REVIEW, a rejected `qa` of the change it started from is settled in the T: discard the REVIEW
(`rsct_phase_abandon`), run the T again, then start the REVIEW again.

## A phase is refused with `auditor_plan_changed`

The plan changed after the code start, or its frozen copy is gone or no longer matches (then it was set aside
and `rsct_load_context` says so). The auditor checks the work against the plan the V approved: put the plan
back, or run the V again and start the code phase again. The `Status` and `Last update` rows and the
`## Approval` section can change freely.

## A plan-token commit is refused with `auditor_unreviewed`

With the auditor on, a batch authorization covers a commit only when each file it carries, at those exact bytes,
is in a change of the task in `.rsct/phase-state.json`, since its last code start, that the reviewer role
approved or the developer released. Its qa or reviewer done by the agent itself, a file changed after the
verdict, a submodule pointer, a file mode or a new executable file makes the commit need a per-action
`dev_approval`, whose dialog the developer answers.

## `rsct_auditor_run` falls with `not_measured`, `eval_failed` or `eval_stale`

The project sets `require_eval`, and the auditor configured on this machine has not passed the evaluation set in
this role (ADR-065): `not_measured` when it was never measured in full, `eval_failed` when it was measured and did
not pass, `eval_stale` when it was measured with another version of the set or of the instructions (after an RSCT
update, for example). Ask the developer to run `rsct-mcp auditor eval --role <role>` in their own terminal; for
`eval_failed`, choosing another model with `rsct-mcp auditor set` comes first, since new runs add to the results
already saved and never replace them. A new configuration (another provider, address, model, output mode,
temperature, context window or key) starts from nothing; the daily limit, the time limit and the local hosts do not
count. Below about 27,700 tokens of context no role can pass, and `qa` and `acceptance` need about 28,150 (each
floor is in ADR-065): the long cases do not fit and count against the model, so another run only spends calls;
declare a larger context window with `rsct-mcp auditor set` if the model holds one, or choose another model. Without
`require_eval`, the auditor runs and the verdict records `eval` as it is.

## `rsct-mcp auditor eval` refuses or stops

- **"The evaluation measures only an auditor configuration approved on this machine"** — run `rsct-mcp auditor
  set`, or answer the approval window; without a desktop there is no window, and no evaluation. A Yes in that
  window also approves the audits of every project that turns the auditor on, as any approval of the
  configuration does.
- **"… needs N calls left to start (two per case; …), and X of the L allowed today are left"** — a case usually
  takes one call and can take up to four, and a run starts only with two per case left; one that starts can still
  stop at the limit, keeping what it saved. The advice follows the numbers: try again tomorrow, when the count
  starts again (the audits count against it too), only when the daily limit covers the run; without `--role`,
  measure one role now when one fits, or one role a day when the limit covers one role and not all four;
  otherwise raise the daily limit to at least the number it names, with `rsct-mcp auditor set` (this clears the
  approval: the window asks again at the next use, an `eval` or an audit); the results already saved stay, and a
  new run measures every case of the role again. This is checked before the approval window opens, and again
  after it.
- **"The call count for today could not be read"** — the file `usage-<day>.json` in the auditor's folder is held
  by another program, is not a file, or its text is not a valid count; nothing was sent. This check never moves
  it aside, so `eval` refuses again until the count is fixed. The next call that counts against the daily limit
  (`rsct-mcp auditor test`, for example) moves aside only a file whose text is not a valid count, fails, and the
  call after it starts the count again; a folder in its place, a file held by another program or one without
  permission stays, and every call fails until it is fixed.
- **"Stopped at case …"** — the network, the proxy, the certificate, the key (401/403), the address or the model
  (404), the server's rate limit (429, also a provider out of quota, and a 429 that ran out of time after it asked
  to wait, when the waits and the tries before them took more than a tenth of the time limit), an account with no
  credit left (402), a server error (5xx or overloaded, a 503 or 529 also when the time ran out after such waits; a
  504 or 524 is the next item), the daily limit used up meanwhile, or the daily count failed (exit 1). The cases
  before it are kept; solve the cause and run it again, and the cases tried least go first. When a server error or a
  dropped connection stops every run at the same case, the server, or a gateway in front of it, fails on that case
  (a long prompt), not for a while, and the role cannot be measured with that server as it is. A 429 that stops
  every run at the same case while `rsct-mcp auditor test` passes alone may come from a key whose limit of tokens
  per minute is below the size of that case (not measured); the stop says to try again later and does not point at
  the case. A stop during the run prints the decision of each role it can judge: the roles that ended, and the role
  it stopped in when that role already has a result for every case (from an earlier run too), counted over its
  complete rounds only; the roles it names to measure one by one leave those out.
- **"… and the small fixed request of `rsct-mcp auditor test` failed too"** — the case ran out of time, a gateway
  in front of the server gave up waiting (504 or 524), or the server rejected it by status (400, 413, 422, or a
  status RSCT gives no meaning of its own) or sent a reply RSCT could not read, and the fixed request failed the
  same way (the same status, or out of time again, a gateway giving up counted as out of time) or with any other
  failure of the list above (the daily limit and its count aside, see the next item): the server or the network
  failed the next call too, so nothing was scored for the case. Check them with `rsct-mcp auditor test`, then run
  the evaluation again. When the fixed request passes or fails another way, the case counts against the model and
  the run goes on. An answer of the model outside the schema, too large, cut short or refused counts against it
  without the fixed request. After a time-out, if `rsct-mcp auditor test` passes alone and every run stops at the
  same case, the server may still be working on the call it gave up: raise the time limit with
  `rsct-mcp auditor set` (this clears the approval: the window asks again at the next use, an `eval` or an audit;
  the results already saved stay, and the limit applies to the audits too). After a 504 or 524, the same pattern
  means a gateway in front of the server gives up on that long case before the server answers: raise the time
  limit of that gateway; a longer one in the configuration does not help.
- **"… could not be finished (…), so the case counts against the model"** — the fixed request that tells a
  failure of the model from one of the server needed one more call, and the daily limit or its count had none:
  the case was saved as failed and the run stopped. At the last case of a role, the role is judged instead and
  the run goes on: the next call that finds no call left stops it, with nothing sent, usually the first call of
  the next role; when the count can be read again in between (another RSCT process let go of it, or an unreadable
  count was moved aside and starts again from 0) or the day changed, the next role is measured. A case that does
  not fit the context window takes no call and is saved as failed before that stop.
- **"Stopped before the next call: the approval of this configuration is gone"** — `rsct-mcp auditor off` ran,
  `rsct-mcp auditor set` saved a configuration, or the configuration or the key changed while the run went on
  (exit 1). The cases measured before it stay and no other call was sent; a call already in flight finishes. Run
  `rsct-mcp auditor eval` again: it asks the approval of the configuration on disk.
- **"The configuration saved now is not the one this run measured"** — after a stop, the configuration on disk is
  another one (another provider, address, model, output mode, temperature, context window or key): the roles
  judged above hold for the configuration the run started with; measure the roles it names for the one saved now.
  A role it names as ended with its results gone (replaced by another run, or a broken file set aside) counts for
  the configuration of the start only once that configuration comes back and the role is measured again. **"No
  auditor configuration can be read now"** says the same when `off` ran, or the configuration or the key cannot
  be read.
- **"The results could not be saved: …"** — before the first call, `eval.json` in the auditor's folder cannot be
  read (not a regular file, such as a folder or a symbolic link in its place, or no permission); nothing was
  sent. Fix or remove it and run again.
- **"The result of case … could not be saved"** — `eval.json` in the auditor's folder could not be read or
  written, would pass 1 MB with this save (`are full`), or another RSCT process was writing it. The cases saved
  before it stay, unless the stop says the file was broken. A file whose text is not valid, or that is over 1 MB
  (only an outside edit makes one), is moved aside instead, and every result starts again: the run says so before
  its first call ("… are broken: the first result this run saves sets them aside …") and names the copy when it
  makes it ("… set aside as …"), also when the save after it fails; the copy keeps the old text. A newer RSCT
  that changed the file makes an older one read it as broken: to keep those results, put the copy back as
  `eval.json` once the newer version runs again. When it is full, move `eval.json` aside (or remove it) and run
  again: every saved result goes, for every model and role, and each role reads `not_measured` until measured
  again.
- **"The saved results keep at most 50 entries, so the results of … were dropped"** — `eval.json` keeps one entry
  per configuration and role, 50 at most, and the save that needed room dropped the one written longest ago: that
  model, as configured then, reads `not_measured` for that role until measured again. An entry is written only
  when it is measured, so a configuration in use, measured once, is the first to go after many others are
  measured.
- **"… not judged, because …"** (exit 1) — at the end, the saved results could not be read back, or no longer
  hold every case of the role (another run replaced them, or a broken file was set aside). Run it again: it
  measures every case of the role again (one to four calls each), the ones it cannot find first. When the file
  only cannot be read (a folder in its place, no permission), the results stay on disk: fix that and check with
  `rsct-mcp auditor show` before measuring again; a stop of a run without `--role` says the same.
- **`Evaluation set 1: unknown, because …`** in `rsct-mcp auditor show` — `eval.json` in the auditor's folder is
  broken (the next `eval` sets it aside and starts again) or cannot be read (fix or remove it); level 1 reads
  either as no result, `not_measured`. When it says **the saved key could not be read**, `eval.json` is not the
  cause: keep it and run `rsct-mcp auditor set`, which saves the key again (this clears the approval: the window
  asks again at the next use). The results count again once the same key is saved, since the measure holds the
  key's fingerprint; meanwhile level 1 falls with `key_unreadable`.
- Exit 3 means a role was measured and did not pass. With 10 cases of each kind one case is noise: another
  round adds to the count, and a model near the bar may need a few.

## `rsct_auditor_run` answers `subagent`

The auditor could not do the role, and the project has the subagent mode. Start the subagent with the Agent
tool: `subagent_type` `"rsct-auditor"`, `description` `"RSCT auditor"`, the code as the whole prompt, and no other parameter but
`run_in_background`, which Claude Code adds by itself (a `model`, a `name` or an `isolation` closes the code). Then call `rsct_auditor_run` again: it answers `in_progress` while
the subagent works (do not start it again), and its verdict once it answered. Do not send the subagent messages while it works: they
are refused, and a message that resumes it closes the code. If the subagent cannot run or stopped with no
verdict, call `rsct_auditor_run` with `subagent_failed` and one sentence saying why, also after RSCT closed
the code; the developer sees it as declared by you, and the role falls to your own review. For the
acceptance, add `role "acceptance"` and the same `source` to each of these calls.

When the hook refuses the start with **"the marker of this code is not in this project's folder"**, the server
wrote the code for another project folder than the one the hook reads (a session opened in a subfolder of the
project or in another folder of the repository), or the marker in `.rsct/auditor/waiting/` was deleted or
changed (rarely, the clock moved back since the code was given). Call `rsct_auditor_run` with
`subagent_failed`; the code is still open until then. When it refuses because **"the folder of the auditor
markers (…) is a link or a file, cannot be listed, or holds an entry RSCT cannot check"**, fix that folder as
the entry below says, keeping the markers in it, and start the subagent again.

## Every Agent call is refused by the hook of the subagent mode

The hook of the subagent mode refuses only the `rsct-auditor` subagent; when every subagent is refused, with
the shell's or Node's own error (`node: command not found`, `Cannot find module`), the hook cannot run (no
`node`, the script `.rsct/scripts/auditor-agent-guard.js` missing or broken). Run
`/rsct-setup`; or, in your own editor, remove the entries that run `auditor-agent-guard.js`,
`auditor-caller-guard.js` and `auditor-subagent-start.js` from `.claude/settings.json`. Right after setup
turned the auditor off, neither helps, because the entries are already gone from the file: restart Claude
Code (see "After turning the auditor off" below).

With the auditor on, the install notice says it too: it names an auditor script missing or unreadable in
`.rsct/scripts`, and each entry still registered without its script, which refuses every call it matches
until `/rsct-setup` puts the script back (an entry edited from the form RSCT writes may refuse those calls or
let them through). Until then level 2 falls with `hooks_missing`. **"The auditor script … is not the copy this
rsct-mcp ships"** means the script in `.rsct/scripts` differs from the one the installed rsct-mcp carries (an
older setup, or an edit): run `/rsct-setup`; level 2 still runs meanwhile.

## `/rsct-setup` did not install or remove the subagent mode

Setup Phase 4.V.e3 says why in one line:

- **"the auditor switch could not be read (…): the subagent mode was left as it is"** — a `.rsct.json` from
  this folder up to the top of the repository, in the working copy or at `HEAD`, is not valid JSON or cannot
  be read, or git failed. The parentheses name the file, by its path from the top of the repository, the
  folder that could not be resolved, or the git step and the first line git printed (for example `detected dubious ownership`: add the folder to git's
  `safe.directory` only if you trust its owner). Fix it and run `/rsct-setup` again; until then setup neither installs nor removes anything of the
  subagent mode.
- **"… was changed after RSCT wrote it, so it was kept … installed by rsct-mcp vY, this is vX"** —
  `.claude/agents/rsct-auditor.md` keeps RSCT's `rsct_version:` line, but its text is not one an RSCT version
  shipped. If vY is newer, update rsct-mcp; otherwise delete the file yourself and run `/rsct-setup`. While it
  stays, the server answers `definition_changed`.
- **"… was not written by RSCT (it has no rsct_version line), so it was kept"** — move the file out of
  `.claude/agents` or delete it, then run `/rsct-setup`. Renaming it inside `.claude/agents` is not enough: the
  server refuses while any other definition there, in a parent folder's `.claude/agents` or in
  `~/.claude/agents`, names `rsct-auditor` in its front matter. To keep your own agent, give it another file
  name and another `name:` line.
- **"… has the text this rsct-mcp ships but no rsct_version line"** — the subagent mode can use it, but setup
  will not update it. Delete it and run `/rsct-setup` to let RSCT manage it.
- **"… is a link"**, **".claude/agents is a link"** — make it a plain file or folder, or delete it, then run
  `/rsct-setup`. Setup never writes through a link; the server still accepts a correct definition in the
  folder a linked `.claude/agents` points to.
- **After turning the auditor off, Claude Code refuses every Agent, Task or SendMessage call** (a hook cannot
  run) — the session still runs the hook entries it read before setup removed them and their scripts.
  Claude Code reloads its settings when the file changes, but a `ConfigChange` hook can skip that reload
  without a message, and the old entries then stay until a restart. Restart Claude Code.
- **"the RSCT auditor hooks could not be removed from .claude/settings.json"** (auditor off) — the file could
  not be written. Setup keeps the scripts and the definition, because an entry without its script refuses
  every call it sees, and ends with exit 1. Make the file writable and run `/rsct-setup` again.
- **"an auditor hook script is missing beside the sanitizer"**, **"agents/rsct-auditor.md not found in
  rsct-mcp"** — the rsct-mcp installed is older than the setup prompt; update it and run `/rsct-setup`.
- **"an RSCT auditor hook is still registered in a file RSCT does not change here"** (auditor off) — the entry
  is in `.claude/settings.local.json`, which setup never writes. Remove it in your own editor and run
  `/rsct-setup`: setup keeps the scripts until then, because an entry without its script refuses every call
  it sees. **"a settings file could not be read, so the RSCT auditor scripts and definition were kept"** asks
  for the same, after you fix the named file.

Claude Code picks up the new hooks when the settings file changes and the definition within a few seconds; a
`ConfigChange` hook can skip either reload without a message, and Claude Code does not watch a
`.claude/agents/` inside a folder added with `--add-dir` or `/add-dir`, nor any in a session run with
`--disable-slash-commands`. If the next audited phase does not find the
`rsct-auditor` subagent, or a notice says the auditor subagent failed, declared by the agent (its codes end
as `no_caller` in the audit log, most often because the hooks are not running), restart Claude Code. The `SubagentStart` hook exists since Claude Code
2.0.43 (its public changelog); the subagent mode needs 2.1.271 or later anyway (`client_version`).

## `rsct_auditor_run` answers `fallback`

The auditor could not do the role, and the work goes on with your own review (`rsct_auditor_self_review`).
`causes[0].cause` says why the auditor did not do it:

- `unconfigured`, `invalid_config`, `key_unreadable`: run `rsct-mcp auditor set` (or `show`, to see what is
  wrong) in your own terminal.
- `not_approved`: answer Yes in the approval window; in run alone no window opens, so approve it in a normal
  session first.
- `local_only`: the project allows only an auditor on this machine, and the one configured is not.
- `not_measured`, `eval_failed`, `eval_stale`: the project sets `require_eval`, and the model configured here has
  not passed the evaluation set in this role (never measured in full, measured and not approved, or measured with
  another version of the set or of the instructions). Ask the developer to run
  `rsct-mcp auditor eval --role <role>` in their own terminal (for `eval_failed`, choosing another model with
  `rsct-mcp auditor set` comes first); `rsct-mcp auditor show` prints the state of each role.
- `source_missing`: a source of the project's rules could not be read: the universe the project links to,
  the Notion governance (no key saved, or part of it not read), or the frozen copy of the plan.
- `change_moved`: a file of the change changed while RSCT read it. Call `rsct_auditor_run` again once nothing
  is writing to the files.
- `too_large_body`: the project's rules alone do not fit the model's context; choose a model with a larger
  context. `too_large_change`: the change does not fit; the message names its largest files.
- `approval_store`, `quota_store`: the approval just given, or today's call count, could not be saved or
  read in `~/.rsct/keys/auditor/` on this machine, most often because another RSCT process held its lock or
  a file there cannot be read or written. Try again; if it stays, look at that folder in your own terminal.
  `rsct-mcp auditor test` takes a call from the count but saves no approval, so it can show `quota_store`,
  never `approval_store`.
- `proxy`, `proxy_unsupported`, `certificate`: this machine's way out, not the server. The proxy in
  `HTTPS_PROXY` (or `ALL_PROXY`) refused or dropped the connection, or is not an `http://` or `https://`
  address; this Node version cannot send the call through a proxy (the detail names the versions that can);
  or the TLS certificate of the server, or of a proxy in front of it, is not trusted (if a company proxy
  inspects TLS, point `NODE_EXTRA_CA_CERTS` at its certificate).
- Any other cause is the server's (address, key, limit, time, invalid answers); `rsct-mcp auditor test`
  shows it.

`causes[1].cause` says why the `rsct-auditor` subagent did not do it either:

- `hooks_missing`, `definition_changed`: the subagent mode is not installed (an entry, or a script in
  `.rsct/scripts`, is missing or cannot be read), or its definition
  `.claude/agents/rsct-auditor.md` is missing or edited; run `/rsct-setup`. The same cause comes when another
  markdown file under a `.claude/agents` folder (the project's, its parents' up to the top of the repository,
  or your home's) names `rsct-auditor` in its front matter, holds a front matter line with a double quote and
  a backslash, or cannot be read: the answer's message names the file; move it out of every `.claude/agents`
  folder, or take the name or the escape out of its front matter. This includes the definition setup wrote
  in a folder above the project when it ran there too.
- `client_version`: Claude Code is older than 2.1.271, or did not say its version.
- `too_large_body`, `too_large_change`: the package does not fit the subagent's context (200,000 tokens unless
  declared). Declare the context of the model the session uses, in your own terminal:
  `rsct-mcp auditor subagent --context <tokens>` (a whole number from 32000 to 2000000; any other value is
  refused with exit 1 before the check for a terminal); the next audit asks you to approve it in a dialog. With
  no desktop dialog (WSL without `zenity`, for one) the value stays 200,000. Run the command in the environment
  where Claude Code runs: on Windows with Claude Code inside WSL, inside WSL.
- `subagent_stopped_after_package`: a subagent already read this change's package and stopped with no verdict;
  a new draw of the same change is not given. Change the work, or do your own review. The records and the
  audit log say how its code ended: `subagent_timeout` (no verdict in 30 minutes), `subagent_invalid` (two
  invalid verdicts), `subagent_call_refused`, `subagent_duplicate`, `subagent_resumed` (a start with other
  parameters, a second subagent or a code started twice, a message to it), `no_caller` (its tools called
  without the hooks). The same ends before any page was read are not a fall: the next run gives a new code.
- `no_secret`, `pending_unwritable`: the machine secret, the pending file, or the code's marker in the
  project's own `.rsct/auditor/waiting/` could not be had (for the marker: a file or a link where that folder
  or the project's `.rsct/auditor` goes, or a folder that cannot be written); the message names why.

When the agent declared that the subagent cannot run, `causes` holds that one cause, `subagent_unavailable`,
and the developer's notice says it was declared by the agent.

`rsct_load_context` lists the roles the auditor did not do, and those the subagent did in its place, so the
fall is never silent.

## The auditor records cannot be written, or a message is refused while an auditor code waits

- **"another RSCT process is writing the auditor records (lock file: …)"** — RSCT waits 5 seconds for the
  lock, and takes over one older than 30 seconds by the time written inside it. When no RSCT process is
  running and the answer stays, a process died while it created the lock and the time inside was never
  written; inside WSL with the project on the Windows disk (`/mnt/c`), or on Windows with the project inside
  WSL (`\\wsl.localhost\…`), the file's own time comes from the other side's clock. Delete the file the
  message names. A project kept on WSL's own disk, with Claude Code inside WSL, keeps every file on one side.
- **"a message cannot be checked: the folder of the auditor codes (…) cannot be listed"** — that folder is a
  link, a file, or cannot be read, so every message is refused while the auditor is on. Make it a plain folder
  RSCT can read, or delete it; RSCT makes it again when it gives the next code.
- **"a message cannot be checked: the folder of the auditor markers (…) is a link or a file, cannot be listed,
  or holds an entry RSCT cannot check"** — the project's own `.rsct/auditor/waiting/` is a link, a file, or cannot be listed or
  read, so every message is refused, with the auditor on or off. A file or a link there holds no marker RSCT
  wrote: remove it, and RSCT makes the folder again when it gives the next code. A folder: give it back read
  and search permission, keeping the markers in it. Deleting a folder that holds markers leaves each open code
  unable to start its subagent, so the agent has to declare `subagent_failed` for each.
- **"a message cannot be checked while an auditor code is waiting (codes in …, markers in …)"** — the auditor
  records or the machine secret cannot be read while a code waits in those folders. The message lasts until
  the code's time ends (30 minutes); the cause after the colon says what could not be read. With the auditor
  off it comes only while a marker in its time waits, except when nothing follows the parentheses: then the
  hook could not read the call or failed inside, and a code in its time counts too, with the auditor on or off.
- **"a message cannot be checked while an auditor code is waiting that no record of this project names"** —
  for a few seconds, the server is still writing the code's record. Besides the codes, the hook counts each
  code's marker, which the server writes in the project folder itself (`.rsct/auditor/waiting/`) without
  asking git, so a git that answers for a repository around the project (a `.git` it cannot read, inside
  another repository) still finds the code waiting. If it lasts, the hook finds no record it reads as this
  project's for that code. The usual cause: the record was written, or is read, under another identity
  of the project — the project folder moved, or the records file was moved, emptied or rebuilt. A `.git`
  git passes over, which used to move the identity in one RSCT process and not in the other, is a
  failure in both since #196 (ADR-071), and gives the next message instead. When the server's answer
  changed after it started, it refuses with "the repository this folder belongs to changed" until git
  answers as before or Claude Code restarts; the code it already wrote goes on being refused until 30
  minutes after it was written. While git fails outright in the hook, it gives the next message
  instead.
- **"a message cannot be checked while an auditor code is waiting (markers in …): the auditor state cannot be
  located, because …"** — git could not confirm which repository the project belongs to in the hook (it
  failed, refused a folder of another owner, or answered in a form RSCT cannot read; its words follow
  `because`). The hook reads only the markers in the project folder and refuses every message while one
  waits, with the auditor on or off; with no marker it lets the message through. Fix git (a folder of another
  owner goes in `safe.directory` only if you trust its owner): the next message reads the records again, with
  no restart.
  A project folder moved or renamed after the code was written has the same effect, but a restart does not
  help: move it back, or wait. Or the records no longer name the code, in every session
  of this project: the records file was moved (putting it back restores them), deleted, emptied or edited,
  or RSCT set it aside as tampered
  (a line it did not sign, a file that is not a regular file or is too large); the machine secret was
  created again (records signed with the old one are no longer read); or the server stopped between
  writing the code and its record. Restarting does not help then. Either way, the code stops counting 30
  minutes after its file was written, and its marker at the time written in it.

## `rsct_auditor_self_review` answers `not_yet`

Your own review is taken only after `rsct_auditor_run` recorded that the auditor and the subagent failed for
the change as it is now. Call `rsct_auditor_run` first; if you changed files since, call it again.

## A commit is refused with `plan_trailer_in_message`

With the auditor on, RSCT writes the `RSCT-Plan: sha256:<hash>` line itself, at the end of the message, and
only for a task whose frozen plan has a hash (a plan or spec file) and a tier the auditor covers. Take the line out of the
message, whatever its case or separator, and commit again: the dialog shows the message as git will record it.
If the hints say the line did not land, a `commit-msg` hook removed it; the link to the plan stays on this
machine only, so keep the hook from touching that line.

## A merge, push or rebase is refused with `auditor_acceptance_missing`

The integration brings commits linked to a plan (by their `RSCT-Plan` line or a link recorded on this machine)
whose acceptance for this tip has no verdict. Call `rsct_auditor_run` with `role: 'acceptance'` and the
`source` the refusal names; one call audits one plan, so call it again while the refusal names another. A new
commit on the source needs a new acceptance. When the auditor cannot do the role, `rsct_auditor_self_review`
with the same pair does it, and that counts. The override never covers a missing verdict.

## A merge, push or rebase is refused with `auditor_acceptance_rejected`

The auditor found that the delivery does not meet the plan. Fix each block, commit, and run the acceptance
again. If the developer decides to integrate with the blocks open, retry with `override_auditor_acceptance:
{ reason }` in the `dev_approval`: the dialog shows the blocks and your reason, and Yes records the override for
this tree. `auditor_verdict_missing` instead means RSCT could not read what the acceptance needs (the
repository, the commits, the auditor records or the frozen plan); the message says which.

## `/rsct-setup` or `/rsct-uninstall` is refused for naming Claude Code's memory folder

With the project memory on, the terminal guard asks you before a command that names that folder, and refuses
it in the `auto` and `dontAsk` permission modes. Change the permission mode for that step, then run the
command again.

The same answer comes for any command that names Claude Code's project folders and something else called
`memory`. Run the two parts as separate commands.

## "[rsct] Edit blocked (project_memory)"

With the project memory on (`"memory": { "enabled": true }` in `.rsct.json`), the edit guard asks you before
a `Write`, `Edit`, `MultiEdit` or `NotebookEdit` that changes project memory: a file in a Claude Code memory
folder (`~/.claude/projects/<project>/memory/`, for any project), or a `docs/decisions.md`,
`documentation/decisions.md` or file under `documentation/knowledge/` in the project. Later sessions read
those files as true, so approve only what you want to stay. Two cases are refused instead of asked:

- **"the text this write adds to … looks like it holds a credential, and the project memory never keeps
  one"** — a line the write adds matches the check that stops a commit with a credential
  (`secrets_extra_patterns` included). Write it without the value; if it is not a credential, make the
  edit yourself.
- **"… is project memory, which needs the developer's answer, and …"** — the permission mode cannot ask
  you: `dontAsk`, or `auto` for a decisions or knowledge file outside the folders the session works in.
  Change the permission mode for that step, or make the edit yourself.

## A push or a merge is refused with `universe_not_synced`

Since 2.30.0, in a project whose `topology.mode` is `multi-repo`, a push and a merge first fetch the
linked universe, so a contract the team already sent is not missed. The message says what failed:

- **New or changed address or program** — the first time after the upgrade, or when the remote, the ssh
  command, a credential helper or similar changed. Ask the agent to run `rsct_universe_sync` and
  answer its dialog once.
- **It has no remote now, or its folder is gone** — if that is intended, the same tool asks you to
  confirm, and RSCT stops waiting for it.
- **No `.rsct.json` leads to it now** — the project stopped using that universe and no other with a remote
  took its place. Delete its folder, or remove its remote (`git remote remove`), and confirm it in the same tool.
- **The remote did not answer, or 20 s passed** — check the network or VPN and try again.
- **The remote refused access** — RSCT cannot answer a prompt, so a password or a passphrase has to come
  from a credential helper (for GitHub, `gh auth setup-git`) or from a key in the ssh agent. A
  `git fetch` that works in the terminal of your editor is not enough: the editor may be signing in for it.
- **Several remotes, none of them clear** — set the upstream of the universe's current branch.
- **A remote whose name has characters RSCT does not hand to git** (a `/`, for example) — rename it with
  `git remote rename` in the universe folder.

You can always push or merge yourself, in your own terminal. Commits are never refused for this: their
dialog says the universe was not synced and when it last was.

## A push is refused with `universe_push`

The push would send the universe: you are in its repository, or the remote has its address. The whole
organization reads its contracts from there, so the developer reviews and pushes it, not the agent.

## The first commit of a new repository is refused with `protected_branch`

Since 2.23.0 the branch is known before its first commit, so a first commit on `main` (or any
protected branch) needs the protected-branch exception, like every other commit there. Approve it
in the dialog, or start on a feature branch.

## A commit, push, merge or rebase is refused with `force_dialog_no_channel`

Since 2.17.0 these four always need you in the OS dialog, and so does minting a
batch token (`rsct_plan_authorize`). On a machine where no dialog can open — Linux
without `/usr/bin/zenity`, a Windows session with no desktop — they are refused,
whatever `approval_modes.trust_allowed_for` lists: those names still load and have no
effect. Run the command yourself in your own terminal.

## A request is refused with `dialog_failed`

The dialog program started but ended without a Yes or No: it failed, or it was
closed some other way. Since 2.20.1 that is a refusal for every tool, and
`approval_modes.trust_allowed_for` never applies to it — only a dialog program that
is not installed, a system with no supported dialog program, or a Windows session
with no desktop counts as "no dialog". It is not recorded as your decision: a phase
closed on its own stays pending, and the REVIEW's unverified-files question stays
undecided (at `rsct_phase_code_start` the audit line is `run_alone.declined` with
`reject_kind: dialog_failed`, as for a missing channel). Common causes:
- Linux with zenity installed but no display (an SSH session, a container): run from
  a desktop session, or let the developer answer from one.
- macOS with no GUI session (SSH): the same.
- Windows where PowerShell is restricted (for example Constrained Language mode under
  an application-control policy), or where the dialog program cannot start.

The reason in the reply says what the dialog program reported.

## The Linux approval dialog looks different from other windows

Since 2.25.1 the dialog does not read GTK settings files from your configuration
folders, so its theme or text size may differ from your desktop's (zenity 3 uses
GTK's built-in Adwaita theme). The text and the Yes/No buttons are the same.

## The batch token is refused or does not count

- **`not_multi_phase`** — the token is only for a plan with two or more phases:
  list them in the `## Phases & parallelization` table of `plan_<slug>.md` (a row
  needs a Phase and a Goal that are filled in, not `<TODO>`). A single-phase plan
  commits with a dialog each time.
- **`no_active_plan`** — no `plan_<slug>.md` at the project root (a `spec_` file
  is not taken as the plan), or `plan_slug` names a file that is not there.
- **`plan_token_invalid` … expired** — a token lives 8 hours at most from your
  approval and a commit never extends it; a token an older version minted is held
  to the same 8 hours. Authorize again.
- **`plan_token_invalid` … no `plan_authorize.authorized` line** — the audit log
  does not show the approval that minted this token (it was written by hand, or the
  log was edited). Authorize again.

## The spec phase does not close, or a merge is refused, because of the roadmap

Since 2.29.0 a plan names its place in `documentation/roadmap.md` (ADR-054). The
message says what to write; nothing was approved and no dialog was shown.

- **`plan_not_found`** — the approved plan has to be in `plan_<slug>.md` at the project
  root before the phase closes. With another slug, the agent passes `plan_slug`.
- **`roadmap_line_invalid`** — the plan's `## Roadmap item` section needs exactly one
  line: `RM-001 — advances`, `RM-001 — completes`, or
  `outside the roadmap: <reason>`. A plan written before the upgrade gets the section
  added by hand.
- **`roadmap_item_unknown`**, **`roadmap_item_closed`** — the item is not there, appears
  twice, has no readable status, or is already done or dropped.
- **`roadmap_not_updated`** (merge, rebase, squash, push to a protected branch) — commit
  `documentation/roadmap.md` with the item the plan completes as `done`, or the one it
  advances as `in progress`. An item that is `dropped` needs its reason on the same line,
  in the branch that comes in: when you are only bringing `main` into your branch and the
  item was dropped there, correct it on `main`, or rebase onto it instead.

No roadmap yet? `/rsct-setup` creates it, and until then "outside the roadmap" with a
reason always passes.

## ".rsct/phase-state.json could not be read … nothing was overwritten"

The file that holds the active phase, the REVIEW ledger, the plan token and the
commit locks is not valid JSON — a hand edit, a merge-conflict marker, a
truncated copy. RSCT refuses to replace it, and says so instead of answering as
if the file were empty:

- `rsct_request_commit` rejects **every** commit, docs-only included
  (`review_unreadable`), before asking you to approve anything;
- `rsct_plan_authorize` mints no token and does not spend the approval;
- `rsct_plan_revoke`, `rsct_phase_abandon`, the `rsct_phase_*_start` tools and
  the tier record of `rsct_classify_task` stop the same way. One exception:
  `rsct_phase_code_start` runs its own gates first and answers with what they
  find missing — a classify verdict, a plan, a completed verification — without
  naming the file; the tool that answer points to names it.

Nothing was committed and the state file was not touched (each refusal adds a
line to `.rsct/audit.log`). Two ways out:

1. **Repair the JSON.** Everything the file recorded comes back.
2. **Delete the file.** RSCT starts from a clean state — and that drops what the
   file recorded: the REVIEW ledger (staged code needs a REVIEW again), an active
   plan token, the tier recorded by `rsct_classify_task`, a `review_drift`
   lock if one was armed, kept dead-code decisions, and a `run_alone` record with the phases the agent
   closed on its own and you have not approved yet (the next REVIEW then asks
   for none of them). Before deleting, look at `.rsct/audit.log`: a recent
   `review.commit_drift` line names code that landed without a review, and that
   lock will not come back on its own — run a REVIEW over those paths.

Since 2.18.0 the message — and the hints of `rsct_load_context` and
`rsct_status` for the same file — asks the agent to stop and ask you; deciding
between the two is yours.
An empty file is not corruption; RSCT writes over it.

## "`.rsct.json` audit.path (…) … was ignored — the audit log stays at …"

Since 2.18.0 a configured `audit.path` that no file can sit at is ignored, the
same way as one that points outside the project: a value with a control
character, one that names a folder or goes through a file, and on Windows one
that names a stream inside a file (a `:` after the drive), holds `< > " | ? *`,
a reserved device name such as `NUL` or `CON`, or ends in a dot or a space. The
log stays at `.rsct/audit.log`, where you can open it, and the tool hints quote
the value. Fix or remove `audit.path` in `.rsct.json`. While the value names a
stream, the ten-day cut leaves every log alone, so what the old setting wrote
into that stream is kept until you move it out.

## `.rsct/audit.log` is shorter than it used to be

That is the retention rule, not a fault. Since 2.14.0, about once a day a commit that
lands removes the entries older than 10 days — phase starts and completions,
findings, commits, pushes, merges and refusals. Kept whatever their age: the entries
a gate can still use, the entries named as an override, a skip, a degraded check or a
bypass, and the newest of each repeating state record (a rejected config, enforcement
not running, the settings baseline, a skipped settings migration). The file is the
only copy: nothing removed can be brought back.

The first commit that lands after upgrading from an older version does the first
cut, which can remove months at once. When a cut reaches entries more than 20 days
old, the approval dialog says how many lines are due before you answer; a log that
does not go back that far is cut without that line. No dialog is shown for a commit
under a plan token, so nothing warns beforehand there either. Afterwards the
tool's hints report the cut, and an `audit.pruned` entry carries the count, the cutoff
and a running total. Want the old history? Copy the file before that commit. A
refused or declined commit removes nothing.

Not cut, and the hints say so: a project on a volume without hard links (one reached
from Windows through `//wsl.localhost/`) or on a 9p share, where replacing a file is
not atomic (a Windows disk reached from inside WSL, `/mnt/c`), a log over 512 MB, a log
path that is not a regular file. Not cut, and nothing says so: a project whose `.rsct.json` is
rejected. The full rule is under "Audit log" in `mcp-server/README.md`.

`.rsct/reports/audit-prune.lock`, `audit-prune-new.log` or `audit-prune-old.log` left
behind means a cut was interrupted. Leave them: a commit that lands once the lock is
a minute old finishes or undoes it (a younger lock is a cut in progress), and the
commit after that one cuts.

## ".claude/settings.json has changed since this session started"

Not your doing, and RSCT is not blocking anything — it is telling you about a
file that moved on its own.

`.claude/settings.json` is **versioned** (committed, shared with the team), and
Claude Code appends permissions you approve during a session straight into it.
Nobody stages those lines: the agent did not write them, you did not type them,
and the file just accumulates. RSCT records a baseline at session start and
reports any later unstaged divergence at the commit gate, listing the new
entries.

Three ways to resolve it — RSCT will not pick for you:

1. **Stage it with this commit** if the entries belong to the team.
2. **Move machine-specific ones** to `.claude/settings.local.json`, which is
   gitignored. Anything carrying your home path belongs here (§E).
3. **Discard them**: `git checkout -- .claude/settings.json`.

If you see this on every commit and never resolve it, that is the accumulation
the report exists to stop — pick one.

## RSCT never tells me a new release is out

The check is on by default, so silence means one of these — in the order the code
evaluates them:

1. **`RSCT_UPDATE_CHECK` is set** to `off`, `0`, `false` or `no` in the environment.
   This overrides everything else, including `update_check:"on"`. When it is set and
   you ask to turn the check on, RSCT says so rather than claiming an effect it
   cannot deliver.
2. **`~/.rsct/update-check.json` has a `consent` that is not `"yes"`.** Any present
   value other than `"yes"` means off — that is deliberate, so a hand edit cannot
   half-enable it. Installs up to v2.5.1 wrote `"no"` when the setup question went
   unanswered, so you may be opted out without having chosen it. Ask Claude to call
   `rsct_status` with `update_check:"on"`.
3. **You declined that release.** Its tag is in `declined_tags[]` and it will not be
   raised again. A *newer* release asks once more.
4. **The cache cannot be read.** If `~/.rsct/update-check.json` is corrupt, the check
   fails closed and stays silent — deliberately, so an unreadable file can never be
   mistaken for consent. Deleting the file resets it; RSCT recreates it.
5. **It already checked today.** The TTL is 24h.
6. **The result lands on the *next* call.** A stale cache refreshes in the
   background so `rsct_status` adds no latency, so the very first check of a fresh
   install reports nothing.

## Make the update check stop

Ask Claude to call `rsct_status` with `update_check:"off"` — machine-wide and
reversible with `"on"`. For CI, headless runs, or a machine that must never make the
request at all, set `RSCT_UPDATE_CHECK=off` in the environment: it is the only switch
that applies before a session exists. To refuse a single release instead of all of
them, Claude calls `decline_update:"<tag>"`.

If you see *"Decline ignored: … is not the release being offered"*, that is working
as intended: only the release named in the hint can be declined, so a mistyped tag
cannot silently swallow a future security patch. Use the tag exactly as the hint
printed it.

## Windows: `LF will be replaced by CRLF` warnings

Harmless. RSCT strips `\r` before every SHA it computes, so a CRLF round-trip
never turns a clean re-run into a spurious update. To silence the warnings, add a
`.gitattributes` pinning the RSCT artifacts to `eol=lf` — see the
[root README](../README.md#windows-line-endings-the-lf-will-be-replaced-by-crlf-warning).

## The installer or uninstaller stops under WSL

- **"This script is running under WSL"** — without `--wsl` the scripts refuse to run
  inside WSL. If your Claude Code runs on Windows, run them from Git Bash instead. If
  it runs inside this WSL distro, add `--wsl`.
- **"--wsl was given, but this is not WSL"** — `--wsl` is only for a shell inside a
  WSL distro. On Windows (Git Bash), Linux or macOS run the script without it.
- **"--wsl: no Claude Code CLI ('claude') was found inside WSL"** — no `claude` is
  installed inside WSL (the message also names the Windows one when there is one).
  Install Claude Code's CLI inside WSL first, or, if the Windows Claude Code is the one
  you use, install from Git Bash without `--wsl`.
- **"--wsl: '…' at … is a Windows program, or could not be checked"** — `node`, `npm` or
  `claude` resolved to a Windows program sitting in a Linux folder, to a link into
  `/mnt/c`, or to a file that cannot be read. Install a readable Linux one there instead.
- **"--wsl: no folder on PATH could be confirmed to be on WSL's Linux side"** —
  `wslpath` gave no Linux answer for any PATH folder, so no program could be trusted.
  Run the script from a normal shell inside the distro.
- **"--wsl: 'npm prefix -g' gave no folder"** — npm is installed but did not say where
  its global folder is, so it could not be checked. Fix npm inside WSL and run again.
- **"--wsl: … is not on WSL's Linux side, or could not be checked"** — a folder or file
  the script would touch (`~/.rsct`, `~/.claude/commands`, Claude Code's config file or folder,
  npm's global folder) lives on `/mnt/c/...` (or is a link there), usually because
  `HOME`, `CLAUDE_CONFIG_DIR` or npm's prefix points there; a relative path, a path with
  a `.` or `..` segment, or a link whose target is gone cannot be checked either. Touching
  it could change the Windows install, so nothing was written or removed. Point them at
  the Linux disk, as plain paths, and run again.
- **"--wsl needs /usr/bin/wslpath"** — the shell shares the WSL kernel but is not a
  WSL distro (a container, for example). Run the script inside the distro itself.
- **"this shell 'rsct-mcp' still resolves to the Windows one"** — the companion was
  installed inside WSL, but the Windows `rsct-mcp` comes first on PATH, so a Claude
  Code inside WSL would start the Windows one. Nothing was registered. Put the Linux
  folder the message names ahead of the `/mnt/` folders on PATH and run the installer
  again with `--wsl`.

## The uninstaller says the user-scope registration "is still in place"

It found `rsct` registered at user scope in Claude Code's config file but did not
remove it: no `claude` CLI was on PATH, the entry was still in the file after
`claude mcp remove`, or you chose to keep it (`--skip-mcp`, or answering `n`). When the
file could no longer be read after the removal, the closing line says "Not confirmed"
instead. The message names the file. Run `claude mcp remove rsct --scope user` (inside
WSL, use the full path of the Linux `claude` when the message shows one, never a bare
`claude` that may be the Windows one), or delete the `"rsct"` key under `"mcpServers"` in
that file, then restart Claude Code. When the closing line says "Not checked", node was
not on PATH, so the file could not be read: look for the key yourself.

## `/rsct-setup` stops, saying this is a universe repo

You ran it inside a universe (a repo with a `.universe.json` marker). That's
intentional: a universe is governance infrastructure, not an app. Edit the
universe's files (`.universe.json`, `contracts.json`, governance docs) by hand
and commit them yourself. Run `/rsct-setup` in your **app** repos instead.

## The contract gate isn't doing what I expect

The contract-surface gate is deliberately narrow. It fires **only** when all of
these hold, and only in the **producer** repo:

- the app's confirmed `topology.mode` is `multi-repo` (an inferred mode that you
  never confirmed at `/rsct-setup` does **not** gate);
- the universe is linked and resolvable;
- `contracts.json` exists at the universe root;
- the commit touches a path matching one of *this app's* declared surfaces;
- the commit is in the **producer** repo — **consumer repos are never blocked by
  the surface gate**.

So:

- **Gate never fires when I expected it to.** Check, in order: is the topology
  *confirmed* `multi-repo` (not just inferred)? Is the universe resolvable
  (`rsct_get_topology` reports its path)? Does `contracts.json` exist and parse?
  Does the `producer` field equal your `app.name` **exactly, case-sensitively**?
  Do your `surface` globs actually match the staged paths (remember `{a,b}` /
  `[abc]` are literal, not patterns — see
  [surface glob syntax](multi-repo.md#surface-glob-syntax))?
- **Since 2.24.1 the gate reads every source.** Every `.rsct.json` from the project folder up to
  the repository top, in the working tree and at HEAD, at their strictest; the universe they name
  plus the one read at the last approved commit; and in each universe its working tree, its HEAD,
  its fetched upstream and, since 2.30.0, the default branch of its remote. A contract fires when any of them matches, so emptying the universe's
  working-tree `contracts.json` does not switch it off. The dialog says when those `.rsct.json`
  files disagree, when a universe has no upstream or is not a git repository, and what changed.
- **Gate fires and I want to proceed.** Approve the commit with a per-action
  override that includes a reason. A batch plan-authorization token will **not**
  bypass the gate — that's a hard block; give the explicit per-action override.
- **I expected protection on the consumer side.** The surface gate is
  producer-side only by design. Consumer repos commit freely; their job is to
  track the contract graph, not to be blocked by it. See
  [Producer vs consumer](multi-repo.md#producer-vs-consumer).

## A producer name doesn't match any app

If a `contracts.json` `producer` matches no registered `app.name`, the gate for
that contract silently never fires (the names must match exactly,
case-sensitively). **`rsct_get_topology` surfaces this for you**: it warns when a
`producer` matches no registered app, and flags a case-only mismatch as a likely
typo with the correctly-cased name to use. The same warning covers every contract
`consumer` and this repo's own `app.name` (a case-only drift is flagged as a
likely typo, though only the `producer` gates). If you'd rather check by hand, the
`producer` string must equal the app's `name` in its `.rsct.json` exactly.

## Uninstall says `.rsct.json` has no `install` block

Without that block nothing records what setup changed, so `/rsct-uninstall` removes
nothing. It lists, read-only, what an earlier install left: RSCT lines in `CLAUDE.md`,
generated files in `documentation/`, files in `.rsct/`, hook entries, the `.gitignore`
block. This happens on a project set up before 1.0.0, on one whose `.rsct.json` was
edited or deleted, and on one already uninstalled by a version before 2.20.0, which
left the `CLAUDE.md` header lines and the conventions pointer behind.

Run `/rsct-setup`, then `/rsct-uninstall`. Setup adopts what is there — a `CLAUDE.md`
with your text is updated in place, never replaced — and the uninstall then removes
the framework parts, the old leftovers included. A `CLAUDE.md` that held nothing but
those leftovers is deleted; one with your text is kept. Or clean up by hand with the
steps at the end of `prompts/03-uninstall.md`.

## Uninstall kept `CLAUDE.md`

The uninstall deletes `CLAUDE.md` only when git shows that setup created it — no
`CLAUDE.md` at the commit recorded in `install.setup_commit_sha_before`, or one with
only framework text — and nothing but framework text is left. The report gives the
reason when it keeps the file:
- **"git cannot prove setup created it"** — the recorded commit is `INITIAL` (the
  repository had no commit at setup) or no longer exists here. Delete the file
  yourself if you want it gone.
- **"your text is in it"** / **"you had a CLAUDE.md before setup"** — it is your file.
- **"RSCT text you kept is still in it"** — a section left out of the uninstall scope,
  or a conventions pointer you edited.

What can stay in a kept file: the lines the CREATE template writes with no marker
(`# CLAUDE.md — <app>`, two intro lines, `---`), and the body of a section that was
your own text (`hand-merged`, `migrated-from-ptbr-preserved`).

## Uninstall offers to restore `CLAUDE.md` from git

Versions before 2.20.0 routed a `CLAUDE.md` that had your text but no RSCT rules to
CREATE mode, which replaced it with the template. When git still has your file at the
commit recorded before that setup, the uninstall offers to put it back
(`git checkout <commit> -- CLAUDE.md`). Answer `keep` to leave the current file. Since
2.20.0 setup refuses to create over a `CLAUDE.md` that has content.

## `.rsct/audit.log` shows up in `git status` of a monorepo or worktree

In a linked git worktree, a monorepo package or a project inside another repository,
`rsct-mcp` writes the audit log and the approval store into the `.rsct/` folder of the
repository (the main worktree, or the repository root) — outside the project's own
`.gitignore`. Since 2.20.0 the server writes a `.rsct/.gitignore` there the first time
it writes one of those files, so new files stay out of git. Files that versions 2.9.0
to 2.19.x left there and that were **committed** stay tracked; untrack them once, from
the repository root:

```bash
git rm --cached --ignore-unmatch .rsct/audit.log .rsct/approvals-seen.json
git rm -r --cached --ignore-unmatch .rsct/reports
```

Then commit. The files stay on disk. `/rsct-uninstall` never removes that folder: it
is shared by every RSCT project of the repository, and removing it would reset their
approval store and audit history.

---

See also: [Getting started](getting-started.md) ·
[Command reference](commands.md) · [Multi-repo & contracts](multi-repo.md).
