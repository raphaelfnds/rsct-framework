# Security Policy

## Reporting a vulnerability

**Please do not report security issues through public GitHub issues, discussions,
or pull requests.**

Instead, use GitHub's **private vulnerability reporting**:

1. Go to the repository's **Security** tab → **Report a vulnerability**.
2. Describe the issue, affected version, and reproduction steps.

We aim to acknowledge a report within a few days and will keep you updated on the
fix and disclosure timeline. Responsible disclosure is appreciated.

## Supported versions

| Version | Supported |
|---|---|
| Latest release | ✅ |
| Anything older | ❌ (superseded — upgrade to the latest release) |

Only the latest release is supported. RSCT ships as prompts plus a single MCP
binary with no runtime state to migrate, so upgrading is a `git pull`, a
reinstall, and a `/rsct-setup` re-run. One thing an upgrade to 2.14.0 or later does
change on disk: the first commit that lands after it trims `.rsct/audit.log` to the
retention rule — routine entries older than 10 days go, refusals included. Three kinds
stay whatever their age: the entries a gate can still use, the entries whose event name
marks an override, a skip, a degraded check or a bypass, and — of the records that
repeat while something is off (a rejected config, enforcement not running) — the
newest one (`mcp-server/README.md`, "Audit log").

## Network behaviour

RSCT's own web requests go to three places, and only the first is on by default:

1. **GitHub**, for the update check below.
2. **The Notion API** (`api.notion.com`), with the developer's own key, when the
   organization keeps its governance in Notion.
3. **The auditor's address**, the endpoint the developer configured on the machine,
   in a project that turns the auditor on, or when the developer runs `rsct-mcp auditor set`,
   `test` or `eval`.

The requests to Notion, and to an auditor host that is neither this machine nor marked as
local, go through the proxy in `HTTPS_PROXY` (or `ALL_PROXY`), except for the hosts in
`NO_PROXY`.

The update check sends one request:

```
GET https://api.github.com/repos/raphaelfnds/rsct-framework/releases/latest
Accept: application/vnd.github+json
User-Agent: rsct-mcp/<version>
```

Unauthenticated, at most once per 24 hours, 2-second timeout, fail-silent. **No
project data, no code, no file names, no telemetry, and nothing identifying you.**
As with any HTTPS request, GitHub receives your IP, the time, and that
`User-Agent` — which names the RSCT version you are running.

