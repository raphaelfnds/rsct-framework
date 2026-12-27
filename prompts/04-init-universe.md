# RSCT Init Universe — 04-init-universe.md

You are operating to **bootstrap a new universe repository** for an organization.

A universe is a single-source-of-truth folder for: architecture diagrams,
governance documents (LGPD, DNS, naming, retention), and inventory of
applications and hosts. Once created, the universe is referenced by every
project of the organization via `/rsct-universe`.

This prompt creates the skeleton — empty folders + template files with TODOs.
The developer fills the content over time as the organization grows. No diagrams
are auto-generated (they are binary `.drawio` files); placeholders document
which diagrams are expected.

Read this entire file before executing any action.

---

## Absolute rules during this entire session

- No `git commit`, `git push`, or other git mutation without explicit OK
  from the user for that specific action.
- Idempotent: if the target universe already exists, **never overwrite**
  existing files. Only add what is missing.
- When in doubt about anything: stop and ask.

---

## ⛔ Execution mandate — read before every code block

Same contract as `prompts/01-setup.md`'s execution mandate:

1. **Execute every fenced code block literally.** Do NOT translate to
   Node / Python / PowerShell / TS, do NOT consolidate multiple blocks
   into a single helper script. The `sed` pipelines below are the
   canonical writers of universe files; a re-implementation will diverge
   on EOL handling, regex escaping, or trailing-newline semantics.
2. **Do NOT reformat managed files.** When this prompt mutates a file
   that already exists, it uses `sed` or targeted substitution — never
   `JSON.parse → modify → JSON.stringify`.
3. **CHECKPOINT lines surface obedience.** Each mutating block opens
   with `echo "  CHECKPOINT: Phase X.Y executing canonical bash"`.
   Do NOT remove or alter these — the dev relies on them to know the
   canonical path ran instead of an ad-hoc re-implementation.
4. **If a block looks buggy, STOP and report it as a framework bug.**
   Do NOT patch it per-run by writing your own variant.

---

## Phase 1 — Silent discovery (no output yet, no mutations)

### 1.1 — Detect organization and target path

Try to infer the org from context (in order):

```bash
# (a) If invoked from inside a project with .rsct.json, read app.org
cat ./.rsct.json 2>/dev/null | grep -E '"org"' | sed -E 's/.*"org"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/'

# (b) If inside a git repo, parse remote URL for the org slug
git config --get remote.origin.url 2>/dev/null \
  | sed -E 's|.*github.com[:/]([^/]+)/.*|\1|'

# (c) Otherwise: must ask the developer in Phase 2
```

Store as `ORG_SLUG`.

### 1.2 — Candidate target paths

The universe is conventionally located in one of:
```
~/projetos/<ORG_SLUG>-universe/
~/projects/<ORG_SLUG>-universe/
~/dev/<ORG_SLUG>-universe/
~/workspace/<ORG_SLUG>-universe/
```

For each candidate, check if it already exists:
```bash
for path in \
  "$HOME/projetos/${ORG_SLUG}-universe" \
  "$HOME/projects/${ORG_SLUG}-universe" \
  "$HOME/dev/${ORG_SLUG}-universe" \
  "$HOME/workspace/${ORG_SLUG}-universe"; do
  [ -d "$path" ] && echo "EXISTS: $path"
done
```

If any exists: this is **re-run / update mode** — we will add only what is missing.
If none exists: this is **fresh init mode** — we will create everything.

### 1.3 — Capture timestamp
```bash
CREATED_AT=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
echo "CREATED_AT=$CREATED_AT"
```

### 1.4 — Detect GitHub remote (optional)

```bash
# If invoked from inside a project, infer org's GitHub org from the project's remote
git config --get remote.origin.url 2>/dev/null \
  | sed -E 's|^git@github.com:([^/]+)/.*|https://github.com/\1/'"${ORG_SLUG}"'-universe|' \
  | sed -E 's|^https://github.com/([^/]+)/.*|https://github.com/\1/'"${ORG_SLUG}"'-universe|'
```

If detected: propose this as `GITHUB_REMOTE` (dev confirms in Phase 2).
If not detected: leave empty; dev can fill later.

