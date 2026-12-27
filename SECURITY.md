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

RSCT itself sends **one** kind of request, and only from the update check:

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
to push to: a `git push --dry-run` before its dialog, and the push after your Yes. `rsct_capture_issue` in `create`
mode runs `gh`: it reads the repository's labels and issue types before its dialog, and creates the issue
after your Yes.

`rsct-mcp auditor set` and `rsct-mcp auditor test`, run by the developer in their own terminal, send one fixed
request with no project data to the auditor address the developer typed (#166). `rsct-mcp auditor eval`, also in
the developer's terminal, sends the public cases of the evaluation set built into RSCT to that address, and,
after a timeout (a gateway's 504 or 524 included), a rejection by the server by status (400, 413, 422, or a
status RSCT gives no meaning of its own) or a reply with no answer RSCT can read in it, the same fixed request of
`test`, and no project data (ADR-065 item 6); when it opens the approval window, a Yes there also approves the
audits below, as any approval of the configuration does, and the window says so.

`rsct_auditor_run`, only in a project that turns the auditor on and only with a configuration the developer
approved in an OS dialog, sends the audit package (the project's rules, the plan and the change) to that
address. Before it leaves the machine, lines that look like credentials are masked, and files named `.env*`,
`*.pem`, `*.key`, `*.p12`, `id_*` with no dot, `.npmrc` or `.netrc` go by name only (#166).

Where the project has the auditor's subagent mode and that auditor cannot do the role, `rsct_auditor_run` hands
the same package, masked the same way, to the `rsct-auditor` subagent of the Claude Code session, through
`rsct_auditor_package`: it reaches the model that session already uses, and RSCT opens no connection for it.
The package waits in `.rsct/auditor/pending/` (out of git) until its code is used or closed. The context the
developer declares for that subagent (`rsct-mcp auditor subagent`) is kept in
`~/.rsct/keys/auditor/subagent.json` and holds no secret (#166, ADR-064).

Nothing else in the framework opens a network connection. The install-drift check
(`lib/version-drift.ts`) is a purely local comparison and is deliberately kept in a
separate module for that reason.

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
