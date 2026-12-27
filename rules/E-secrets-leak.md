## §E — Mandatory review of credentials and sensitive info exposure

Before any commit, push or output going to the repository, remote, or any
external destination (chat with user, shared log, gist, paste in third-party
tool), always analyze to ensure none of the following is being exposed:

**Credentials and secrets:**
- Tokens, certificates, hashes, decodable JWTs, API keys
- Any string that looks like a secret
- Project-specific sensitive variables (discovered from .env.example and
  application*.properties during setup)

**Local machine information:**
- Absolute paths with OS username (C:\Users\<name>\..., /home/<name>/...)
- Internal hostnames, internal IPs, WSL paths
- Developer workstation identity or topology

**Copied content from other sources:**
- Log excerpts, dumps, terminals from other systems that may contain
  unnoticed confidential info (third-party token, internal IP, query
  with real personal data)

**Real personal data in fixtures, examples or documentation:**
- Real CPF, personal email, real phone number, client name, card data

The .env must be in .gitignore.
The .env.example must have only empty keys or generic placeholders.

How to apply:
- Run `git diff` or `git diff --cached` and inspect visually.
- When in doubt, apply grep with known patterns.
- Mask local paths when showing commands in chat (prefer `<user>` or `~`).
- Any doubt — always stop and ask the user before proceeding.

**`.claude/settings.json` is versioned, and it moves on its own.**

The two settings files are not interchangeable, and the boundary is a §E boundary:

| File | Versioned? | Holds |
|---|---|---|
| `.claude/settings.json` | **yes, committed** | what the whole team should get |
| `.claude/settings.local.json` | no, gitignored | anything specific to THIS machine |

Claude Code appends approved permissions to the **versioned** file during a
session. Nobody decided to version those lines — the agent did not write them and
truthfully says so, and the dev did not either. So the file sits permanently
dirty, and a machine-absolute path with an OS username can land in a committed
file without anyone choosing it. The SessionStart sanitizer relocates the ones it
can recognize; the rest are still a §E judgement call.

A modification you did not author is still yours to resolve. RSCT reports the
divergence at the commit gate and offers three ways out — commit it, move it to
`settings.local.json`, or discard it. It never picks for you: auto-committing
entries nobody reviewed would be worse than leaving them there.

### What RSCT itself sends

Three kinds of request, and only the first runs by default:

1. **The update check.** An unauthenticated
   `GET api.github.com/repos/raphaelfnds/rsct-framework/releases/latest`,
   at most once a day, carrying a `User-Agent` that names rsct-mcp and its
   version. No project data, no code, no file names, no telemetry. It is a
   suggestion channel — nothing is downloaded or installed. It runs by
   default since v2.6.0. `RSCT_UPDATE_CHECK=off` in the environment disables
   it outright, and `rsct_status` with `update_check:"off"` records the same
   choice for the machine.
2. **Notion** (since v2.31.0), only when the organization keeps its governance
   in Notion and the developer saved a key for its root page with
   `rsct-mcp notion-key`; it only reads, and with no key saved nothing is sent
   (`rsct-mcp notion-key` reads the root page once to test a key before saving it).
   The reads come from `rsct-mcp notion-key` itself (it walks the pages under the
   root and records their ids), from `rsct_get_universe`, from `rsct_auditor_run` (since
   v2.33.0; the governance text goes into its package) and from the governance guard
   hook, which asks Notion whether the key can see a page only when an agent's
   Notion tool call would write to a page not on the recorded list.
3. **The auditor's address** (since v2.33.0): in a project that turns the
   auditor on, and only with a configuration the developer approved in an OS
   dialog, `rsct_auditor_run` sends the audit package — the project documents
   (roadmap, requirements, decisions, architecture, business rules,
   anti-decisions, `CONVENTIONS.md`), the universe's governance and `contracts.json` (the Notion text when governance lives
   there), the plan and the change (with the project memory on, also the
   recorded facts that match it), values that look like credentials masked,
   private files by name only; the full list is in RSCT's SECURITY.md,
   https://github.com/raphaelfnds/rsct-framework/blob/main/SECURITY.md#network-behaviour — to the address
   set with `rsct-mcp auditor set`. It is `https`;
   plain `http` is accepted only for `localhost` or a host the developer marked
   as local, which may be another machine and then receives the package
   unencrypted (`local_only` in `.rsct.json` restricts only this address: when it refuses,
   the role falls to the `rsct-auditor` subagent below, and the package goes to
   the model of the Claude Code session).
   `rsct-mcp auditor set`, `test` and `eval`, run by the developer, send a fixed
   request or the public evaluation cases, never project data. The
   `rsct-auditor` subagent mode opens no connection for it: the package goes to
   the model the Claude Code session already uses (with the governance in Notion,
   it is still built from a read of `api.notion.com`; if the address was tried
   first and failed after the call, the package may already have reached it).

Requests 2 and 3 go through `HTTPS_PROXY` (or `ALL_PROXY`) unless `NO_PROXY`
exempts the host; an auditor on this machine or on a host marked as local is
reached directly.

The other connections are made by git, to remotes the developer configured — a push
(the push after the approval; before its dialog, a dry run when a protected
branch has no remote-tracking ref) and, in a
project linked to a universe that has a remote, a `git fetch` of it at
session start and, in a `multi-repo` project, before each commit, push and
merge, only after the developer approved its address — and by `gh`, when
`rsct_capture_issue` reads the labels and issue types before its dialog and
creates the issue after the approval, and when `/rsct-universe` links a project
with remote-only access and reads the universe's `.universe.json` with `gh api`. Nothing else
in the framework opens a network connection: the install-drift check is
a purely local comparison, which is why it lives in a different module.

RSCT keeps its keys under `~/.rsct/keys/`; never read, copy or print them.
Where `/rsct-setup` ran with `rsct-mcp` installed, `Read(~/.rsct/keys/**)` is denied and the terminal
guard refuses commands naming that folder.