### 1.5 — Verify universe-templates location

The framework templates live at one of:
- `~/.rsct/universe-templates/` — when the framework was installed via
  `scripts/install.sh` (the common case after `/rsct-universe` invokes
  this prompt)
- `<framework-source>/universe-templates/` — when running this prompt from
  a fresh clone before install

```bash
RSCT_HOME="$HOME/.rsct"
if [ -d "$RSCT_HOME/universe-templates" ]; then
  echo "Templates at: $RSCT_HOME/universe-templates/"
else
  echo "ERROR: $RSCT_HOME/universe-templates/ not found."
  echo "Either run scripts/install.sh from the framework source first,"
  echo "or ask the developer for the framework source path so this prompt"
  echo "can read templates from there."
fi
```

If the templates dir is not found at either location, abort and instruct the
developer to install the framework (`scripts/install.sh`) or provide the
source path manually.

### 1.6 — Where this universe keeps its governance

An organization keeps its governance in the universe's git repository (the default)
or in Notion. `governance` in `.universe.json` records it. Set `TARGET` to the folder
found in 1.2 (or the current folder, inside a universe); leave it empty when there
is none yet.

```bash
echo "  CHECKPOINT: Phase 1.6 executing canonical governance source read"
TARGET="${TARGET:-}"
# rsct_server finds the server only through the link the framework installer makes in
# the global npm folder, as /rsct-setup Phase 4.V.a does. rsct_governance runs its
# `governance` subcommand; it returns 3 when the server is missing or too old to have it
# (an older one prints nothing), and 1 when the server refused and said why.
rsct_server() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 || return 1
  RSCT_NPM_ROOT=$(npm root -g 2>/dev/null </dev/null | tr -d '\r')
  [ -n "$RSCT_NPM_ROOT" ] || return 1
  if command -v cygpath >/dev/null 2>&1; then
    RSCT_NPM_ROOT=$(cygpath -u "$RSCT_NPM_ROOT" 2>/dev/null || printf '%s' "$RSCT_NPM_ROOT")
  fi
  [ -L "$RSCT_NPM_ROOT/rsct-mcp" ] && [ -f "$RSCT_NPM_ROOT/rsct-mcp/dist/index.js" ] || return 1
  printf '%s\n' "$RSCT_NPM_ROOT/rsct-mcp/dist/index.js"
}
rsct_governance() {
  RSCT_SERVER_JS=$(rsct_server) || return 3
  GOV=$(MSYS2_ARG_CONV_EXCL='https://' node "$RSCT_SERVER_JS" governance "$@" </dev/null) || return 1
  GOV=$(printf '%s\n' "$GOV" | tr -d '\r')
  printf '%s\n' "$GOV" | grep -qx 'GOVERNANCE_OK=yes' || return 3
}
gov_field() { printf '%s\n' "$GOV" | sed -n "s/^GOVERNANCE_$1=//p" | head -1; }
# The versions are read with MSYS argument conversion off: Git Bash could take
# `<ref>:./<file>` for a list of paths.
gov_named() {
  {
    cat .universe.json
    MSYS2_ARG_CONV_EXCL='*' git show HEAD:./.universe.json
    MSYS2_ARG_CONV_EXCL='*' git show refs/rsct/default:./.universe.json
  } 2>/dev/null | tr '\r\n' '  ' | grep -qE '"governance"[[:space:]]*:'
}
if [ -z "$TARGET" ] || [ ! -d "$TARGET" ]; then
  echo "GOV_DEFAULT=universe"
  echo "  new universe: no governance source recorded yet"
else
  cd "$TARGET" || exit 1
  if [ ! -f .universe.json ] && ! MSYS2_ARG_CONV_EXCL='*' git cat-file -e HEAD:./.universe.json 2>/dev/null \
     && ! MSYS2_ARG_CONV_EXCL='*' git cat-file -e refs/rsct/default:./.universe.json 2>/dev/null; then
    echo "GOV_DEFAULT=universe"
    echo "  no .universe.json here yet: no governance source recorded"
    exit 0
  fi
  RC=0
  rsct_governance read . || RC=$?
  if [ "$RC" -eq 3 ] && ! gov_named; then
    GOV=$(printf '%s\n' 'GOVERNANCE_SOURCE=universe' 'GOVERNANCE_WORKTREE=universe' 'GOVERNANCE_COPY=same' \
      'GOVERNANCE_ANY_NOTION=no' 'GOVERNANCE_UNREAD=no' \
      'GOVERNANCE_NOTE=rsct-mcp was not found, or is older than this prompt, so only the folder, HEAD and the last fetched default branch were searched for a "governance" key; none has it.')
    RC=0
  elif [ "$RC" -eq 3 ]; then
    echo "  ERROR: this universe names where its governance lives, and rsct-mcp was not found or is older than this prompt." >&2
    echo "         Update the framework (bash scripts/install.sh from its clone), then run /rsct-universe again." >&2
  fi
  [ "$RC" -eq 0 ] || { echo "  ERROR: the governance source could not be read — write nothing, show this to the developer" >&2; exit 1; }
  printf '%s\n' "$GOV"
  if [ "$(gov_field SOURCE)" = "invalid" ] || [ "$(gov_field COPY)" = "unreadable" ]; then
    echo "  ERROR: the developer fixes .universe.json first (see GOVERNANCE_NOTE) — write nothing" >&2
    exit 1
  fi
  if [ "$(gov_field UNREAD)" = "yes" ] && [ "$(gov_field ANY_NOTION)" = "yes" ]; then
    echo "  ERROR: git could not read every version of this universe, and one says Notion — write nothing until it can" >&2
    exit 1
  fi
  if [ "$(gov_field COPY)" = "same" ] && [ "$(gov_field SOURCE):$(gov_field ANY_NOTION)" != "universe:yes" ]; then
    echo "GOV_DEFAULT=$(gov_field WORKTREE)"
  else
    echo "GOV_DEFAULT="
  fi
fi
```