Since v2.6.0 this runs **by default**. Turn it off with `RSCT_UPDATE_CHECK=off`
in the environment (this also applies before any session exists — CI, headless),
by asking Claude to call `rsct_status` with `update_check:"off"`, or by writing
`"consent": "no"` into `~/.rsct/update-check.json`. See
[README § Update check](README.md#update-check-what-leaves-your-machine-and-how-to-turn-it-off).

The other connections are made by git, to remotes you configured, and by the GitHub CLI. Since v2.30.0, in a project linked to an
organization universe that has a remote, RSCT runs `git fetch` in the universe's folder: at session start and,
in a `multi-repo` project, before each commit, push and merge. None runs before you approve that address in an
OS dialog, and it only reads (ADR-055). `rsct_request_push` reaches the remote it was asked
to push to: the push after your Yes, and, before its dialog, a `git push --dry-run` when a protected branch has
no remote-tracking ref. `rsct_capture_issue` in `create`
mode runs `gh`: it reads the repository's labels and issue types before its dialog, and creates the issue
after your Yes. `/rsct-universe`, when it links a project with remote-only access, runs `gh api` to read the universe's `.universe.json`.

Since v2.31.0, when the organization keeps its governance in Notion, RSCT reads it from `api.notion.com` with
the key the developer saved on the machine with `rsct-mcp notion-key`, and it only reads. The reads come from
`rsct-mcp notion-key` itself (it walks the pages under the governance root page and records their ids), from
`rsct_get_universe`, from the auditor (since v2.33.0), which puts the whole governance text in its package, and from the
governance guard hook: when an agent's Notion tool call would write to a page that is not on the recorded list,
the hook asks Notion, with that key, whether the key can see that page. With no key saved for the root page,
nothing is sent to Notion, apart from the one read `rsct-mcp notion-key` makes to test a key before saving it (ADR-056, ADR-057, ADR-058).

`rsct-mcp auditor set` and `rsct-mcp auditor test`, run by the developer in their own terminal, send one fixed
request with no project data to the auditor address the developer typed (#166). `rsct-mcp auditor eval`, also in
the developer's terminal, sends the public cases of the evaluation set built into RSCT to that address, and,
after a timeout (a gateway's 504 or 524 included), a rejection by the server by status (400, 413, 422, or a
status RSCT gives no meaning of its own) or a reply with no answer RSCT can read in it, the same fixed request of
`test`, and no project data (ADR-065 item 6); when it opens the approval window, a Yes there also approves the
audits below, as any approval of the configuration does, and the window says so.

`rsct_auditor_run`, only in a project that turns the auditor on and only with a configuration the developer
approved in an OS dialog, sends the audit package to that address: the project files `documentation/roadmap.md`, `requirements.md`,
`decisions.md`, `architecture.md`, `knowledge/anti-decisions.md` and `knowledge/business-rules.md`, and
`CONVENTIONS.md`, with their uncommitted changes; the universe's `contracts.json` and its governance files, or,
when the governance lives in Notion, its whole text; the plan and spec files of the task; the change of the
phase (for the acceptance, the diff of the commits it brings, with their subjects); and, with the project memory
on, the facts the team recorded in `documentation/knowledge/` and in its session records that match the change.
`CLAUDE.md` is not sent as a rule; a change to it goes in the diff like any other file. Before it leaves the machine, values that look like credentials are masked (a whole line only inside a private key block), and files named `.env*`,
`*.pem`, `*.key`, `*.p12`, `id_*` with no dot, `.npmrc` or `.netrc` go by name only (#166). The address is
`https://`; plain `http://` is accepted only for this machine (`localhost`) or a host the developer marked as
local in `rsct-mcp auditor set`, and such a host on the network receives the package unencrypted (ADR-062).
`local_only` in `.rsct.json` restricts only this address: when it refuses, the role falls to the
`rsct-auditor` subagent below, and the package goes to the model of the Claude Code session.

Where the project has the auditor's subagent mode and that auditor cannot do the role, `rsct_auditor_run` hands
the same package, masked the same way, to the `rsct-auditor` subagent of the Claude Code session, through
`rsct_auditor_package`: it reaches the model that session already uses, and RSCT opens no connection for it (with the governance in Notion, the package is still built from a read of `api.notion.com`).
When the auditor of the machine was tried first and failed after the call (a timeout, a server error, an answer
RSCT cannot read), the package may already have reached its address.
The package waits in `.rsct/auditor/pending/` (out of git) until its code is used or closed. The context the
developer declares for that subagent (`rsct-mcp auditor subagent`) is kept in
`~/.rsct/keys/auditor/subagent.json` and holds no secret (#166, ADR-064).

Those are all the connections: nothing else in the framework opens one. The
install-drift check (`lib/version-drift.ts`) is a purely local comparison and is
deliberately kept in a separate module for that reason.

## Secrets RSCT stores

RSCT keeps its secrets on the machine, never in a project:

- `~/.rsct/keys/notion/` — the Notion key saved by `rsct-mcp notion-key`, per governance
  root page, a key file and a file with the list of the page ids found under it.
- `~/.rsct/keys/auditor/` — the auditor's configuration, the provider's key, the
  machine secret that signs the auditor's records, the approvals given in the OS
  dialog, and the evaluation results (`eval.json`), among others.

Outside Windows the folders are created with mode 700 and the files with mode 600.
`/rsct-setup` adds `Read(~/.rsct/keys/**)` to `permissions.deny` in the project's
`.claude/settings.json`, and the terminal guard refuses a command that names that
folder, or that reads, copies or archives `~/.rsct` or a folder above it recursively
(ADR-056). Both hold only in a project where `/rsct-setup` ran with `rsct-mcp` installed, and the guard refuses
only the command forms it recognizes (ADR-056, "What is given up, by name"). `scripts/uninstall-framework.sh` deletes `~/.rsct` with these files in it;
copy them elsewhere first if you still need them.

## Known limits

The guards stop the habits of an agent, not an adversary. The agent runs as your user:
a script it writes and then runs is not read by the terminal guard (ADR-028), and a
shell it starts can write the state under `.rsct/`. For the terminal guard, a form an
agent writes by habit is fixed, and a form that only an intent to evade would produce
becomes a named limit (ADR-051). Many decisions in `docs/decisions.md` list what they
do not cover under **"What is given up, by name"**; ADR-056 does it for the keys
folder above.

## Scope notes

### `rsct-mcp` is not distributed through npm

The companion is installed by `scripts/install.sh` from a clone of this repository:
it runs from a copy in `~/.rsct/mcp-server`, and the global `rsct-mcp` command is an
npm *link* to that copy. This project publishes nothing to the npm registry. A package
named `rsct-mcp` found there is not ours — do not install it, and please report it
privately as above. A linked install is not replaced by a registry package of the same
name on `npm update -g` (measured on npm 10.9.2 and 11.1.0; see `docs/decisions.md`,
AD-007). That is the one case measured. It does not cover installing that name from
the registry, or running it through a package runner (`npx` and the like) — do
neither.

Not publishing is a recorded decision (`docs/decisions.md`, ADR-026). If that ever
changes, this file on the `main` branch is where it will say so.

### `esbuild` advisories in the build toolchain

`npm audit` may report advisories on **`esbuild`**, which reaches a developer
machine only as a **transitive dev-dependency** of the build/test toolchain
(`tsup`, `vitest`). It is **not a runtime dependency** and is **not part of the
shipped artifact**:

- The shipped `rsct-mcp` runs from the prebuilt `dist/`, which does not load
  `esbuild`.
- End-user installs use the prebuilt `dist/` and never install the build
  toolchain (see `CHANGELOG.md`, CAP-57), so `npm audit` is clean for them.
- The known `esbuild` vectors (Deno install integrity; the dev-server file-read)
  do not apply to this project's build or runtime.

These advisories are therefore **informational for contributors** and are not
considered exploitable in normal use. If you believe otherwise, please report it
privately as above.