On an ERROR, stop: show the message and every `GOVERNANCE_NOTE`, and write nothing.

`GOV_DEFAULT` is the answer the Phase 2 question offers. When it is empty, this
folder, or another version in its git, does not say the same as the version RSCT
follows: show both values (`GOVERNANCE_SOURCE` and `GOVERNANCE_WORKTREE`) and every
`GOVERNANCE_NOTE`, offer no default, and wait for an explicit answer. With `GOVERNANCE_COPY=behind`, this copy
is only old: ask the developer to update it first (`git pull --ff-only`), then run
this block again.

---

## Phase 2 — Discovery report + single question block

Present to the developer:

```
═══════════════════════════════════════════════════════
RSCT INIT UNIVERSE — Discovery Report
Mode: [FRESH | UPDATE]
═══════════════════════════════════════════════════════

✅ Discovered automatically:
  Organization slug : [ORG_SLUG | NOT DETECTED]
  Target path       : [first candidate path that doesn't exist yet,
                       or path that exists for UPDATE]
  GitHub remote     : [URL inferred | NOT DETECTED]
  Created at        : [CREATED_AT]
  RSCT templates    : [found at $RSCT_HOME/universe-templates/]

❓ Could not discover — please answer:
  1. Organization slug? [if not detected]
  2. Target local path? [if multiple candidates or you prefer different location]
  3. GitHub remote URL for the universe? [optional, can skip]

❓ Always ask:
  4. Where does this organization keep its governance (rules, org-level
     decisions, evidence about servers and processes)?
       A) In this universe, in git — docs/governance/ and hosts/
       B) In Notion, where directors and managers edit it — I need the link of
          the root page: open the page in Notion, then "Copy link"
          (https://www.notion.so/… or https://app.notion.com/p/…; not a side
          peek, a public notion.site page or a bare id)
     [default: GOV_DEFAULT from 1.6, with the current link; when it is empty,
      both values and no default]

──────────────────────────────────────────────────────
Plan:
  Target           → [PATH]
  Will create:
    CLAUDE.md, README.md, .universe.json, contracts.json
    docs/INDEX.md
    docs/governance/ (5 templates + retention-technical-annexes/)  [answer A only]
    docs/diagrams/README.md (placeholders for .drawio files)
    applications/README.md
    hosts/README.md                                                [answer A only]
  Governance      → [in this universe | in Notion: LINK]  [changed from … to …]
  Will skip (already present): [list, if UPDATE mode]
  Git init        → [yes — initial commit | no — skip]
═══════════════════════════════════════════════════════

OK to proceed?
```

Wait for explicit OK and all answers before any mutation.

If the confirmed target path is not the folder 1.6 read, run 1.6 again on it and ask
question 4 again: the source belongs to that universe.

Store the answer as `GOV_SOURCE` (`universe` or `notion`) and the link as `GOV_LINK`.
**When the answer changes the source of an existing universe, or its root page, show
the matching note of Phase 5 before asking for the OK.**

---

## Phase 3 — Execute (idempotent)

### 3.1 — Create directory structure

```bash
echo "  CHECKPOINT: Phase 3.1 executing canonical universe directory creation"
TARGET="$HOME/projetos/${ORG_SLUG}-universe"   # from Phase 2 confirmed value
GOV_SOURCE="${GOV_SOURCE:-}"                   # universe | notion, the answer of Phase 2
case "$GOV_SOURCE" in
  universe|notion) ;;
  *)
    echo "  ERROR: GOV_SOURCE has to be universe or notion (the Phase 2 answer), not '${GOV_SOURCE}' — nothing was created" >&2
    exit 1
    ;;
esac
mkdir -p "$TARGET"
mkdir -p "$TARGET/docs/diagrams"
mkdir -p "$TARGET/applications"
if [ "$GOV_SOURCE" = "universe" ]; then
  mkdir -p "$TARGET/docs/governance/retention-technical-annexes"
  mkdir -p "$TARGET/hosts"
else
  echo "  governance lives in Notion: docs/governance/ and hosts/ are not created"
fi
```

### 3.2 — Copy templates with placeholder substitution

For each file in `$RSCT_HOME/universe-templates/`, copy to its target path
**only if the target does not already exist** (idempotent).

**Order:** `.universe.json` first, then Phase 3.2b, then every other file. If 3.2b
fails, stop there: the other files would say where the governance lives without it
being recorded.

With `GOV_SOURCE=notion`, the files under `docs/governance/` and `hosts/` are
skipped (the block does it). `CLAUDE.md`, `README.md` and `docs/INDEX.md` have parts
for one source only, between `<!-- RSCT-GOVERNANCE-IF … -->` and
`<!-- RSCT-GOVERNANCE-ENDIF -->`; the block keeps the ones for `GOV_SOURCE` and
drops the markers.

Substitutions to apply (in order, in every file):
- `[ORG_SLUG]` → confirmed org slug
- `[CREATED_AT]` → ISO timestamp from Phase 1.3
- `[GITHUB_REMOTE]` → confirmed URL, or empty string if not provided

Mapping (template source → target path):

| Template (in `universe-templates/`) | Target (in `$TARGET/`) |
|---|---|
| `CLAUDE.md.template` | `CLAUDE.md` |
| `README.md.template` | `README.md` |
| `universe.json.template` | `.universe.json` |
| `contracts.json.template` | `contracts.json` |
| `docs/INDEX.md.template` | `docs/INDEX.md` |
| `docs/governance/document-control.md.template` | `docs/governance/document-control.md` |
| `docs/governance/canonical-sources-map.md.template` | `docs/governance/canonical-sources-map.md` |
| `docs/governance/dns-governance-survey.md.template` | `docs/governance/dns-governance-survey.md` |
| `docs/governance/lgpd-system-matrix.md.template` | `docs/governance/lgpd-system-matrix.md` |
| `docs/governance/naming-standards.md.template` | `docs/governance/naming-standards.md` |
| `docs/governance/retention-README.md.template` | `docs/governance/retention-technical-annexes/README.md` |
| `docs/diagrams/README.md.template` | `docs/diagrams/README.md` |
| `applications/README.md.template` | `applications/README.md` |
| `applications/_app.md.template` | `applications/_app.md.template` (kept as `.template` so devs use it) |
| `hosts/README.md.template` | `hosts/README.md` |
| `hosts/_host.md.template` | `hosts/_host.md.template` (kept as `.template`) |

For each target file:
```bash
echo "  CHECKPOINT: Phase 3.2 executing canonical template render (sed with | delimiter + CRLF normalize)"
GOV_SOURCE="${GOV_SOURCE:-}"   # universe | notion, the answer of Phase 2
case "$GOV_SOURCE" in
  universe|notion) ;;
  *) echo "  ERROR: GOV_SOURCE has to be universe or notion, not '${GOV_SOURCE}' — nothing was created" >&2; exit 1 ;;
esac
GOV_SKIP=0
if [ "$GOV_SOURCE" = "notion" ]; then
  case "$SOURCE_TEMPLATE" in
    */universe-templates/docs/governance/*|*/universe-templates/hosts/*) GOV_SKIP=1 ;;
  esac
fi
if [ "$GOV_SKIP" -eq 1 ]; then
  echo "SKIP (governance lives in Notion): $TARGET_FILE"
elif [ -f "$TARGET_FILE" ]; then
  echo "SKIP (exists): $TARGET_FILE"
else
  # All three substitution patterns use `|` as the sed delimiter so values
  # containing `/` (URLs, paths) do not collide with the sed pattern syntax.
  # `tr -d '\r'` normalizes Windows CRLF → LF before substitution so the
  # rendered file is consistent regardless of whether autocrlf converted
  # the template at git checkout time. Same defensive idiom as 01-setup.md
  # Phase 4.5 (CAP-10).
  tr -d '\r' < "$SOURCE_TEMPLATE" \
    | awk -v src="$GOV_SOURCE" '
        BEGIN { keep = 1 }
        index($0, "<!-- RSCT-GOVERNANCE-IF ") == 1 { keep = (index($0, "<!-- RSCT-GOVERNANCE-IF " src " -->") == 1); next }
        index($0, "<!-- RSCT-GOVERNANCE-ENDIF -->") == 1 { keep = 1; next }
        keep' \
    | sed -E \
        -e "s|\[ORG_SLUG\]|${ORG_SLUG}|g" \
        -e "s|\[CREATED_AT\]|${CREATED_AT}|g" \
        -e "s|\[GITHUB_REMOTE\]|${GITHUB_REMOTE}|g" \
    > "$TARGET_FILE"
  if [ ! -s "$TARGET_FILE" ] || grep -qF 'RSCT-GOVERNANCE-' "$TARGET_FILE"; then
    rm -f "$TARGET_FILE"
    echo "  ERROR: $SOURCE_TEMPLATE did not render — stop and report it as a framework bug" >&2
    exit 1
  fi
  echo "CREATED: $TARGET_FILE"
fi
```

### 3.2b — Record where the governance lives

Run it right after `.universe.json` exists, on every run. It writes `governance` in
`.universe.json` with rsct-mcp, which checks the link and changes nothing else in the
file; with the default and nothing recorded it writes nothing. Put the link between
single quotes; a link that holds a single quote is not one to accept.

```bash
echo "  CHECKPOINT: Phase 3.2b executing canonical governance source write"
TARGET="${TARGET:-}"           # the confirmed universe folder
GOV_SOURCE="${GOV_SOURCE:-}"   # universe | notion, the answer of Phase 2
GOV_LINK="${GOV_LINK:-}"       # the link of the root page, with notion
# rsct_server finds the server only through the link the framework installer makes in
# the global npm folder, as /rsct-setup Phase 4.V.a does. rsct_governance runs its
# `governance` subcommand; it returns 3 when the server is missing or too old to have it
# (an older one prints nothing), and 1 when the server refused and said why.
rsct_server() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 || return 1
  RSCT_NPM_ROOT=$(npm root -g 2>/dev/null </dev/null | tr -d '\r')
  [ -n "$RSCT_NPM_ROOT" ] || return 1
  if command -v cygpath >/dev/null 2>&1; then
    RSCT_NPM_ROOT=$(cygpath -u "$RSCT_NPM_ROOT" 2>/dev/null || printf '%s' "$RSCT_NPM_ROOT")
  fi
  [ -L "$RSCT_NPM_ROOT/rsct-mcp" ] && [ -f "$RSCT_NPM_ROOT/rsct-mcp/dist/index.js" ] || return 1
  printf '%s\n' "$RSCT_NPM_ROOT/rsct-mcp/dist/index.js"
}
rsct_governance() {
  RSCT_SERVER_JS=$(rsct_server) || return 3
  GOV=$(MSYS2_ARG_CONV_EXCL='https://' node "$RSCT_SERVER_JS" governance "$@" </dev/null) || return 1
  GOV=$(printf '%s\n' "$GOV" | tr -d '\r')
  printf '%s\n' "$GOV" | grep -qx 'GOVERNANCE_OK=yes' || return 3
}
[ -n "$TARGET" ] && [ -f "$TARGET/.universe.json" ] || { echo "  ERROR: TARGET has no .universe.json — run 3.2 for it first" >&2; exit 1; }
cd "$TARGET" || exit 1
RC=0
case "$GOV_SOURCE" in
  notion) rsct_governance set . notion "$GOV_LINK" || RC=$? ;;
  universe)
    if tr '\r\n' '  ' < .universe.json | grep -qE '"governance"[[:space:]]*:'; then
      rsct_governance set . universe || RC=$?
    else
      GOV="GOVERNANCE_WRITTEN=no"
    fi
    ;;
  *) echo "  ERROR: GOV_SOURCE has to be universe or notion, not '${GOV_SOURCE}' — nothing was written" >&2; exit 1 ;;
esac
if [ "$RC" -eq 3 ]; then
  echo "  ERROR: rsct-mcp was not found, or is older than this prompt, and only it records the source." >&2
  echo "         Update the framework (bash scripts/install.sh from its clone), then run /rsct-universe again." >&2
fi
[ "$RC" -eq 0 ] || { echo "  ERROR: the governance source was NOT recorded — create no other file" >&2; exit 1; }
if [ "$GOV_SOURCE" = "notion" ] && ! tr '\r\n' '  ' < .universe.json | grep -qE '"governance"[[:space:]]*:'; then
  echo "  ERROR: .universe.json does not name the source after the write — stop and report it" >&2
  exit 1
fi
printf '%s\n' "$GOV" | grep '^GOVERNANCE_WRITTEN='
echo "  governance source: $GOV_SOURCE"
```

### 3.3 — Optional: git init

If the user opted for git init in Phase 2:
```bash
echo "  CHECKPOINT: Phase 3.3 executing canonical git init in universe"
cd "$TARGET"
git init
git add .
# Do not commit yet — see Phase 4
```

---

## Phase 4 — Review and (optional) initial commit

1. List all files created (Category A) and skipped (Category B — already existed).
2. If `.git/` was initialized, show `git status`.
3. **Wait for explicit OK** before:
   - `git commit -m "chore: bootstrap [ORG_SLUG]-universe"`
   - `git remote add origin [GITHUB_REMOTE]` (if URL was provided)
   - Any push

   The RSCT terminal guard refuses `git commit` and `git push` from the agent's
   terminal (#91). Commit through `rsct_request_commit` with `project_root` set
   to the universe repository; if it refuses or is not available in this
   session, the developer runs the commit and the push in their own terminal.

Suggested commit message (governance in git):
```
chore: bootstrap [ORG_SLUG]-universe

- Skeleton governance docs (templates with TODOs)
- Empty applications/ and hosts/ folders for inventory
- docs/diagrams/README.md listing expected .drawio files
```

With the governance in Notion:
```
chore: bootstrap [ORG_SLUG]-universe

- Governance lives in Notion (governance.notion_url in .universe.json)
- Empty applications/ folder for inventory
- docs/diagrams/README.md listing expected .drawio files
```

When only the source changed, the commit holds `.universe.json` and the files the
developer adjusted by hand, nothing else:
```
chore: [ORG_SLUG] governance now lives in [Notion | this universe]
```

---

## Phase 5 — Final report

```
═══════════════════════════════════════════════════════
RSCT INIT UNIVERSE — Done
═══════════════════════════════════════════════════════

Universe created at: [TARGET]

Next steps for the developer:
  1. [governance in git] Fill the governance documents over time. The most useful
     first:
       - docs/governance/naming-standards.md
       - docs/governance/document-control.md
     [governance in Notion] Follow "Governance in Notion — who does what" below.
  2. Add diagrams as .drawio files in docs/diagrams/.
  3. In each project of [ORG_SLUG]: /rsct-setup (where it never ran), then
       /rsct-universe
     This wires the project's CLAUDE.md to this universe.
  4. To register an application:
       cp applications/_app.md.template applications/<app-name>.md
     and fill in the placeholders. (Or just re-run /rsct-setup in the app —
     it offers, consent-gated, to register the app into this universe.)
  5. Declare cross-repo contracts in contracts.json (created empty above).
     A contract is a SURFACE one app PUBLISHES that others consume — in
     multi-repo mode the gate then blocks a producer commit that breaks it.
     Edit it by hand (see its _help) or, once ≥2 apps are registered,
     re-run /rsct-setup from an app: it offers a guided flow to declare them.
═══════════════════════════════════════════════════════
```

### Governance in Notion — who does what

Show this when the answer was Notion, on a new universe or on a change of source:

```
1. The Notion workspace owner, once:
     - Keep the root page at the top of the workspace, not inside another page.
     - Create an internal connection in the Notion developer portal
       (https://app.notion.com/developers/connections). In its Configuration,
       leave only "Read content" and "No user information": a new connection
       starts with writing and e-mail addresses on. Choose how long the key lasts.
     - On the root page, menu ••• → Add connections → that connection. The pages
       under it come along. Share nothing else with it: RSCT treats every page it
       can see as governance.
     - Give developers view access only. Directors and managers edit.
     - Hand the key to the developers over a safe channel, never in this chat, in a
       repository or in GitHub. Change it when someone leaves and before it expires.
2. Each developer, once, in their own terminal: rsct-mcp notion-key
     Without the key RSCT does not read the pages, and every Notion write that names
     a page is refused in the projects of this universe.
3. Keep no credentials in those pages, and no personal data beyond what the LGPD
   matrix allows: what an agent reads there goes to the model of its session.
4. Application pages made by /rsct-setup still mention hosts/ and docs/governance/ in
   their TODO hints; put the Notion page there instead.
```

### When the source or the root page of an existing universe changes

RSCT deletes nothing and moves nothing. Show the note that fits, with the files found
in `docs/governance/` and `hosts/`.

```
From git to Notion:
  1. Every developer updates RSCT on every machine first. A version before 2.31.0
     ignores the choice and tells people to create docs/governance/.
  2. Copy to Notion, under the root page: [files found in docs/governance/ and
     hosts/, docs/INDEX.md if it has content]. RSCT stops reading them; delete them
     when the Notion pages are checked.
  3. Adjust by hand in this universe what still points at those folders: CLAUDE.md,
     README.md, docs/INDEX.md, applications/_app.md.template.
  4. Commit .universe.json and merge it into the default branch. Until then a machine
     that has run rsct_universe_sync keeps reading docs/governance/; one that never
     ran it follows the commit checked out in its copy of this universe.
  5. Each developer: ask the agent to run rsct_universe_sync, update the local copy
     of this universe, and run rsct-mcp notion-key.
  6. In every project: /rsct-setup (installs the Notion guard), then /rsct-universe
     (section 0 of CLAUDE.md and the root page in .rsct.json), and commit.

To another root page in Notion: steps 4 to 6 above, then take the old root out (below).

From Notion back to git:
  1. Bring the content back to docs/governance/ and hosts/, and adjust CLAUDE.md,
     README.md and docs/INDEX.md by hand.
  2. Commit, merge into the default branch, and each developer runs
     rsct_universe_sync.
  3. /rsct-universe in every project, then take the old root page out (below), and
     commit. Until then a project with no copy of the universe is still told that the
     governance lives in Notion.

Taking an old root page out (after a change of root, or back to git). RSCT keeps
protecting it until then, and without its key refuses Notion writes to other pages:
  1. In every project, the developer (not the agent) removes its id from
     universe.notion_roots in .rsct.json, and commits.
  2. Then each developer deletes ~/.rsct/keys/notion/<old id> and the .ids.json
     beside it, in their own terminal.
```
