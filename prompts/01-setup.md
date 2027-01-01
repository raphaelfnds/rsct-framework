# RSCT Setup — 01-setup.md

You are operating inside a software project repository.
Your task: apply or update the RSCT governance protocol.

Read this entire file before executing any action.
Also read all files in `rules/` from this repository before starting.

---

## Absolute rules during this entire session

- No `git commit`, `git push`, `git merge`, deploy or release without explicit OK
  from the user for that specific action.
- No code editing without a plan approved by the user (§B).
- When in doubt about anything: stop and ask.

---

## ⛔ Execution mandate — read before every code block

Every fenced code block in this prompt — whether labelled `bash` or
`node` — is the **canonical writer** of the file or state it touches.
The contract is strict and the framework's correctness depends on it:

1. **Execute literally.** Do **NOT** translate the block into another
   language (Node, Python, PowerShell, TypeScript, …) "for efficiency"
   or "because I'm faster at it". The framework's idempotency, marker
   hashes, EOL behavior, and re-run semantics depend on the **exact**
   pipeline shown. A re-implementation in another language **WILL**
   diverge on at least one of: trailing-newline handling, CRLF
   normalization, JSON whitespace, regex escaping, subshell variable
   scope. Every dogfood-cycle defect this framework has shipped a fix
   for (CAP-9 through CAP-14) was caused by exactly that kind of
   divergence — once at write time, then again at re-run.

2. **Do NOT consolidate.** Do **NOT** wrap multiple Phase blocks into
   a single helper script (a `setup.js`, an `rsct-apply.sh`, etc.).
   Each block is meant to run in its own context, with the variables
   captured by Phase 1, and to leave its own audit trail in the dev's
   terminal so the dev can see what happened step-by-step.

3. **Do NOT reformat managed files.** When a code block updates an
   existing JSON / YAML / Markdown file, the block uses `sed`,
   `grep`, or targeted text substitution — NOT
   `JSON.parse(...) → modify → JSON.stringify(..., null, 2)`. A full
   re-serialization destroys whitespace and ordering customizations the
   dev may have added between setup runs. The **only** exception in
   this prompt is the `.claude/settings.json` hook install / scrub
   (Phase 4.V.c and `03-uninstall.md` 4.V.a-uninstall), which **must**
   merge into a structured shape and where the reformat is unavoidable
   — those blocks are explicitly marked **`EXCEPTION: structured merge required`**.

4. **Reach for an external script and you bypass the prompt.** If
   while reading a Phase you find yourself thinking "I'll write a
   quick Node script to do this more cleanly" — that is the failure
   mode this prompt was designed to prevent. The bash here was chosen
   for cross-OS portability (Git Bash / Linux / macOS), audit
   reproducibility (every line surfaces in the user's terminal), and
   prompt-level enforceability (the framework can read the block
   itself in a future audit pass). An external script bypasses all
   three.

5. **CHECKPOINT lines are how the dev sees you obeyed.** Each Phase
   block starts with a `echo "  CHECKPOINT: Phase X.Y executing canonical bash"`
   line. Do NOT remove it, do NOT suppress its output, do NOT echo a
   different message. If the dev does not see the CHECKPOINT, the
   dev has to assume the prompt was bypassed and audit the diff
   manually.

6. **A block marked `▶ Run from a file` is too long to send inline.**
   On Windows the Claude Code Bash tool cuts any command longer than
   about 8,000 characters, and bash then reports
   `unexpected EOF while looking for matching` a quote — nothing in
   the block ran. For a marked block (or any block that fails with
   that message): write a file in your scratchpad whose top lines are
   the variable assignments you would re-declare before the block
   inline (`APP_NAME=…`, `SANITIZER_SRC=…` — whatever earlier phases
   captured and the block reads) and any helper function the block
   calls but does not define (e.g. `sha256_compute`, defined in its own
   block just before Phase 4.5), followed by the block **unchanged**,
   and run `bash <file>` from the project root. `bash <file>` starts a
   new shell: a variable set in an earlier command, or with
   `VAR=x; bash <file>`, does not reach it — a missing one turns into
   an empty string with no error. One block per file (rule 2),
   CHECKPOINT line included (rule 5). This is still literal execution
   (rule 1); only the transport changes.

   If writing that file is refused with `stale_context`, the project's
   edit guard is running and its last plan was closed without the
   context being reloaded — the guard refuses every path until then.
   Call `mcp__rsct__rsct_load_context` (pass `project_root`), then write
   the file again. If that tool is not available, STOP and tell the
   dev; do not route the write through the terminal.

If a code block in this prompt looks like it has a bug, **stop and
ask** — do not "fix it" by reimplementing. A real bug in a canonical
block is a framework bug and needs to be fixed at the prompt source,
not patched per-run.

---

## Phase 0 — universe≠app guard (must run FIRST, before any discovery)

`/rsct-setup` configures **applications**. If THIS repository is a **universe**
(a governance repo — it carries a `.universe.json` at its root), setup must **not**
run here. Run this block before anything else:

```bash
echo "  CHECKPOINT: Phase 0 executing canonical universe-vs-app guard"
# Anchor to the REPO ROOT, never $PWD: on WSL-from-Windows the shell cwd can be
# C:\Windows, so a bare relative `.universe.json` test could false-NEGATIVE (the
# dangerous direction — it would let setup run inside a universe). `git rev-parse`
# is the robust anchor; `pwd` is the fallback for a not-yet-git-init'd universe.
GUARD_ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
if [ -f "$GUARD_ROOT/.universe.json" ]; then
  echo "RSCT-UNIVERSE-REPO-DETECTED"
  echo "This repository is a UNIVERSE (governance repo), not an application."
  echo "/rsct-setup configures APPS. Here you edit the universe files"
  echo "(.universe.json, contracts.json, docs/governance/) and commit them yourself."
  echo "To refresh just the universe markers/skeleton, use /rsct-universe (it refreshes an existing universe)."
fi
```

**STOP rule (mechanical, read carefully).** If the block above printed
`RSCT-UNIVERSE-REPO-DETECTED`, **STOP the entire `/rsct-setup` run right now** —
do **not** read or execute any further Phase, and do **not** mutate anything.
Report the redirect message to the user and end. A bash `exit` would only end
*that one block* (every code block here runs in its own context — see the
Execution mandate), so the halt is **this instruction to you**, not a shell exit.
Belt-and-suspenders: Phase 1.9b independently re-checks via
`rsct_detect_onboarding` (`recommended_route: "guard-universe-repo"`) and applies
the same STOP, so the guard holds even if this file's `.universe.json` were edited.

---

## Phase 1 — Silent discovery (no output yet, no mutations)

Run all steps silently. Collect all findings before presenting anything.

### 1.0 — Capture pre-setup state (critical for uninstall)
```bash
SETUP_COMMIT_SHA_BEFORE=$(git rev-parse --verify -q HEAD 2>/dev/null || echo "INITIAL")
echo "SETUP_COMMIT_SHA_BEFORE=$SETUP_COMMIT_SHA_BEFORE"
```
**Store this value — used in Phase 4.4 to populate `.rsct.json` `install` block.**
This SHA is what `03-uninstall.md` uses to restore pre-setup state of any
file mutated by setup (notably CLAUDE.md PT-BR sections).

### 1.1 — Project identity
```bash
git config --get remote.origin.url
```
Extract: organization slug, app name. Store as `APP_NAME` and `ORG_SLUG`.

Check in order until found:
- `pom.xml` → `<artifactId>` and `<groupId>` (Java/Maven)
- `build.gradle` / `build.gradle.kts` → `rootProject.name` or `group` (Java/Kotlin/Gradle)
- `package.json` → `name` (Node/JS/TS)
- `Cargo.toml` → `[package].name` (Rust)
- `go.mod` → `module <path>` (Go)
- `pyproject.toml` → `[project].name` or `[tool.poetry].name` (Python modern)
- `setup.py` → `name=` argument (Python legacy)
- `Gemfile` → `app_name` from .gemspec, or working dir name (Ruby)
- `composer.json` → `name` (PHP)
- `*.csproj` / `*.sln` → file name (without extension) (.NET)
- `README.md` → first H1 (fallback for any stack)

### 1.2 — Technology stack

Detect by file presence (first match per stack family; multiple matches → fullstack/polyglot):

| Marker file | Stack | What to extract |
|---|---|---|
| `pom.xml` | Java + Maven | `<java.version>`, key Spring/Jakarta deps |
| `build.gradle` / `build.gradle.kts` | Java/Kotlin + Gradle | `sourceCompatibility`, plugins, deps |
| `package.json` | Node/JS/TS | `engines.node`, framework (React/Vue/Next/Express/NestJS) |
| `Cargo.toml` | Rust | `edition`, key deps (axum, tokio, actix, rocket) |
| `go.mod` | Go | Go version, key deps (gin, echo, chi, fiber) |
| `pyproject.toml` | Python (modern) | `requires-python`, framework (django, fastapi, flask) |
| `setup.py` / `requirements.txt` | Python (legacy) | same as above from requirements |
| `manage.py` | Django specifically | Django version |
| `Gemfile` | Ruby | Ruby version, framework (rails, sinatra, hanami) |
| `composer.json` | PHP | PHP version, framework (laravel, symfony, slim) |
| `*.csproj` / `*.sln` | .NET | `<TargetFramework>`, key NuGet packages |

**Multi-stack:** if two or more markers found (e.g., `pom.xml` + `package.json`),
record as fullstack with both stacks.

**Fallback:** if no marker matched, record what files exist in the root and
ask developer to confirm stack in Phase 3.

### 1.3 — Test framework

Run only the probes that match the stack detected in 1.2.

```bash
# JVM (Maven + Gradle)
grep -E "junit|testcontainers|mockito|assertj|spock|kotest" \
  pom.xml build.gradle build.gradle.kts 2>/dev/null | head -5
ls src/test 2>/dev/null | head -3

# Node / JS / TS
grep -E "jest|vitest|cypress|playwright|mocha|chai|jasmine|ava" \
  package.json 2>/dev/null | head -5
find . -maxdepth 4 \( -name "*.spec.ts" -o -name "*.test.ts" \
  -o -name "*.spec.js" -o -name "*.test.js" \) 2>/dev/null | head -3

# Rust
grep -E "rstest|proptest|mockito|insta|tokio-test|criterion" \
  Cargo.toml 2>/dev/null | head -5
find . -maxdepth 4 -path "*/tests/*.rs" 2>/dev/null | head -3

# Go
grep -E "testify|ginkgo|gomega|mockery|gomock" \
  go.mod go.sum 2>/dev/null | head -5
find . -maxdepth 4 -name "*_test.go" 2>/dev/null | head -3

# Python
grep -E "pytest|unittest|tox|nose|behave|hypothesis" \
  pyproject.toml requirements.txt setup.py 2>/dev/null | head -5
find . -maxdepth 4 \( -name "test_*.py" -o -name "*_test.py" \) 2>/dev/null | head -3

# Ruby
grep -E "rspec|minitest|cucumber|capybara|factory_bot" \
  Gemfile Gemfile.lock 2>/dev/null | head -5
find . -maxdepth 4 \( -name "*_spec.rb" -o -name "*_test.rb" \) 2>/dev/null | head -3

# PHP
grep -E "phpunit|pest|codeception|behat|mockery" \
  composer.json 2>/dev/null | head -5
find . -maxdepth 4 -name "*Test.php" 2>/dev/null | head -3

# .NET
grep -E "xunit|nunit|MSTest|FluentAssertions|Moq|NSubstitute" \
  *.csproj 2>/dev/null | head -5
find . -maxdepth 4 -name "*Tests.csproj" 2>/dev/null | head -3
```

Store as `TEST_FRAMEWORK` — concise human-readable label, e.g.:
- "JUnit 5 + Testcontainers" (Java)
- "Vitest + Playwright" (Node)
- "cargo test + rstest" (Rust)
- "go test + testify" (Go)
- "pytest" (Python)
- "RSpec + Capybara" (Ruby)
- "PHPUnit + Pest" (PHP)
- "xUnit + Moq" (.NET)
- OR "none detected" if no probes matched

### 1.4 — Protected branches

Detect canonical protected branches present on remote AND always include
the four safety defaults so future branches with those names are protected
on creation, not after the first accident.

```bash
# Step A — detect canonical names present on the remote
DETECTED=$(git branch -r 2>/dev/null \
  | grep -oE "(main|master|test|staging|prod|dev)" \
  | sort -u | tr '\n' ' ')
echo "DETECTED_PROTECTED=$DETECTED"

# Step B — always-on safety baseline. Closes M2 gate Finding #5:
# even if a project only has `main` today, protect `master`, `test`,
# and `dev` too — so a future `git checkout -b master` is gated by §D
# automatically, instead of being unprotected because `.rsct.json`
# replaced the lib's default with the detected subset.
DEFAULT_SAFETY="main master test dev"

# Step C — union, deduplicated, deterministic order (safety first)
PROTECTED_BRANCHES=$(printf '%s %s' "$DEFAULT_SAFETY" "$DETECTED" \
  | tr ' ' '\n' | awk 'NF' | awk '!seen[$0]++' | tr '\n' ' ' \
  | sed 's/ *$//')
echo "PROTECTED_BRANCHES=$PROTECTED_BRANCHES"

# Step D — HEAD branch (informational; written to .rsct.json if M3
# adds a head_branch field)
git remote show origin 2>/dev/null | grep "HEAD branch"
```

Store as `PROTECTED_BRANCHES` (e.g., `main master test dev` even for a
fresh repo that only has `main`). This list is what gets written to
`.rsct.json` `protected_branches[]` in Phase 4.4.

**Why the always-on baseline:** the previous version of this step wrote only
the detected subset. Result: a project with only `main` today got
`.rsct.json` `protected_branches: ["main"]` — and if a `master` branch was
later created (e.g., from a contributor's legacy fork or a rename), it
would be unprotected because `.rsct.json` REPLACES the lib's default. The
union closes that gap without taking away the dev's ability to override.

### 1.5 — Current CLAUDE.md state

Run this read-only block; it prints `CLAUDE_MD_STATE=absent|empty|content` (a file
holding only a BOM and whitespace is `empty`) and one `RULE §X=` line per rule. A rule
whose column-1 `<!-- RSCT-§X-BEGIN` / `<!-- RSCT-§X-END` pair is present is `present-en`
by its markers alone. The keywords below are searched only in the text OUTSIDE every
RSCT block (the §X pairs, the canonical-source section and slot, the CONVENTIONS-REF
block), the `<!-- RSCT_…` / `<!-- Generated by RSCT Framework` header lines and the
template's `[§X — … inserted here]` lines — the framework's own text names other rules
("decisions.md", "IDA/VOLTA") and would otherwise read as a rule already present.
`CLAUDE_MD_MARKERS=malformed …` means a marker pair is nested, stray or unterminated:
stop and show the developer the line before going on.

```bash
echo "  CHECKPOINT: Phase 1.5 classifying the current CLAUDE.md (read-only)"
node -e '
  var fs = require("fs");
  var raw = fs.existsSync("CLAUDE.md") ? fs.readFileSync("CLAUDE.md", "utf8") : null;
  if (raw !== null && raw.charCodeAt(0) === 65279) raw = raw.slice(1);
  var state = raw === null ? "absent" : (/\S/.test(raw) ? "content" : "empty");
  console.log("CLAUDE_MD_STATE=" + state);
  if (state === "content") classify(raw);
  function classify(raw) {
  var S = String.fromCharCode(167);
  var ids = ["0", "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M"];
  var lines = raw.split(/\r?\n/);
  var marked = {}, outside = [], open = null, bad = "";
  var blocks = [["<!-- RSCT-CANONICAL-SOURCE-SLOT-BEGIN", "<!-- RSCT-CANONICAL-SOURCE-SLOT-END"],
                ["<!-- RSCT-CANONICAL-SOURCE-BEGIN", "<!-- RSCT-CANONICAL-SOURCE-END"],
                ["<!-- RSCT-CONVENTIONS-REF", "<!-- /RSCT-CONVENTIONS-REF"]];
  for (var i = 0; i < lines.length && !bad; i++) {
    var l = lines[i], hit = false;
    for (var k = 0; k < ids.length && !hit; k++) {
      var b = "<!-- RSCT-" + S + ids[k] + "-BEGIN", e = "<!-- RSCT-" + S + ids[k] + "-END";
      if (l.indexOf(b) === 0) { hit = true; if (open) bad = "nested-BEGIN-line-" + (i + 1); else open = { end: e, id: ids[k] }; }
      else if (l.indexOf(e) === 0) { hit = true; if (!open || open.end !== e) bad = "stray-END-line-" + (i + 1); else { marked[open.id] = true; open = null; } }
    }
    for (var j = 0; j < blocks.length && !hit; j++) {
      if (l.indexOf(blocks[j][0]) === 0) { hit = true; if (open) bad = "nested-BEGIN-line-" + (i + 1); else open = { end: blocks[j][1], id: null }; }
      else if (l.indexOf(blocks[j][1]) === 0) { hit = true; if (!open || open.end !== blocks[j][1]) bad = "stray-END-line-" + (i + 1); else open = null; }
    }
    if (hit || open) continue;
    if (l.indexOf("<!-- RSCT_") === 0 || l.indexOf("<!-- Generated by RSCT Framework") === 0) continue;
    if (l.indexOf("[" + S) === 0 && / inserted here\]$/.test(l)) continue;
    outside.push(l);
  }
  if (!bad && open) bad = "unterminated-BEGIN";
  if (bad) console.log("CLAUDE_MD_MARKERS=malformed " + bad);
  var c = String.fromCharCode;
  var kw = {
    A: [["bug mode", "sequential tutor"], ["modo bug", "tutor sequencial"]],
    B: [["mandatory plan", "2 options"], ["plano obrigat" + c(243) + "rio", "2 op" + c(231) + c(245) + "es"]],
    C: [["does not reuse", "updated ok"], ["n" + c(227) + "o se reusa", "ok atualizado"]],
    D: [["protected branches"], ["branches protegidas"]],
    E: [["sensitive info", "secrets leak"], ["info sens" + c(237) + "vel", "paths locais"]],
    F: [["state reversibility", "reverse flow"], ["ida/volta", "fluxo de volta"]],
    G: [["qa planner", "testing " + c(8212) + " integrated"], ["orientado a testes", "modo qa"]],
    H: [["adr auto-learning", "decisions.md"], ["auto-aprendizado"]]
  };
  var text = outside.join(String.fromCharCode(10)).toLowerCase();
  var has = function (list) { return list.some(function (w) { return text.indexOf(w) !== -1; }); };
  ids.forEach(function (id) {
    var state = marked[id] ? "present-en" : (kw[id] && has(kw[id][0]) ? "present-en" : (kw[id] && has(kw[id][1]) ? "present-ptbr" : "missing"));
    console.log("RULE " + S + id + "=" + state + (marked[id] ? " (markers)" : ""));
  });
  }
'
```

Search keywords for each rule using BOTH English (current standard) AND
Portuguese (legacy — projects configured with previous prompt versions), as the block
does. Each rule is `present-en` | `present-ptbr` | `missing`

| Rule | English keywords | Portuguese keywords (legacy) |
|------|-----------------|------------------------------|
| §A | "bug mode" OR "sequential tutor" | "Modo Bug" OR "tutor sequencial" |
| §B | "mandatory plan" OR "2 options" | "Plano obrigatório" OR "2 opções" |
| §C | "does not reuse" OR "updated OK" | "não se reusa" OR "OK atualizado" |
| §D | "protected branches" | "Branches protegidas" |
| §E | "sensitive info" OR "secrets leak" | "info sensível" OR "paths locais" |
| §F | "state reversibility" OR "reverse flow" | "IDA/VOLTA" OR "fluxo de volta" |
| §G | "QA planner" OR "testing — integrated" | "orientado a testes" OR "modo QA" |
| §H | "ADR auto-learning" OR "decisions.md" | "auto-aprendizado" |

Also read `<!-- RSCT_VERSION: X.X.X -->` if present.
Also search for any existing RSCT markers (`<!-- RSCT-§X-BEGIN -->`) — their
presence indicates this project was already set up by RSCT v1.0.0+.

### 1.6 — Existing documentation structure
```bash
ls documentation/ 2>/dev/null || echo "NOT_FOUND"
ls documentation/modules/ 2>/dev/null || echo "NOT_FOUND"
ls documentation/impact/ 2>/dev/null || echo "NOT_FOUND"
```
Identify unpaired modules/impact (file in one folder without matching name in the other).
For any existing file in `documentation/`, also check for the
`<!-- RSCT-GENERATED -->` header marker.

### 1.7 — Existing memory entries and encoded path

Claude Code stores per-project memory in `~/.claude/projects/<PROJECT_ENCODED>/memory/`.
The encoding rule (verified on Windows and Linux): on Windows the **native**
path is used (e.g., `C:\Users\...`), the drive letter is lowercased, and any
of `\ / : . space` is replaced by `-`. On Linux/macOS the POSIX path is used
with the same dash substitution (no drive letter handling needed).

```bash
PROJECT_PATH=$(pwd)
OS_NAME=$(uname -s 2>/dev/null || echo "")

if echo "$OS_NAME" | grep -qiE "MINGW|MSYS|CYGWIN"; then
  # Windows via Git Bash / MSYS / Cygwin — convert POSIX path to native form
  NATIVE_PATH=$(pwd -W 2>/dev/null \
    || cygpath -w "$PROJECT_PATH" 2>/dev/null \
    || echo "$PROJECT_PATH")
  # Lowercase the leading char (drive letter), keep the rest as-is
  FIRST=$(printf '%s' "$NATIVE_PATH" | cut -c1 | tr 'A-Z' 'a-z')
  REST=$(printf '%s' "$NATIVE_PATH" | cut -c2-)
  # Replace path separators, colon, dot, space with single -
  PROJECT_ENCODED=$(printf '%s%s' "$FIRST" "$REST" \
    | sed -E 's#[\\/:.[:space:]]#-#g')
else
  # Linux / macOS
  PROJECT_ENCODED=$(printf '%s' "$PROJECT_PATH" \
    | sed -E 's#[/:.[:space:]]#-#g')
fi

echo "PROJECT_ENCODED (computed)=$PROJECT_ENCODED"

# Verify expected memory dir; if the computed encoding does not exist on disk,
# resolve it from an existing dir before falling back to a fresh CREATE.
MEMORY_DIR="$HOME/.claude/projects/$PROJECT_ENCODED/memory"
if [ -d "$MEMORY_DIR" ]; then
  echo "MEMORY_DIR=$MEMORY_DIR (FOUND)"
  ls "$MEMORY_DIR"
else
  echo "MEMORY_DIR=$MEMORY_DIR (NOT FOUND — checking for an existing encoded dir first)"
  BASENAME=$(basename "$PROJECT_PATH")
  # B2 (field-report): on WSL2-from-Windows the project root is a driveless UNC
  # path (//wsl.localhost/Ubuntu/...). The encoding above may not reproduce the
  # exact dir name Claude Code created (`pwd -W` / `cygpath -w` behavior on a UNC
  # root is not guaranteed across Git Bash versions), which would silently make
  # setup write memory to a brand-new dir while the real one sits beside it.
  # Resolve from disk when the match is UNAMBIGUOUS: exactly one projects/ entry
  # whose name contains the basename AND already has a memory/ subdir. Zero or
  # many matches → keep the computed value and defer the choice to Phase 3
  # (never write to two encoded dirs).
  #
  # Matching uses a case-folded `case` glob (tr + case), NOT `grep -iF`: the
  # GNU grep 3.0 bundled with Git Bash SIGABRTs ("Aborted — core dumped",
  # rc=134) on the `-i`+`-F` flag combination regardless of input (verified on
  # MINGW64 grep 3.0). The previous `ls | grep -iF` diagnostic crashed on every
  # Windows run — silently, since it was the tail of the block. tr/case is POSIX
  # and crash-free on all three OSes; the `for ... */` glob with a `[ -d ]` guard
  # is null-safe when projects/ is empty.
  BASENAME_LC=$(printf '%s' "$BASENAME" | tr 'A-Z' 'a-z')
  FUZZY_UNIQUE=""
  FUZZY_COUNT=0
  if [ -d "$HOME/.claude/projects" ]; then
    for CAND_DIR in "$HOME/.claude/projects/"*/; do
      [ -d "$CAND_DIR" ] || continue
      CAND=$(basename "$CAND_DIR")
      CAND_LC=$(printf '%s' "$CAND" | tr 'A-Z' 'a-z')
      case "$CAND_LC" in
        *"$BASENAME_LC"*)
          [ -d "$HOME/.claude/projects/$CAND/memory" ] || continue
          FUZZY_UNIQUE="$CAND"
          FUZZY_COUNT=$((FUZZY_COUNT + 1))
          ;;
      esac
    done
  fi

  if [ "$FUZZY_COUNT" -eq 1 ]; then
    PROJECT_ENCODED="$FUZZY_UNIQUE"
    MEMORY_DIR="$HOME/.claude/projects/$PROJECT_ENCODED/memory"
    echo "  Resolved PROJECT_ENCODED from existing on-disk dir (unique match): $PROJECT_ENCODED"
    ls "$MEMORY_DIR"
  elif [ "$FUZZY_COUNT" -gt 1 ]; then
    echo "  ⚠ AMBIGUOUS — more than one existing dir with a memory/ subdir contains basename '$BASENAME':"
    for CAND_DIR in "$HOME/.claude/projects/"*/; do
      [ -d "$CAND_DIR" ] || continue
      CAND=$(basename "$CAND_DIR")
      CAND_LC=$(printf '%s' "$CAND" | tr 'A-Z' 'a-z')
      case "$CAND_LC" in
        *"$BASENAME_LC"*) [ -d "$HOME/.claude/projects/$CAND/memory" ] && echo "      $CAND" ;;
      esac
    done
    echo "  Present these in Phase 3 and ask which is canonical for this machine;"
    echo "  keeping computed PROJECT_ENCODED=$PROJECT_ENCODED until confirmed."
  else
    echo "  No existing memory dir matches — PROJECT_ENCODED=$PROJECT_ENCODED will be created in Phase 4.6."
  fi
fi

echo "PROJECT_ENCODED=$PROJECT_ENCODED   # <- effective value; reuse this exact string in Phase 4.6"
```

**Store the final printed `PROJECT_ENCODED` value (the `effective value` line,
which reflects any fuzzy resolution above) — reuse it verbatim in Phase 4.6.**

If the fallback fuzzy match finds an entry with a different encoded form than
what was computed (e.g., older Claude Code version used a different rule),
present both to the developer in Phase 3 and ask which is canonical for this
machine — never write to two encoded dirs.

### 1.8 — Sensitive variables (for §E)

Run the universal probe first, then language-specific probes for the stack
detected in 1.2.

```bash
# Universal — .env.example exists in projects of any language
cat .env.example 2>/dev/null | grep -E "^[A-Z_]+=?" | head -30

# Java/Spring (application*.properties / application*.yml in resources)
# Uses ERE (-E) — POSIX-portable across GNU (Git Bash / Linux) and BSD (macOS).
# BSD grep silently fails to alternate on the GNU `\|` BRE extension —
# CAP-21 audit (sibling of CAP-17 AUDIT-C in Phase 4.2) caught this same
# pattern surviving in Phase 1.8.
grep -rhE "spring.datasource|jwt.secret|api.key|password|secret|token" \
  src/main/resources/ 2>/dev/null | grep -v "^#" | head -20

# .NET (appsettings*.json)
grep -hE "ConnectionStrings|Secret|Key|Password|Token" \
  appsettings*.json 2>/dev/null | head -20

# Node (common config locations)
grep -rhE "password|secret|token|api[_.]key" \
  config/*.json config/*.js src/config/ 2>/dev/null | grep -v "^#" | head -20

# Python (settings.py / config.py / .env / Django/Flask conventions)
grep -E "SECRET_KEY|DATABASE_URL|API_KEY|PASSWORD|TOKEN" \
  settings.py config.py .env app/config.py 2>/dev/null | head -20

# Ruby (Rails conventions)
grep -E "secret_key_base|password|api_key|token" \
  config/secrets.yml config/database.yml config/credentials.yml.enc \
  2>/dev/null | head -20

# PHP (Laravel/Symfony conventions)
grep -E "APP_KEY|DB_PASSWORD|JWT_SECRET|API_KEY" \
  .env config/*.php 2>/dev/null | head -20

# Rust / Go — typically only .env (already covered) and config files
grep -E "password|secret|token|api[_.]key" \
  config.toml config.yaml configs/*.yaml 2>/dev/null | grep -v "^#" | head -20
```

Aggregate findings into a deduplicated list of sensitive variable names
(e.g., `DB_PASSWORD`, `JWT_SECRET`). Save the list as `SENSITIVE_VARS`
(one var per line, deduplicated, uppercase canonical form when the
source uses snake_case) — it is consumed in TWO places:

**Selection criterion (field-report F3) — include ONLY actual secrets.** A
literal reading of the universal `^[A-Z_]+=` probe would dump dozens of
non-secret config keys into `secrets_extra_patterns[]` (and they would
re-derive inconsistently across runs — see the F1 convergence note). Keep a
name only if it denotes a credential: match (case-insensitive) any of
`secret | password | passwd | pwd | token | api[_-]?key | apikey |
access[_-]?key | private | credential | cert | dsn | auth | bearer | salt |
signing` in the name, **or** a name the dev explicitly flags. **Exclude**
obviously non-secret keys even though they are uppercase — `APP_NAME`,
`APP_ENV`, `APP_URL`, `APP_DEBUG`, `LOG_*`, `*_HOST`, `*_PORT`, `*_DRIVER`,
locale / pagination / feature flags, etc. When unsure about a name, ask the dev
rather than adding it.

1. **§E section of `CLAUDE.md`** (prose guidance to the AI: "never
   echo these var values").
2. **`.rsct.json` `secrets_extra_patterns[]`** (Phase 4.4, MED-16
   wiring). Each var name is converted to an assignment regex
   (`DB_PASSWORD\\s*=\\s*\\S+`, CAP-50) and unioned with whatever the
   dev already has in `.rsct.json` so `rsct_check_secrets` and
   `rsct_request_commit` catch the project-specific names that the
   universal regex in `lib/secrets.ts` would miss — without firing on a
   prose mention (`APP_KEY: a chave`) of the var name in docs.

### 1.9 — Universe local path
Substitute `ORG_SLUG` from step 1.1 before running; the block strips a trailing
`-<digits>` as `02-canonical-source.md` Phase 1.1 and rsct-mcp's `normalizeOrg` do
(`acme-23` → `acme`).

```bash
echo "  CHECKPOINT: Phase 1.9 executing canonical universe local-path probe"
: "${ORG_SLUG:=[value from step 1.1]}"
UNIVERSE_NAME=$(printf '%s' "$ORG_SLUG" | sed 's/-[0-9]*$//')
for candidate in \
  "../${UNIVERSE_NAME}-universe" \
  "../${ORG_SLUG}-universe" \
  "../universe" \
  "$HOME/projetos/${UNIVERSE_NAME}-universe" \
  "$HOME/projetos/${ORG_SLUG}-universe" \
  "$HOME/projects/${UNIVERSE_NAME}-universe" \
  "$HOME/projects/${ORG_SLUG}-universe" \
  "$HOME/dev/${UNIVERSE_NAME}-universe" \
  "$HOME/dev/${ORG_SLUG}-universe" \
  "$HOME/workspace/${UNIVERSE_NAME}-universe" \
  "$HOME/workspace/${ORG_SLUG}-universe"; do
  [ -d "$candidate" ] && [ -f "$candidate/.universe.json" ] && echo "FOUND: $candidate" && break
done
```

In `..` and in each folder under `$HOME`, the inferred `${UNIVERSE_NAME}-universe` comes
before `${ORG_SLUG}-universe`, and `../universe` comes right after the two siblings: the
order of `universeCandidates`, as rsct-mcp's resolver uses it when `.rsct.json` names no
universe, and the same list as `02-canonical-source.md` Phase 1.2. A folder counts only
when it holds `.universe.json`. If a universe is FOUND here but the project is not yet
linked to it (see Phase 1.10 / `canonical_source_added`), Phase 3 will OFFER to link it
(T1.d).

### 1.9b — Onboarding situation (orchestrator brain, DX-1)

When `rsct-mcp` is installed, call `mcp__rsct__rsct_detect_onboarding` (pass
`project_root` **explicitly** — same Windows/WSL caveat as Phase 5 step 3). It is the
single deterministic classifier; store its `situation`, `recommended_route`,
`siblings`, `discovered_universe_path`, and `hints`. It drives Phase 3 routing (the prompt
narrates in plain language; the tool's English `hints` are guidance for you, not user copy).

`discovered_universe_path` is set when a universe was found at a canonical path but not yet
resolved through `.rsct.json` — typically a first install, though it also covers a
config carrying no `app.org`. On that branch
`universe.available` is `false` and `universe.local_path` is `null` **by design**; the two
keep meaning "what the resolver returned". It is the `[PATH]` source for the 🌌 block:

| `recommended_route` | Phase 3 action |
|---|---|
| `guard-universe-repo` | **STOP now** — same as Phase 0 (this is the MCP belt-and-suspenders). |
| `offer-create-universe` | Render the NEW 🌱 CREATE A UNIVERSE guided offer (siblings found, no universe). |
| `offer-link-existing` | Render the existing 🌌 UNIVERSE LINK offer. |
| `fix-universe-link` | Render the 🔧 UNIVERSE LINK BROKEN notice (do NOT register). |
| `none` (situation `offer-register`) | Nothing extra — Phase 4.8 self-guards registration. |
| `none` (situation `has-universe-linked` / `solo`) | Nothing extra (near-zero-config). |
| `none` (situation `universe-configured-missing`) | Linked to a universe that is not on this machine: one line saying so, and never the 🌱 CREATE offer. |

When the detector ran, its `recommended_route` is the AUTHORITY for which universe
offer (if any) Phase 3 shows — it supersedes the Phase 1.9 bash probe for routing.

If `rsct-mcp` is **NOT** installed (typically the very first `/rsct-setup`, before the
IDE restart that loads the MCP), **SKIP this step**. The create-universe suggestion is
then honestly a **second-run** capability; Phase 5 step 8 prints an explicit pointer so
the dev knows to re-run after restarting. Do **NOT** hand-roll a bash sibling scan as a
fallback (it would reintroduce the cross-OS risk the detector exists to avoid). The
existing Phase 1.9 bash probe still feeds the 🌌 UNIVERSE LINK offer in this MCP-absent case.

### 1.10 — Existing `.rsct.json` + discrepancy detection

```bash
cat .rsct.json 2>/dev/null || echo "NOT_FOUND"
```

If it prints a `.rsct.json` with neither `rsct_version` nor
`install.setup_commit_sha_before`, an earlier `/rsct-universe` left it (it holds only the universe link, and RSCT rejects
it): **STOP here** (nothing is written) and tell the developer to delete it, run `/rsct-setup`
again, then `/rsct-universe` to link the universe again.

The auditor switch block further down runs on every setup, also when this prints
`NOT_FOUND`, because a `.rsct.json` in a folder above, up to the top of the
repository, or at `HEAD` also counts; only the field extraction and the discrepancy
list need one here.

If `.rsct.json` exists, **extract every individual field** for
cross-reference against discovery values from Phases 1.1–1.9. Use
`grep`/`sed`/`jq` patterns suitable to your shell:

```bash
extract_json_string() {  # field path → value
  local field="$1"
  cat .rsct.json 2>/dev/null \
    | grep -o "\"$field\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" \
    | sed 's/.*: *"//; s/"$//'
}
extract_json_array() {   # field path → comma-list of contents
  local field="$1"
  cat .rsct.json 2>/dev/null \
    | grep -o "\"$field\"[[:space:]]*:[[:space:]]*\[[^]]*\]" \
    | sed 's/.*\[//; s/\]//'
}

RSCT_JSON_APP_NAME=$(extract_json_string "name")
RSCT_JSON_APP_ORG=$(extract_json_string "org")
RSCT_JSON_TEST_FRAMEWORK=$(extract_json_string "test_framework")
RSCT_JSON_UNIVERSE_NAME=$(extract_json_string "name")  # universe.name
RSCT_JSON_UNIVERSE_LOCAL=$(extract_json_string "local")
RSCT_JSON_UNIVERSE_REMOTE=$(extract_json_string "remote")
RSCT_JSON_PROTECTED_BRANCHES=$(extract_json_array "protected_branches")
# #26 ask-once: the CURRENT commit-message cap, if the project already has one.
# `commit_message_max_lines` is a NUMBER, so extract_json_string (which requires
# surrounding quotes) cannot see it. CRLF-tolerant via `tr -d` first, and the
# trailing digits are peeled with sed rather than a `$`-anchored grep — anchoring
# on `$` is the CRLF trap in CLAUDE.md anti-pattern #4.
RSCT_JSON_COMMIT_MAX_LINES=$(tr -d '\r' < .rsct.json 2>/dev/null \
  | grep -o '"commit_message_max_lines"[[:space:]]*:[[:space:]]*[0-9][0-9]*' \
  | sed 's/^.*[^0-9]//')
RSCT_JSON_SQL_DIALECT=$(extract_json_string "sql_dialect")
RSCT_JSON_INSTALL_SHA_BEFORE=$(extract_json_string "setup_commit_sha_before")
# DX-1b ask-once: PRESENCE (not value) of install.create_universe_declined_at —
# robust to nesting + CRLF (literal-key match). Set => suppress the 🌱 create offer.
RSCT_CREATE_DECLINED=$(grep -q '"create_universe_declined_at"' .rsct.json 2>/dev/null && echo 1 || echo "")
RSCT_JSON_CONDUCT_RULES_OFF_SET=$(grep -qE '"conduct_rules_off"[[:space:]]*:' .rsct.json 2>/dev/null && echo 1 || echo "")
RSCT_JSON_MEMORY_SET=$(grep -qE '"memory"[[:space:]]*:' .rsct.json 2>/dev/null && echo 1 || echo "")
RSCT_JSON_AUDITOR_SET=$(grep -qE '"auditor"[[:space:]]*:' .rsct.json 2>/dev/null && echo 1 || echo "")
```

`RSCT_JSON_CONDUCT_RULES_OFF_SET` records only whether `conduct_rules_off` is present
(ask-once). Its value is read and checked by Phase 4.4c: `extract_json_array` gives the
same empty result for a missing key, for `[]` and for a list spread over several lines.
`RSCT_JSON_MEMORY_SET` records the same about `memory`, whatever its value, and
`RSCT_JSON_AUDITOR_SET` about `auditor`.

`install.canonical_source_added` is a boolean (`true`/`false`, no quotes), so
`extract_json_string` cannot read it. Take it from the `.rsct.json` printed by the
first block of this phase: it fills the `.canonical_source_added` row of the Phase 3
report and decides the universe link offer of Phase 1.9.

Whether the auditor is on (#166) is more than that key: RSCT reads every `.rsct.json`
from this folder up to the top of the repository, in the working copy and at `HEAD`,
and one `"enabled": true` turns it on. The block below reads it the same way, for the
Phase 3 question and report; Phase 4.V.e3 reads it again before it changes anything.
`AUDITOR_EFFECTIVE` is `on`, `off` or `unknown`, and `AUDITOR_SOURCE` names the files
that turn it on, or what could not be read. `unknown` means a git, read or JSON failure
on the way: nothing that depends on the auditor changes, and the report says why. A
`.git` git passed over on the way (it cannot read it, or it is not a repository) is
`unknown` too, with that folder named, because the server refuses there as well.

> ▶ Run from a file (execution mandate, rule 6).

```bash
echo "  CHECKPOINT: Phase 1.10 reading the auditor switch (#166)"
AUDITOR_SWITCH=$(node -e '
function gitPassedOver(here, answer, git) {
  var fs = require("fs"), path = require("path");
  var bs = String.fromCharCode(92), win = process.platform === "win32";
  var real = function (p) { try { return fs.realpathSync.native(p); } catch (e) { return path.resolve(p); } };
  var spelled = function (p) {
    var s = path.resolve(p).split(bs).join("/");
    while (s.length > 1 && s.charAt(s.length - 1) === "/" && s.charAt(s.length - 2) !== ":") s = s.slice(0, -1);
    return win ? s.toLowerCase() : s;
  };
  var sameNode = function (a, b) {
    try { var x = fs.statSync(a, { bigint: true }), y = fs.statSync(b, { bigint: true }); return x.ino !== BigInt(0) && x.dev === y.dev && x.ino === y.ino; } catch (e) { return false; }
  };
  var sameDir = function (a, b) { return spelled(real(a)) === spelled(real(b)); };
  var same = function (a, b) { return sameDir(a, b) || sameNode(a, b); };
  var entry = function (d) { try { fs.lstatSync(path.join(d, ".git")); return true; } catch (e) { return e.code !== "ENOENT"; } };
  var gitfile = function (file, base) {
    var text;
    try { text = fs.readFileSync(file, "utf8"); } catch (e) { return null; }
    while (text.length > 0 && (text.charCodeAt(text.length - 1) === 10 || text.charCodeAt(text.length - 1) === 13)) text = text.slice(0, -1);
    if (text.indexOf("gitdir: ") !== 0 || text.length === 8) return null;
    var named = text.slice(8);
    return path.isAbsolute(named) ? named : path.resolve(base, named);
  };
  var designates = function (d, gitDir) {
    var e = path.join(d, ".git"), target = null;
    try {
      var seen = fs.lstatSync(e);
      if (seen.isDirectory()) target = e;
      else if (seen.isFile()) target = gitfile(e, d);
      else {
        var r = fs.realpathSync.native(e), t = fs.statSync(r);
        target = t.isDirectory() ? r : t.isFile() ? gitfile(r, d) : null;
      }
    } catch (x) { target = null; }
    return target !== null && same(target, gitDir);
  };
  var lines = function (text) { return text.split(String.fromCharCode(13)).join("").split(String.fromCharCode(10)); };
  var starts = function (text, words) {
    var all = lines(text);
    for (var i = 0; i < all.length; i++) for (var j = 0; j < words.length; j++) if (all[i].indexOf(words[j]) === 0) return true;
    return false;
  };
  var discovery = ["fatal: not a git repository (or any of the parent directories", "fatal: not a git repository (or any parent up to mount point"];
  var stops = ["fatal: detected dubious ownership in repository at ", "fatal: invalid gitfile format: ", "fatal: error opening " + String.fromCharCode(39), "fatal: not a git repository: ", "fatal: gitfile does not point to a valid repository: ", "fatal: Expected git repo version ", "fatal: unknown repository extension"];
  if (answer.state === "repo") {
    for (var d = here; ; ) {
      if (entry(d)) return designates(d, answer.gitDir) ? { state: "clear" } : { state: "found", at: d };
      if (same(d, answer.top)) return { state: "clear" };
      var up = path.dirname(d);
      if (up === d) return { state: "failed", detail: "git answered in a form RSCT cannot read" };
      d = up;
    }
  }
  if (entry(here)) return { state: "found", at: here };
  var mount = null, said = lines(answer.said), mp = "parent up to mount point ";
  for (var k = 0; k < said.length; k++) {
    if (said[k].indexOf("fatal: not a git repository (or any ") === 0 && said[k].indexOf(mp) >= 0) {
      var from = said[k].indexOf(mp) + mp.length, end = said[k].lastIndexOf(")");
      if (end > from) mount = said[k].slice(from, end);
      break;
    }
  }
  var ceilings = (process.env.GIT_CEILING_DIRECTORIES || "").split(path.delimiter);
  var stopsBefore = function (dir) {
    var between = [];
    for (var b = path.dirname(here); ; b = path.dirname(b)) { between.push(b); if (b === dir || path.dirname(b) === b) break; }
    for (var c = 0; c < ceilings.length; c++) {
      var raw = ceilings[c];
      if (raw === "" || !path.isAbsolute(raw)) continue;
      var cut = raw;
      while (cut.length > 0 && (cut.charAt(cut.length - 1) === "/" || cut.charAt(cut.length - 1) === bs)) cut = cut.slice(0, -1);
      if (cut === "" || (cut.length === 2 && cut.charAt(1) === ":")) cut = raw;
      for (var n = 0; n < between.length; n++) if (spelled(between[n]) === spelled(cut) || sameDir(between[n], cut)) return true;
    }
    return false;
  };
  var probeEnv = function (dir) {
    var env = {}, up = path.dirname(dir);
    for (var name in process.env) if (name.toUpperCase() !== "GIT_CEILING_DIRECTORIES" && name.toUpperCase() !== "LC_ALL" && name.toUpperCase() !== "LANGUAGE") env[name] = process.env[name];
    env.LC_ALL = "C";
    env.LANGUAGE = "";
    if (up !== dir) env.GIT_CEILING_DIRECTORIES = up;
    return env;
  };
  for (var dir = path.dirname(here); dir !== here; ) {
    if (mount !== null && (spelled(dir) === spelled(mount) || sameDir(dir, mount))) return { state: "clear" };
    if (entry(dir)) {
      var seen = git(here, ["-C", dir, "rev-parse", "--git-dir"], probeEnv(dir));
      if (seen.code === 0) {
        var out = lines(seen.out);
        if (out.length > 0 && out[out.length - 1] === "") out.pop();
        if (out.length !== 1 || out[0] === "") return { state: "failed", detail: "git answered in a form RSCT cannot read" };
        if (designates(dir, path.resolve(dir, out[0]))) return { state: "clear" };
      } else if (seen.code === 128 && !starts(seen.err, discovery)) {
        if (starts(seen.err, stops)) return { state: "clear" };
        return { state: "failed", detail: "git could not look at the .git at " + dir, run: seen };
      } else if (seen.code !== 128) {
        return { state: "failed", detail: "git could not look at the .git at " + dir, run: seen };
      }
      return stopsBefore(dir) ? { state: "clear" } : { state: "found", at: dir };
    }
    var next = path.dirname(dir);
    if (next === dir) return { state: "clear" };
    dir = next;
  }
  return { state: "clear" };
}
function auditorSwitch(start) {
  var fs = require("fs"), path = require("path"), cp = require("child_process");
  var slash = String.fromCharCode(92);
  var env = Object.assign({}, process.env, { LC_ALL: "C", LANGUAGE: "" });
  var git = function (cwd, args, own) {
    var r = cp.spawnSync("git", args, { cwd: cwd, env: own || env, encoding: "utf8" });
    return { code: r.error ? -1 : r.status, out: r.stdout || "", err: r.stderr || "" };
  };
  var unknown = function (detail) { return { state: "unknown", detail: detail }; };
  var said = function (r) {
    var lines = r.err.split(String.fromCharCode(10)), first = "", line = "", q = String.fromCharCode(34);
    for (var n = 0; n < lines.length && first === ""; n++) first = lines[n].trim();
    for (var i = 0; i < first.length && i < 200; i++) {
      var c = first.charCodeAt(i);
      line += c < 32 || c === 127 ? " " : c === 34 ? String.fromCharCode(39) : c === 92 ? "/" : first.charAt(i);
    }
    if (first.length > 200) line += "...";
    return line !== "" ? ": git said " + q + line + q : r.code === -1 ? ": git did not run" : "";
  };
  var passed = function (answer) {
    var seen = gitPassedOver(dir, answer, git);
    if (seen.state === "found") return unknown("a .git at " + seen.at.split(slash).join("/") + " that git did not use (git cannot read it, or it is not a repository)");
    if (seen.state === "failed") return unknown(seen.detail + (seen.run ? said(seen.run) : ""));
    return null;
  };
  var enabledIn = function (text) {
    var json;
    try { json = JSON.parse(text.charCodeAt(0) === 65279 ? text.slice(1) : text); } catch (e) { return null; }
    if (!json || typeof json !== "object" || Array.isArray(json) || !Object.prototype.hasOwnProperty.call(json, "auditor")) return false;
    var block = json.auditor;
    return !!block && typeof block === "object" && !Array.isArray(block) && block.enabled === true;
  };
  var dir, top, head = false;
  try { dir = fs.realpathSync.native(start); } catch (e) { return unknown(start + " cannot be resolved"); }
  top = dir;
  var inside = git(dir, ["rev-parse", "--is-inside-work-tree"]);
  var errLines = inside.err.split(String.fromCharCode(10)), outside = false;
  for (var k = 0; k < errLines.length; k++) {
    if (errLines[k].indexOf("fatal: not a git repository (or any of the parent directories") === 0 || errLines[k].indexOf("fatal: not a git repository (or any parent up to mount point") === 0) outside = true;
  }
  if (inside.code === 0 && inside.out.trim() === "true") {
    var shown = git(dir, ["rev-parse", "--git-dir", "--show-toplevel"]);
    if (shown.code !== 0) return unknown("git could not name the top of the repository" + said(shown));
    var named = shown.out.split(String.fromCharCode(13)).join("").split(String.fromCharCode(10));
    if (named.length > 0 && named[named.length - 1] === "") named.pop();
    if (named.length !== 2 || named[0] === "" || named[1] === "") return unknown("git answered in a form RSCT cannot read");
    var used = passed({ state: "repo", top: named[1], gitDir: path.resolve(dir, named[0]) });
    if (used !== null) return used;
    try { top = fs.realpathSync.native(named[1]); } catch (e) { return unknown(named[1] + " cannot be resolved"); }
    var verified = git(top, ["rev-parse", "--verify", "-q", "HEAD"]);
    if (verified.code !== 0 && verified.code !== 1) return unknown("git could not read HEAD" + said(verified));
    head = verified.code === 0;
  } else if (inside.code === 0) {
    return unknown("git found no work tree at " + dir);
  } else if (inside.code !== 128 || !outside) {
    return unknown("git could not tell whether " + dir + " is in a repository" + said(inside));
  } else {
    var alone = passed({ state: "not_a_repo", said: inside.err });
    if (alone !== null) return alone;
  }
  var on = [];
  for (var at = dir; ; at = path.dirname(at)) {
    var file = path.join(at, ".rsct.json");
    var rel = path.relative(top, file).split(slash).join("/");
    var text = null;
    try { text = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code !== "ENOENT" && e.code !== "ENOTDIR") return unknown(rel + " cannot be read"); }
    if (text !== null) {
      var copy = enabledIn(text);
      if (copy === null) return unknown(rel + " is not valid JSON");
      if (copy) on.push(rel);
    }
    if (head) {
      var listed = git(top, ["ls-tree", "HEAD", "--", rel]);
      if (listed.code !== 0) return unknown("git could not list " + rel + " at HEAD" + said(listed));
      if (listed.out.trim() !== "") {
        var blob = git(top, ["show", "HEAD:" + rel]);
        if (blob.code !== 0) return unknown("git could not read " + rel + " at HEAD" + said(blob));
        var held = enabledIn(blob.out);
        if (held === null) return unknown(rel + " at HEAD is not valid JSON");
        if (held) on.push(rel + " at HEAD");
      }
    }
    if (path.relative(top, at) === "" || path.dirname(at) === at) break;
  }
  return on.length > 0 ? { state: "on", detail: on.join(", ") } : { state: "off", detail: "" };
}
var found = auditorSwitch(process.argv[1]);
process.stdout.write(found.state + " " + found.detail);
' "$(pwd)" 2>/dev/null) || AUDITOR_SWITCH="unknown node could not read the auditor switch"
AUDITOR_EFFECTIVE="${AUDITOR_SWITCH%% *}"
AUDITOR_SOURCE="${AUDITOR_SWITCH#* }"
case "$AUDITOR_EFFECTIVE" in
  on|off|unknown) ;;
  *) AUDITOR_EFFECTIVE="unknown"; AUDITOR_SOURCE="the auditor switch could not be read" ;;
esac
echo "  auditor: $AUDITOR_EFFECTIVE${AUDITOR_SOURCE:+ ($AUDITOR_SOURCE)}"
```

**Build a DISCREPANCIES list** by comparing each extracted value to the
discovery result from previous phases:

| `.rsct.json` field | Compared against | Source | If differs |
|---|---|---|---|
| `protected_branches` | Phase 1.4 | `git branch -r` | RAISE Phase 3 question |
| `test_framework` | Phase 1.3 | dependency grep | RAISE Phase 3 question |
| `universe.local` | Phase 1.9 | filesystem scan | RAISE Phase 3 question |
| `universe.remote` | Phase 1.1 | git remote URL | RAISE Phase 3 question (rare) |
| `app.name` | Phase 1.1 | pom.xml / package.json | RAISE Phase 3 question |
| `app.org` | Phase 1.1 | git remote URL | RAISE Phase 3 question |

For each discrepancy, register:

```
DISCREPANCY: <field-name>
  in .rsct.json: <value or ABSENT>
  from discovery: <value or NOT_DETECTED>
  action_options:
    - update_to_discovery (use the freshly-detected value)
    - keep_rsct_json_value (preserve existing — explain in 1 line)
    - other (user-provided value)
```

**Do NOT silently preserve the existing value.** Phase 3 will surface
each discrepancy as a mandatory question before the OK-to-proceed
gate. Phase 4.4 applies the user's choice.

If `.rsct.json` contains an `install` block, the project was already
set up; **integrity fields** (see Phase 4.4) remain protected from
overwrite regardless of any discovered discrepancy. Only **config
fields** are subject to discrepancy resolution.

---

## Phase 2 — Determine mode

**UPDATE mode**: Phase 1.5 printed `CLAUDE_MD_STATE=content` — the file has text, with
or without RSCT rules. An existing CLAUDE.md is never rewritten from the template; the
rules it lacks are added in markers and the text outside the markers is left alone.
→ Migrate `present-ptbr` rules to English (wrap result in RSCT markers).
→ Add `missing` rules among §0 and §A–§H (wrap in RSCT markers). §I–§M are added or
  removed only by Phase 4.4c, from the conduct-rules list.
→ Reconcile `present-en` sections in Phase 4.3b — **never blindly**. A body is
  rewritten only when its authorship is PROVED (its hash matches the marker, or it
  already matches the shipped rule). Anything unproved is preserved and reported, and
  is replaced only if the dev names that section in `SECTIONS_TO_ADOPT`.

  This replaces the old "never overwrite `present-en` content" rule, which was safe
  but meant a section froze at whatever release first installed it — so a changed
  `rules/X-*.md` never reached the project and `CLAUDE.md` drifted away from the
  binary enforcing it (issue #45). Content OUTSIDE a marker pair is still never
  touched, by any phase.

**CREATE mode**: Phase 1.5 printed `CLAUDE_MD_STATE=absent` or `CLAUDE_MD_STATE=empty`.
→ Create everything from scratch (all sections wrapped in RSCT markers). Phase 4.3
refuses to run on a CLAUDE.md that has content, so a wrong mode stops instead of
overwriting the developer's file.

---

## Phase 3 — Discovery report + single question block

Present to the developer. Render the header version (`vX.Y.Z`) from the **release**
version in `$HOME/.rsct/VERSION` (CRLF-safe: `tr -d '\r' < "$HOME/.rsct/VERSION" | head -1`).
If that file is absent (prompt invoked directly without an install), fall back to the
discovered CLAUDE.md `RSCT_VERSION`, else omit the version:

```
═══════════════════════════════════════════════════════
RSCT SETUP — Discovery Report               v[RELEASE_VERSION]
Mode: [UPDATE | CREATE]
═══════════════════════════════════════════════════════

✅ Discovered automatically:
  App name             : [APP_NAME]
  Organization         : [ORG_SLUG]
  Stack                : [value]
  Test framework       : [TEST_FRAMEWORK | none detected]
  Protected branches   : [PROTECTED_BRANCHES]
  CLAUDE.md            : [exists v[VERSION] | not found]
  .rsct.json           : [exists | not found — will create]
    .app.name          : [value]      (discovery: [discovery-value])
    .app.org           : [value]      (discovery: [discovery-value])
    .protected_branches: [value]      (discovery: [discovery-value])  [⚠ if diverges]
    .test_framework    : [value]      (discovery: [discovery-value])  [⚠ if diverges]
    .universe.name     : [value]
    .universe.local    : [value]      (discovery: [discovery-value])  [⚠ if diverges]
    .universe.remote   : [value]
    .install block:
      .setup_commit_sha_before : [SHA]
      .applied_at              : [timestamp]
      .mode                    : [UPDATE | CREATE]
      .canonical_source_added  : [true/false]
  Universe locally     : [found at PATH | not found]
  Auditor              : [on (from AUDITOR_SOURCE) | off | unknown — AUDITOR_SOURCE; nothing about the auditor changes] (Phase 1.10)
  Pre-setup SHA        : [SETUP_COMMIT_SHA_BEFORE]

  Rules status:
    §A Bug mode            : [✅ EN | 🔄 PT-BR→will migrate | ❌ missing]
    §B Mandatory plan      : [✅ EN | 🔄 PT-BR→will migrate | ❌ missing]
    §C Reauthorize         : [✅ EN | 🔄 PT-BR→will migrate | ❌ missing]
    §D Protected branches  : [✅ EN | 🔄 PT-BR→will migrate | ❌ missing]
    §E Secrets leak        : [✅ EN | 🔄 PT-BR→will migrate | ❌ missing]
    §F State reversibility : [✅ EN | 🔄 PT-BR→will migrate | ❌ missing]
    §G Testing             : [✅ EN | 🔄 PT-BR→will migrate | ❌ missing]
    §H ADR auto-learning   : [✅ EN | 🔄 PT-BR→will migrate | ❌ missing]
    §I Critical review     : [✅ on | ➕ on, will be added | ⏸ off | ➖ off, will be removed]
    §J Short answers       : [same states as §I]
    §K Questions in chat   : [same states as §I]
    §L Verify first        : [same states as §I]
    §M RSCT reference      : [same states as §I]
    (§I–§M states come from the Phase 4.4c block run WITHOUT `CONDUCT_APPLY` — it changes
     nothing. Show its "edited body" note when it prints one, and its STOP line when it
     stops. When CLAUDE.md or .rsct.json does not exist yet the block refuses: show ➕ for
     each id left on, ⏸ for each id off.)

  Documentation:
    documentation/         : [exists | not found]
    documentation/modules/ : [N files | not found]
    documentation/impact/  : [N files | not found]
    Unpaired               : [list | none]

  Memory entries    : [list | none]
  Sensitive variables: [list | none]

❓ DISCREPANCIES DETECTED — answer required before OK-to-proceed:
  [for each DISCREPANCY built in Phase 1.10, present as numbered question
   with the 3 action_options (update_to_discovery, keep_rsct_json_value,
   other). Mark Recommended option per §B item 1 — usually
   update_to_discovery when discovery is more recent than .rsct.json,
   keep_rsct_json_value only when the discovery is from a transient
   state that should NOT propagate.]

  Example format:
  D1. protected_branches
      .rsct.json: ["main"]
      Discovery:  ["main", "test"]  (git origin)
      ✅ Recommended: update_to_discovery — reflects current git reality
                       and matches §D content "main and test"
      Alternatives:    keep_rsct_json_value — only if you want test
                       to be non-protected at config level

❓ Could not discover — please answer:
  [numbered list — only what was NOT found above and is not already
   in DISCREPANCIES]

🌌 UNIVERSE LINK (T1.d) — present ONLY when Phase 1.9b returned `recommended_route:
  "offer-link-existing"`. When the MCP is NOT installed, fall back to the old condition:
  Phase 1.9 FOUND a universe AND this project is not yet linked (`.rsct.json` has no
  `universe.local`, i.e. `canonical_source_added` is false / the `universe` block is
  absent). **Omit entirely when already linked, or when no universe was found.**

  Gating on the route — not on the bash probe — matters because the two can disagree.
  The probe includes an org-blind `../universe` that the detector deliberately does not
  claim; keying this block on the probe while 🌱 keys on the route would render two
  contradictory offers on the same run.

  **Where `[PATH]` comes from**, in order: `discovered_universe_path` from 1.9b, else
  `universe.local_path` from 1.9b, else the Phase 1.9 bash probe. On a first install the
  detector reports the universe on `discovered_universe_path` while `universe.available`
  is still false — nothing has resolved it yet, and that is expected. **`[UNIVERSE_NAME]`
  is the basename with the `-universe` suffix REMOVED** — the sentence below appends it,
  so passing the raw basename renders "acme-universe-universe".
  [Present as a Recommended (§B item 1) consent question:]
  "Universe `[UNIVERSE_NAME]-universe` found at `[PATH]`, but this project is not linked
   to it. Link it now? `[Y/n]`
   ✅ Recommended: yes — runs the link step of `/rsct-universe` (adds the canonical-source
      section to CLAUDE.md + sets `universe.local` in `.rsct.json`), after which this
      app can be registered in the universe (Phase 4.8).
   Note: the universe is a SEPARATE repository. Here in the app I only edit `CLAUDE.md`
   and `.rsct.json`; any change to the universe stays in the universe repo and YOU review
   and commit it there yourself — RSCT never commits the universe."
  - On YES → after this setup applies its own mutations, execute `prompts/02-canonical-source.md`
    (it OWNS `universe.local` + `canonical_source_added` + the CLAUDE.md section — setup
    never writes them directly). Once `universe.local` is set, run Phase 4.8 to register
    the app (it reads `universe.local` fresh from `.rsct.json` at execution time).
  - On NO → proceed unlinked (no change); the dev can run `/rsct-universe` later.

🌱 CREATE A UNIVERSE (DX-1) — present ONLY when Phase 1.9b returned
  `recommended_route: "offer-create-universe"` (≥1 same-org sibling app found at `../`
  and NO universe) AND `RSCT_CREATE_DECLINED` is empty. Omit when the MCP isn't installed,
  no confirmed sibling was found, or the dev already declined (DX-1b ask-once — Phase 1.10
  reads `install.create_universe_declined_at`; once declined, this offer stays quiet).
  [Present as ONE plain-language ORIENTATION prompt, Recommended (§B item 1):]
  "🌌 You have other apps from the same org (`[list the siblings.dir from the detector]`)
   with no central *universe*. A universe holds the governance and the *contracts* between
   those apps — it's what lets RSCT block a commit that breaks a contract another repo
   depends on. Set this up now? `[y/N]`
   ✅ Recommended: yes. With your OK at EACH step, I will:
     1) create the universe,
     2) link THIS app to it,
     3) register this app in the universe (Phase 4.8).
   (Steps 1-2 are what `/rsct-universe` does on its own; here they run inline so
   each one is verified before the next.)
   You edit the contract content and commit the universe repository yourself — RSCT never
   touches the universe's git. The contract gate only activates once a SECOND app is
   registered in this universe."
  - On YES → after this setup applies its own mutations (Phase 4.4 has written `.rsct.json`),
    run the GUIDED, STATEFUL chain. Each step is consent-gated AND re-probed
    before the next; a failure or a decline STOPS the chain cleanly (no half-built promise):
    a) Execute `prompts/04-init-universe.md`. Then VERIFY the universe exists, using the path
       it reports as `Universe created at:` (its final report) as
       `<universe-path>`: `[ -f "<universe-path>/.universe.json" ]`. If absent (init-universe aborted — e.g.
       missing templates — or its own OK was declined): **STOP here** and tell the dev
       "universe creation was cancelled or failed — run `/rsct-setup` whenever you want; nothing was linked."
    b) Execute `prompts/02-canonical-source.md` (it OWNS `universe.local` + `canonical_source_added`
       + the CLAUDE.md section — setup never writes them directly). Then VERIFY linking:
       `.rsct.json` now has a non-empty `universe.local`. If not: **STOP** and report the app
       is not linked (the state is re-runnable; nothing else was promised).
    c) Run Phase 4.8 to register this app (it reads `universe.local` fresh from `.rsct.json`).
    Report FILESYSTEM-verified results ("created `applications/<app>/` and set `universe.local`;
    the MCP only reflects this after you restart the IDE") — do NOT claim what the MCP can't
    confirm this session (the restart is inevitable).
  - On NO → proceed unlinked (mono path), and RECORD the decline so the offer stays quiet on
    future runs (ask-once): store `CREATE_UNIVERSE_ANSWER=no`, and Phase 4.6d text-splices
    `install.create_universe_declined_at` into `.rsct.json` once the file exists. With YES or no
    clear answer leave it unset: 4.6d then writes nothing. **To set up a universe LATER**, delete
    that field from `.rsct.json`, or run `/rsct-universe` directly. (The offer never fires
    without same-org siblings AND no universe, so it stays quiet for solo/mono projects
    regardless.)

✍️ COMMIT-MESSAGE LENGTH (#26) — present ONLY when `RSCT_JSON_COMMIT_MAX_LINES`
  is empty (ask-once: a project that already carries the key keeps its answer, on
  every re-run). Omit when the MCP isn't installed — the cap is enforced by
  `rsct_request_commit`, so without it the question has no effect.
  [Present as ONE plain-language question, Recommended (§B item 1):]
  "How long may a commit message be in this project, in non-empty lines?
   RSCT rejects anything longer (`message_too_long`), before the §C dialog, so
   nothing is approved or spent on a commit that will be refused. Blank lines
   don't count. `[15]`
   ✅ Recommended: 15 — long enough for a subject, a rationale paragraph and a
      short list; short enough that the message stops being a diff narration.
   Any whole number from 1 to 500. Just press enter to take 15."
  - Store the answer as `COMMIT_MSG_MAX_LINES`. The block below validates it and
    falls back to 15, so it is NEVER empty — an empty substitution would render
    `"commit_message_max_lines": ,` which is invalid JSON and would abort the
    install at the structural check further down.
  - **There is no "unlimited".** `resolveCommitMessageMaxLines` clamps to 1…500,
    so 0 would clamp to 1 and reject every multi-line message. A project that
    wants effectively no cap sets 500. Say that if the dev asks for "no limit".
  - On an UPDATE run where the key already exists, do NOT ask and do NOT
    overwrite — same posture as every other answered question.

```bash
echo "  CHECKPOINT: Phase 3 resolving commit-message cap (ask-once, validated)"
# #26. The dev's answer arrives as COMMIT_MSG_MAX_LINES. Everything downstream
# (the CREATE render's sed, the UPDATE splice) requires a BARE JSON NUMBER, so a
# non-numeric or out-of-range answer must degrade to the default here rather than
# reach the file. `case` with a character class is the POSIX way to test "digits
# only" without a grep dependency (and without grep -i+-F, anti-pattern #7).
COMMIT_MSG_MAX_LINES_DEFAULT=15
if [ -n "$RSCT_JSON_COMMIT_MAX_LINES" ]; then
  # Ask-once: an existing value wins over anything captured this run.
  COMMIT_MSG_MAX_LINES="$RSCT_JSON_COMMIT_MAX_LINES"
fi
case "${COMMIT_MSG_MAX_LINES:-}" in
  ''|*[!0-9]*) COMMIT_MSG_MAX_LINES="$COMMIT_MSG_MAX_LINES_DEFAULT" ;;
esac
# Range guard mirrors lib/commit-message.ts MIN_LIMIT/MAX_LIMIT. Out of range is
# not an error — the TS side clamps anyway; writing the clamped value keeps the
# file honest about what will actually be enforced.
if [ "$COMMIT_MSG_MAX_LINES" -lt 1 ] 2>/dev/null; then COMMIT_MSG_MAX_LINES=1; fi
if [ "$COMMIT_MSG_MAX_LINES" -gt 500 ] 2>/dev/null; then COMMIT_MSG_MAX_LINES=500; fi
echo "  commit-message cap: $COMMIT_MSG_MAX_LINES non-empty lines"
```

✍️ SQL DIALECT (#62) — present ONLY when `RSCT_JSON_SQL_DIALECT` is empty, or holds
  a value other than `postgresql`, `mysql`, `none` (ask-once; an invalid value rejects the
  whole `.rsct.json`, so tell the dev that and ask again — the backfill below repairs it). Omit when the MCP isn't installed — the dialect is read by the
  REVIEW comment sweep in `rsct_phase_review_complete` and `rsct_request_commit`.
  [Present as ONE plain-language question, Recommended (§B item 1):]
  "Which SQL database does this project's `.sql` code target? REVIEW removes
   comments from touched code, and SQL comments are read differently per database
   (`#` is a comment only in MySQL; block comments nest only in PostgreSQL). RSCT
   never guesses it.
   ✅ Recommended: `none` when the project has no `.sql` files — a `.sql` file that
      shows up later goes to a developer-only dialog instead of being swept.
   Options: `postgresql` · `mysql` · `none`."
  - Store the answer as `SQL_DIALECT`. The block below keeps only the three valid
    values; anything else (a typo such as `postgres`, an empty answer) leaves it
    empty, and an empty value means the key is NOT written — never `""`, because
    an unknown value makes `.rsct.json` fail validation as a whole.
  - On an UPDATE run where the key already holds a valid value, do NOT ask and do NOT
    overwrite.

```bash
echo "  CHECKPOINT: Phase 3 resolving SQL dialect (ask-once, validated)"
EXISTING_SQL_DIALECT=$(printf '%s' "${RSCT_JSON_SQL_DIALECT:-}" | tr -d '\r' | tr 'A-Z' 'a-z')
case "$EXISTING_SQL_DIALECT" in
  postgresql|mysql|none) SQL_DIALECT="$EXISTING_SQL_DIALECT" ;;
  '') ;;
  *) echo "  ⚠ .rsct.json holds an invalid sql_dialect ('$RSCT_JSON_SQL_DIALECT') — the whole config is rejected until it is replaced" >&2 ;;
esac
SQL_DIALECT=$(printf '%s' "${SQL_DIALECT:-}" | tr -d '\r' | tr 'A-Z' 'a-z')
case "$SQL_DIALECT" in
  postgresql|mysql|none) ;;
  *) SQL_DIALECT="" ;;
esac
if [ -n "$SQL_DIALECT" ]; then
  echo "  sql dialect: $SQL_DIALECT"
else
  echo "  sql dialect: not declared — .sql files will go to the developer dialog at REVIEW"
fi
```

🧭 CONDUCT RULES (#129) — present ONLY when `RSCT_JSON_CONDUCT_RULES_OFF_SET` is empty
  (ask-once: once `.rsct.json` carries `conduct_rules_off`, even as `[]`, this question
  stays quiet and the developer switches rules in the chat instead — §0 item 10). Ask it
  whether or not the MCP is installed: these rules are text in CLAUDE.md.
  [Present as ONE plain-language question, Recommended (§B item 1):]
  "RSCT also puts five conduct rules in CLAUDE.md:
     §I critical review — the AI points out problems before agreeing
     §J short, plain answers in the chat
     §K questions in the chat text, numbered, with the recommended option marked
     §L verify before claiming — checks change nothing outside a test environment
     §M RSCT reference at the end of commits, ADRs and issues
   Keep all five on?
   ✅ Recommended: all on.
   To switch some off, name them (for example `J M`). You can switch any of them off
   or back on later just by asking in the chat."
  - Store the answer as `CONDUCT_RULES_OFF`: `none` for all on, else the ids named
    (`J M`). Phase 4.4c validates it; an id outside I–M stops that block with nothing
    changed.
  - When the question is not asked, leave `CONDUCT_RULES_OFF` unset: Phase 4.4c then
    keeps the stored list.

🧠 PROJECT MEMORY (#165) — present ONLY when `RSCT_JSON_MEMORY_SET` is empty (ask-once:
  a "no" is recorded too, so this question does not come back). Omit when the MCP isn't
  installed — `rsct-mcp` runs the memory.
  [Present as ONE plain-language question, Recommended (§B item 1):]
  "Turn on the project memory? It is off today. The answer is in `.rsct.json`, so it is
   the same for everyone who works in this repository. With it on:
     - the AI can offer a short record of the session, saved on your machine only after
       your Yes, for the next session to read
     - the AI searches `documentation/knowledge/` and those records before it proposes
     - the AI asks you before it writes a decision, a knowledge file or an entry of Claude
       Code's own memory; in the `auto` permission mode some of those writes are refused
   ✅ Recommended: yes when you will come back to this project; no leaves everything as it
      is today.
   You can change it later in `.rsct.json`, under `memory`."
  - Store the answer as `PROJECT_MEMORY`: `on` or `off`. With no clear answer leave it
    unset: Phase 4.6b then writes nothing and the next run asks again.

🔧 UNIVERSE LINK BROKEN (DX-1) — present ONLY when Phase 1.9b returned
  `recommended_route: "fix-universe-link"` (`.rsct.json` `universe.local` is set but the
  universe does not resolve there).
  "⚠️ Your `.rsct.json` points to a universe at `[universe.local_path]`, but it isn't there.
   Fix the path (`universe.local`) or run `/rsct-universe` again. I will NOT register
   this app into a universe that doesn't exist."
  - Skip Phase 4.8 registration for this state (registering into a missing universe is a no-op
    that misleads the dev). No mutation; the dev fixes the path or re-links.

🛡 AUDITOR (#166) — present ONLY when the MCP is installed, `RSCT_JSON_AUDITOR_SET` is empty
  and `AUDITOR_EFFECTIVE` is `off` (ask-once: a "no" is recorded too, so this question does
  not come back). When `AUDITOR_EFFECTIVE` is `on` (a `.rsct.json` above or at `HEAD`
  already turns it on) or `unknown`, do not ask: the `Auditor` line of the report says why.
  [Present as ONE plain-language question, Recommended (§B item 1):]
  "Turn on the RSCT auditor? It is off today. With it on, a second opinion checks each
   audited phase before RSCT lets it close: the AI your machine's auditor config names,
   or, when that cannot run, an `rsct-auditor` subagent of Claude Code that RSCT starts and
   checks itself, and only then the agent's own review. The answer is in `.rsct.json`, so
   it is a decision for everyone who works in this repository. With it on:
     - each commit of an audited task with a plan file carries an `RSCT-Plan:` line that
       links it to its plan
     - the agent cannot turn it off; only you can, by editing `.rsct.json` and committing
     - a rejection is released only in a window on your screen: without a desktop where a
       window can open (SSH, CI, a WSL without one) it stays blocked
     - turning it on in the middle of a task starts that task's code phase again
     - each audited role runs a model, through the API your machine's auditor uses or on
       your Claude Code usage
   ✅ Recommended: yes when your team has agreed to it and you work at a desktop where a
      window can open (a rejection can only be released in that window); no leaves
      everything as it is today.
   You can change it later in `.rsct.json`, under `auditor`: `enabled`, `tiers` (the
   tiers it audits; small, standard and complex by default), `local_only` (the auditor
   set up on the machine is used only when it is on this machine or on a host marked
   as local) and `require_eval` (it is used only when its model passed
   `rsct-mcp auditor eval` for that role); `local_only` and `require_eval` do not apply to the subagent. After changing
   `enabled`, run /rsct-setup again. Turning it off, taking a tier out or changing `local_only` or
   `require_eval` takes your own edit, and a commit you approve in the dialog.
   The AI it uses is set up on each machine: run `rsct-mcp auditor set` in your own
   terminal (and `rsct-mcp auditor eval` when `require_eval` is on); until then each
   audited role goes to the subagent, or, when it cannot run, to the agent's own review."
  - Store the answer as `AUDITOR_ANSWER`: `on` or `off`. With no clear answer leave it
    unset: Phase 4.6c then writes nothing and the next run asks again.

──────────────────────────────────────────────────────
Plan:
  CLAUDE.md      → migrate PT-BR: [list] | add missing (§0, §A–§H): [list] | create from scratch (no
                   CLAUDE.md yet, or an empty one) | update in place (your text outside
                   the RSCT markers is never touched)
                   ALL inserted/migrated sections wrapped in RSCT markers
  Conduct rules  → on: [ids] | off: [ids] (§I–§M; Phase 4.4c adds or removes them and
                   records conduct_rules_off in .rsct.json)
  .rsct.json     → [create | already exists — update install.applied_at]
  documentation/ → create: [list — each with RSCT-GENERATED header] | up to date
  memory/        → create: [list — each with RSCT-GENERATED header] | up to date
  Project memory → on | off | not asked (already in .rsct.json)
  Auditor        → on: install the rsct-auditor subagent and its 3 hooks | off: remove
                   them when installed | not asked: [on | off] from [AUDITOR_SOURCE |
                   .rsct.json] | unknown: nothing changes (Phase 4.6c, Phase 4.V.e3)
  Universe offer → declined: recorded in .rsct.json (Phase 4.6d) | accepted: the chain runs
                   after Phase 4.4 | not offered
  Branch         → chore/sync-rsct-rules (from [current branch])
  Uninstall      → /rsct-uninstall can later reverse all of the above
═══════════════════════════════════════════════════════

OK to proceed?
```

Wait for explicit OK before any mutation.

---

## Phase 4 — Execution

**Template locations:** all templates referenced in this phase live at:
- `~/.rsct/doc-templates/` (after install via `scripts/install.sh`)
  or `<framework-source>/doc-templates/` (when running from a source clone)
- `~/.rsct/memory-templates/` (same fallback rule)
- `~/.rsct/rules/` (same fallback rule — for §0 and §A–§M content)

When this prompt references `doc-templates/...`, `memory-templates/...`, or
`rules/...`, resolve those paths from the RSCT install root, **not from the
project's working directory**.

### 4.1 — Create branch
```bash
echo "  CHECKPOINT: Phase 4.1 executing canonical branch creation"
git checkout -b chore/sync-rsct-rules
```
Exception: if user explicitly authorized working directly on protected branch.

Note: `SETUP_COMMIT_SHA_BEFORE` was already captured in Phase 1.0; do not
re-capture here (HEAD may have moved if the user committed something between
discovery and execution; we want the pre-discovery state).

### 4.2 — CLAUDE.md — UPDATE mode

**Step A — Migrate PT-BR sections to English (wrapped in RSCT markers)**

> **D1 (field-report) — confirm before discarding project-specific content.**
> A `present-ptbr` section is the dev's ORIGINAL CLAUDE.md prose, not a
> framework-generated block: it has no RSCT marker and no SHA, so unlike the
> `documentation/` and memory classifiers (Phases 4.5 / 4.6, which PRESERVE
> dev-edited files by SHA) there is **no automatic protection here**. Replacing
> such a section wholesale silently discards any project-specific rule the dev
> wrote into it. The migration must therefore be **consented, not silent** — the
> dev should opt into a destructive replacement deliberately.

For each rule marked `present-ptbr`:
1. Locate the entire section in CLAUDE.md (from its header to the next `##` or `---`).
2. **Compare** the existing section against the canonical `rules/X-*.md`
   content, and classify:
   - **Equivalent** — the PT-BR section is just a translation / restatement of
     the canonical rule, with no extra project-specific clauses. Migration is
     non-destructive → proceed to step 3 (replace).
   - **Diverges** — the section carries project-specific rules, exceptions,
     examples, or thresholds NOT present in the canonical `rules/` file.
     **STOP and ask the dev.** Show a focused diff (what would be dropped vs
     what replaces it) and offer: **(a)** replace with the canonical rule (the
     project-specific text stays recoverable via git — see below); **(b)** keep
     the dev's section body as-is, only wrapping it in markers with
     `source=migrated-from-ptbr-preserved`; or **(c)** hand-merge the canonical
     rule into the dev's section, marking it `source=hand-merged`. **Default to
     NOT replacing** until the dev chooses.

     The `source=` value matters beyond provenance: Phase 4.3b reconciles only
     `inserted` and `migrated-from-ptbr`. Options (b) and (c) produce DEV-authored
     bodies, so their `source=` values put them permanently outside reconciliation —
     4.3b will never rewrite them, not even under `SECTIONS_TO_ADOPT="__all__"`.
     Use the exact strings above; an unrecognised value is treated as dev-owned too.
3. Replace (or, per 2b, wrap-only) the section, **wrapped in markers**:
   ```
   <!-- RSCT-§X-BEGIN v=1.0.0 source=migrated-from-ptbr -->
   <content from rules/X-*.md>
   <!-- RSCT-§X-END -->
   ```
4. Log which sections were migrated, preserved (2b), or hand-merged (2c).

The pre-migration PT-BR content is recoverable via
`git checkout $SETUP_COMMIT_SHA_BEFORE -- CLAUDE.md` — that is the only
backup mechanism. Do not create separate backup files.

Migration map:
| PT-BR header | Replace with |
|---|---|
| `Bootstrap de sessão` OR `Inicialização de sessão` OR `Entry point` | `rules/0-session-bootstrap.md` |
| `Modo Bug` OR `tutor sequencial` | `rules/A-bug-mode.md` |
| `Plano obrigatório` | `rules/B-architect-plan.md` |
| `Autorização explícita` OR `não se reusa` | `rules/C-reauthorize.md` |
| `Branches protegidas` | `rules/D-branch-protection.md` |
| `Revisão obrigatória` OR `info sensível` | `rules/E-secrets-leak.md` |
| `IDA/VOLTA` OR `Fluxos de operação` | `rules/F-state-reversibility.md` |
| `Orientação a testes` OR `orientado a testes` | `rules/G-testing.md` |
| `Auto-aprendizado` | `rules/H-adr-learning.md` |

**Step B — Add missing rules (wrapped in RSCT markers)**

For each rule among §0 and §A–§H marked `missing`, append the content of the
corresponding `rules/` file, **wrapped in markers**. §I–§M are never added here, even
when Phase 1.5 printed `missing` for them: Phase 4.4c is the only step that adds or removes
them, because it also honours the ones the developer switched off.
```
<!-- RSCT-§X-BEGIN v=1.0.0 source=inserted -->
<content from rules/X-*.md>
<!-- RSCT-§X-END -->
```

Do **not** write a `sha256-body=` field by hand — Phase 4.3b computes and stamps it
with `sha256_compute` right after this step. A hand-written hash is always wrong, and
nothing downstream would catch it.

Insertion order when creating new sections:
```
§0 → section 1   (Session bootstrap — rsct-mcp entry point; MUST be the first
                  rule-marker section, BEFORE §B; placed AFTER section 0
                  "0. Canonical architectural source" if present)
§B → section 2   (Plan before editing code)
§A → section 2.1 (Bug mode — directly under §B)
§C → section 3.1 (Explicit authorization)
§D → section 3.2 (Protected branches)
§E → section 3.3 (Secrets and sensitive info)
§F → section 3.4 (State reversibility)
§G → section 4   (Testing)
§H → section 5   (ADR auto-learning)
```

§0 is **required** when `rsct-mcp` is installed (the typical case for
new projects starting from v0.6.4+). When `rsct-mcp` is NOT installed,
§0 still ships in CLAUDE.md but Claude falls back to the §A–§M prose
because none of the `mcp__rsct__*` calls referenced in §0 are
available. The §0 rule explicitly documents this fallback at its end.

**Step C — Inject discovered values into inserted/migrated sections**

> **Removed as of v0.7.3 (no-op for years).** Earlier versions of this
> prompt asked Claude to substitute three placeholders here
> (`[TEST_FRAMEWORK_PLACEHOLDER]` in §G, `[PROTECTED_BRANCHES_PLACEHOLDER]`
> in §D, "Project-specific variables" subsection in §E). All three
> were removed from the canonical `rules/` files in earlier sweeps —
> the prose instruction had no concrete placeholder to substitute and
> was dead code. If a legacy install is observed to still carry one
> of these placeholders in `CLAUDE.md`, treat it as a known
> pre-v0.7.0 artefact and leave the cleanup to a future targeted
> migration prompt rather than substituting in setup.

**Step D — Update version header (canonical bash, UPDATE mode)**

The two-line version header at the top of `CLAUDE.md` is the canonical
identification block for the framework install. v0.7.3 turns this
step from prose into an executable bash block — the prior prose
("Add or update at the very top of CLAUDE.md ...") let the reading
agent invent its own `sed` and got it wrong at least once (`\|` inside
an ERE pattern was interpreted as alternation, matching adjacent
`RSCT_UNIVERSE` lines that share the ` | updated: ` shape — CAP-17
incident, 2026-06-08).

```bash
echo "  CHECKPOINT: Phase 4.2 Step D executing canonical RSCT_APP header date update"
APPLIED_AT_DATE="$(date -u '+%Y-%m-%d')"
CLAUDE_MD="$(pwd)/CLAUDE.md"

# UPDATE mode (header already present): rotate ONLY the date on the
# existing `RSCT_APP: ${APP_NAME}` line.
#
# Sed delimiter is `#` so the literal `|` inside the marker shape
# (`RSCT_APP: foo | updated: ...`) needs no escape and cannot be
# misread as ERE alternation. The literal `|` in the pattern is
# expressed as `[|]` (character class) — POSIX-pure, no need for
# `\|` (which is a GNU/BSD extension with conflicting semantics).
# Whitespace is `[[:space:]]+` so dev whitespace edits do not break
# the match.
#
# The pattern anchors on `RSCT_APP:[[:space:]]+${APP_NAME}` — it
# will NEVER match `RSCT_UNIVERSE` (managed by 02-canonical-source.md)
# or `RSCT_VERSION` (literal "1.0.0", no date).
#
# CAP-50: the grep GUARDS use BRE `[[:space:]][[:space:]]*` (POSIX one-or-more),
# NOT `[[:space:]]\+`. BRE `\+` is a GNU extension; BSD grep (macOS) treats it
# as a literal `+`, so the guard silently failed to match and the sed rotation
# was skipped on macOS (anti-pattern #2). The literal `|` in the marker must
# stay BRE-literal, so `-E` is not an option here — hence the explicit
# `[[:space:]][[:space:]]*` instead of `[[:space:]]+`.
if grep -q "<!-- RSCT_APP:[[:space:]][[:space:]]*${APP_NAME}[[:space:]][[:space:]]*|[[:space:]][[:space:]]*updated:" "$CLAUDE_MD"; then
  # F2 (field-report): skip the rewrite when the date is ALREADY today. An
  # unconditional `sed -i` rewrites the file even on a no-op match, and on a
  # Windows checkout with core.autocrlf=true that flips CRLF->LF on disk —
  # surfacing a phantom 'modified' file with an empty content diff that pollutes
  # review and risks an accidental EOL-flip commit via `git add -A`.
  if grep -q "RSCT_APP:[[:space:]][[:space:]]*${APP_NAME}[[:space:]][[:space:]]*|[[:space:]][[:space:]]*updated:[[:space:]][[:space:]]*${APPLIED_AT_DATE}" "$CLAUDE_MD"; then
    echo "  RSCT_APP header date already ${APPLIED_AT_DATE} — no rewrite needed"
  else
    case "$(uname -s)" in
      Darwin)
        sed -i '' -E "s#(<!-- RSCT_APP:[[:space:]]+${APP_NAME}[[:space:]]+[|][[:space:]]+updated:[[:space:]]+)[0-9]{4}-[0-9]{2}-[0-9]{2}([[:space:]]+-->)#\\1${APPLIED_AT_DATE}\\2#" "$CLAUDE_MD"
        ;;
      *)
        sed -i -E "s#(<!-- RSCT_APP:[[:space:]]+${APP_NAME}[[:space:]]+[|][[:space:]]+updated:[[:space:]]+)[0-9]{4}-[0-9]{2}-[0-9]{2}([[:space:]]+-->)#\\1${APPLIED_AT_DATE}\\2#" "$CLAUDE_MD"
        ;;
    esac
    # Sanity: confirm the rotation landed on the RSCT_APP line ONLY.
    # Surface a vocal error if the line was not updated, OR if a sibling
    # marker (RSCT_UNIVERSE / RSCT_VERSION) was collaterally touched.
    if grep -q "RSCT_APP:[[:space:]][[:space:]]*${APP_NAME}[[:space:]][[:space:]]*|[[:space:]][[:space:]]*updated:[[:space:]][[:space:]]*${APPLIED_AT_DATE}" "$CLAUDE_MD"; then
      echo "  RSCT_APP header date rotated to ${APPLIED_AT_DATE}"
    else
      echo "  ⚠ ERROR: RSCT_APP header rotation did not land — inspect $CLAUDE_MD manually" >&2
      exit 1
    fi
  fi
else
  echo "  CLAUDE.md has no RSCT_APP header — normal for a CLAUDE.md you wrote (UPDATE mode never adds one); nothing to rotate"
fi
```

The two-line header shape itself is:

```
<!-- RSCT_VERSION: 1.0.0 -->
<!-- RSCT_APP: [APP_NAME] | updated: [YYYY-MM-DD] -->
```

In CREATE mode (no `CLAUDE.md` yet, or an empty one), Phase 4.3 writes this header
verbatim from `doc-templates/CLAUDE.md.template` (which carries
RSCT_VERSION as a literal and substitutes `[APP_NAME]` and `[YYYY-MM-DD]`).
In UPDATE mode, Phase 4.2 Step D rotates only the RSCT_APP **date**.
In BOTH modes, the `RSCT_VERSION` value is then (re)stamped to the
**release** version by the Phase 4.4 display-version stamp (the template's
literal `1.0.0` is the display default, not a fixed value) — distinct from
the `v=` marker schema id, which stays `1.0.0`.

**Step E — CONVENTIONS-REF pointer backfill (canonical bash, UPDATE mode)**

The `doc-templates/CLAUDE.md.template` ships a top-level
`<!-- RSCT-CONVENTIONS-REF -->` block pointing the agent at the project
`CONVENTIONS.md` (the prescriptive *how*, see Phase 4.7). A `CLAUDE.md`
installed before CAP-56 has no such pointer, and Phase 4.2's per-section
classifier never re-touches `present-en` content — so the reference would
stay orphaned on every UPDATE re-run (CAP-56 incident, 2026-06-13). This
step backfills the pointer once, idempotently, anchored on the RSCT_APP
header line when there is one (a CLAUDE.md that RSCT created), else right after the
`# CLAUDE.md` heading, else right after the first column-1 `# ` heading (a CLAUDE.md
you wrote), and at the top only when the file has no heading at all — so the
canonical section that `02-canonical-source.md` later places after the pointer still
lands after the first heading.

The splice runs in **Node** (not sed/awk) so the multi-line block inserts
cleanly across GNU/BSD and the EOL of the existing file is detected and
preserved (CRLF tolerance — anti-pattern #4). The marker check makes it a
true no-op on a CLAUDE.md that already carries the pointer (CREATE installs
get it from the template, so this never double-inserts).

```bash
echo "  CHECKPOINT: Phase 4.2 Step E executing canonical CONVENTIONS-REF pointer backfill"
CLAUDE_MD="$(pwd)/CLAUDE.md"
node -e '
  var fs = require("fs");
  var p = process.argv[1];
  var txt = fs.readFileSync(p, "utf8");
  if (txt.indexOf("RSCT-CONVENTIONS-REF") !== -1) {
    console.log("  CONVENTIONS-REF pointer already present — no change");
    process.exit(0);
  }
  var bom = txt.charCodeAt(0) === 0xFEFF ? txt.charAt(0) : "";
  if (bom) txt = txt.slice(1);
  var nl = txt.indexOf("\r\n") !== -1 ? "\r\n" : "\n";
  var pointer = [
    "<!-- RSCT-CONVENTIONS-REF v=1.0.0 -->",
    "> **Project conventions (`CONVENTIONS.md`).** If a `CONVENTIONS.md` file exists at",
    "> the project root, **consult it before writing new code** — it is this project",
    "> prescriptive *how* (naming, schema/migration patterns, identifier language, the",
    "> mold for a new module), distinct from `documentation/decisions.md` (the *why/when*).",
    "> See §B (plan) and §H (ADR/learning). If recurring conventions emerge and no file",
    "> exists yet, propose creating one (`/rsct-setup` can scaffold a skeleton).",
    "<!-- /RSCT-CONVENTIONS-REF -->",
  ];
  var lines = txt.split(nl);
  var idx = -1;
  var how = "";
  var i;
  for (i = 0; i < lines.length; i++) {
    if (lines[i].indexOf("<!-- RSCT_APP:") === 0) { idx = i; how = "the RSCT_APP header"; break; }
  }
  if (idx === -1) {
    var fence = false;
    var firstH = -1;
    for (i = 0; i < lines.length; i++) {
      if (/^ {0,3}(`{3}|~{3})/.test(lines[i])) { fence = !fence; continue; }
      if (fence) continue;
      if (/^#\s+CLAUDE\.md/.test(lines[i])) { idx = i; how = "the # CLAUDE.md heading"; break; }
      if (firstH === -1 && lines[i].indexOf("# ") === 0) firstH = i;
    }
    if (idx === -1 && firstH !== -1) { idx = firstH; how = "the first heading of the file"; }
  }
  if (idx === -1) {
    lines.splice(0, 0, pointer.concat([""]).join(nl));
    how = "  CONVENTIONS-REF pointer backfilled at the top (the file has no heading)";
  } else {
    lines.splice(idx + 1, 0, [""].concat(pointer).join(nl));
    how = "  CONVENTIONS-REF pointer backfilled after " + how;
  }
  fs.writeFileSync(p, bom + lines.join(nl), "utf8");
  console.log(how);
' "$CLAUDE_MD"

# Post-mutation sanity (regra-mãe #3). Fixed-string grep (no -i/-F combo,
# anti-pattern #7) — the marker is present whether backfilled now or already
# there from the template.
if grep -q 'RSCT-CONVENTIONS-REF' "$CLAUDE_MD"; then
  echo "  CONVENTIONS-REF pointer present in CLAUDE.md ✓"
else
  echo "  ⚠ ERROR: CONVENTIONS-REF pointer missing after backfill — inspect $CLAUDE_MD manually" >&2
  exit 1
fi
```

### 4.3 — CLAUDE.md — CREATE mode

CREATE mode is only for a project with no `CLAUDE.md`, or with an empty one (only
spaces, blank lines or a byte-order mark). The block below checks this again before
it writes, and stops without writing when the file has content — a `CLAUDE.md` you
wrote is never replaced by the template. When `node` is missing it cannot tell a
blank file from a real one, so it stops on any file that is not zero bytes.

**Canonical bash — render template + insert RSCT_APP header line:**

```bash
echo "  CHECKPOINT: Phase 4.3 executing canonical CLAUDE.md CREATE writer"
TEMPLATE="$HOME/.rsct/doc-templates/CLAUDE.md.template"
CLAUDE_MD="$(pwd)/CLAUDE.md"
APPLIED_AT_DATE="$(date -u '+%Y-%m-%d')"

CREATE_TARGET=absent
if [ -e "$CLAUDE_MD" ] || [ -L "$CLAUDE_MD" ]; then
  CREATE_TARGET=content
  if [ -f "$CLAUDE_MD" ] && [ ! -s "$CLAUDE_MD" ]; then
    CREATE_TARGET=empty
  elif [ -f "$CLAUDE_MD" ] && command -v node >/dev/null 2>&1; then
    CREATE_TARGET=$(node -e '
      var t = require("fs").readFileSync(process.argv[1], "utf8");
      process.stdout.write(/\S/.test(t) ? "content" : "empty");
    ' "$CLAUDE_MD" 2>/dev/null) || CREATE_TARGET=content
  fi
fi
if [ "$CREATE_TARGET" != absent ] && [ "$CREATE_TARGET" != empty ]; then
  echo "  ⚠ STOP: $CLAUDE_MD already has content — CREATE mode would replace it. Nothing was written. Use Phase 4.2 (UPDATE mode): it keeps your text and only adds the RSCT sections between markers." >&2
  exit 1
fi

# Render template with placeholders substituted.
# `tr -d '\r'` normalizes CRLF → LF (mirror of CAP-10 SHA-pipeline fix).
# `#` delimiter avoids conflict with literal `|` in the RSCT_APP marker shape.
# CAP-23: substitute [APP_NAME] AND [CREATED_AT] uniformly (mirror of
# Phase 4.5/4.5b). Today only [APP_NAME] appears in CLAUDE.md.template
# body, but if the template ever ships a [CREATED_AT] placeholder the
# fix is already in place. Anti-regression grep below catches any new
# placeholder added to the template without wiring its substitution.
tr -d '\r' < "$TEMPLATE" \
  | sed -E -e "s#\[APP_NAME\]#${APP_NAME}#g" \
           -e "s#\[CREATED_AT\]#${APPLIED_AT_DATE}#g" \
  > "$CLAUDE_MD"
if grep -qE '\[(APP_NAME|CREATED_AT|ORG_SLUG|APPLIED_AT|MODE|SETUP_COMMIT_SHA_BEFORE|PROTECTED_BRANCHES_JSON_ARRAY|TEST_FRAMEWORK)\]' "$CLAUDE_MD"; then
  echo "  ⚠ ERROR: $CLAUDE_MD contains unsubstituted placeholder after CREATE — framework bug, inspect doc-templates/CLAUDE.md.template" >&2
  exit 1
fi

# Insert the per-install `RSCT_APP` header line right after the
# template's `RSCT_VERSION` line. The template intentionally does
# NOT carry this line because the date rotates per-run and Phase 4.2
# Step D rotates it in-place via canonical sed — keeping the template
# date-free keeps marker-SHA stability easy.
#
# POSIX awk: portable across GNU (Git Bash / Linux) and BSD (macOS).
# Tempfile + atomic mv survives mid-stream awk failure.
awk -v line="<!-- RSCT_APP: ${APP_NAME} | updated: ${APPLIED_AT_DATE} -->" \
  '{print} /^<!-- RSCT_VERSION:/{print line}' \
  "$CLAUDE_MD" > "${CLAUDE_MD}.tmp" && mv "${CLAUDE_MD}.tmp" "$CLAUDE_MD"

# Sanity: confirm the RSCT_APP line landed.
if grep -q "RSCT_APP: ${APP_NAME} | updated: ${APPLIED_AT_DATE}" "$CLAUDE_MD"; then
  echo "  CLAUDE.md created with RSCT_APP header date ${APPLIED_AT_DATE}"
else
  echo "  ⚠ ERROR: RSCT_APP header insertion failed — inspect $CLAUDE_MD manually" >&2
  exit 1
fi
```

After the header is in place, insert the rule sections into the
`[§X — content inserted here]` placeholders left by the template:

1. Insert all 9 rule sections (§0 + §A–§H) in order from `rules/` files
   (§0 first, then §A–§H). **Each inserted section wrapped in markers**:
   ```
   <!-- RSCT-§X-BEGIN v=1.0.0 source=inserted -->
   <content from rules/X-*.md>
   <!-- RSCT-§X-END -->
   ```
   For §0, the marker is `<!-- RSCT-§0-BEGIN ... -->` / `<!-- RSCT-§0-END -->`.
   §I–§M are not inserted here and the template has no placeholder for them: Phase 4.4c
   adds the ones that are on, after `.rsct.json` exists.
2. The CLAUDE.md `## 0. Canonical architectural source` placeholder block
   (lines 20–24 of the template, wrapped in a
   `<!-- RSCT-CANONICAL-SOURCE-SLOT-BEGIN -->` / `-END` pair) is left
   untouched — it is filled later by `prompts/02-canonical-source.md`
   (the link step of `/rsct-universe`), which replaces the slot in place.
   The SLOT marker is deliberately **not** a substring of the real
   `RSCT-CANONICAL-SOURCE-BEGIN`, so an unfilled placeholder never reads as
   a linked project to `06-universe.md`'s probe.

Phase 4.2 Step D will rotate the `updated:` date on every future
re-run; the header line itself is preserved as-is.

Do **not** write a `sha256-body=` field by hand into these markers — Phase 4.3b
computes and stamps it with `sha256_compute`. A hand-written hash is always wrong,
and nothing downstream would catch it.

### 4.3b — Rule-section reconciliation + body-hash stamp (canonical bash)

Runs in **both** modes, right after the sections exist: in UPDATE mode Phase 4.3 is
skipped so this follows Step B; in CREATE mode it follows 4.3.

**The problem it fixes (issue #45).** Phase 2 says *"never overwrite `present-en`
content"*, so once a section was in English its body was frozen **forever** — a rule
change in `rules/X-*.md` never reached an installed project. Measured on a real 2.3.0
install taken to 2.6.1: three rule files had changed and none propagated, leaving a
`CLAUDE.md` that actively contradicted the installed binary (§C documented a fixed
15-line commit cap while the MCP read `commit_message_max_lines` from `.rsct.json`).
It was silent too: Phase 4.4 restamps `.rsct.json rsct_version` on every run, so the
one field a dev would check reported "current" while the bodies stayed old.

**The authorship rule — the invariant that makes this safe.** A body is written ONLY
when the authorship of the CURRENT body is *proved*: either `sha(body)` equals the
marker's own `sha256-body`, or `sha(body)` equals the sha of the **currently shipped**
`rules/X-*.md`. Absence of proof is PRESERVE + a report + a per-section consent
channel. Authorship is **never** inferred from `source=`, from `rsct_version`, from
`v=`, nor from the absence of a hash.

Corollary: `sha256-body` is stamped only over bytes this block just emitted, or bytes
it just proved equal to the shipped rule — never over a body of unknown origin, which
would launder a stale section into "verified".

**Why comparing against the CURRENT rule is enough** (and why no history is needed):
`~/.rsct/rules/` holds only one generation — `scripts/install.sh` does `rm -rf` then
`cp -r`, so the previous release's bodies exist nowhere on the dev's machine. But
`body == currently shipped rule` is provable with zero history, and on a real upgrade
that is true for most sections. At that moment the hash can be stamped for free, in
silence, with no risk. That is the whole migration path for every hashless install in
the field.

**The trailing-blank-line trim is load-bearing.** Measured against a real 2.3.0
install: §A, §F and §G differed from their shipped rule by *exactly one trailing blank
line* — an artifact of the agent pasting the body, not drift. With the trim, a
classifier carrying no historical data resolves 9 of 9 sections correctly, and the
three it cannot verify are exactly the three that genuinely changed. Without it, six
reports, half of them false.

> ▶ Run from a file (execution mandate, rule 6).

```bash
echo "  CHECKPOINT: Phase 4.3b executing canonical rule-section reconciliation"
CLAUDE_MD="$(pwd)/CLAUDE.md"
RULES_DIR="$HOME/.rsct/rules"

# Sections the dev authorized replacing in THIS run. Same shape as
# SECTIONS_TO_REMOVE in 03-uninstall.md: set BEFORE the block, from the dev's answer
# to the report a PREVIOUS run produced. Empty default (anti-pattern #6) means nothing
# unverifiable is ever rewritten without an explicit id.
#   adopt two:  SECTIONS_TO_ADOPT="C E"
#   adopt all:  SECTIONS_TO_ADOPT="__all__"
SECTIONS_TO_ADOPT="${SECTIONS_TO_ADOPT:-}"

# Same portable helper as Phase 4.5. Re-defined because each block runs in its own
# shell — never assume a helper from another phase is still in scope.
sha256_compute() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 | awk '{print $1}'
  else openssl dgst -sha256 | awk '{print $NF}'; fi
}

# THE canonical body form — used identically by the reader, the comparator and the
# writer, so the three can never disagree. Strips CR (anti-pattern #4) and drops
# trailing empty lines (see the note above: without this, three pristine sections
# read as drifted).
canon_body() {
  tr -d '\r' | awk '{ n++; L[n] = $0 } END { while (n > 0 && L[n] == "") n--; for (k = 1; k <= n; k++) print L[k] }'
}

# `§` is U+00A7 — TWO bytes (c2 a7). Inside a bracket expression `[§]` decomposes into
# "one byte, c2 or a7" and matches NOTHING, silently, on grep 3.0 AND sed 4.9 AND
# gawk 5.0. This is the one place where CLAUDE.md anti-pattern #2's reflex (prefer a
# char class over an escape) would be FATAL. Every match below is byte-literal:
# `grep -F` (never with -i — anti-pattern #7) and awk `index()`, never a regex.
SECTION_RULES="0|0-session-bootstrap.md
A|A-bug-mode.md
B|B-architect-plan.md
C|C-reauthorize.md
D|D-branch-protection.md
E|E-secrets-leak.md
F|F-state-reversibility.md
G|G-testing.md
H|H-adr-learning.md
I|I-critical-review.md
J|J-short-answers.md
K|K-questions-in-chat.md
L|L-verify-before-claiming.md
M|M-rsct-reference.md"

SEC_SKIP=0; SEC_STAMP=0; SEC_UPDATE=0; SEC_ADOPT=0
SEC_PRESERVE=0; SEC_UNVERIFIED=0; SEC_DEVOWNED=0; SEC_ABSENT=0; SEC_MALFORMED=0
SEC_PENDING=""

if [ ! -f "$CLAUDE_MD" ]; then
  echo "  ⚠ CLAUDE.md not found — Phase 4.2/4.3 must run first; reconciliation skipped" >&2
else
# anti-pattern #1: process substitution, NEVER `| while` — the counters above must
# survive the loop (CAP-13/CAP-19).
while IFS='|' read -r SEC RULE_NAME; do
  [ -z "$SEC" ] && continue
  RULE_FILE="${RULES_DIR}/${RULE_NAME}"
  if [ ! -f "$RULE_FILE" ]; then
    echo "  ⚠ §${SEC}: RULES_MISSING (${RULE_NAME}) — inspect ~/.rsct/rules/" >&2
    continue
  fi

  N_BEGIN=$(grep -cF "<!-- RSCT-§${SEC}-BEGIN" "$CLAUDE_MD" || true)
  N_END=$(grep -cF "<!-- RSCT-§${SEC}-END" "$CLAUDE_MD" || true)
  if [ "$N_BEGIN" = "0" ] && [ "$N_END" = "0" ]; then
    echo "  ABSENT     §${SEC}: no marker pair (insertion is Phase 4.2 Step B / 4.3; §I–§M: Phase 4.4c)"
    SEC_ABSENT=$((SEC_ABSENT + 1)); continue
  fi
  if [ "$N_BEGIN" != "1" ] || [ "$N_END" != "1" ]; then
    echo "  ⚠ MALFORMED §${SEC}: ${N_BEGIN} BEGIN / ${N_END} END marker(s), expected 1 each — NOT touched" >&2
    SEC_MALFORMED=$((SEC_MALFORMED + 1)); continue
  fi

  BEGIN_LINE=$(grep -F "<!-- RSCT-§${SEC}-BEGIN" "$CLAUDE_MD" | head -1 | tr -d '\r')
  SEC_SOURCE=$(printf '%s\n' "$BEGIN_LINE" | sed -n 's/.* source=\([A-Za-z0-9_-]*\).*/\1/p')
  MARKER_SHA=$(printf '%s\n' "$BEGIN_LINE" | sed -n 's/.*sha256-body=\([a-f0-9]\{64\}\).*/\1/p')

  # WHITELIST, never a blacklist. Step A option 2b writes
  # `source=migrated-from-ptbr-preserved` over the DEV'S OWN prose, deliberately kept.
  # Its body will never match canonical, and a naive classifier would see
  # `body == marker sha != canonical` and auto-UPDATE — destroying exactly the content
  # the dev chose to keep. Any unknown/future source value is treated the same way.
  case "${SEC_SOURCE:-unknown}" in
    inserted|migrated-from-ptbr) ;;
    *)
      echo "  DEV_OWNED  §${SEC}: source=${SEC_SOURCE:-<none>} — dev-authored body, never reconciled"
      SEC_DEVOWNED=$((SEC_DEVOWNED + 1)); continue ;;
  esac

  # awk index($0,b)==1 — byte-substring, anchored at column 1. No regex touches `§`,
  # and the column anchor stops a marker quoted inside prose from opening a range.
  BODY=$(awk -v b="<!-- RSCT-§${SEC}-BEGIN" -v e="<!-- RSCT-§${SEC}-END" \
    'index($0,b)==1 {f=1; next} f && index($0,e)==1 {f=0; next} f' "$CLAUDE_MD" | canon_body)
  BODY_SHA=$(printf '%s\n' "$BODY" | sha256_compute)
  RULE_BODY=$(canon_body < "$RULE_FILE")
  RULE_SHA=$(printf '%s\n' "$RULE_BODY" | sha256_compute)
  NEW_BEGIN="<!-- RSCT-§${SEC}-BEGIN v=1.0.0 source=${SEC_SOURCE} sha256-body=${RULE_SHA} -->"

  if [ "$BODY_SHA" = "$RULE_SHA" ]; then
    if [ "$MARKER_SHA" = "$RULE_SHA" ]; then
      echo "  SKIP       §${SEC}"; SEC_SKIP=$((SEC_SKIP + 1)); continue
    fi
    ACTION="STAMP"        # body already canonical — only the marker gains the hash
  elif [ -z "$MARKER_SHA" ]; then
    ACTION="UNVERIFIED"   # legacy hashless marker AND drift: cannot classify
  elif [ "$BODY_SHA" = "$MARKER_SHA" ]; then
    ACTION="UPDATE"       # untouched since install AND the shipped rule changed
  else
    ACTION="PRESERVE"     # dev edited the body after install
  fi

  # `__all__` deliberately does NOT cover PRESERVE. It is the bulk-migration shortcut
  # for legacy hashless markers, where the dev is accepting "refresh whatever I cannot
  # prove I edited". A PRESERVE is different in kind: the hash PROVES the dev changed
  # that body after install, so overwriting it must cost an explicit id. Without this
  # split, one `__all__` silently destroys every deliberate local edit — verified by
  # running exactly that.
  if [ "$ACTION" = "UNVERIFIED" ] || [ "$ACTION" = "PRESERVE" ]; then
    ADOPT_MATCH="no"
    case " ${SECTIONS_TO_ADOPT} " in
      *" ${SEC} "*) ADOPT_MATCH="yes" ;;
      *" __all__ "*) [ "$ACTION" = "UNVERIFIED" ] && ADOPT_MATCH="yes" ;;
    esac
    case "$ADOPT_MATCH" in
      yes) ACTION="ADOPT" ;;
      *)
        if [ "$ACTION" = "UNVERIFIED" ]; then
          echo "  UNVERIFIED §${SEC}: body differs from the shipped rule and the marker carries no sha256-body (installed before this check existed) — cannot tell 'dev edited' from 'old release'. NOT touched."
          SEC_UNVERIFIED=$((SEC_UNVERIFIED + 1))
        else
          echo "  PRESERVE   §${SEC}: body edited after install (sha mismatch with marker) — NOT touched."
          SEC_PRESERVE=$((SEC_PRESERVE + 1))
        fi
        SEC_PENDING="${SEC_PENDING}${SEC} "; continue ;;
    esac
  fi

  # The ONLY mutation. node, not sed -i: a multi-line splice that must land identically
  # on GNU and BSD and must preserve the file's existing EOL. This also removes the
  # Darwin/GNU `sed -i ''` branch entirely. `String.fromCharCode(167)` builds the `§`
  # so the -e source stays pure ASCII — MSYS mangles escapes inside `node -e`.
  # The body arrives on stdin ALREADY canonicalised, so bash owns normalisation in
  # exactly one place and node is a dumb splicer; the two can never diverge.
  printf '%s\n' "$RULE_BODY" | node -e '
    var fs = require("fs");
    var S = String.fromCharCode(167);
    var file = process.argv[1], id = process.argv[2], newBegin = process.argv[3];
    var buf = fs.readFileSync(file);
    var txt = buf.toString("utf8");
    if (Buffer.compare(Buffer.from(txt, "utf8"), buf) !== 0) { console.error("  CLAUDE.md is not valid UTF-8 text — " + id + " untouched"); process.exit(3); }
    var lines = txt.match(/[^\n]*\n|[^\n]+$/g) || [];
    var b = "<!-- RSCT-" + S + id + "-BEGIN";
    var e = "<!-- RSCT-" + S + id + "-END";
    var bi = -1, ei = -1, i;
    for (i = 0; i < lines.length; i++) {
      if (bi < 0) { if (lines[i].indexOf(b) === 0) bi = i; }
      else if (lines[i].indexOf(e) === 0) { ei = i; break; }
    }
    if (bi < 0 || ei < 0) { console.error("  marker pair not found for " + id + " — untouched"); process.exit(3); }
    var eol = /\r\n$/.test(lines[bi]) ? "\r\n" : "\n";
    var body = fs.readFileSync(0, "utf8").replace(/\r/g, "").replace(/\n+$/, "").split("\n");
    var out = lines.slice(0, bi).concat([newBegin + eol], body.map(function (l) { return l + eol; }), lines.slice(ei));
    fs.writeFileSync(file, out.join(""), "utf8");
  ' "$CLAUDE_MD" "$SEC" "$NEW_BEGIN" || { echo "  ⚠ ERROR: §${SEC} splice failed — inspect $CLAUDE_MD manually" >&2; continue; }

  # Post-mutation verification (mirrors Phase 4.5's A2 guard): a writer that claims it
  # wrote and did not is exactly what this catches.
  VERIFY=$(awk -v b="<!-- RSCT-§${SEC}-BEGIN" -v e="<!-- RSCT-§${SEC}-END" \
    'index($0,b)==1 {f=1; next} f && index($0,e)==1 {f=0; next} f' "$CLAUDE_MD" | canon_body)
  if [ "$(printf '%s\n' "$VERIFY" | sha256_compute)" != "$RULE_SHA" ]; then
    echo "  ⚠ ERROR: §${SEC} post-write verification failed — inspect $CLAUDE_MD manually" >&2
    continue
  fi

  case "$ACTION" in
    STAMP)  echo "  STAMP      §${SEC}: body already matches the shipped rule — marker now carries sha256-body"; SEC_STAMP=$((SEC_STAMP + 1)) ;;
    UPDATE) echo "  UPDATE     §${SEC}: shipped rule changed since install; body was provably unmodified"; SEC_UPDATE=$((SEC_UPDATE + 1)) ;;
    ADOPT)  echo "  ADOPT      §${SEC}: canonical body applied by explicit dev consent (SECTIONS_TO_ADOPT)"; SEC_ADOPT=$((SEC_ADOPT + 1)) ;;
  esac
done < <(printf '%s\n' "$SECTION_RULES")
fi

echo "  Phase 4.3b summary:"
echo "    SKIP=$SEC_SKIP STAMP=$SEC_STAMP UPDATE=$SEC_UPDATE ADOPT=$SEC_ADOPT"
echo "    PRESERVE=$SEC_PRESERVE UNVERIFIED=$SEC_UNVERIFIED DEV_OWNED=$SEC_DEVOWNED ABSENT=$SEC_ABSENT MALFORMED=$SEC_MALFORMED"
if [ -n "$SEC_PENDING" ]; then
  echo "    → §${SEC_PENDING}need a decision. Show the dev the diff, then re-run THIS block with SECTIONS_TO_ADOPT=\"<ids>\"."
fi
```

**When sections are reported pending**, show the dev a focused diff per section and
ask — same decision shape as Phase 4.2 Step A, defaulting to NOT replacing. This
helper is read-only:

```bash
# Read-only. Set both to the section under discussion, then run.
SEC="C"
RULE_FILE="$HOME/.rsct/rules/C-reauthorize.md"
diff -u \
  <(awk -v b="<!-- RSCT-§${SEC}-BEGIN" -v e="<!-- RSCT-§${SEC}-END" \
      'index($0,b)==1 {f=1; next} f && index($0,e)==1 {f=0; next} f' "$(pwd)/CLAUDE.md" | tr -d '\r') \
  <(tr -d '\r' < "$RULE_FILE") | head -120
```

Then re-run the 4.3b block with `SECTIONS_TO_ADOPT="<ids the dev approved>"`. The
block is idempotent, so re-running is always safe.

### 4.4 — Create or update `.rsct.json` (integrity vs config fields)

If `.rsct.json` not found: create from `doc-templates/rsct.json.template`,
substituting all `[APP_NAME]`, `[ORG_SLUG]`, etc. placeholders
with values from Phase 1 discovery and Phase 3 user answers.

If `.rsct.json` exists, fields are handled in **two categories**:

**Integrity fields — preserve always, even with user OK:**

| Field | Why preserved |
|---|---|
| `install.setup_commit_sha_before` | Overwriting destroys uninstall's ability to restore pre-setup state via `git checkout` |
| `install.canonical_source_added` | Managed only by `02-canonical-source.md` (link step of `/rsct-universe`) |
| `install.mode` | Reflects the original install type (CREATE vs UPDATE); never changes across re-runs |
| `universe.notion_roots` | The Notion pages that hold the org's governance, added by the link step of `/rsct-universe`; RSCT protects them from it. Only the developer takes one out, by hand |

The `install.applied_at` field is **rotated** to current UTC time on
every re-run (not preserved, not requiring user OK — it is intentionally
a timestamp of the most recent run).

**Config fields — updatable with explicit Phase 3 user OK:**

| Field | Discovery source | Resolved how |
|---|---|---|
| `app.name`, `app.org` | Phase 1.1 | DISCREPANCY question if diverges |
| `protected_branches` | Phase 1.4 | DISCREPANCY question if diverges |
| `test_framework` | Phase 1.3 | DISCREPANCY question if diverges |
| `universe.name`, `universe.local`, `universe.remote` | Phase 1.9 + 1.1 | DISCREPANCY question if diverges |

For each config field whose discrepancy was raised in Phase 3, **apply
the user's resolved answer here**. Do NOT fall back to "preserve
existing" silently — if no user answer was captured for a discrepancy,
that is a bug in Phase 3, not a license to skip.

**Universe block — OMIT when not configured.** If the dev's Phase 3
answer for universe was "no universe / leave placeholders" (or any
shape where `universe.name` is absent / empty), the rendered
`.rsct.json` MUST NOT contain a `universe` block at all. Writing
`"universe": { "name": "", "local": "", "remote": "" }` gets the whole
config rejected (`bounds_violation`) on every subsequent MCP load because
the strict schema in `lib/project-root.ts` requires `min(1)` on those
fields. The block is `optional()` in the schema — omitting it is the
correct null state. `02-canonical-source.md` (the link step of `/rsct-universe`,
command) is the path that adds the universe block later when the dev
adopts a universe. A `universe` block that holds `notion_roots` is never omitted, whatever
the answer: keep `notion_roots`, and leave out only the other keys that have no value.

**Anti-pattern (forbidden):** applying the rule "If exists: only add
missing keys — never overwrite existing values" blanket-style to
config fields. That conflates integrity protection with config
preservation and produces the bug class where an explicit dev OK gets
silently ignored.

**Populate the `install` block:**

| Field | Value source |
|---|---|
| `applied_at` | Current UTC time in ISO-8601, e.g., `2026-05-15T14:30:00Z` |
| `mode` | "UPDATE" or "CREATE" (from Phase 2) |
| `setup_commit_sha_before` | `SETUP_COMMIT_SHA_BEFORE` captured in Phase 1.0 |
| `canonical_source_added` | `false` — 02-canonical-source.md sets to `true` when run |

**Re-run protection:** if the `install` block already exists in `.rsct.json`
(meaning setup ran before), update `applied_at` only; preserve
`setup_commit_sha_before` and `canonical_source_added` from the prior run.
Overwriting `setup_commit_sha_before` would destroy the uninstall's ability
to restore pre-setup state.

Save the value of `applied_at` — it is reused as `[CREATED_AT]` in every
file marker created in Phases 4.5 and 4.6 (a single timestamp for the whole
setup run keeps things traceable).

> **Capture `APPLIED_AT` ONCE and thread it explicitly (field-report F4).**
> Compute it a single time here (e.g. `APPLIED_AT="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"`
> and `APPLIED_AT_DATE="$(date -u '+%Y-%m-%d')"`) and reuse the **literal** value
> in Phases 4.4 / 4.5 / 4.5b / 4.6 — do NOT call `date` again in a later phase.
> The host shell does **not** persist between separate tool calls (Claude Code's
> Bash tool starts a fresh shell each invocation), so a second `date` would
> diverge and a fresh CREATE spread across phases would stamp markers with
> different `created=` timestamps. (Re-runs are unaffected — SKIP/PRESERVE do not
> rewrite markers — but a first install can split across shells.) The same
> applies to every discovery var (`SENSITIVE_VARS`, `PROTECTED_BRANCHES`,
> `PROJECT_ENCODED`, …): re-declare or pass them forward; never assume the
> previous phase's shell variables are still set.

**Canonical bash — CREATE mode (render from template with sed substitutions):**

When `.rsct.json` does NOT exist (fresh project), render from
`doc-templates/rsct.json.template` via `sed` substitutions on every
placeholder. The template lives at `$HOME/.rsct/doc-templates/rsct.json.template`
when the framework was installed via `scripts/install.sh`. The
`PROTECTED_BRANCHES_JSON_ARRAY` placeholder is built from the
space-separated `PROTECTED_BRANCHES` captured in Phase 1.4.

```bash
echo "  CHECKPOINT: Phase 4.4 executing canonical .rsct.json CREATE render"
RSCT_JSON_TEMPLATE="$HOME/.rsct/doc-templates/rsct.json.template"
RSCT_JSON="$(pwd)/.rsct.json"

# Convert the space-separated PROTECTED_BRANCHES into a JSON array literal:
#   input  : "main master test dev"
#   output : ["main", "master", "test", "dev"]
#   empty  : []
# CAP-36 (field-report A1): the template placeholder is `[PROTECTED_BRANCHES_JSON_ARRAY]`
# with LITERAL brackets, and the sed below matches `\[PROTECTED_BRANCHES_JSON_ARRAY\]`
# — consuming those brackets. So the replacement must carry its own `[...]`,
# otherwise the render emits `"protected_branches": "main", "master",` (invalid
# JSON). We build the inner CSV first, then wrap once.
PROTECTED_JSON_INNER=$(printf '%s' "$PROTECTED_BRANCHES" \
  | tr ' ' '\n' | awk 'NF' \
  | sed 's/^.*$/"&"/' \
  | paste -sd, - \
  | sed 's/,/, /g')
PROTECTED_JSON="[${PROTECTED_JSON_INNER}]"

# Render with one sed per placeholder. Pipe delimiter (|) avoids collisions
# with URLs / paths that contain `/`. Quote every replacement to keep shells
# from re-tokenizing values that contain spaces.
SQL_DIALECT=$(printf '%s' "${SQL_DIALECT:-}" | tr -d '\r' | tr 'A-Z' 'a-z')
case "$SQL_DIALECT" in
  postgresql|mysql|none) ;;
  *) SQL_DIALECT="" ;;
esac
SQL_DIALECT_LINE_RULE="s|\[SQL_DIALECT\]|${SQL_DIALECT}|g"
if [ -z "${SQL_DIALECT:-}" ]; then
  SQL_DIALECT_LINE_RULE="/\[SQL_DIALECT\]/d"
fi
sed -E \
  -e "$SQL_DIALECT_LINE_RULE" \
  -e "s|\[APP_NAME\]|${APP_NAME}|g" \
  -e "s|\[ORG_SLUG\]|${ORG_SLUG}|g" \
  -e "s|\[TEST_FRAMEWORK\]|${TEST_FRAMEWORK}|g" \
  -e "s|\[COMMIT_MSG_MAX_LINES\]|${COMMIT_MSG_MAX_LINES:-15}|g" \
  -e "s|\[APPLIED_AT\]|${APPLIED_AT}|g" \
  -e "s|\[MODE\]|${MODE}|g" \
  -e "s|\[SETUP_COMMIT_SHA_BEFORE\]|${SETUP_COMMIT_SHA_BEFORE}|g" \
  -e "s|\[PROTECTED_BRANCHES_JSON_ARRAY\]|${PROTECTED_JSON}|g" \
  "$RSCT_JSON_TEMPLATE" > "$RSCT_JSON"

# Sanity: confirm no placeholders left unsubstituted.
# Uses ERE (-E) — POSIX-portable across GNU (Git Bash / Linux) and BSD
# (macOS). The earlier BRE form (`grep -q '\[\(...\|...\)\]'`) relied on
# GNU's `\|` extension for alternation, which BSD grep in BRE mode does
# not support — caught by the v0.7.3 CAP-17 audit sweep (AUDIT-C).
if grep -qE '\[(APP_NAME|ORG_SLUG|TEST_FRAMEWORK|APPLIED_AT|MODE|SETUP_COMMIT_SHA_BEFORE|PROTECTED_BRANCHES_JSON_ARRAY|COMMIT_MSG_MAX_LINES|SQL_DIALECT)\]' "$RSCT_JSON"; then
  echo "  ERROR: one or more placeholders left unsubstituted in $RSCT_JSON — inspect manually" >&2
  exit 1
fi
# CAP-36 (field-report A1): the placeholder sweep above only proves no
# `[PLACEHOLDER]` token survived — it does NOT prove the render is valid JSON.
# A malformed `protected_branches` value (the exact A1 regression) passes the
# sweep but breaks every downstream JSON.parse. Validate structurally when a
# node runtime is available (rsct-mcp already requires one); skip silently on
# the rare host without node rather than block the install.
if command -v node >/dev/null 2>&1; then
  if ! node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' "$RSCT_JSON" 2>/dev/null; then
    echo "  ERROR: rendered $RSCT_JSON is not valid JSON — inspect manually" >&2
    exit 1
  fi
fi
echo "  .rsct.json created from template (protected_branches=${PROTECTED_BRANCHES})"
```

**Canonical bash — UPDATE mode `applied_at` rotation (in-place, preserves file formatting):**

This is the CANONICAL writer of `applied_at` on UPDATE re-runs. It uses
`sed` to swap **only** the value between the existing quotes, leaving
every other byte of `.rsct.json` (whitespace, key order, array shape,
optional fields) byte-stable. Do NOT use `JSON.parse → modify →
JSON.stringify` here — that would reformat the file and produce
spurious diffs.

```bash
echo "  CHECKPOINT: Phase 4.4 executing canonical in-place applied_at rotation"
RSCT_JSON="$(pwd)/.rsct.json"
APPLIED_AT="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

# In-place edit; portable across GNU sed (Linux + Git Bash) and BSD sed (macOS).
# Pattern keys on the literal "applied_at" field and replaces only the value
# between quotes; touches no other character in the file.
case "$(uname -s)" in
  Darwin)
    sed -i '' -E "s|(\"applied_at\"[[:space:]]*:[[:space:]]*)\"[^\"]*\"|\1\"${APPLIED_AT}\"|" "$RSCT_JSON"
    ;;
  *)
    sed -i -E "s|(\"applied_at\"[[:space:]]*:[[:space:]]*)\"[^\"]*\"|\1\"${APPLIED_AT}\"|" "$RSCT_JSON"
    ;;
esac

# Sanity: confirm the field was found and updated.
if ! grep -q "\"applied_at\"[[:space:]]*:[[:space:]]*\"${APPLIED_AT}\"" "$RSCT_JSON"; then
  echo "  ERROR: applied_at rotation did not land in $RSCT_JSON — inspect manually" >&2
  exit 1
fi
echo "  applied_at rotated to ${APPLIED_AT}"
```

**Canonical bash — UPDATE mode: backfill `commit_message_max_lines` (#26):**

An `.rsct.json` written before #26 has no cap key, so the project silently runs
on the framework's default and the dev only learns the knob exists by being
rejected. Backfill it once, top-level, by TEXT-SPLICE — never
`JSON.parse → JSON.stringify` (CLAUDE.md #5; `.rsct.json` is not a documented
exception). Preserve-on-update: a file that already has the key is left alone,
whatever its value.

The key is TOP-LEVEL and not nested under `approval_modes` — that placement is
deliberate and load-bearing, and it is where `lib/project-root.ts` reads it from.

```bash
echo "  CHECKPOINT: Phase 4.4 executing canonical commit-message-cap backfill"
RSCT_JSON="$(pwd)/.rsct.json"
if [ -f "$RSCT_JSON" ] && ! grep -q '"commit_message_max_lines"' "$RSCT_JSON" 2>/dev/null; then
  # Path via argv (no pwd reliance); double-quoted JS only — no apostrophe may
  # appear inside a single-quoted node -e (CAP-42). CRLF-tolerant char classes.
  # The value is injected as a BARE NUMBER: a quoted "15" fails z.number() and
  # `.catch(undefined)` swallows it silently, which would discard the answer with
  # no error anywhere.
  node -e '
    var fs = require("fs");
    var f = process.argv[1], cap = process.argv[2];
    var s;
    try { s = fs.readFileSync(f, "utf8"); } catch (e) { console.error("  WARN: .rsct.json unreadable — commit cap not recorded."); process.exit(0); }
    // A UTF-8 BOM would defeat the ^-anchored root match below and make this
    // block report "root object not found" on a perfectly valid file. Same
    // decimal-65279 idiom as the settings blocks in Phase 4.V.
    if (s.charCodeAt(0) === 65279) s = s.slice(1);
    if (/"commit_message_max_lines"/.test(s)) { process.exit(0); }
    var m = s.match(/^([ \t\r\n]*\{[ \t\r\n]*)/);
    if (!m) { console.error("  WARN: .rsct.json root object not found — commit cap not recorded."); process.exit(0); }
    var eol = /\r\n/.test(s) ? "\r\n" : "\n";
    var at = m[0].length;
    var sep = (s.charAt(at) === "}") ? "" : "," + eol + "  ";
    var out = s.slice(0, at) + "\"commit_message_max_lines\": " + cap + sep + s.slice(at);
    // Validate BEFORE writing. Writing first and checking after would leave a
    // .rsct.json that no RSCT reader can parse — resolveProjectRoot returns null,
    // health reports config_unparseable, and every gate degrades to a safe no-op.
    // Mirrors the contracts.json splice earlier in this prompt.
    try { JSON.parse(out); } catch (e) { console.error("  WARN: commit-cap splice would produce invalid JSON — aborted, .rsct.json untouched."); process.exit(0); }
    fs.writeFileSync(f, out, "utf8");
    console.log("  commit_message_max_lines backfilled: " + cap);
  ' "$RSCT_JSON" "${COMMIT_MSG_MAX_LINES:-15}"
  # Post-mutation sanity. WARN, never exit 1: every soft path above leaves the
  # file untouched and valid, so a missing key means "not backfilled", not
  # "broken" — and the three sibling .rsct.json splices in this prompt all warn
  # and continue. A hard failure here would abort a healthy install.
  if ! grep -q '"commit_message_max_lines"' "$RSCT_JSON" 2>/dev/null; then
    echo "  ⚠ commit-cap not backfilled — the project keeps the framework default (15). Add \"commit_message_max_lines\" to .rsct.json by hand to change it." >&2
  fi
fi
```

**Canonical bash — UPDATE mode: backfill `sql_dialect` (#62):**

Same shape as the commit-cap backfill above: top-level, TEXT-SPLICE, preserve-on-update,
validate before writing. An existing INVALID value is replaced in place — left alone it
rejects the whole config. The value comes from the Phase 3 question and is written only
when it is one of `postgresql`, `mysql`, `none`; an empty answer writes nothing, because
an unknown value makes `.rsct.json` fail validation as a whole.

```bash
echo "  CHECKPOINT: Phase 4.4 executing canonical sql_dialect backfill"
RSCT_JSON="$(pwd)/.rsct.json"
case "${SQL_DIALECT:-}" in
  postgresql|mysql|none) SQL_DIALECT_OK="yes" ;;
  *) SQL_DIALECT_OK="no" ;;
esac
if [ "$SQL_DIALECT_OK" = "yes" ] && [ -f "$RSCT_JSON" ]; then
  node -e '
    var fs = require("fs");
    var f = process.argv[1], dialect = process.argv[2];
    if (["postgresql", "mysql", "none"].indexOf(dialect) < 0) { process.exit(0); }
    var s;
    try { s = fs.readFileSync(f, "utf8"); } catch (e) { console.error("  WARN: .rsct.json unreadable — sql_dialect not recorded."); process.exit(0); }
    if (s.charCodeAt(0) === 65279) s = s.slice(1);
    var current = s.match(/"sql_dialect"[ \t\r\n]*:[ \t\r\n]*"([^"]*)"/);
    if (current && ["postgresql", "mysql", "none"].indexOf(current[1]) >= 0) { process.exit(0); }
    if (current) {
      var fixed = s.slice(0, current.index) + "\"sql_dialect\": \"" + dialect + "\"" + s.slice(current.index + current[0].length);
      try { JSON.parse(fixed); } catch (e) { console.error("  WARN: sql_dialect repair would produce invalid JSON — aborted, .rsct.json untouched."); process.exit(0); }
      fs.writeFileSync(f, fixed, "utf8");
      console.log("  sql_dialect repaired: " + dialect);
      process.exit(0);
    }
    if (/"sql_dialect"/.test(s)) { console.error("  WARN: sql_dialect is not a string in .rsct.json — fix it by hand."); process.exit(0); }
    var m = s.match(/^([ \t\r\n]*\{[ \t\r\n]*)/);
    if (!m) { console.error("  WARN: .rsct.json root object not found — sql_dialect not recorded."); process.exit(0); }
    var eol = /\r\n/.test(s) ? "\r\n" : "\n";
    var at = m[0].length;
    var sep = (s.charAt(at) === "}") ? "" : "," + eol + "  ";
    var out = s.slice(0, at) + "\"sql_dialect\": \"" + dialect + "\"" + sep + s.slice(at);
    try { JSON.parse(out); } catch (e) { console.error("  WARN: sql_dialect splice would produce invalid JSON — aborted, .rsct.json untouched."); process.exit(0); }
    fs.writeFileSync(f, out, "utf8");
    console.log("  sql_dialect backfilled: " + dialect);
  ' "$RSCT_JSON" "$SQL_DIALECT"
  if ! grep -q '"sql_dialect"' "$RSCT_JSON" 2>/dev/null; then
    echo "  ⚠ sql_dialect not backfilled — .sql files will go to the developer dialog at REVIEW. Add \"sql_dialect\" to .rsct.json by hand to declare it." >&2
  fi
fi
```

CREATE mode (.rsct.json absent) still renders from `doc-templates/rsct.json.template`
via straightforward placeholder substitution (`[APP_NAME]`, `[ORG_SLUG]`,
…) — that is a fresh write, no preservation concerns.

**Canonical bash — stamp the user-facing (release) version (runs in BOTH modes):**

The framework carries TWO version axes. The **display / release version** (this
step) is what the user sees — it should reflect the release the project was last
set up with (e.g. the current release), NOT the template's literal `1.0.0`. The **marker schema
id** (`v=1.0.0` on every `RSCT-…-BEGIN` / `RSCT-GENERATED` / gitignore marker, plus
`RSCT_TEMPLATE_VERSION`) is a STABLE idempotency key and is **never touched here**.

This step stamps the three display surfaces — `.rsct.json rsct_version`, the
CLAUDE.md `<!-- RSCT_VERSION: -->` marker, and the CLAUDE.md
`<!-- Generated by RSCT Framework v… -->` provenance line. By this point both files
exist regardless of mode (CLAUDE.md from Phase 4.2/4.3, `.rsct.json` just above), so
one unified step covers CREATE (overwrites the template literal) and UPDATE
(overwrites the prior value). Idempotent: re-running at the same release re-writes the
same value (no diff). Source = `$HOME/.rsct/VERSION` (written by `scripts/install.sh`);
CRLF-safe read + semver guard; if it is unreadable or non-numeric (e.g. the prompt was
invoked directly without an install) the stamp is **skipped** — never destructive.

```bash
echo "  CHECKPOINT: Phase 4.4 executing canonical display-version stamp"
RELEASE_VERSION=""
[ -f "$HOME/.rsct/VERSION" ] && RELEASE_VERSION="$(tr -d '\r' < "$HOME/.rsct/VERSION" | head -1)"
# Semver guard: accept only digits-and-dots; anything else (empty / garbage) → skip.
case "$RELEASE_VERSION" in ''|*[!0-9.]*) RELEASE_VERSION="" ;; esac

if [ -z "$RELEASE_VERSION" ]; then
  echo "  display-version stamp: no readable numeric \$HOME/.rsct/VERSION — leaving version fields as-is"
else
  RSCT_JSON="$(pwd)/.rsct.json"
  CLAUDE_MD="$(pwd)/CLAUDE.md"
  # In-place value swaps — mirror the applied_at idiom (portable GNU/BSD). Each sed
  # keys on a DISTINCT anchor, so it can never touch RSCT_APP / RSCT_UNIVERSE or any
  # `v=` marker (the markers use `v=`, an equals sign; these anchors do not).
  stamp_version() { # $1=sed-pattern  $2=file
    case "$(uname -s)" in
      Darwin) sed -i '' -E "$1" "$2" ;;
      *)      sed -i    -E "$1" "$2" ;;
    esac
  }

  # (a) .rsct.json — "rsct_version": "X" (quoted value swap, like applied_at)
  if [ -f "$RSCT_JSON" ]; then
    stamp_version "s|(\"rsct_version\"[[:space:]]*:[[:space:]]*)\"[^\"]*\"|\1\"${RELEASE_VERSION}\"|" "$RSCT_JSON"
    if grep -q "\"rsct_version\"[[:space:]]*:[[:space:]]*\"${RELEASE_VERSION}\"" "$RSCT_JSON"; then
      echo "  .rsct.json rsct_version stamped → ${RELEASE_VERSION}"
    else
      echo "  ⚠ rsct_version stamp did not land in $RSCT_JSON — inspect manually" >&2
    fi
  fi

  # (b)+(c) CLAUDE.md — RSCT_VERSION marker + "Generated by RSCT Framework v…" line.
  # Each swaps only the numeric version token, leaving the rest of the line intact.
  if [ -f "$CLAUDE_MD" ] && grep -q "<!-- RSCT_VERSION:" "$CLAUDE_MD"; then
    stamp_version "s|(<!-- RSCT_VERSION:[[:space:]]*)[0-9][0-9.]*|\1${RELEASE_VERSION}|" "$CLAUDE_MD"
    stamp_version "s|(Generated by RSCT Framework v)[0-9][0-9.]*|\1${RELEASE_VERSION}|" "$CLAUDE_MD"
    if grep -q "<!-- RSCT_VERSION:[[:space:]]*${RELEASE_VERSION}" "$CLAUDE_MD"; then
      echo "  CLAUDE.md RSCT_VERSION + Generated-by stamped → ${RELEASE_VERSION}"
    else
      echo "  ⚠ CLAUDE.md version stamp did not land — inspect $CLAUDE_MD manually" >&2
    fi
  elif [ -f "$CLAUDE_MD" ]; then
    echo "  CLAUDE.md has no RSCT_VERSION header (a CLAUDE.md you wrote) — nothing to stamp, file left as it is"
  fi
fi
```

**Populate `secrets_extra_patterns[]` from `SENSITIVE_VARS` (MED-16):**

For each entry in `SENSITIVE_VARS` (Phase 1.8), generate an assignment regex
`<VAR_NAME>\\s*=\\s*\\S+` (CAP-42 → CAP-50, field-report C1 + audit F5: the bare
word-boundary `\\b<VAR_NAME>\\b` matched the name in prose, and the CAP-42 `[=:]`
form still matched doc prose like `APP_KEY: a chave`; the `=`-only form is
unambiguous and matches the `.env`/`*.properties` files vars are discovered
from) and **union** with the current `secrets_extra_patterns[]` in `.rsct.json`
— never replacing dev-written regexes. Any legacy `\\b<VAR_NAME>\\b` or CAP-42
`<VAR_NAME>\\s*[=:]\\s*\\S+` this run would regenerate is migrated to the `=`
form so re-runs converge instead of accumulating.

**Canonical bash — text-based merge into `secrets_extra_patterns[]`
(does NOT round-trip through `JSON.parse → JSON.stringify`, so the
rest of `.rsct.json` keeps its formatting byte-for-byte):**

> ▶ Run from a file (execution mandate, rule 6).

```bash
echo "  CHECKPOINT: Phase 4.4 executing canonical text-based secrets_extra_patterns merge"
node -e '
  const fs = require("fs");
  const path = process.argv[1];
  const vars = process.argv.slice(2);
  // Build the backslash literally via char code — keeps the source
  // robust against the surrounding shells eating "\\b" → "\b". The
  // file ends up containing the JSON-escaped form "\\b" which
  // JSON.parse decodes to "\b" (word boundary) at consumer time.
  const BS = String.fromCharCode(92);
  const wb = BS + "b";

  let txt;
  try { txt = fs.readFileSync(path, "utf8"); }
  catch (e) { console.error("WARN: .rsct.json unreadable, skipping secrets_extra_patterns wiring."); process.exit(0); }

  // Locate the secrets_extra_patterns array as TEXT — never JSON.parse the
  // whole file (that would force a JSON.stringify round-trip on write,
  // reformatting every other field).
  //
  // Two-step match: (1) regex finds the "secrets_extra_patterns": [ opener,
  // (2) a bracket-balanced walk locates the matching closing ]. Step 2 is
  // necessary because a naive `[\s\S]*?\]` would stop at the first `]`
  // inside a string literal (e.g., a custom pattern like "[a-z]+" contains
  // a literal `]`).
  const openerRe = /("secrets_extra_patterns"[ \t]*:[ \t]*)\[/;
  const m = txt.match(openerRe);
  if (!m) {
    console.error("WARN: secrets_extra_patterns array not found in .rsct.json — leaving file untouched.");
    process.exit(0);
  }
  const prefix = m[1];
  const openIdx = m.index + m[0].length - 1; // index of the [

  // Bracket-balanced walk: skip over any [ ] inside string literals.
  let i = openIdx + 1;
  let depth = 1;
  let inString = false;
  let escape = false;
  while (i < txt.length && depth > 0) {
    const c = txt[i];
    if (escape) { escape = false; }
    else if (c === BS) { escape = true; }
    else if (c === "\"") { inString = !inString; }
    else if (!inString) {
      if (c === "[") depth++;
      else if (c === "]") depth--;
    }
    i++;
  }
  if (depth !== 0) {
    console.error("WARN: secrets_extra_patterns array unbalanced — leaving file untouched.");
    process.exit(0);
  }
  const closeIdx = i - 1;          // index of matching ]
  const inner = txt.slice(openIdx + 1, closeIdx);
  const matchEnd = closeIdx + 1;   // end index of the full "key":[...] match

  // Parse existing entries from the inner array text (string literals only).
  // Build the regex via new RegExp + string concat so the BS construction is
  // applied at runtime (a regex literal would be parsed at load time, before
  // the BS var exists).
  //
  // CAP-20 escape-level fix: the capture group returns the RAW bytes between
  // the quotes (e.g. for "\\bJWT\\b" in the file, sm[1] = "\\bJWT\\b" — 4-byte
  // escape: \, \, b, J, W, T, \, \, b). The comparator below works in
  // decoded-byte space (wb + v + wb = "\bJWT\b" — 2-byte escape: \, b, ...).
  // Pre-v0.7.5 the array stored sm[1] raw, so every known VAR mis-compared as
  // "new" on every UPDATE re-run; the subsequent JSON.stringify(p) then
  // re-escaped each entry, doubling backslashes on disk into the corrupted
  // form "\\\\bJWT\\\\b" (which decodes to "\\bJWT\\b" — literal backslash +
  // "b", NOT a word boundary). Result: array grew 8 → 16 → 24 entries with
  // half corrupted, and the secret classifier silently stopped matching.
  // Cure: JSON-decode each string body on read so existing[] always holds raw
  // decoded bytes; write path then re-escapes uniformly via JSON.stringify().
  const strRe = new RegExp(
    "\"((?:[^\"" + BS + BS + "]|" + BS + BS + ".)*)\"",
    "g"
  );
  function decodeJsonStringBody(s) {
    try { return JSON.parse("\"" + s + "\""); }
    catch (e) { return s; }  // malformed body — leave raw; cure detector below will not match it
  }
  const decoded = [];
  let sm;
  while ((sm = strRe.exec(inner)) !== null) decoded.push(decodeJsonStringBody(sm[1]));

  // Cure entries left corrupted by the pre-v0.7.5 bug. In decoded-byte form a
  // corrupted entry is exactly "\\b<WORD>\\b" (3 bytes \,\,b at each end);
  // a correct one is "\b<WORD>\b" (2 bytes \,b at each end). The detector
  // only drops entries matching the EXACT corrupted shape with word-name
  // body — any custom dev-written pattern (e.g. "^[a-z]+$", "\.json",
  // "\bCUSTOM\b" word-boundary) is preserved verbatim.
  const CORRUPT_PREFIX = BS + BS + "b";  // 3 bytes: \, \, b
  let curedCount = 0;
  const existing = decoded.filter(p => {
    const isCorrupt = p.length >= 7 &&
      p.substring(0, 3) === CORRUPT_PREFIX &&
      p.substring(p.length - 3) === CORRUPT_PREFIX &&
      /^[A-Za-z0-9_]+$/.test(p.substring(3, p.length - 3));
    if (isCorrupt) curedCount++;
    return !isCorrupt;
  });

  // CAP-42 → CAP-50 → CAP-51 (field-report C1 + audit F5 + field-report F1):
  // generate an ASSIGNMENT regex `<VAR>\s*=\s*\S+`. History — the original bare
  // `\b<VAR>\b` matched the variable NAME anywhere (even prose), tripping INV-6
  // on the §E security note that merely LISTS the vars; the CAP-42 `[=:]` still
  // matched doc prose like "APP_KEY: a chave" (`:` is ambiguous — YAML
  // assignment vs a doc label); CAP-50 narrowed to `=` only (unambiguous, and
  // `.env`/`*.properties`/shell — the files SENSITIVE_VARS is discovered from —
  // use `=`). Real secret VALUES in `:`/YAML are still caught by lib/secrets.ts
  // value-shape (sk-, AKIA, PEM) + generic key-name patterns. Backslashes via
  // BS (String.fromCharCode(92)) so the shells do not eat `\s`/`\S` (#4 / CAP-20).
  //
  // CAP-51 (field-report F1): migrate legacy entries to the `=` form BY SHAPE,
  // independent of the SENSITIVE_VARS for this run. The pre-CAP-51 code migrated only
  // the vars rediscovered THIS run, so an entry whose var was not re-derived
  // (lives in .rsct.json but not re-scanned this run) stayed in its old
  // `[=:]`/bare shape forever and the array never converged. `legacyVarOf`
  // detects the two framework-GENERATED shapes — `\b<WORD>\b` (pre-CAP-42) and
  // `<WORD>\s*[=:]\s*\S+` (CAP-42), WORD = [A-Za-z0-9_]+ — and returns the var
  // name to rewrite to the canonical `=` form. Dev-written regexes (`^custom.*$`,
  // `\.env`, …) match neither shape and are preserved verbatim. A future
  // canonical change is just one more clause in `legacyVarOf` (scalability).
  const ATTR = BS + "s*=" + BS + "s*" + BS + "S+";           // \s*=\s*\S+ (canonical)
  const CAP42_SUFFIX = BS + "s*[=:]" + BS + "s*" + BS + "S+"; // \s*[=:]\s*\S+ (legacy shape)
  const isWord = (s) => s.length > 0 && /^[A-Za-z0-9_]+$/.test(s);
  const legacyVarOf = (p) => {
    if (p.startsWith(wb) && p.endsWith(wb)) {                 // \bWORD\b
      const w = p.slice(wb.length, p.length - wb.length);
      if (isWord(w)) return w;
    }
    if (p.endsWith(CAP42_SUFFIX)) {                           // WORD\s*[=:]\s*\S+
      const w = p.slice(0, p.length - CAP42_SUFFIX.length);
      if (isWord(w)) return w;
    }
    return null;
  };

  const result = [];
  const seen = new Set();
  let migrated = 0;
  for (const p of existing) {              // migrate every legacy SHAPE, then dedup
    const w = legacyVarOf(p);
    const neu = w !== null ? w + ATTR : p;
    if (neu !== p) migrated++;
    if (!seen.has(neu)) { seen.add(neu); result.push(neu); }
  }
  const added = [];
  for (const v of vars) {                  // union the SENSITIVE_VARS for this run
    if (!v || /[^A-Za-z0-9_]/.test(v)) continue;  // skip names with regex-unsafe chars
    const re = v + ATTR;
    if (!seen.has(re)) { seen.add(re); result.push(re); added.push(re); }
  }
  if (added.length === 0 && curedCount === 0 && migrated === 0) {
    console.log("  secrets_extra_patterns already converged — no-op");
    process.exit(0);
  }

  // Re-render the array preserving the format style observed in `inner`.
  const isEmpty     = inner.trim() === "";
  const isMultiline = inner.includes("\n");
  let rendered;
  if (isMultiline || isEmpty) {
    // Multi-line layout (preferred when adding entries): two-space indent.
    rendered = "[\n    " +
      result.map(p => JSON.stringify(p)).join(",\n    ") +
      "\n  ]";
  } else {
    // Keep the single-line layout the dev had.
    rendered = "[" + result.map(p => JSON.stringify(p)).join(", ") + "]";
  }

  // Splice only the matched region; every byte outside the array is preserved.
  const before = txt.slice(0, m.index);
  const after  = txt.slice(matchEnd);
  fs.writeFileSync(path, before + prefix + rendered + after, "utf8");
  const parts = [];
  if (curedCount > 0) parts.push("cured " + curedCount + " corrupted entries (CAP-20)");
  if (migrated > 0) parts.push("migrated " + migrated + " legacy entries to the `=` assignment form by shape (CAP-51)");
  if (added.length > 0) parts.push("added " + added.length + " secrets_extra_patterns entries: " + added.join(", "));
  console.log("  " + parts.join("; "));
' "$(pwd)/.rsct.json" $SENSITIVE_VARS
```

Idempotency: re-running on a project where `secrets_extra_patterns[]`
already contains every generated regex prints `no-op` and does not
rewrite `.rsct.json`. Vars with regex-unsafe characters (anything
outside `A-Za-z0-9_`) are skipped — those should be added by the dev
manually with the escape they want.

CAP-20 backward compat: projects that ran pre-v0.7.5 setup on a
`.rsct.json` with populated `secrets_extra_patterns[]` accumulated
corrupted entries of shape `"\\\\b<WORD>\\\\b"` (literal backslash +
`b`, not a word boundary). v0.7.5+ auto-detects and drops those on
next setup run, logging `cured N corrupted entries (CAP-20)`. The
detector only matches the exact corrupted shape with a `[A-Za-z0-9_]+`
body — any dev-authored custom pattern is preserved verbatim.

**Why this block uses Node instead of pure `sed`:** the array element
boundaries inside a JSON `[...]` block aren't reliably matched by
POSIX BRE (you would need to count quoted strings across whitespace).
Node here is **read+regex+text-splice only** — it never calls
`JSON.parse` on the whole file or `JSON.stringify` on the whole object.
The rest of `.rsct.json` keeps its formatting byte-for-byte.

**Why `String.fromCharCode(92)` instead of `"\\b"`:** when this snippet
is invoked via `bash -c '...'` or even single-quoted `node -e '...'`,
some shells (Git Bash on Windows, certain cygwin-on-msys configurations)
collapse `\\` to `\`. A bare `\b` inside a JS double-quoted string then
parses as a backspace control character (0x08), and the resulting JSON
file stores a real backspace instead of `\b`. Consumers reading the
file get `VAR` and never match anything. Building the
backslash from char code 92 keeps the source byte stream identical
across every shell.

### 4.4b — `.gitignore` patterns for plan tracking

Plan tracking files (`plan_<slug>.md` and `progress_<slug>.md`) are
**branch-local** by §B item 6 — they must never reach `main`/`test`.
`spec_<slug>.md` is treated as an **accepted alias of `plan_<slug>.md`**
(a dev may name the artefact "spec" instead of "plan"; same gitignore
rule, same NEVER-on-protected guarantee) — **unless** the
`plan_file_retention` toggle in `.rsct.json` is `documented`, in which case
`spec_<slug>.md` is **tracked at the project root** (versioned as durable
design docs) and is therefore excluded from / removed out of the ignore
block; `progress_<slug>.md` stays branch-local either way. The block also ignores the
RSCT runtime-state files and, root-anchored, the framework source clone
(`/rsct-framework/`) in case it is cloned INTO the project — a
team-safety rule so the clone never travels with the project repo.
Setup adds a marker-wrapped block to the project's `.gitignore` so
`/rsct-uninstall` can excise it cleanly later.

**State shared by the whole repository.** In a linked git worktree, a monorepo
package, or a project inside another repository, `rsct-mcp` keeps `audit.log`,
`approvals-seen.json` and the audit-prune files under `reports/` in the `.rsct/`
folder of the repository (the main worktree, or the repository root), which this
project-relative block does not reach. Since 2.20.0 the server writes a
`.rsct/.gitignore` there the first time it writes one of those files. It lists exactly
those files and the ignore file itself, never `*`, so nothing else in that folder is
hidden from git. The auditor's records and frozen plans (#166) live in `.rsct/auditor/`
of that same repository; the server writes a `.gitignore` holding `*` inside that
folder before its first file, and this block lists it too for a project at the root of
its repository. Setup writes
nothing there. Files that an older version left
committed in that repository stay tracked until you run `git rm --cached` on them (the
2.20.0 migration note in `CHANGELOG.md` has the command).

> ▶ Run from a file (execution mandate, rule 6).

```bash
echo "  CHECKPOINT: Phase 4.4b executing canonical .gitignore RSCT block install"
GITIGNORE="$(pwd)/.gitignore"
BEGIN_MARKER="# RSCT-BEGIN v=1.0.0 source=01-setup.md/4.4b"
END_MARKER="# RSCT-END"
PATTERN_BLOCK=$(cat <<EOF

$BEGIN_MARKER
# RSCT plan tracking — branch-local files, NEVER track on main/test
# spec_*.md is an accepted alias of plan_*.md (same rule, same intent).
# plan_/progress_ are never committed — they are branch-local working state.
# Under plan_file_retention=documented, spec_<slug>.md is the tracked artifact
# and this block drops its ignore line. Verify before any merge to main/test.
plan_*.md
progress_*.md
spec_*.md

# RSCT runtime state — local per-machine forensic + anti-replay store.
# These files are mutated by every \`mcp__rsct__rsct_request_commit/_push/_merge\`
# call. Tracking them means every commit produces a new diff on the very
# files that record the commit, an infinite loop. Each developer's clone
# keeps its own audit/anti-replay state.
.rsct/audit.log
.rsct/approvals-seen.json
.rsct/phase-state.json
.rsct/phase-state.lock
.rsct/reports/
.rsct/auditor/

# RSCT framework source clone — if the framework repo is cloned INTO the
# project (a top-level "rsct-framework" dir) to invoke its prompts, ignore it
# so it never travels with the project repo. Root-anchored: a clone living
# elsewhere (e.g. under your home dir) is untouched.
/rsct-framework/

# Per-developer Claude Code settings. Phase 4.V.c2 writes the project's MCP
# approval here (enabledMcpjsonServers), and the host writes its own choices to
# the same file. It is machine-local by definition — approving a server on YOUR
# machine is not a decision to share — so it must never travel with the repo.
# The shared .claude/settings.json (the RSCT hooks) stays trackable.
.claude/settings.local.json
$END_MARKER
EOF
)

# plan-lifecycle-v2 toggle — read plan_file_retention from .rsct.json (written
# in Phase 4.4). 'documented' TRACKS spec_<slug>.md at the project root, so it
# must NOT be in the ignore block; absent / 'ephemeral' = default (spec_ ignored
# — today's behavior). ERE only + tr -d CR + ${:-default}; NEVER grep -iF
# (anti-pattern #7 — SIGABRT on Git Bash).
PLAN_FILE_RETENTION="$(grep -E '"plan_file_retention"' "$(pwd)/.rsct.json" 2>/dev/null \
  | sed -E 's/.*"plan_file_retention"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' \
  | tr -d '\r' | head -1)"
PLAN_FILE_RETENTION="${PLAN_FILE_RETENTION:-ephemeral}"
# In documented mode, drop the spec_*.md IGNORE line from the FRESH block (exact
# match; PATTERN_BLOCK is in-memory LF, so no CRLF handling needed here).
if [ "$PLAN_FILE_RETENTION" = "documented" ]; then
  PATTERN_BLOCK="$(printf '%s\n' "$PATTERN_BLOCK" | awk '$0!="spec_*.md"')"
fi

HAS_NEW_BLOCK="no"
HAS_LEGACY_BLOCK="no"
if [ -f "$GITIGNORE" ]; then
  grep -qF "$BEGIN_MARKER" "$GITIGNORE" 2>/dev/null && HAS_NEW_BLOCK="yes"
  # Legacy detection: pre-marker installs wrote the patterns without a
  # BEGIN/END pair. The plan_*.md line is the only stable marker we can
  # match safely.
  if [ "$HAS_NEW_BLOCK" = "no" ] && \
     grep -q "^plan_\*\.md" "$GITIGNORE" 2>/dev/null; then
    HAS_LEGACY_BLOCK="yes"
  fi
fi

if [ "$HAS_NEW_BLOCK" = "yes" ]; then
  # CAP-16 backfill: a pre-v0.7.0 RSCT block was idempotent ONLY on
  # BEGIN-marker presence — meaning new pattern lines added to the
  # canonical block (like spec_*.md in v0.7.0) never reached projects
  # set up before the new line shipped. The backfill below scans
  # individual pattern lines and inserts the ones missing, keeping
  # marker idempotency intact (BEGIN/END are not rewritten).
  if [ "$PLAN_FILE_RETENTION" != "documented" ] && ! grep -qF "spec_*.md" "$GITIGNORE"; then
    # POSIX awk: append spec_*.md right after the first progress_*.md line.
    # Tempfile + mv keeps the operation atomic in case awk fails mid-stream.
    #
    # `tr -d '\r'` normalizes CRLF → LF before awk so the `/^progress_\*\.md$/`
    # match works on Windows projects with `core.autocrlf=true` (where
    # `.gitignore` lives as `progress_*.md\r\n` on disk and the awk `$`
    # anchor would otherwise refuse to match, silently leaving the
    # backfill as a no-op while still printing the "added" log line
    # — CAP-16 follow-up after v0.7.1 shipped without this).
    # The output is written in LF; `git autocrlf` re-applies CRLF on
    # the next checkout if the dev configured it that way.
    tr -d '\r' < "$GITIGNORE" \
      | awk '/^progress_\*\.md$/{print; print "spec_*.md"; next} 1' \
      > "${GITIGNORE}.tmp" && mv "${GITIGNORE}.tmp" "$GITIGNORE"

    # Sanity check: confirm the line landed; surface a vocal error if not
    # so a future CRLF-like edge case never falls back to silent no-op.
    if grep -qF "spec_*.md" "$GITIGNORE"; then
      echo "  CAP-16 backfill: added spec_*.md alias to existing RSCT .gitignore block"
    else
      echo "  ⚠ CAP-16 backfill: spec_*.md insertion did not land — inspect $GITIGNORE manually" >&2
    fi
  fi
  # plan-lifecycle-v2 (documented mode): if the block still carries the spec_*.md
  # IGNORE line (an ephemeral→documented switch on an existing install), REMOVE it
  # so spec_<slug>.md becomes trackable at the project root. Scoped strictly
  # BETWEEN the BEGIN/END markers via exact-string awk ($0=="spec_*.md") so a
  # dev's own spec_*.md line OUTSIDE the RSCT block is never touched. CRLF-safe.
  # The reverse switch (documented→ephemeral) does NOT self-heal today: the CAP-16
  # backfill above is gated on an unanchored `grep -qF "spec_*.md"`, and the comment
  # this block emits carries that literal, so the guard is always true and the
  # backfill never fires. Tracked separately — not fixed here.
  if [ "$PLAN_FILE_RETENTION" = "documented" ] \
     && tr -d '\r' < "$GITIGNORE" | awk -v b="$BEGIN_MARKER" -v e="$END_MARKER" \
          '$0==b{inblk=1} inblk && $0=="spec_*.md"{f=1} $0==e{inblk=0} END{exit f?0:1}'; then
    tr -d '\r' < "$GITIGNORE" \
      | awk -v b="$BEGIN_MARKER" -v e="$END_MARKER" \
          '$0==b{inblk=1} $0==e{inblk=0} !(inblk && $0=="spec_*.md"){print}' \
      > "${GITIGNORE}.tmp" && mv "${GITIGNORE}.tmp" "$GITIGNORE"
    # Block-scoped sanity: confirm spec_*.md is absent INSIDE the block (a dev
    # line OUTSIDE must not trigger a false error).
    if tr -d '\r' < "$GITIGNORE" | awk -v b="$BEGIN_MARKER" -v e="$END_MARKER" \
         '$0==b{inblk=1} inblk && $0=="spec_*.md"{f=1} $0==e{inblk=0} END{exit f?1:0}'; then
      echo "  plan_file_retention=documented: removed spec_*.md from the RSCT .gitignore block (spec_ now trackable)"
    else
      echo "  ⚠ documented mode: spec_*.md removal did not land — inspect $GITIGNORE manually" >&2
    fi
  fi
  # #51 cleanup: blocks written before this release carry a comment telling the dev
  # to `git add --force` plan_/progress_ — advice the framework no longer gives,
  # because force-adding is precisely what defeats the ignore rule it sits under.
  # Remove those three lines when they are still verbatim as shipped. Same shape as
  # the documented-mode removal above: block-scoped, exact-string awk (never a
  # regex, so the backtick and the `*` in the text stay inert), CRLF-safe,
  # tempfile + mv. Removal only — the "NEVER track on main/test" line the block
  # opens with carries the invariant, so nothing is inserted in its place and the
  # markers are never rewritten.
  #
  # Detection demands the END marker AND all THREE lines verbatim inside the block.
  # Both conditions are load-bearing. Anchoring on L1 alone would delete the two
  # lines a dev did NOT edit and leave the one they did as an orphaned sentence
  # fragment — the opposite of "we do not touch text the dev has taken over". And
  # without an END marker `inblk` never clears, so the removal would run to EOF and
  # could take an identical line out of the dev's own content below the block.
  FORCE_L1='# Use `git add --force plan_<slug>.md progress_<slug>.md` (or spec_*) to'
  FORCE_L2='# commit on feature branches. Verify they are absent before any merge to'
  FORCE_L3='# main/test.'
  if grep -qF "$END_MARKER" "$GITIGNORE" \
     && tr -d '\r' < "$GITIGNORE" \
        | awk -v b="$BEGIN_MARKER" -v e="$END_MARKER" \
              -v l1="$FORCE_L1" -v l2="$FORCE_L2" -v l3="$FORCE_L3" \
            '$0==b{inblk=1} inblk && $0==l1{f1=1} inblk && $0==l2{f2=1}
             inblk && $0==l3{f3=1} $0==e{inblk=0} END{exit (f1 && f2 && f3)?0:1}'; then
    tr -d '\r' < "$GITIGNORE" \
      | awk -v b="$BEGIN_MARKER" -v e="$END_MARKER" \
            -v l1="$FORCE_L1" -v l2="$FORCE_L2" -v l3="$FORCE_L3" \
          '$0==b{inblk=1} $0==e{inblk=0} !(inblk && ($0==l1 || $0==l2 || $0==l3)){print}' \
      > "${GITIGNORE}.tmp" && mv "${GITIGNORE}.tmp" "$GITIGNORE"
    # Block-scoped sanity: the anchor line must be gone from INSIDE the block.
    if tr -d '\r' < "$GITIGNORE" | awk -v b="$BEGIN_MARKER" -v e="$END_MARKER" -v l1="$FORCE_L1" \
         '$0==b{inblk=1} inblk && $0==l1{f=1} $0==e{inblk=0} END{exit f?1:0}'; then
      echo "  #51 cleanup: removed the stale 'git add --force' advice from the RSCT .gitignore block"
    else
      echo "  ⚠ #51 cleanup: --force comment removal did not land — inspect $GITIGNORE manually" >&2
    fi
  fi
  # CAP-25 backfill: pre-v0.7.7 RSCT blocks did not list .rsct/phase-state.json,
  # so the M3 phase machine (rsct_phase_*_start/_complete) was writing an
  # untracked file that appeared in `git status` on every run. Same backfill
  # idiom as CAP-16 / spec_*.md: append after .rsct/approvals-seen.json
  # (the last existing .rsct/ line in the canonical block) when missing.
  if ! grep -qF ".rsct/phase-state.json" "$GITIGNORE"; then
    tr -d '\r' < "$GITIGNORE" \
      | awk '/^\.rsct\/approvals-seen\.json$/{print; print ".rsct/phase-state.json"; next} 1' \
      > "${GITIGNORE}.tmp" && mv "${GITIGNORE}.tmp" "$GITIGNORE"

    if grep -qF ".rsct/phase-state.json" "$GITIGNORE"; then
      echo "  CAP-25 backfill: added .rsct/phase-state.json to existing RSCT .gitignore block"
    else
      echo "  ⚠ CAP-25 backfill: .rsct/phase-state.json insertion did not land — inspect $GITIGNORE manually" >&2
    fi
  fi
  # CAP-25 (extension): .rsct/phase-state.lock is the advisory lock the M3
  # writer uses to serialize writes to phase-state.json. Normally released
  # at the end of each write; if a process crashes mid-write, the stale
  # lock can persist briefly. Ignoring keeps `git status` clean even in
  # that crash-recovery window.
  if ! grep -qF ".rsct/phase-state.lock" "$GITIGNORE"; then
    tr -d '\r' < "$GITIGNORE" \
      | awk '/^\.rsct\/phase-state\.json$/{print; print ".rsct/phase-state.lock"; next} 1' \
      > "${GITIGNORE}.tmp" && mv "${GITIGNORE}.tmp" "$GITIGNORE"

    if grep -qF ".rsct/phase-state.lock" "$GITIGNORE"; then
      echo "  CAP-25 backfill: added .rsct/phase-state.lock to existing RSCT .gitignore block"
    else
      echo "  ⚠ CAP-25 backfill: .rsct/phase-state.lock insertion did not land — inspect $GITIGNORE manually" >&2
    fi
  fi
  if ! tr -d '\r' < "$GITIGNORE" \
       | awk '$0==".rsct/reports/"{f=1} END{exit f?0:1}'; then
    tr -d '\r' < "$GITIGNORE" \
      | awk -v b="$BEGIN_MARKER" -v e="$END_MARKER" \
          '$0==b{inblk=1} $0==e{inblk=0} {print}
           inblk && $0==".rsct/phase-state.lock" && !done {print ".rsct/reports/"; done=1}' \
      > "${GITIGNORE}.tmp" && mv "${GITIGNORE}.tmp" "$GITIGNORE"
    if tr -d '\r' < "$GITIGNORE" \
       | awk -v b="$BEGIN_MARKER" -v e="$END_MARKER" \
           '$0==b{inblk=1} inblk && $0==".rsct/reports/"{f=1} $0==e{inblk=0} END{exit f?0:1}'; then
      echo "  #62 backfill: added .rsct/reports/ to existing RSCT .gitignore block"
    else
      echo "  ⚠ #62 backfill: .rsct/reports/ insertion did not land — inspect $GITIGNORE manually" >&2
    fi
  fi
  # framework-clone backfill: pre-1.1.x RSCT blocks did not list /rsct-framework/
  # (the framework source clone, root-anchored). Deterministic team-safety rule —
  # a clone committed into the project repo would travel to the whole team. Same
  # backfill idiom as CAP-16/CAP-25: append after .rsct/phase-state.lock (the last
  # runtime-state line — guaranteed present because the CAP-25 lock clause just
  # ran) when missing, so existing installs ignore a top-level clone on re-run.
  if ! grep -qF "/rsct-framework/" "$GITIGNORE"; then
    tr -d '\r' < "$GITIGNORE" \
      | awk '/^\.rsct\/phase-state\.lock$/{print; print "/rsct-framework/"; next} 1' \
      > "${GITIGNORE}.tmp" && mv "${GITIGNORE}.tmp" "$GITIGNORE"

    if grep -qF "/rsct-framework/" "$GITIGNORE"; then
      echo "  backfill: added /rsct-framework/ (framework clone) to existing RSCT .gitignore block"
    else
      echo "  ⚠ backfill: /rsct-framework/ insertion did not land — inspect $GITIGNORE manually" >&2
    fi
  fi
  # #73 backfill: .claude/settings.local.json. Phase 4.V.c2 now writes the
  # project's MCP approval into that file, so a project whose block predates
  # this release would show it as an untracked file in `git status` on the
  # first project-scope run — the exact git-visible mutation this issue
  # refuses to make.
  #
  # ASYMMETRIC ON PURPOSE: the guard is WHOLE-FILE, the splice is BLOCK-SCOPED.
  # They answer two different questions and scoping both the same way is wrong
  # in one direction or the other.
  #
  #   guard  — "is this path already ignored?" That is a property of the FILE.
  #            Block-scoped, it answers "no" for a dev who wrote the line in
  #            their own section, and we then add a SECOND copy: git dedups it
  #            silently, so nothing breaks and nobody notices, but we mutated a
  #            tracked file to no effect. This clause exists precisely to avoid
  #            git-visible churn, so producing some is self-defeating.
  #   splice — "where must OUR line go?" That is a property of the BLOCK. It
  #            must land between the markers or /rsct-uninstall, which excises
  #            only that range, can never remove it. The anchor is
  #            `/rsct-framework/`, and unlike `.rsct/phase-state.lock` that is a
  #            line the README actively tells developers to add by hand — so an
  #            UNSCOPED anchor would splice into the dev's own section on
  #            exactly the projects this clause is meant to repair.
  #
  # Exact-line match (`$0==`), not `grep -qF`: a substring test also matches a
  # commented-out `# .claude/settings.local.json`, and would skip the insert for
  # a path that is not actually ignored.
  #
  # Consequence, and it is the correct one: when the dev already ignores it
  # themselves, the RSCT block does NOT get the line and /rsct-uninstall leaves
  # theirs alone. Their rule, their file.
  #
  # `!done` makes a duplicated anchor insert once instead of twice.
  #
  # CRLF: `tr -d '\r'` on the way in, LF on the way out — the same normalising
  # behaviour as the five sibling clauses. An attempt to PRESERVE the endings
  # here (strip the CR for the comparison, re-append it to the inserted lines)
  # was written and then removed, because it cannot work:
  #
  #   $ printf 'a\r\nb\r\n' | awk '{print}' | od -c   ->   a \n b \n
  #   $ awk '{print length($0)}'                      ->   1
  #
  # MSYS gawk (and sed) on Git Bash open files in TEXT MODE and drop the CR
  # before the script ever sees `$0`, so the CR is gone with or without the
  # `tr`. On Linux/macOS awk reads binary and would see it — which makes a
  # preserve-the-CR script behave DIFFERENTLY per platform, the exact class
  # CLAUDE.md's cross-OS section exists to prevent. Normalising explicitly is
  # uniform on all three. Recorded here so nobody re-attempts it.
  if ! tr -d '\r' < "$GITIGNORE" \
       | awk '$0==".claude/settings.local.json"{f=1} END{exit f?0:1}'; then
    tr -d '\r' < "$GITIGNORE" \
      | awk -v b="$BEGIN_MARKER" -v e="$END_MARKER" \
          '$0==b{inblk=1} $0==e{inblk=0} {print}
           inblk && $0=="/rsct-framework/" && !done {print ""; print ".claude/settings.local.json"; done=1}' \
      > "${GITIGNORE}.tmp" && mv "${GITIGNORE}.tmp" "$GITIGNORE"

    # Block-scoped sanity: the line must be INSIDE the markers, not merely
    # somewhere in the file (anti-pattern: a post-check weaker than the splice).
    if tr -d '\r' < "$GITIGNORE" \
       | awk -v b="$BEGIN_MARKER" -v e="$END_MARKER" \
           '$0==b{inblk=1} inblk && $0==".claude/settings.local.json"{f=1} $0==e{inblk=0} END{exit f?0:1}'; then
      echo "  #73 backfill: added .claude/settings.local.json to existing RSCT .gitignore block"
    else
      echo "  ⚠ #73 backfill: .claude/settings.local.json insertion did not land — inspect $GITIGNORE manually" >&2
    fi
  fi
  if ! tr -d '\r' < "$GITIGNORE" \
       | awk '$0==".rsct/auditor/"{f=1} END{exit f?0:1}'; then
    tr -d '\r' < "$GITIGNORE" > "${GITIGNORE}.lf"
    awk -v b="$BEGIN_MARKER" -v e="$END_MARKER" \
        'NR==FNR { if ($0==b) inblk=1; if ($0==e) inblk=0; if (inblk && substr($0,1,6)==".rsct/") last=FNR; next }
         { print } FNR==last { print ".rsct/auditor/" }' "${GITIGNORE}.lf" "${GITIGNORE}.lf" \
      > "${GITIGNORE}.tmp" && mv "${GITIGNORE}.tmp" "$GITIGNORE"
    rm -f "${GITIGNORE}.lf"
    if tr -d '\r' < "$GITIGNORE" \
       | awk -v b="$BEGIN_MARKER" -v e="$END_MARKER" \
           '$0==b{inblk=1} inblk && $0==".rsct/auditor/"{f=1} $0==e{inblk=0} END{exit f?0:1}'; then
      echo "  #166 backfill: added .rsct/auditor/ to existing RSCT .gitignore block"
    else
      echo "  ⚠ #166 backfill: .rsct/auditor/ insertion did not land — inspect $GITIGNORE manually" >&2
    fi
  fi
elif [ "$HAS_LEGACY_BLOCK" = "yes" ]; then
  echo "  ⚠ .gitignore has a pre-marker plan-tracking block."
  echo "    /rsct-uninstall will NOT auto-remove it (no markers to scan)."
  echo "    Either delete those lines manually OR replace them with the"
  echo "    new marker-wrapped block (see 4.4b in prompts/01-setup.md)."
elif [ ! -f "$GITIGNORE" ]; then
  echo "$PATTERN_BLOCK" > "$GITIGNORE"
else
  echo "$PATTERN_BLOCK" >> "$GITIGNORE"
fi
```

Idempotency: re-running setup does NOT duplicate the block. The grep
checks for the `RSCT-BEGIN` line as marker. A pre-marker (legacy) block
is detected separately so the dev is warned but the new block is NOT
added on top — that would produce a duplicate patterns list.

**`.mcp.json` marker convention.** As of CAP-48, setup **does** edit
`.mcp.json` — but ONLY when the dev chose project scope at install time
(`$HOME/.rsct/mcp-scope` = `project`); see Phase 4.V.c2. The convention:
identify the rsct entry by its server name (`"rsct"` key under
`"mcpServers"`) — JSON does not accept inline comment markers, so the
entry name IS the marker. `/rsct-uninstall` scrubs by that key, never by
name pattern, preserving any other servers the dev added.

### 4.4c — Conduct rules §I–§M (switched on or off)

§I–§M are the developer's conduct rules (#129). `.rsct.json` `conduct_rules_off` lists the
ones switched off; `[]` means all on. This block is the **only** step that adds or removes
§I–§M in CLAUDE.md (4.3b keeps their bodies current) and the only writer of that key, in
every path: setup runs it here on every run, and §0 item 10 runs it from the chat when the
developer asks to switch a rule.

- `CONDUCT_RULES_OFF` is the whole new off-list: ids among `I J K L M` (`J M`), or `none`
  for all on. Unset or empty keeps the stored list (absent = all on). Any other id stops the
  block with nothing changed — the switch can never remove §0 or §A–§H.
- Without `CONDUCT_APPLY=1` it only prints what it would change (Phase 3 and the chat
  restatement use that). In this phase run it with `CONDUCT_APPLY=1`, and with
  `CONDUCT_RULES_OFF` set to the Phase 3 answer when the question was asked.
- It stops with nothing changed when CLAUDE.md or `.rsct.json` is missing or a symbolic
  link, when a stored value is not a list of those ids, when the RSCT section markers are
  malformed, or when a rule to add is not in `~/.rsct/rules/`. Setup reports the stop and
  goes on; nothing else depends on this block.
- A section switched on is placed after the nearest earlier RSCT section in the order
  §0 §B §A §C … §H §I … §M, with the line ending of the line it follows, and carries the same
  `sha256-body` that 4.3b computes, so 4.3b keeps it up to date on later runs. A section
  switched off is removed whole, with the blank line before it; when its body was edited
  after install the block says so first, because the edit goes with it. A section whose
  `source=` is not exactly framework text (`inserted`, `migrated-from-ptbr`) — another value,
  none, or more than one — holds the developer's own text: switching it off stops the block,
  the developer edits it by hand and then asks for the switch again. Each line
  keeps its own line ending; a CLAUDE.md that is not valid UTF-8 text stops the block.
  CLAUDE.md is written first and `.rsct.json` last, and both are checked after writing.

> ▶ Run from a file (execution mandate, rule 6).

```bash
echo "  CHECKPOINT: Phase 4.4c executing canonical conduct-rules switch"
CLAUDE_MD="$(pwd)/CLAUDE.md"
RSCT_JSON="$(pwd)/.rsct.json"
RULES_DIR="$HOME/.rsct/rules"
CONDUCT_RULES_OFF="${CONDUCT_RULES_OFF:-keep}"
CONDUCT_APPLY="${CONDUCT_APPLY:-0}"
CONDUCT_RULES="I|I-critical-review.md
J|J-short-answers.md
K|K-questions-in-chat.md
L|L-verify-before-claiming.md
M|M-rsct-reference.md"

sha256_compute() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 | awk '{print $1}'
  else openssl dgst -sha256 | awk '{print $NF}'; fi
}
canon_body() {
  tr -d '\r' | awk '{ n++; L[n] = $0 } END { while (n > 0 && L[n] == "") n--; for (k = 1; k <= n; k++) print L[k] }'
}
section_body() {
  awk -v b="<!-- RSCT-§$1-BEGIN" -v e="<!-- RSCT-§$1-END" \
    'index($0,b)==1 {f=1; next} f && index($0,e)==1 {f=0; next} f' "$CLAUDE_MD" | canon_body
}
rule_path() {
  printf '%s/%s\n' "$RULES_DIR" "$(printf '%s\n' "$CONDUCT_RULES" | awk -F'|' -v id="$1" '$1 == id { print $2 }')"
}

config_js() {
  node -e '
  var fs = require("fs");
  var mode = process.argv[1], f = process.argv[2];
  var want = (process.argv[3] || "").split(" ").filter(Boolean);
  var ok = ["I", "J", "K", "L", "M"];
  var s;
  try { s = fs.readFileSync(f, "utf8"); } catch (e) { console.log("invalid: .rsct.json cannot be read"); process.exit(mode === "read" ? 0 : 3); }
  if (s.charCodeAt(0) === 65279) s = s.slice(1);
  var j;
  try { j = JSON.parse(s); } catch (e) { console.log("invalid: .rsct.json is not valid JSON"); process.exit(mode === "read" ? 0 : 3); }
  if (mode === "read") {
    if (!j || typeof j !== "object" || Array.isArray(j)) { console.log("invalid: .rsct.json is not an object"); process.exit(0); }
    if (!Object.prototype.hasOwnProperty.call(j, "conduct_rules_off")) { console.log("absent"); process.exit(0); }
    var v = j.conduct_rules_off;
    if (!Array.isArray(v) || v.some(function (x) { return ok.indexOf(x) < 0; })) { console.log("invalid: conduct_rules_off must be a list of ids among I J K L M"); process.exit(0); }
    var ids = ok.filter(function (x) { return v.indexOf(x) >= 0; });
    console.log("list" + (ids.length ? " " + ids.join(" ") : ""));
    process.exit(0);
  }
  if (j && Array.isArray(j.conduct_rules_off) && j.conduct_rules_off.slice().sort().join(" ") === want.join(" ")) { console.log("same"); process.exit(0); }
  var value = "[" + want.map(function (x) { return "\"" + x + "\""; }).join(", ") + "]";
  var cur = s.match(/"conduct_rules_off"[ \t\r\n]*:[ \t\r\n]*\[[^\]]*\]/);
  var out;
  if (cur) {
    out = s.slice(0, cur.index) + "\"conduct_rules_off\": " + value + s.slice(cur.index + cur[0].length);
  } else if (/"conduct_rules_off"[ \t\r\n]*:/.test(s)) {
    console.log("conduct_rules_off is not a list"); process.exit(3);
  } else {
    var m = s.match(/^([ \t\r\n]*\{[ \t\r\n]*)/);
    if (!m) { console.log("root object not found"); process.exit(3); }
    var eol = /\r\n/.test(s) ? "\r\n" : "\n";
    var at = m[0].length;
    var indent = m[0].match(/\n([ \t]*)$/);
    var sep = (s.charAt(at) === "}") ? "" : (indent ? "," + eol + indent[1] : ", ");
    out = s.slice(0, at) + "\"conduct_rules_off\": " + value + sep + s.slice(at);
  }
  var back;
  try { back = JSON.parse(out).conduct_rules_off; } catch (e) { console.log("the change would make .rsct.json invalid JSON"); process.exit(3); }
  if (!Array.isArray(back) || back.join(" ") !== want.join(" ")) { console.log("the value read back is not the one written (a second or nested conduct_rules_off key?)"); process.exit(3); }
  if (mode === "write") { fs.writeFileSync(f, out, "utf8"); console.log("changed"); }
  ' "$@"
}

claude_js() {
  node -e '
  var fs = require("fs");
  var S = String.fromCharCode(167);
  var mode = process.argv[1], file = process.argv[2], id = process.argv[3], sha = process.argv[4];
  var order = ["0", "B", "A", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M"];
  var buf = fs.readFileSync(file);
  var raw = buf.toString("utf8");
  if (Buffer.compare(Buffer.from(raw, "utf8"), buf) !== 0) { console.log("notutf8"); process.exit(mode === "scan" ? 0 : 3); }
  var bom = raw.charCodeAt(0) === 65279 ? raw.charAt(0) : "";
  var lines = raw.slice(bom.length).match(/[^\n]*\n|[^\n]+$/g) || [];
  var at = {}, open = null, bad = "", last = -1;
  for (var i = 0; i < lines.length && !bad; i++) {
    for (var k = 0; k < order.length; k++) {
      var x = order[k];
      if (lines[i].indexOf("<!-- RSCT-" + S + x + "-BEGIN") === 0) {
        if (open !== null) { bad = "BEGIN of " + S + x + " inside " + S + open + " at line " + (i + 1); }
        else if (at[x]) { bad = "a second " + S + x + " section at line " + (i + 1); }
        else { open = x; at[x] = { b: i }; }
      } else if (lines[i].indexOf("<!-- RSCT-" + S + x + "-END") === 0) {
        if (open !== x) { bad = "END of " + S + x + " with no BEGIN at line " + (i + 1); }
        else { at[x].e = i; open = null; last = i; }
      }
    }
  }
  if (!bad && open !== null) bad = "BEGIN of " + S + open + " never closed";
  if (bad) { console.log("malformed " + bad); process.exit(mode === "scan" ? 0 : 3); }
  var source = function (y) {
    var all = lines[at[y].b].replace(/\r?\n$/, "").match(/ source=\S*/g) || [];
    return all.length === 1 ? all[0].slice(8) : (all.length > 1 ? "several" : "");
  };
  var framework = function (y) { return source(y) === "inserted" || source(y) === "migrated-from-ptbr"; };
  if (mode === "scan") {
    if (last < 0) { console.log("none"); process.exit(0); }
    var found = order.filter(function (y) { return at[y]; });
    console.log("ok " + found.join(" "));
    found.forEach(function (y) { console.log("src " + y + " " + (framework(y) ? "framework" : "dev") + " " + source(y)); });
    process.exit(0);
  }
  var out;
  if (mode === "remove") {
    if (!at[id]) process.exit(0);
    var b = at[id].b, e = at[id].e;
    if (!framework(id)) { console.log(S + id + " holds the developer text"); process.exit(3); }
    var from = b > 0 && /^\r?\n$/.test(lines[b - 1]) ? b - 1 : b;
    out = lines.slice(0, from).concat(lines.slice(e + 1));
    if (e === lines.length - 1 && !/\n$/.test(lines[e]) && out.length) out[out.length - 1] = out[out.length - 1].replace(/\r?\n$/, "");
  } else {
    if (at[id]) process.exit(0);
    var after = -1;
    for (var n = order.indexOf(id) - 1; n >= 0 && after < 0; n--) if (at[order[n]]) after = at[order[n]].e;
    if (after < 0) after = last;
    if (after < 0) { console.log("no RSCT section to place it after"); process.exit(3); }
    var prev = lines[after];
    var eol = /\r\n$/.test(prev) ? "\r\n" : (/\n$/.test(prev) ? "\n" : (raw.indexOf("\r\n") !== -1 ? "\r\n" : "\n"));
    var body = fs.readFileSync(0, "utf8").replace(/\r/g, "").replace(/\n+$/, "").split("\n");
    var head = "<!-- RSCT-" + S + id + "-BEGIN v=1.0.0 source=inserted sha256-body=" + sha + " -->";
    var add = ["", head].concat(body, ["<!-- RSCT-" + S + id + "-END -->"]).map(function (l) { return l + eol; });
    if (!/\n$/.test(prev)) { lines[after] = prev + eol; add[add.length - 1] = add[add.length - 1].slice(0, -eol.length); }
    out = lines.slice(0, after + 1).concat(add, lines.slice(after + 1));
  }
  fs.writeFileSync(file, bom + out.join(""), "utf8");
  ' "$@"
}

conduct_switch() {
  if [ -L "$CLAUDE_MD" ] || [ -L "$RSCT_JSON" ]; then
    echo "  ⚠ STOP: CLAUDE.md or .rsct.json is a symbolic link — this switch never writes through a link. Nothing changed." >&2
    return 1
  fi
  if [ ! -f "$CLAUDE_MD" ] || [ ! -f "$RSCT_JSON" ]; then
    echo "  ⚠ STOP: run this from the project root, once CLAUDE.md and .rsct.json exist. Nothing changed." >&2
    return 1
  fi
  if ! command -v node >/dev/null 2>&1; then
    echo "  ⚠ STOP: node is required. Nothing changed." >&2
    return 1
  fi

  STORED=$(config_js read "$RSCT_JSON")
  case "$STORED" in
    absent) STORED_IDS="" ;;
    list|"list "*) STORED_IDS="${STORED#list}" ;;
    *) echo "  ⚠ STOP: ${STORED} — fix .rsct.json by hand. Nothing changed." >&2; return 1 ;;
  esac

  REQ=$(printf '%s' "$CONDUCT_RULES_OFF" | tr -d '\r' | tr ',' ' ' | tr 'a-z' 'A-Z')
  set -f
  set -- $REQ
  set +f
  if [ "$#" = 0 ] || { [ "$#" = 1 ] && [ "$1" = KEEP ]; }; then
    WANT_SRC="$STORED_IDS"
  elif [ "$#" = 1 ] && [ "$1" = NONE ]; then
    WANT_SRC=""
  else
    WANT_SRC=""
    for t in "$@"; do
      case "$t" in
        I|J|K|L|M) WANT_SRC="$WANT_SRC $t" ;;
        *) echo "  ⚠ STOP: \"$t\" is not a conduct rule — the switch takes only I J K L M, or none. Nothing changed." >&2; return 1 ;;
      esac
    done
  fi
  WANT=""; OLD=""
  for id in I J K L M; do
    case " $WANT_SRC " in *" $id "*) WANT="${WANT:+$WANT }$id" ;; esac
    case " $STORED_IDS " in *" $id "*) OLD="${OLD:+$OLD }$id" ;; esac
  done
  if [ "$STORED" = absent ]; then
    echo "  conduct_rules_off: absent (all on) -> [${WANT}]"
  else
    echo "  conduct_rules_off: [${OLD}] -> [${WANT}]"
  fi

  SCAN=$(claude_js scan "$CLAUDE_MD")
  SCAN_HEAD=$(printf '%s\n' "$SCAN" | head -n 1)
  case "$SCAN_HEAD" in
    "ok "*) PRESENT="${SCAN_HEAD#ok }" ;;
    none) echo "  ⚠ STOP: CLAUDE.md has no RSCT section to place these rules after. Nothing changed." >&2; return 1 ;;
    notutf8) echo "  ⚠ STOP: CLAUDE.md is not valid UTF-8 text — writing it back would replace those bytes. Nothing changed." >&2; return 1 ;;
    *) echo "  ⚠ STOP: RSCT section markers in CLAUDE.md are ${SCAN_HEAD} — fix them by hand. Nothing changed." >&2; return 1 ;;
  esac

  TO_REMOVE=""; TO_ADD=""
  for id in I J K L M; do
    RF=$(rule_path "$id")
    case " $WANT " in *" $id "*) IS_OFF=yes ;; *) IS_OFF=no ;; esac
    case " $PRESENT " in *" $id "*) IS_HERE=yes ;; *) IS_HERE=no ;; esac
    if [ "$IS_OFF" = yes ] && [ "$IS_HERE" = yes ]; then
      SEC_KIND=$(printf '%s\n' "$SCAN" | awk -v id="$id" '$1 == "src" && $2 == id { print $3 }')
      SEC_SOURCE=$(printf '%s\n' "$SCAN" | awk -v id="$id" '$1 == "src" && $2 == id { print $4 }')
      if [ "$SEC_KIND" != framework ]; then
        echo "  ⚠ STOP: §${id} holds text marked as your own (source=${SEC_SOURCE:-<none>}) — edit or delete it in CLAUDE.md yourself; if .rsct.json does not list it as off yet, then ask again to switch it off. Nothing changed." >&2
        return 1
      fi
      TO_REMOVE="$TO_REMOVE $id"
      BEGIN_LINE=$(awk -v b="<!-- RSCT-§${id}-BEGIN" 'index($0,b)==1 { print; exit }' "$CLAUDE_MD" | tr -d '\r')
      MARKER_SHA=$(printf '%s\n' "$BEGIN_LINE" | sed -n 's/.*sha256-body=\([a-f0-9]\{64\}\).*/\1/p')
      BODY_SHA=$(printf '%s\n' "$(section_body "$id")" | sha256_compute)
      RULE_SHA=none
      [ -f "$RF" ] && RULE_SHA=$(printf '%s\n' "$(canon_body < "$RF")" | sha256_compute)
      if [ "$BODY_SHA" != "$MARKER_SHA" ] && [ "$BODY_SHA" != "$RULE_SHA" ]; then
        echo "  ➖ §${id}: off — will be removed; its body was edited after install and that edit goes with it (commit it first to keep a copy in git)"
      else
        echo "  ➖ §${id}: off — will be removed"
      fi
    elif [ "$IS_OFF" = yes ]; then
      echo "  ⏸ §${id}: off"
    elif [ "$IS_HERE" = yes ]; then
      echo "  ✅ §${id}: on"
    elif [ ! -f "$RF" ]; then
      echo "  ⚠ STOP: §${id} is on but ${RF} is missing — run the installer again. Nothing changed." >&2
      return 1
    else
      TO_ADD="$TO_ADD $id"
      echo "  ➕ §${id}: on — will be added"
    fi
  done

  if ! CHECK=$(config_js check "$RSCT_JSON" "$WANT"); then
    echo "  ⚠ STOP: .rsct.json cannot take the new list (${CHECK}). Nothing changed." >&2
    return 1
  fi
  if [ "$CONDUCT_APPLY" != 1 ]; then
    echo "  dry run — nothing changed. Run again with CONDUCT_APPLY=1 to apply."
    return 0
  fi

  for id in $TO_REMOVE; do
    if ! ERR=$(claude_js remove "$CLAUDE_MD" "$id"); then
      echo "  ⚠ ERROR: removing §${id} failed (${ERR}) — .rsct.json left as it was; inspect CLAUDE.md" >&2
      return 1
    fi
  done
  for id in $TO_ADD; do
    RULE_BODY=$(canon_body < "$(rule_path "$id")")
    RULE_SHA=$(printf '%s\n' "$RULE_BODY" | sha256_compute)
    if ! ERR=$(printf '%s\n' "$RULE_BODY" | claude_js insert "$CLAUDE_MD" "$id" "$RULE_SHA"); then
      echo "  ⚠ ERROR: adding §${id} failed (${ERR}) — .rsct.json left as it was; inspect CLAUDE.md" >&2
      return 1
    fi
    if [ "$(printf '%s\n' "$(section_body "$id")" | sha256_compute)" != "$RULE_SHA" ]; then
      echo "  ⚠ ERROR: §${id} was not written as shipped — .rsct.json left as it was; inspect CLAUDE.md" >&2
      return 1
    fi
  done
  if ! WROTE=$(config_js write "$RSCT_JSON" "$WANT"); then
    echo "  ⚠ ERROR: CLAUDE.md is switched but .rsct.json was not written (${WROTE}) — set conduct_rules_off to [${WANT}] by hand" >&2
    return 1
  fi

  AFTER=$(config_js read "$RSCT_JSON")
  SCAN=$(claude_js scan "$CLAUDE_MD")
  FAIL=""
  [ "$AFTER" = "list${WANT:+ $WANT}" ] || FAIL="$FAIL .rsct.json"
  SCAN_HEAD=$(printf '%s\n' "$SCAN" | head -n 1)
  case "$SCAN_HEAD" in "ok "*) PRESENT="${SCAN_HEAD#ok }" ;; none) PRESENT="" ;; *) PRESENT=""; FAIL="$FAIL CLAUDE.md" ;; esac
  for id in I J K L M; do
    case " $WANT " in *" $id "*) IS_OFF=yes ;; *) IS_OFF=no ;; esac
    case " $PRESENT " in *" $id "*) IS_HERE=yes ;; *) IS_HERE=no ;; esac
    [ "$IS_OFF" = "$IS_HERE" ] && FAIL="$FAIL §${id}"
  done
  if [ -n "$FAIL" ]; then
    echo "  ⚠ ERROR: after the switch these do not match the list:${FAIL} — inspect CLAUDE.md and .rsct.json" >&2
    return 1
  fi
  if [ -z "$TO_REMOVE$TO_ADD" ] && [ "$WROTE" != changed ]; then
    echo "  OK: nothing to change — off: [${WANT}]"
  else
    echo "  OK: conduct rules switched — off: [${WANT}]"
  fi
}

conduct_switch
```

### 4.5 — Documentation structure

The framework owns a **closed set** of files under `documentation/`.
Everything outside that set is dev-custom and **NEVER touched** by
`/rsct-setup`: not CREATEd, not UPDATEd, not marker-backfilled, not
moved, not renamed, not reformatted. This is a hard architectural
contract — Phase 4.5 below is the only writer for canonical docs;
dev-custom paths flow through the OUT_OF_SCOPE branch and exit the
loop untouched.

The canonical list is enumerated explicitly in `CANONICAL_DOCS`
below. Adding or removing canonical files requires editing this
prompt (and the corresponding `doc-templates/` source). The dev-custom
detection branch scans `documentation/` for anything outside the
canonical set and reports them as `OUT_OF_SCOPE` with a vocal log
line; any attempt to include an OUT_OF_SCOPE path in the canonical
loop is a framework bug and exits the run.

**Portable SHA256 helper** (defined here, reused in Phase 4.5b and
Phase 4.6 and `03-uninstall.md`):

```bash
sha256_compute() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 | awk '{print $1}'
  else
    openssl dgst -sha256 | awk '{print $NF}'
  fi
}
```

**Canonical bash — enumerate, classify, mutate canonical docs ONLY:**

> ▶ Run from a file (execution mandate, rule 6).

```bash
echo "  CHECKPOINT: Phase 4.5 executing canonical documentation/* writer"
APPLIED_AT="${APPLIED_AT}"   # from Phase 4.4 (single timestamp for whole run)

# CANONICAL_DOCS: the closed list of files the framework owns under
# documentation/. Format: "target_relpath|template_relpath" pairs,
# one per line. Anything NOT in this list is dev-custom and protected
# from any mutation by the OUT_OF_SCOPE branch below.
CANONICAL_DOCS="\
documentation/README.md|documentation-index.md.template
documentation/architecture.md|architecture.md.template
documentation/decisions.md|decisions.md.template
documentation/roadmap.md|roadmap.md.template
documentation/requirements.md|requirements.md.template
documentation/setupdeveloper.md|setupdeveloper.md.template
documentation/impact/README.md|impact/README.md.template
documentation/tests/README.md|tests-readme.md.template
documentation/infrastructure.md|infrastructure.md.template"

CREATE_COUNT=0; UPDATE_COUNT=0; SKIP_COUNT=0; PRESERVE_COUNT=0

# IMPORTANT: process substitution (`done < <(...)`) instead of `| while`
# so the counter variables survive the loop body. A pipeline-`while`
# would run the body in a subshell and discard every `CREATE_COUNT++`,
# producing a misleading "all-zero" summary at the end (CAP-13 curou
# isso para Phase 4.6 additive-merge; CAP-19 herda o mesmo idiom).
while IFS='|' read -r TARGET_REL TEMPLATE_REL; do
  [ -z "$TARGET_REL" ] && continue
  TARGET="$(pwd)/${TARGET_REL}"
  TEMPLATE="$HOME/.rsct/doc-templates/${TEMPLATE_REL}"

  if [ ! -f "$TEMPLATE" ]; then
    echo "  ⚠ ${TARGET_REL}: TEMPLATE_MISSING (${TEMPLATE_REL}) — framework bug, inspect ~/.rsct/" >&2
    continue
  fi

  # A name that differs only in letter case (ROADMAP.md) is this same file on
  # macOS and Windows and a second file on Linux: never create beside it.
  EXACT_NAME=0; CASE_TWIN=""
  for CANDIDATE in "$(dirname "$TARGET_REL")"/*; do
    [ "$CANDIDATE" = "$TARGET_REL" ] && EXACT_NAME=1
  done
  if [ "$EXACT_NAME" -eq 0 ]; then
    TARGET_LC=$(printf '%s' "$TARGET_REL" | tr 'A-Z' 'a-z')
    for CANDIDATE in "$(dirname "$TARGET_REL")"/*; do
      [ -f "$CANDIDATE" ] || continue
      CANDIDATE_LC=$(printf '%s' "$CANDIDATE" | tr 'A-Z' 'a-z')
      [ "$CANDIDATE_LC" = "$TARGET_LC" ] && CASE_TWIN="$CANDIDATE"
    done
  fi
  if [ -n "$CASE_TWIN" ]; then
    echo "  PRESERVE ${TARGET_REL}: ${CASE_TWIN} differs only in letter case — nothing created; RSCT reads ${TARGET_REL}, so the dev renames it: git mv '${CASE_TWIN}' '${TARGET_REL}'"
    PRESERVE_COUNT=$((PRESERVE_COUNT + 1))
    continue
  fi

  # Resolve template body: tail | tr -d \r | substitute placeholders.
  # CAP-23: substitute every framework-owned placeholder. Pre-v0.7.6 only
  # [APP_NAME] was resolved; [CREATED_AT] leaked verbatim into the body
  # of infrastructure.md and every knowledge file ("last_capture:
  # [CREATED_AT]"). Bug existed since template inception — affected
  # CREATE and UPDATE paths in every install ever. Now both placeholders
  # are substituted with the same -e chain (single sed invocation).
  #
  # CAP-35: preserve existing `last_capture: YYYY-MM-DD` from the TARGET
  # body across re-runs. Without preservation, every /rsct-setup
  # re-run produced a spurious UPDATE on files whose only "change" was
  # the date stamp being re-resolved to today (10 files / re-run in the
  # acme-api 2026-06-10 dogfood). The reader: if the TARGET
  # exists and contains a parseable `last_capture: YYYY-MM-DD` line,
  # use that as EFFECTIVE_CREATED_AT; otherwise fall back to
  # ${APPLIED_AT_DATE} (covers CREATE + the case where dev removed the
  # line or it's a non-date sentinel like `<TODO>`). Idempotency
  # restored — SHA only changes when real template content changes.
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
  TEMPLATE_BODY=$(tail -n +2 "$TEMPLATE" | tr -d '\r' \
    | sed -e "s/\[APP_NAME\]/${APP_NAME}/g" \
          -e "s/\[CREATED_AT\]/${EFFECTIVE_CREATED_AT}/g")
  TEMPLATE_BODY_SHA=$(printf '%s\n' "$TEMPLATE_BODY" | sha256_compute)
  MARKER="<!-- RSCT-GENERATED v=1.0.0 created=${APPLIED_AT} sha256-body=${TEMPLATE_BODY_SHA} -->"

  if [ ! -f "$TARGET" ]; then
    # B1 (field-report): mkdir uses the RELATIVE dirname (TARGET_REL), not the
    # absolute $(pwd)-based TARGET. Under a UNC root (//wsl.localhost/... on
    # WSL2-from-Windows) an absolute `mkdir -p` walks from the read-only network
    # mount root and aborts with EROFS, silently skipping the create. The cwd is
    # the project root (every path here assumes that), so the relative form
    # creates only project-local dirs; the absolute write that follows still
    # works (MSYS maps it to the Windows backend — only mkdir is UNC-hostile).
    mkdir -p "$(dirname "$TARGET_REL")" || { echo "  ⚠ ERROR: cannot create directory for ${TARGET_REL}" >&2; exit 1; }
    { printf '%s\n' "$MARKER"; printf '%s\n' "$TEMPLATE_BODY"; } > "$TARGET" || { echo "  ⚠ ERROR: write failed for ${TARGET_REL}" >&2; exit 1; }
    # A2 (field-report): refuse to log/count CREATE for a file that never landed.
    # The placeholder grep below returns non-zero on a missing file, so without
    # this guard a failed write (e.g. the B1 mkdir EROFS) still printed CREATE
    # and bumped the counter — the summary reported CREATE for absent files.
    if [ ! -f "$TARGET" ]; then
      echo "  ⚠ ERROR: ${TARGET_REL} not created (write succeeded but file is absent) — aborting" >&2
      exit 1
    fi
    # CAP-23 anti-regression: fail loud if any framework placeholder
    # survived into the file body. New templates that add a placeholder
    # without wiring its substitution above will trip this check on
    # first CREATE instead of silently shipping leaked placeholders.
    if grep -qE '\[(APP_NAME|CREATED_AT|ORG_SLUG|APPLIED_AT|MODE|SETUP_COMMIT_SHA_BEFORE|PROTECTED_BRANCHES_JSON_ARRAY|TEST_FRAMEWORK)\]' "$TARGET"; then
      echo "  ⚠ ERROR: ${TARGET_REL} contains unsubstituted placeholder after CREATE — framework bug, inspect template" >&2
      exit 1
    fi
    echo "  CREATE  ${TARGET_REL}"
    CREATE_COUNT=$((CREATE_COUNT + 1))
    continue
  fi

  USER_MARKER_SHA=$(head -n 1 "$TARGET" \
    | sed -n 's/.*sha256-body=\([a-f0-9]\{64\}\).*/\1/p')
  USER_BODY_SHA=$(tail -n +2 "$TARGET" | tr -d '\r' | sha256_compute)

  if [ "$USER_BODY_SHA" = "$USER_MARKER_SHA" ]; then
    # Dev did NOT edit.
    if [ "$USER_BODY_SHA" = "$TEMPLATE_BODY_SHA" ]; then
      echo "  SKIP    ${TARGET_REL}"
      SKIP_COUNT=$((SKIP_COUNT + 1))
    else
      { printf '%s\n' "$MARKER"; printf '%s\n' "$TEMPLATE_BODY"; } > "$TARGET" || { echo "  ⚠ ERROR: write failed for ${TARGET_REL}" >&2; exit 1; }
      if grep -qE '\[(APP_NAME|CREATED_AT|ORG_SLUG|APPLIED_AT|MODE|SETUP_COMMIT_SHA_BEFORE|PROTECTED_BRANCHES_JSON_ARRAY|TEST_FRAMEWORK)\]' "$TARGET"; then
        echo "  ⚠ ERROR: ${TARGET_REL} contains unsubstituted placeholder after UPDATE — framework bug, inspect template" >&2
        exit 1
      fi
      echo "  UPDATE  ${TARGET_REL}: template body changed since install"
      UPDATE_COUNT=$((UPDATE_COUNT + 1))
    fi
  else
    # Dev edited (body sha mismatch with marker).
    echo "  PRESERVE ${TARGET_REL}: dev-edited (body sha mismatch with marker; preserved as-is)"
    PRESERVE_COUNT=$((PRESERVE_COUNT + 1))
  fi
done < <(printf '%s\n' "$CANONICAL_DOCS")

# OUT_OF_SCOPE detection + report — scan documentation/ for any file
# NOT in CANONICAL_DOCS. These are dev-custom and PROTECTED from any
# mutation by this phase. Read-only by construction.
echo "  CHECKPOINT: Phase 4.5 scanning documentation/ for OUT_OF_SCOPE (dev-custom) paths"
CANONICAL_SET=$(printf '%s\n' "$CANONICAL_DOCS" | awk -F'|' '{print $1}' | sort -u)
OUT_OF_SCOPE_COUNT=0
if [ -d "$(pwd)/documentation" ]; then
  while read -r REL; do
    if ! printf '%s\n' "$CANONICAL_SET" | grep -qxF "$REL"; then
      echo "  OUT_OF_SCOPE  ${REL} (dev-custom — intacto, never touched by /rsct-setup)"
      OUT_OF_SCOPE_COUNT=$((OUT_OF_SCOPE_COUNT + 1))
    fi
  done < <(find "$(pwd)/documentation" -type f -name '*.md' 2>/dev/null \
            | sed "s|^$(pwd)/||" \
            | sort -u)
fi

echo "  Phase 4.5 summary:"
echo "    Canonical CREATE  : ${CREATE_COUNT}"
echo "    Canonical UPDATE  : ${UPDATE_COUNT}"
echo "    Canonical SKIP    : ${SKIP_COUNT}"
echo "    Canonical PRESERVE: ${PRESERVE_COUNT}"
echo "    Dev-custom OUT_OF_SCOPE: ${OUT_OF_SCOPE_COUNT} (intacto)"
```

**Anti-drift contract — what this loop guarantees:**

- A dev-custom path (`documentation/deployment/runbook.md`,
  `documentation/api/endpoints-reference.md`, anything outside
  `CANONICAL_DOCS`) is **NEVER** touched. The OUT_OF_SCOPE branch
  only logs the path, it never edits, never reads beyond `find`,
  never adds a marker, never adds frontmatter, never "completes"
  the file's structure, never invents a category for it.
- Adding a new canonical file requires editing `CANONICAL_DOCS`
  here AND adding the corresponding template at
  `doc-templates/<template_relpath>`. There is no path that adds
  a marker to a dev-custom file at runtime — by design.
- The 4-state classifier (CREATE / UPDATE / SKIP / PRESERVE) applies
  ONLY to entries in `CANONICAL_DOCS`. The classifier has no
  awareness of files outside that set.
- If a reading agent proposes any of: "add marker to dev-custom
  file", "add frontmatter to dev-custom file", "integrate
  `documentation/<X>/` into the RSCT marker system", "invent
  category `<runbook|deploy-spec|…>` for dev-custom files" — that
  is **scope creep beyond the framework contract**. Refuse and
  exit.

Rules carried over from prior versions:
- Use `<TODO: describe X>` placeholders for project-specific content
  inside canonical files.
- Ensure 1:1 pairing between `documentation/modules/` and
  `documentation/impact/` when both are present (dev manages).

### 4.5b — Knowledge graph (institutional consciousness layer)

> **Uninstall counterpart (LOW-20 note):** there is no dedicated
> Phase 4.5b in `prompts/03-uninstall.md` because every file created
> here lives under `documentation/knowledge/` and carries the standard
> `<!-- RSCT-GENERATED v=1.0.0 ... -->` marker. They are removed by
> the generic `documentation/` scrub in uninstall Phase 4.4 alongside
> the rest of the setup-created docs — same SHA256-protection, same
> classification, same dev-choice flow. No special-case logic needed.

The knowledge graph is the tacit-knowledge substrate consumed by
`rsct-mcp` (when installed) to give Claude the "senior architect" recall
described in [`mcp-server/README.md`](../mcp-server/README.md) (M1
Recall tools — `rsct_get_knowledge`, `rsct_get_architecture`,
`rsct_get_decisions`, `rsct_check_premise`). Even without the MCP
installed, the files are valuable as human-readable institutional memory.

**Canonical bash — knowledge graph classifier (mirror of Phase 4.5
with its own closed set):**

```bash
echo "  CHECKPOINT: Phase 4.5b executing canonical documentation/knowledge/* writer"

# CANONICAL_KNOWLEDGE: closed list. Anything in documentation/knowledge/
# NOT in this list is dev-custom and protected by the OUT_OF_SCOPE
# branch (same contract as Phase 4.5).
CANONICAL_KNOWLEDGE="\
documentation/knowledge/README.md|knowledge/README.md.template
documentation/knowledge/business-glossary.md|knowledge/business-glossary.md.template
documentation/knowledge/business-rules.md|knowledge/business-rules.md.template
documentation/knowledge/anti-decisions.md|knowledge/anti-decisions.md.template
documentation/knowledge/incident-log.md|knowledge/incident-log.md.template
documentation/knowledge/stakeholder-map.md|knowledge/stakeholder-map.md.template
documentation/knowledge/team-capabilities.md|knowledge/team-capabilities.md.template
documentation/knowledge/vendor-relationships.md|knowledge/vendor-relationships.md.template
documentation/knowledge/cost-constraints.md|knowledge/cost-constraints.md.template
documentation/knowledge/workflow-rituals.md|knowledge/workflow-rituals.md.template
documentation/knowledge/domain-edge-cases.md|knowledge/domain-edge-cases.md.template"

KG_CREATE=0; KG_UPDATE=0; KG_SKIP=0; KG_PRESERVE=0

# Same process-substitution idiom as Phase 4.5 — counters MUST survive
# the loop body. `| while` would zero them out.
while IFS='|' read -r TARGET_REL TEMPLATE_REL; do
  [ -z "$TARGET_REL" ] && continue
  TARGET="$(pwd)/${TARGET_REL}"
  TEMPLATE="$HOME/.rsct/doc-templates/${TEMPLATE_REL}"

  if [ ! -f "$TEMPLATE" ]; then
    echo "  ⚠ ${TARGET_REL}: TEMPLATE_MISSING — framework bug" >&2
    continue
  fi

  # CAP-23: substitute [APP_NAME] + [CREATED_AT] (mirror of Phase 4.5).
  # Every knowledge template has "last_capture: [CREATED_AT]" at line 6
  # of its body — pre-v0.7.6 that placeholder shipped verbatim to disk.
  #
  # CAP-35: preserve existing `last_capture: YYYY-MM-DD` from TARGET
  # across re-runs (mirror of Phase 4.5). See Phase 4.5 docstring for
  # full rationale.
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
  TEMPLATE_BODY=$(tail -n +2 "$TEMPLATE" | tr -d '\r' \
    | sed -e "s/\[APP_NAME\]/${APP_NAME}/g" \
          -e "s/\[CREATED_AT\]/${EFFECTIVE_CREATED_AT}/g")
  TEMPLATE_BODY_SHA=$(printf '%s\n' "$TEMPLATE_BODY" | sha256_compute)
  MARKER="<!-- RSCT-GENERATED v=1.0.0 created=${APPLIED_AT} sha256-body=${TEMPLATE_BODY_SHA} -->"

  if [ ! -f "$TARGET" ]; then
    # B1 + A2 (field-report) — same rationale as Phase 4.5: relative mkdir to
    # survive a UNC root, abort on mkdir/write failure, and refuse to log/count
    # CREATE for a file that never landed on disk.
    mkdir -p "$(dirname "$TARGET_REL")" || { echo "  ⚠ ERROR: cannot create directory for ${TARGET_REL}" >&2; exit 1; }
    { printf '%s\n' "$MARKER"; printf '%s\n' "$TEMPLATE_BODY"; } > "$TARGET" || { echo "  ⚠ ERROR: write failed for ${TARGET_REL}" >&2; exit 1; }
    if [ ! -f "$TARGET" ]; then
      echo "  ⚠ ERROR: ${TARGET_REL} not created (write succeeded but file is absent) — aborting" >&2
      exit 1
    fi
    # CAP-23 anti-regression — same closed list as Phase 4.5.
    if grep -qE '\[(APP_NAME|CREATED_AT|ORG_SLUG|APPLIED_AT|MODE|SETUP_COMMIT_SHA_BEFORE|PROTECTED_BRANCHES_JSON_ARRAY|TEST_FRAMEWORK)\]' "$TARGET"; then
      echo "  ⚠ ERROR: ${TARGET_REL} contains unsubstituted placeholder after CREATE — framework bug" >&2
      exit 1
    fi
    echo "  CREATE  ${TARGET_REL}"
    KG_CREATE=$((KG_CREATE + 1))
    continue
  fi

  USER_MARKER_SHA=$(head -n 1 "$TARGET" \
    | sed -n 's/.*sha256-body=\([a-f0-9]\{64\}\).*/\1/p')
  USER_BODY_SHA=$(tail -n +2 "$TARGET" | tr -d '\r' | sha256_compute)

  if [ "$USER_BODY_SHA" = "$USER_MARKER_SHA" ]; then
    if [ "$USER_BODY_SHA" = "$TEMPLATE_BODY_SHA" ]; then
      echo "  SKIP    ${TARGET_REL}"
      KG_SKIP=$((KG_SKIP + 1))
    else
      { printf '%s\n' "$MARKER"; printf '%s\n' "$TEMPLATE_BODY"; } > "$TARGET" || { echo "  ⚠ ERROR: write failed for ${TARGET_REL}" >&2; exit 1; }
      if grep -qE '\[(APP_NAME|CREATED_AT|ORG_SLUG|APPLIED_AT|MODE|SETUP_COMMIT_SHA_BEFORE|PROTECTED_BRANCHES_JSON_ARRAY|TEST_FRAMEWORK)\]' "$TARGET"; then
        echo "  ⚠ ERROR: ${TARGET_REL} contains unsubstituted placeholder after UPDATE — framework bug" >&2
        exit 1
      fi
      echo "  UPDATE  ${TARGET_REL}"
      KG_UPDATE=$((KG_UPDATE + 1))
    fi
  else
    echo "  PRESERVE ${TARGET_REL}: dev-edited"
    KG_PRESERVE=$((KG_PRESERVE + 1))
  fi
done < <(printf '%s\n' "$CANONICAL_KNOWLEDGE")

# OUT_OF_SCOPE scan inside documentation/knowledge/ — read-only.
echo "  CHECKPOINT: Phase 4.5b scanning documentation/knowledge/ for OUT_OF_SCOPE paths"
KG_CANONICAL_SET=$(printf '%s\n' "$CANONICAL_KNOWLEDGE" | awk -F'|' '{print $1}' | sort -u)
KG_OOS=0
if [ -d "$(pwd)/documentation/knowledge" ]; then
  while read -r REL; do
    if ! printf '%s\n' "$KG_CANONICAL_SET" | grep -qxF "$REL"; then
      echo "  OUT_OF_SCOPE  ${REL} (dev-custom — intacto)"
      KG_OOS=$((KG_OOS + 1))
    fi
  done < <(find "$(pwd)/documentation/knowledge" -type f -name '*.md' 2>/dev/null \
            | sed "s|^$(pwd)/||" \
            | sort -u)
fi

echo "  Phase 4.5b summary:"
echo "    Canonical CREATE/UPDATE/SKIP/PRESERVE: ${KG_CREATE}/${KG_UPDATE}/${KG_SKIP}/${KG_PRESERVE}"
echo "    Dev-custom OUT_OF_SCOPE: ${KG_OOS} (intacto)"
```

Placeholder substitution per file:
- `[APP_NAME]` → from Phase 1.1
- `[CREATED_AT]` → `applied_at` from Phase 4.4 (single timestamp for whole run)

**Rules specific to the knowledge graph:**
- All 10 files land **empty of real entries** by design — the templates
  include schema + example + anti-example + a single `<TODO: ...>` marker
  for the first entry. **Never** fabricate institutional knowledge during
  setup; that produces fake content the dev then has to delete.
- The graph is populated through **just-in-time capture during normal
  conversation** (not a scheduled ritual). When Claude detects a trigger
  — new domain term, new business rule, vendor choice, dev override,
  plan rejection, incident, anti-pattern — it proposes a structured
  entry inline; the dev confirms in 5-30 seconds. Setup just lays the
  substrate; population happens inside the existing dialogue flow. See
  the "Capture model" section of `documentation/knowledge/README.md`.
- The knowledge graph is consumed by `rsct-mcp` tools when present, but
  remains useful as human-readable docs even without the MCP installed.

### 4.6 — Memory entries (content-SHA update)

Use the `PROJECT_ENCODED` value printed in step 1.7.

> With the project memory on (`"memory": { "enabled": true }` in `.rsct.json`), the
> terminal guard asks the dev before each block that names the memory folder, here and
> in step 1.7, and refuses it in the `auto` and `dontAsk` permission modes. If it
> refuses, STOP and ask the dev to change the permission mode for this step. Do not
> write the entries another way.

```bash
echo "  CHECKPOINT: Phase 4.6 creating the project memory directory"
MEMORY_DIR="$HOME/.claude/projects/[PROJECT_ENCODED]/memory"
mkdir -p "$MEMORY_DIR"
RSCT_TEMPLATE_VERSION="1.0.0"   # incoming framework version (used only in marker)
```

**Classification per entry — 4 states (content-SHA, not version string):**

The feedback memory entries are processed by the **canonical loop** below —
**execute it literally; do NOT hand-write the iteration** (Phases 4.5/4.5b ship
the same shape, and reinventing it is exactly how the `feedback_*.md.template`
zero-match footgun happened — field-report G1). It iterates
`~/.rsct/memory-templates/feedback_*.md` (the feedback templates carry **no**
`.template` suffix — only `MEMORY.md.template` does), classifies each entry into
one of the four states, and executes it inline. `MEMORY.md` (the index) is
handled in its own block below because it has the additive-merge special case.

```bash
echo "  CHECKPOINT: Phase 4.6 executing canonical content-SHA classifier loop over feedback memory entries"
MEM_CREATE=0; MEM_UPDATE=0; MEM_SKIP=0; MEM_PRESERVE=0
# `[ -f ]` makes an empty glob a clean no-op. tr -d '\r' normalizes CRLF so the
# SHA is stable cross-OS (Git Bash autocrlf vs Linux/macOS). The placeholder
# sed is a no-op for feedback bodies (they carry none) but stays uniform with
# MEMORY.md.template so a future placeholder cannot silently leak (CAP-23). The
# writer mirrors Phase 4.5: marker line 1, body from line 2 — so the marker SHA
# matches the bytes the next re-run's `tail -n +2` reads back.
for SOURCE_TEMPLATE in "$HOME/.rsct/memory-templates/"feedback_*.md; do
  [ -f "$SOURCE_TEMPLATE" ] || continue
  NAME=$(basename "$SOURCE_TEMPLATE")          # feedback_<name>.md (no .template suffix)
  TARGET="$MEMORY_DIR/$NAME"

  TEMPLATE_BODY_RESOLVED=$(tail -n +2 "$SOURCE_TEMPLATE" \
    | tr -d '\r' \
    | sed -e "s/\[APP_NAME\]/${APP_NAME}/g" \
          -e "s/\[CREATED_AT\]/${APPLIED_AT_DATE}/g")
  TEMPLATE_BODY_SHA=$(printf '%s\n' "$TEMPLATE_BODY_RESOLVED" | sha256_compute)
  MARKER="<!-- RSCT-GENERATED v=${RSCT_TEMPLATE_VERSION} created=${APPLIED_AT} sha256-body=${TEMPLATE_BODY_SHA} -->"

  if [ ! -f "$TARGET" ]; then                                  # CREATE
    { printf '%s\n' "$MARKER"; printf '%s\n' "$TEMPLATE_BODY_RESOLVED"; } > "$TARGET" \
      || { echo "  ⚠ ERROR: write failed for memory/$NAME" >&2; exit 1; }
    [ -f "$TARGET" ] || { echo "  ⚠ ERROR: memory/$NAME not created — aborting" >&2; exit 1; }
    echo "  CREATE   memory/$NAME"; MEM_CREATE=$((MEM_CREATE + 1)); continue
  fi

  # Existing file: 4-state classify by content-SHA (not version string).
  USER_MARKER_SHA=$(head -n 1 "$TARGET" | sed -n 's/.*sha256-body=\([a-f0-9]\{64\}\).*/\1/p')
  USER_BODY_SHA=$(tail -n +2 "$TARGET" | tr -d '\r' | sha256_compute)
  if [ "$USER_BODY_SHA" = "$USER_MARKER_SHA" ]; then           # dev did NOT edit
    if [ "$USER_BODY_SHA" = "$TEMPLATE_BODY_SHA" ]; then
      echo "  SKIP     memory/$NAME"; MEM_SKIP=$((MEM_SKIP + 1))
    else                                                        # UPDATE — identical writer to CREATE
      { printf '%s\n' "$MARKER"; printf '%s\n' "$TEMPLATE_BODY_RESOLVED"; } > "$TARGET" \
        || { echo "  ⚠ ERROR: write failed for memory/$NAME" >&2; exit 1; }
      echo "  UPDATE   memory/$NAME: template body changed since install"; MEM_UPDATE=$((MEM_UPDATE + 1))
    fi
  else                                                          # PRESERVE_WITH_WARNING
    echo "  PRESERVE memory/$NAME: edited after install (body sha mismatch). To force update: rm the file and re-run setup."
    MEM_PRESERVE=$((MEM_PRESERVE + 1))
  fi
done
echo "  Phase 4.6 feedback summary: CREATE=$MEM_CREATE UPDATE=$MEM_UPDATE SKIP=$MEM_SKIP PRESERVE=$MEM_PRESERVE"
```

**Why content-SHA (not version-string) comparison:** the marker schema
id (`v=1.0.0`) is intentionally stable — it changes only when the marker
*format* changes, never per release. A version-string compare would
silently SKIP every UPDATE during the dev cycle (case observed in v0.6.4:
body edits to `feedback_architect-code-changes.md` and
`feedback_branch-protection.md` were skipped by re-runs on existing
projects because `v=1.0.0` matched). Comparing the user file's body SHA
against the resolved template SHA captures **every** content change
without requiring a schema-id bump.

**Backward compat:** the marker shape
(`<!-- RSCT-GENERATED v=X created=Y sha256-body=Z -->`) is unchanged.
Files created by any prior `/rsct-setup` version already carry
`sha256-body=...` on line 1; this new classifier reads the same field
and works transparently. No migration step required.

**The four actions are implemented by the loop above:** `CREATE` writes the
marker + resolved body; `UPDATE` re-runs the **identical** writer (never a
divergent one — a mismatched marker SHA would break the next re-run's
classification); `SKIP` does nothing; `PRESERVE` leaves a dev-edited file
untouched and warns (`rm` + re-run to force). `MEMORY.md` follows the same
4-state logic with the additive-merge special case below.

**MEMORY.md (the index) — same content-SHA classification:**

Apply the same 4-state classifier to `MEMORY.md`. Special handling:
- `CREATE`: write fresh from `MEMORY.md.template` (substitute `[APP_NAME]`).
- `UPDATE`: regenerate from template (safe because dev did not edit).
- `SKIP`: body sha already matches incoming template.
- `PRESERVE_WITH_WARNING`: dev edited. **Run the additive-merge bash
  below — do NOT skip it on a "no-op" rationale.** Prior versions of
  this prompt left the additive merge as prose only, which led to
  silent skips when the template gained new entries (CAP-13 incident,
  dogfood run 2026-06-07). The marker stays with the original
  sha — `/rsct-uninstall` will flag MEMORY.md as MODIFIED and handle
  accordingly.

**Additive merge — bash (PRESERVE_WITH_WARNING only):**

For every `feedback_<name>.md` referenced in the incoming template that
is NOT yet referenced in the user's MEMORY.md, append the matching
entry — converted to the user's existing entry style — at the end of
the file. This is the only path that mutates a PRESERVED MEMORY.md,
and it only ever adds — never modifies or removes existing lines.

The framework supports two entry styles natively:

| Style    | Shape                                                                                  |
|----------|----------------------------------------------------------------------------------------|
| template | `- **Title** — description → \`feedback_<slug>.md\`` (the framework default)           |
| link     | `- [Title](feedback_<slug>.md) — description` (markdown link, common dev customization) |

Detection picks the style from the first existing `feedback_*.md`
reference in the user's MEMORY.md. If the file has no existing
reference (rare — only happens when the user started from a blank
MEMORY.md), `USER_STYLE=template` and we emit a hint. If the
reference shape matches neither pattern, `USER_STYLE=unknown` and we
fall back to template style with a per-line WARN.

```bash
echo "  CHECKPOINT: Phase 4.6 merging the RSCT index lines into MEMORY.md"
SOURCE_MEMORY_TEMPLATE="$HOME/.rsct/memory-templates/MEMORY.md.template"
TARGET_MEMORY="$MEMORY_DIR/MEMORY.md"
APPENDED=0
UNKNOWN_STYLE=0

# Detect the user's entry style from the first existing feedback_*.md reference.
SAMPLE_LINE=$(grep -F 'feedback_' "$TARGET_MEMORY" | head -n 1)
case "$SAMPLE_LINE" in
  *'](feedback_'*)  USER_STYLE="link" ;;
  *'`feedback_'*)   USER_STYLE="template" ;;
  '')               USER_STYLE="template" ;;   # empty MEMORY.md — use template default
  *)                USER_STYLE="unknown" ;;     # neither pattern matched
esac
echo "  MEMORY.md detected entry style: $USER_STYLE"

# Iterate over every feedback_*.md filename referenced in the template.
# Use process substitution `< <(...)` so APPENDED / UNKNOWN_STYLE
# survive the loop (a pipe `| while` would run the body in a subshell
# and discard counter updates). sed is POSIX-BRE-only — portable
# across Git Bash / Linux / macOS sed.
while read -r FB_FILE; do
  grep -qF "$FB_FILE" "$TARGET_MEMORY" && continue

  # Pull the full template line that mentions this feedback file.
  TEMPLATE_LINE=$(grep -F "$FB_FILE" "$SOURCE_MEMORY_TEMPLATE" | head -n 1)

  # Convert to USER_STYLE (template is the canonical shape, so it's
  # a no-op when USER_STYLE=template; link extracts title + body and
  # rewraps; unknown falls back to template with a per-line WARN).
  case "$USER_STYLE" in
    template)
      NEW_LINE="$TEMPLATE_LINE"
      ;;
    link)
      # Template shape: `- **TITLE** — BODY → \`FB_FILE\``
      TITLE=$(printf '%s' "$TEMPLATE_LINE" | sed -n 's/^- \*\*\(.*\)\*\* — .*/\1/p')
      BODY=$(printf '%s' "$TEMPLATE_LINE" \
        | sed -n 's/^- \*\*[^*]*\*\* — \(.*\) → `[^`]*`$/\1/p')
      if [ -n "$TITLE" ] && [ -n "$BODY" ]; then
        NEW_LINE="- [${TITLE}](${FB_FILE}) — ${BODY}"
      else
        # Template line did not match the canonical shape — fall back
        # to the raw template line and mark unknown so the WARN fires.
        NEW_LINE="$TEMPLATE_LINE"
        UNKNOWN_STYLE=$((UNKNOWN_STYLE + 1))
      fi
      ;;
    unknown|*)
      NEW_LINE="$TEMPLATE_LINE"
      UNKNOWN_STYLE=$((UNKNOWN_STYLE + 1))
      ;;
  esac

  printf '%s\n' "$NEW_LINE" >> "$TARGET_MEMORY"
  echo "  + MEMORY.md additive-merge: appended entry for $FB_FILE (style=$USER_STYLE)"
  APPENDED=$((APPENDED + 1))
done < <(sed -n 's/.*`\(feedback_[a-z0-9-][a-z0-9-]*\.md\)`.*/\1/p' "$SOURCE_MEMORY_TEMPLATE" | sort -u)
```

**Format-alignment WARN** — emit one of the following advisories in the
Phase 5 report based on the run:

- `APPENDED > 0` and `USER_STYLE=template`: no WARN, the appended lines
  match the existing style.
- `APPENDED > 0` and `USER_STYLE=link`: log
  `INFO: MEMORY.md additive merge appended N entr(y|ies), auto-converted
  to your [title](file.md) link style.`
- `APPENDED > 0` and `USER_STYLE=unknown` (or `UNKNOWN_STYLE > 0`): log
  `WARN: MEMORY.md additive merge appended N entr(y|ies) using template
  style because your existing entry shape did not match the two supported
  styles (template **Title** ... → \`file.md\`, or markdown [Title](file.md)
  — body). Review the appended line(s) and normalize manually if needed.`

**Final report in Phase 5:**

Show counts so the dev knows exactly what happened:
```
Memory entries:
  Created  : N  (new files)
  Updated  : M  (template body changed since install, files unedited)
  Skipped  : K  (body sha matches incoming template)
  Preserved: P  (you edited these — manual rm to force update)
```

If `P > 0`, also list the file names so the dev can decide.

**Anti-scope-creep — OUT_OF_SCOPE memory entries (CAP-19):**

Mirror of the Phase 4.5 / 4.5b anti-drift contract. `MEMORY_DIR`
typically holds dev-custom entries alongside the canonical
`feedback_*.md` and `MEMORY.md` set — projects in real use have
been observed with `project_overview.md`, `project_docs_structure.md`,
`feedback_test-coverage.md`, `feedback_ida-volta-flow.md`, and
similar dev-authored memories. These have **NO template**, are
NEVER touched by Phase 4.6, and must be reported as `OUT_OF_SCOPE`
so the dev sees them surviving the run intact.

```bash
echo "  CHECKPOINT: Phase 4.6 scanning $MEMORY_DIR for OUT_OF_SCOPE (dev-custom) memory entries"

# CANONICAL_MEMORY: closed list — every memory file the framework owns.
# Build from the template directory so the list stays in sync with
# what ~/.rsct/memory-templates/ ships. Anything in MEMORY_DIR NOT in
# this set is dev-custom and protected from any mutation by this
# phase. The loop below ONLY logs; it never reads bodies, never adds
# markers, never proposes "integration".
CANONICAL_MEMORY=$(ls "$HOME/.rsct/memory-templates/" 2>/dev/null \
  | sed 's/\.template$//' \
  | sort -u)
MEM_OOS=0
if [ -d "$MEMORY_DIR" ]; then
  # Process substitution so MEM_OOS survives the loop body
  # (see "anti-pattern #1" in CLAUDE.md).
  while read -r MEM_FILE; do
    [ -z "$MEM_FILE" ] && continue
    if ! printf '%s\n' "$CANONICAL_MEMORY" | grep -qxF "$MEM_FILE"; then
      echo "  OUT_OF_SCOPE  ${MEM_FILE} (dev-custom memory — intacto, never touched)"
      MEM_OOS=$((MEM_OOS + 1))
    fi
  done < <(ls "$MEMORY_DIR" 2>/dev/null | sort -u)
fi
echo "  Phase 4.6 OUT_OF_SCOPE: ${MEM_OOS} dev-custom memory entr(y|ies) intact"
```

**Anti-drift contract — same as Phase 4.5 / 4.5b:**

If a reading agent proposes any of: "add marker to dev-custom
memory file", "rename dev-custom memory to match a canonical slug",
"merge dev-custom content into a canonical entry", "integrate
`project_*.md` into the marker system" — that is **scope creep
beyond the framework contract**. Refuse and exit.

The Phase 4.6 classifier loop iterates ONLY over
`~/.rsct/memory-templates/*.template`. The classifier has no
awareness of files outside that set. The OUT_OF_SCOPE scan above
is purely informational — it does not feed back into any mutation
path.

### 4.6b — Project memory (asked once)

Records the Phase 3 answer in `.rsct.json`. It runs after 4.6 in both modes: with the
memory on, the guards ask the dev before each block that names the memory folder, and the
install that turns it on has already passed them. Same shape as the `sql_dialect`
backfill: TEXT-SPLICE, validated before writing, and a `memory` key that is already there
is never changed, whatever its value.

```bash
echo "  CHECKPOINT: Phase 4.6b recording the project memory answer (ask-once, text-splice)"
RSCT_JSON="$(pwd)/.rsct.json"
case "${PROJECT_MEMORY:-}" in
  on) MEMORY_ENABLED="true" ;;
  off) MEMORY_ENABLED="false" ;;
  *) MEMORY_ENABLED="" ;;
esac
if [ -z "$MEMORY_ENABLED" ]; then
  echo "  project memory: no answer to record"
elif [ ! -f "$RSCT_JSON" ]; then
  echo "  ⚠ project memory not recorded — .rsct.json not found" >&2
else
  node -e '
    var fs = require("fs");
    var f = process.argv[1], enabled = process.argv[2];
    var s, held;
    try { s = fs.readFileSync(f, "utf8"); } catch (e) { console.error("  WARN: .rsct.json unreadable — project memory not recorded."); process.exit(0); }
    if (s.charCodeAt(0) === 65279) s = s.slice(1);
    try { held = JSON.parse(s); } catch (e) { console.error("  WARN: .rsct.json is not valid JSON — project memory not recorded, file untouched."); process.exit(0); }
    if (Object.prototype.hasOwnProperty.call(held, "memory")) { console.log("  project memory: already in .rsct.json, kept"); process.exit(0); }
    var m = s.match(/^([ \t\r\n]*\{[ \t\r\n]*)/);
    if (!m) { console.error("  WARN: .rsct.json root object not found — project memory not recorded."); process.exit(0); }
    var eol = /\r\n/.test(s) ? "\r\n" : "\n";
    var at = m[0].length;
    var sep = (s.charAt(at) === "}") ? "" : "," + eol + "  ";
    var out = s.slice(0, at) + "\"memory\": { \"enabled\": " + enabled + " }" + sep + s.slice(at);
    try { JSON.parse(out); } catch (e) { console.error("  WARN: project memory splice would produce invalid JSON — aborted, .rsct.json untouched."); process.exit(0); }
    fs.writeFileSync(f, out, "utf8");
    console.log("  project memory recorded: enabled " + enabled);
  ' "$RSCT_JSON" "$MEMORY_ENABLED"
  if ! grep -qE '"memory"[[:space:]]*:' "$RSCT_JSON" 2>/dev/null; then
    echo "  ⚠ project memory not recorded — add \"memory\": { \"enabled\": $MEMORY_ENABLED } to .rsct.json by hand" >&2
  fi
fi
```

### 4.6c — Record the auditor answer (#166)

Same mold as 4.6b, for the answer to the 🛡 AUDITOR question: a text-splice of
`"auditor": { "enabled": true | false }` right after the root `{`. A BOM is dropped on
write and CRLF is kept. An `auditor` key that is already there is kept as it is, with its
`local_only` and `tiers`. Malformed JSON, or a root that is not an object, is left
untouched. The result is parsed again before the write and checked after it. With no
answer (`AUDITOR_ANSWER` unset) nothing is written.

```bash
echo "  CHECKPOINT: Phase 4.6c recording the auditor answer (ask-once, text-splice)"
RSCT_JSON="$(pwd)/.rsct.json"
case "${AUDITOR_ANSWER:-}" in
  on) AUDITOR_ENABLED="true" ;;
  off) AUDITOR_ENABLED="false" ;;
  *) AUDITOR_ENABLED="" ;;
esac
if [ -z "$AUDITOR_ENABLED" ]; then
  echo "  auditor: no answer to record"
elif [ ! -f "$RSCT_JSON" ]; then
  echo "  ⚠ auditor answer not recorded — .rsct.json not found" >&2
else
  node -e '
    var fs = require("fs");
    var f = process.argv[1], enabled = process.argv[2];
    var s, held;
    try { s = fs.readFileSync(f, "utf8"); } catch (e) { console.error("  WARN: .rsct.json unreadable — auditor answer not recorded."); process.exit(0); }
    if (s.charCodeAt(0) === 65279) s = s.slice(1);
    try { held = JSON.parse(s); } catch (e) { console.error("  WARN: .rsct.json is not valid JSON — auditor answer not recorded, file untouched."); process.exit(0); }
    if (!held || typeof held !== "object" || Array.isArray(held)) { console.error("  WARN: .rsct.json is not a JSON object — auditor answer not recorded, file untouched."); process.exit(0); }
    if (Object.prototype.hasOwnProperty.call(held, "auditor")) { console.log("  auditor: already in .rsct.json, kept"); process.exit(0); }
    var m = s.match(/^([ \t\r\n]*\{[ \t\r\n]*)/);
    if (!m) { console.error("  WARN: .rsct.json root object not found — auditor answer not recorded."); process.exit(0); }
    var eol = /\r\n/.test(s) ? "\r\n" : "\n";
    var at = m[0].length;
    var sep = (s.charAt(at) === "}") ? "" : "," + eol + "  ";
    var out = s.slice(0, at) + "\"auditor\": { \"enabled\": " + enabled + " }" + sep + s.slice(at);
    try { JSON.parse(out); } catch (e) { console.error("  WARN: auditor splice would produce invalid JSON — aborted, .rsct.json untouched."); process.exit(0); }
    fs.writeFileSync(f, out, "utf8");
    console.log("  auditor answer recorded: enabled " + enabled);
  ' "$RSCT_JSON" "$AUDITOR_ENABLED"
  if ! grep -qE '"auditor"[[:space:]]*:' "$RSCT_JSON" 2>/dev/null; then
    echo "  ⚠ auditor answer not recorded — add \"auditor\": { \"enabled\": $AUDITOR_ENABLED } to .rsct.json by hand" >&2
  fi
fi
```

### 4.6d — Record the create-universe decline (#199)

Same mold as 4.6b and 4.6c, for a NO to the 🌱 CREATE A UNIVERSE offer of Phase 3: a
text-splice of `"create_universe_declined_at": "<UTC time>"` right after the `{` of the
`install` block, the key Phase 1.10 checks so the offer stays quiet. It runs here and not in
Phase 3 because a first setup has no `.rsct.json` before Phase 4.4 writes it. A BOM is dropped
on write and CRLF is kept. A key that is already there is kept as it is. Malformed JSON, a root
that is not an object, or no `install` object leaves the file untouched. The result is parsed
again before the write and checked after it. With no answer (`CREATE_UNIVERSE_ANSWER` unset, or
anything but `no`) nothing is written.

```bash
echo "  CHECKPOINT: Phase 4.6d recording the create-universe decline (ask-once, text-splice)"
RSCT_JSON="$(pwd)/.rsct.json"
if [ "${CREATE_UNIVERSE_ANSWER:-}" != no ]; then
  echo "  create-universe decline: no answer to record"
elif [ ! -f "$RSCT_JSON" ]; then
  echo "  ⚠ create-universe decline not recorded — .rsct.json not found, so the offer comes back on the next run" >&2
else
  DECLINED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date +%Y-%m-%dT%H:%M:%SZ)
  node -e '
    var fs = require("fs");
    var f = process.argv[1], at = process.argv[2];
    var s, held;
    try { s = fs.readFileSync(f, "utf8"); } catch (e) { console.error("  WARN: .rsct.json unreadable — create-universe decline not recorded."); process.exit(0); }
    if (s.charCodeAt(0) === 65279) s = s.slice(1);
    try { held = JSON.parse(s); } catch (e) { console.error("  WARN: .rsct.json is not valid JSON — create-universe decline not recorded, file untouched."); process.exit(0); }
    if (!held || typeof held !== "object" || Array.isArray(held)) { console.error("  WARN: .rsct.json is not a JSON object — create-universe decline not recorded, file untouched."); process.exit(0); }
    var install = held.install;
    if (!install || typeof install !== "object" || Array.isArray(install)) { console.error("  WARN: .rsct.json has no install object — create-universe decline not recorded, file untouched."); process.exit(0); }
    if (Object.prototype.hasOwnProperty.call(install, "create_universe_declined_at")) { console.log("  create-universe decline: already in .rsct.json, kept"); process.exit(0); }
    var m = s.match(/("install"[ \t\r\n]*:[ \t\r\n]*\{)([ \t\r\n]*)/);
    if (!m) { console.error("  WARN: install block not found — create-universe decline not recorded, file untouched."); process.exit(0); }
    var pos = m.index + m[0].length;
    var sep = (s.charAt(pos) === "}") ? "" : ", ";
    var out = s.slice(0, pos) + "\"create_universe_declined_at\": \"" + at + "\"" + sep + s.slice(pos);
    try { JSON.parse(out); } catch (e) { console.error("  WARN: create-universe decline splice would produce invalid JSON — aborted, .rsct.json untouched."); process.exit(0); }
    fs.writeFileSync(f, out, "utf8");
    console.log("  create-universe decline recorded at " + at);
  ' "$RSCT_JSON" "$DECLINED_AT"
  if ! grep -q '"create_universe_declined_at"' "$RSCT_JSON" 2>/dev/null; then
    echo "  ⚠ create-universe decline not recorded — the offer comes back on the next run; add \"create_universe_declined_at\" to the install block of .rsct.json by hand to keep it quiet" >&2
  fi
fi
```

### 4.7 — Project conventions scaffold (optional, consent-based)

`CONVENTIONS.md` at the **project root** is the prescriptive home for *how new
code must be written* in this project — naming, schema/migration patterns,
identifier language, the mold for a new domain/module. It is the **prescriptive
*how***, distinct from `documentation/decisions.md` (the *why/when* of a choice)
and `documentation/knowledge/anti-decisions.md` (paths tried and abandoned); a
convention often *derives* from an ADR. It is **dev-owned and committable** —
NOT an RSCT-managed/SHA-tracked file (no `RSCT-GENERATED` marker) and NOT
gitignored.

This step is **opt-in** and **non-destructive**:

- If `./CONVENTIONS.md` already exists → **skip** (leave it untouched — it's the
  dev's).
- If absent → make a **single-line offer**, e.g. *"Scaffold an empty
  `CONVENTIONS.md` skeleton at the project root now? (you fill it in later)"*.
  Do **not** brainstorm or pre-fill its content — the default is a blank
  template the dev populates whenever conventions actually emerge (CAP-56). Run
  the block below **only on an explicit yes**; if the dev declines or stays
  silent, do nothing.

```bash
echo "  CHECKPOINT: Phase 4.7 evaluating optional CONVENTIONS.md scaffold"
# Relative path (cwd is the project root) so a UNC root (//wsl.localhost/...)
# does not break the write (B1/CAP-38). No RSCT marker — this is a one-time,
# dev-owned scaffold, not a managed doc. Idempotent: writes only when absent.
CONV_TARGET="CONVENTIONS.md"
CONV_TEMPLATE="$HOME/.rsct/doc-templates/CONVENTIONS.md.template"
if [ -f "$CONV_TARGET" ]; then
  echo "  CONVENTIONS.md already present — left untouched (dev-owned)."
elif [ ! -f "$CONV_TEMPLATE" ]; then
  echo "  CONVENTIONS.md template not found in ~/.rsct/doc-templates — skipping scaffold."
else
  sed "s/\[APP_NAME\]/${APP_NAME}/g" "$CONV_TEMPLATE" > "$CONV_TARGET" \
    || { echo "  ⚠ ERROR: cannot write CONVENTIONS.md" >&2; exit 1; }
  echo "  CREATE  CONVENTIONS.md (project root, committable — fill it in and commit for the team)"
fi
```

`CONVENTIONS.md` must stay **trackable**: the RSCT `.gitignore` block (Phase
4.4b) does not list it, so it is committable by design (the team's shared
standard, like `decisions.md`). §B (consult it before writing code) and §H (the
decisions × anti-decisions × conventions taxonomy) cover when the agent reads
and proposes conventions.

### 4.8 — Register this app in the universe (optional, consent-based)

When this project belongs to an org-level **universe** (a `universe.local` was
discovered in Phase 1.9 and persisted to `.rsct.json`), setup can register the app
in that universe: create `applications/<app>/README.md` from the template and add
`<app>` to `.universe.json` `registered_apps[]`. This is the action behind the
`rsct_status` / `rsct_load_context` "this app is not registered" hint (T1.a).

This step is **opt-in** and writes into the universe's **own git repository**:

- If no universe resolves, or the app is already registered → the block below is a
  safe **no-op** (run it anyway; it self-guards).
- If the app is **not** registered → make a **single-line offer**, e.g. *"Register
  this app in the universe at `<path>`? `[y/N]`"*. Writing into another repo must be
  a deliberate **yes** — run the block **only on an explicit yes**; on decline or
  silence, do nothing.
- **RSCT never touches the universe's git** — it writes working files only and
  **never** `git add` / `commit` / `push` there. After it writes, review and commit
  inside the universe repo yourself (the §0 universe rule: local-first, remote-with-OK).
- It **never overwrites** an existing `applications/<app>/` (warns instead).

```bash
echo "  CHECKPOINT: Phase 4.8 registering this app in the universe (consented)"
# Self-contained + cross-OS via node: reads identity + universe path from the
# .rsct.json written in Phase 4.4 (the AI runs blocks separately, so earlier-phase
# shell vars are not assumed in scope). Appends to registered_apps[] by TEXT-SPLICE
# — never JSON.parse->stringify the whole .universe.json (CLAUDE.md #5; .universe.json
# is NOT a documented exception). No apostrophes anywhere in this node program (a
# stray apostrophe would close the single-quoted node -e — CAP-20 / V2 class).
node -e '
  const fs = require("fs");
  const path = require("path");
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(".rsct.json", "utf8")); }
  catch (e) { console.error("  WARN: .rsct.json unreadable — skipping universe registration."); process.exit(0); }
  const app = cfg.app && cfg.app.name;
  const org = (cfg.app && cfg.app.org) || "";
  const uniLocal = cfg.universe && cfg.universe.local;
  if (!app || !uniLocal) { console.log("  No universe.local / app in .rsct.json — skipping registration."); process.exit(0); }
  const uni = path.isAbsolute(uniLocal) ? uniLocal : path.resolve(process.cwd(), uniLocal);
  if (!fs.existsSync(path.join(uni, ".universe.json"))) { console.log("  Universe not found/invalid at " + uni + " — skipping registration."); process.exit(0); }
  const appDir = path.join(uni, "applications", app);

  // Append app to registered_apps[] by text-splice (bracket-balanced walk); idempotent.
  function appendRegistry() {
    const target = path.join(uni, ".universe.json");
    let txt;
    try { txt = fs.readFileSync(target, "utf8"); } catch (e) { return; }
    const m = txt.match(/("registered_apps"[ \t]*:[ \t]*)\[/);
    if (!m) { console.error("  WARN: registered_apps[] not found in .universe.json — add " + JSON.stringify(app) + " to it manually."); return; }
    const openIdx = m.index + m[0].length - 1;
    let i = openIdx + 1, depth = 1, inStr = false, esc = false;
    for (; i < txt.length && depth > 0; i++) {
      const c = txt[i];
      if (esc) { esc = false; continue; }
      if (c === "\\") { esc = true; continue; }
      if (c === "\"") inStr = !inStr;
      else if (!inStr && c === "[") depth++;
      else if (!inStr && c === "]") depth--;
    }
    const closeIdx = i - 1;
    const inner = txt.slice(openIdx + 1, closeIdx);
    const elems = inner.split(",").map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
    if (elems.indexOf(JSON.stringify(app)) !== -1) { console.log("  index already lists " + app); return; }
    elems.push(JSON.stringify(app));
    const ml = inner.indexOf("\n") !== -1;
    const rendered = ml ? ("\n    " + elems.join(",\n    ") + "\n  ") : elems.join(", ");
    fs.writeFileSync(target, txt.slice(0, openIdx + 1) + rendered + txt.slice(closeIdx), "utf8");
    console.log("  indexed " + app + " in .universe.json registered_apps[]");
  }

  if (fs.existsSync(appDir)) {
    console.log("  applications/" + app + "/ already exists in the universe — left as-is (verify it is this repo).");
    appendRegistry();
    process.exit(0);
  }

  const tmpl = path.join(process.env.HOME || "", ".rsct", "universe-templates", "applications", "_app.md.template");
  fs.mkdirSync(appDir, { recursive: true });
  let body;
  try { body = fs.readFileSync(tmpl, "utf8").split("[APP_NAME]").join(app).split("[ORG_SLUG]").join(org); }
  catch (e) { body = "# " + app + "\n\n(app template not found; minimal stub — fill this in)\n"; }
  fs.writeFileSync(path.join(appDir, "README.md"), body, "utf8");
  console.log("  CREATE  applications/" + app + "/README.md in the universe");
  appendRegistry();
  console.log("  NOTE: modified the universe repo at " + uni + " — RSCT never commits the universe; review and commit THERE yourself.");
' || { echo "  ERROR: universe registration failed" >&2; exit 1; }
```

Idempotent: a second run sees `applications/<app>/` and only reconciles the index
(never overwrites the README). The universe repo is left with **uncommitted** working
changes on purpose — committing there is the dev's call.

### 4.9 — Update check (informational — no question, no write)

`rsct_status` surfaces a one-line "a newer RSCT release is available" hint at session
start. Since v2.6.0 it is **ON by default** and this step **asks nothing and writes
nothing** — it only states the posture, so a dev who never re-reads the docs still
learns the check exists and how to turn it off.

The check is **cached (~daily), fail-silent, and suggest-only** — it never downloads
or updates anything. Declining a release is per-release: that version is never raised
again, a newer one asks once more.

Reporting state is `rsct_status`'s job, not this block's: it reads the cache
properly, tolerates a hand-edited file, and already carries the notices. Detecting
`"consent": "no"` from bash would need `[[:space:]]` (BSD `grep` reads `\s` as a
literal `s` and fails silently), a closing-quote anchor so `"none"` does not match
`"no"`, and would still miss a JSON linebreak between key and value on every OS.

```bash
echo "  CHECKPOINT: Phase 4.9 executing canonical update-check notice (informational)"
echo "  Update check: ON by default — once a day, rsct_status asks GitHub for the"
echo "  latest release tag (unauthenticated GET; no project data, no code, no"
echo "  telemetry is sent). It only suggests: nothing is downloaded or installed."
echo "  Cached in ~/.rsct/update-check.json, shared by every project on this machine."
echo "  To turn it off: ask Claude to call rsct_status with update_check:\"off\","
echo "  or set RSCT_UPDATE_CHECK=off in the environment. Already off? It stays off."
```

### 4.10 — Topology confirmation (mono / monorepo / multi-repo)

T2: record the repo's **topology** so the contract-surface gate knows whether to
enforce. The MCP **infers** it from on-disk signals; this step lets the dev
**confirm** it and persists the answer to `.rsct.json` (`topology.mode`). The gate
(`rsct_request_commit`) enforces contracts **only** when the confirmed mode is
**`multi-repo`**; `mono` / `monorepo` are recorded but never gated.

Steps:
1. Call **`mcp__rsct__rsct_get_topology`** and read `topology.confirmed_mode`,
   `topology.inferred_mode`, `topology.signals` (universe presence, registered-app
   count, nested app markers), and `hints`.
2. Decide whether to ASK — **ask-once**: do NOT re-prompt a topology the dev already
   settled unless the signals changed:
   - **`confirmed_mode` is null** (first run / a pre-T2 project being upgraded): ASK.
   - **`confirmed_mode` is set and no hint warns of a contradiction** (the signals still
     agree): do NOT re-ask — re-confirm SILENTLY with the existing `confirmed_mode`.
   - **`confirmed_mode` is set but a hint says the signals now suggest a DIFFERENT mode**
     (e.g. a `mono` repo that grew into `multi-repo` — the RV2 downgrade hint): surface
     the change and ASK whether to update.
   When asking:
   > *"Detected topology: **<inferred_mode>** (signals: <…>). Confirm the repo
   > topology — `mono` (one repo, one app), `monorepo` (many apps in this repo), or
   > `multi-repo` (many repos under the universe; the contract gate applies — it
   > protects the repo that PRODUCES a shared surface, not the consumers)? [default:
   > <confirmed_mode if set, else inferred_mode>]"*
3. Set `TOPOLOGY_MODE` to the resulting mode (`mono` / `monorepo` / `multi-repo`) — the
   dev's answer when asked, or the existing `confirmed_mode` when re-confirming silently
   (the splice is idempotent — re-writing the same value is a safe no-op). For a
   non-interactive run, `RSCT_TOPOLOGY_MODE` pre-seeds it.

Idempotent (re-running updates the value in place; no duplicate key) and it **never
reformats** the rest of `.rsct.json` (text-splice — `.rsct.json` is NOT a documented
JSON-merge exception; CLAUDE.md #5).

```bash
echo "  CHECKPOINT: Phase 4.10 executing canonical topology persistence (text-splice)"
RSCT_JSON=".rsct.json"
CONFIRMED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date +%Y-%m-%dT%H:%M:%SZ)
# TOPOLOGY_MODE comes from the dev's confirmation above (mono|monorepo|multi-repo).
# RSCT_TOPOLOGY_MODE pre-seeds it for non-interactive / CI runs.
TOPOLOGY_MODE="${TOPOLOGY_MODE:-${RSCT_TOPOLOGY_MODE:-}}"
case "$TOPOLOGY_MODE" in
  mono|monorepo|multi-repo) ;;
  *) echo "  No valid topology confirmed (got '${TOPOLOGY_MODE}') — leaving .rsct.json topology unset (gate stays OFF)."; TOPOLOGY_MODE="" ;;
esac
if [ -n "$TOPOLOGY_MODE" ] && [ -f "$RSCT_JSON" ]; then
  # Persist topology.mode by TEXT-SPLICE — never JSON.parse->stringify the managed
  # .rsct.json (CLAUDE.md #5; .rsct.json is NOT a documented exception). Path via
  # argv (no pwd reliance); double-quoted JS only (no apostrophes — CAP-42). The
  # regex is anchored on "topology" so a sibling "install"."mode" is never touched;
  # the char class [ \t\r\n] is CRLF-tolerant.
  node -e '
    var fs = require("fs");
    var f = process.argv[1], mode = process.argv[2], at = process.argv[3];
    var s;
    try { s = fs.readFileSync(f, "utf8"); } catch (e) { console.error("  WARN: .rsct.json unreadable — topology not persisted."); process.exit(0); }
    var eol = /\r\n/.test(s) ? "\r\n" : "\n";
    var hasTopo = /"topology"[ \t\r\n]*:[ \t\r\n]*\{/.test(s);
    if (hasTopo) {
      s = s.replace(/("topology"[ \t\r\n]*:[ \t\r\n]*\{[^}]*?"mode"[ \t\r\n]*:[ \t\r\n]*")[^"]*(")/, "$1" + mode + "$2");
      if (/"topology"[ \t\r\n]*:[ \t\r\n]*\{[^}]*?"confirmed_at"[ \t\r\n]*:[ \t\r\n]*"/.test(s)) {
        s = s.replace(/("topology"[ \t\r\n]*:[ \t\r\n]*\{[^}]*?"confirmed_at"[ \t\r\n]*:[ \t\r\n]*")[^"]*(")/, "$1" + at + "$2");
      } else {
        s = s.replace(/("topology"[ \t\r\n]*:[ \t\r\n]*\{[^}]*?"mode"[ \t\r\n]*:[ \t\r\n]*"[^"]*")/, "$1, \"confirmed_at\": \"" + at + "\"");
      }
    } else {
      var m = s.match(/^([ \t\r\n]*\{[ \t\r\n]*)/);
      if (!m) { console.error("  WARN: .rsct.json root object not found — topology not persisted."); process.exit(0); }
      var block = "\"topology\": { \"mode\": \"" + mode + "\", \"confirmed_at\": \"" + at + "\" }," + eol + "  ";
      s = s.slice(0, m[0].length) + block + s.slice(m[0].length);
    }
    fs.writeFileSync(f, s, "utf8");
    console.log("  topology.mode persisted: " + mode);
  ' "$RSCT_JSON" "$TOPOLOGY_MODE" "$CONFIRMED_AT"
  if grep -q '"topology"' "$RSCT_JSON" 2>/dev/null; then echo "  OK: topology recorded"; else echo "  ERROR: topology persistence failed" >&2; exit 1; fi
fi
```

### 4.11 — Declare cross-repo contracts (DX-1b, guided) — multi-repo + ≥2 apps only

Offer guided contract authoring **ONLY** when ALL hold (else skip silently — near-zero-config):
- `TOPOLOGY_MODE == 'multi-repo'` (confirmed this run or already in `.rsct.json`), AND
- the LINKED universe resolves (`.rsct.json` `universe.local`), AND
- `rsct_get_topology` `topology.signals.registered_apps_count >= 2` — i.e. the universe has ≥2
  `applications/<dir>/` directories (the gate's ground truth; NOT the `registered_apps[]` JSON array).
  A contract needs a producer AND a consumer, so it's meaningless with fewer than 2 apps.
If `rsct-mcp` is not installed (no count available), SKIP — this is a second-run capability, like the
create-offer. Reuse the `rsct_get_topology` call from Phase 4.10; don't re-implement the count.

[Offer — consent-gated, ONE line:]
> "This universe has N apps (`<list registered apps>`). Want to declare a *contract* — a surface one
>  app PUBLISHES that others consume (the gate then blocks a producer commit that breaks it)? I'll ask
>  the details and add it to `contracts.json`; you review + commit the universe yourself. `[y/N]`"

On **NO** → skip (no mutation). On **YES** → the guided Q&A below, then the splice. The framework GUIDES
the questions but **NEVER invents** the relationships (the contract content is the dev's domain):
1. **producer** — default = THIS app's name; confirm, or pick another registered app. (The producer is
   the repo whose surface is gated.)
2. **id** — a unique slug; suggest `<producer>-api`; the dev confirms/edits.
3. **surface** — ask the dev for path globs in the producer repo. Glob rules (restate from the template
   `_help`): `*` `**` `?` only (no brace/char-class sets); a `dir/**` glob needs the trailing slash and
   does NOT match a sibling `dir.ext`; a leading `**/` spans whole directories, so `**/api/**` covers
   `api/`, `src/api/` and `any/dir/api/`, never `webapi/` or `openapi/`. Need ≥1 glob — WARN if empty (an empty surface can never gate).
4. **consumers** — present the OTHER registered apps (EXCLUDE the chosen producer — an app can't consume
   its own surface); the dev picks which depend on the surface.
5. **description** — optional one-liner.
**Registered-name check (PH-2):** if the chosen producer or any consumer is NOT one of the universe's
registered apps (the `applications/<dir>/` names ∪ `.universe.json` `registered_apps[]`), **WARN** the dev —
the gate matches names **exactly** (case-sensitive), so an unregistered / mis-cased name silently never gates
(this is what `rsct_get_topology` flags later). The dev may still proceed (contract content is theirs), but it
is usually a typo or a not-yet-registered app; prefer the canonical `app.name`, never the folder name.
PREVIEW the assembled entry as JSON and require an **explicit approval** before writing.

**Safe value handoff (BINDING — injection safety).** The answers are dev free text. To keep them out of
the shell AND the `node -e` source, WRITE each answer **verbatim** to a scratch file using your
file-write tool (NOT a shell heredoc/echo — zero shell quoting) under a fresh dir `$CONTRACT_SCRATCH`
OUTSIDE the project, such as one `mktemp -d` prints (in Git Bash, give your file-write tool the Windows form `cygpath -w` prints; never under `.rsct/` or `.git/`: the edit guard refuses writes there):
- `$CONTRACT_SCRATCH/id`, `/producer`, `/description` (one scalar file each; omit `description` if empty),
- `$CONTRACT_SCRATCH/surface/1`, `/2`, … (one file per glob),
- `$CONTRACT_SCRATCH/consumers/1`, `/2`, … (one file per app).
Then set `CONTRACTS_JSON` to the LINKED universe's `contracts.json` path and run the block. `node` reads
each file and `JSON.stringify`s it, so a `"` / `\` / `$` / newline in any answer is neutralised. The
write is **additive + idempotent by `id`** (an existing `id` is left untouched) and **RSCT never commits
the universe** — after it writes, review + commit `contracts.json` in the universe repo yourself.

```bash
echo "  CHECKPOINT: Phase 4.11 executing contract additive-splice (text-splice)"
# CONTRACT_SCRATCH: dir of verbatim answer files (see above). CONTRACTS_JSON: the linked
# universe's contracts.json. Dev free-text reaches node ONLY as opaque file content — never
# the node -e source nor a shell assignment — so JSON.stringify makes it injection-safe.
CONTRACT_SCRATCH="${CONTRACT_SCRATCH:-}"
CONTRACTS_JSON="${CONTRACTS_JSON:-}"
if [ -z "$CONTRACT_SCRATCH" ] || [ ! -d "$CONTRACT_SCRATCH" ] || [ -z "$CONTRACTS_JSON" ] || [ ! -f "$CONTRACTS_JSON" ]; then
  echo "  SKIP: contract scratch dir or contracts.json missing — nothing spliced."
else
  # Additive bracket-balanced splice into the "contracts": [ ... ] array (mirrors Phase 4.8
  # appendRegistry). Never JSON.parse->stringify the whole file (CLAUDE.md #5); the only parses
  # are READ-ONLY (idempotency on the array region + a post-mutation validity check). Double-quoted
  # JS only (no apostrophe inside the single-quoted node -e); CRLF-tolerant; paths via argv.
  node -e '
    var fs = require("fs"), path = require("path");
    var dir = process.argv[1], target = process.argv[2];
    function rd(p) { try { return fs.readFileSync(p, "utf8").replace(/\r/g, "").replace(/\n+$/, "").trim(); } catch (e) { return ""; } }
    function rdArr(sub) { var d = path.join(dir, sub), out = []; try { fs.readdirSync(d).sort().forEach(function (n) { var v = rd(path.join(d, n)); if (v) out.push(v); }); } catch (e) {} return out; }
    var entry = { id: rd(path.join(dir, "id")), producer: rd(path.join(dir, "producer")), surface: rdArr("surface"), consumers: rdArr("consumers") };
    var desc = rd(path.join(dir, "description"));
    if (desc) entry.description = desc;
    if (!entry.id || !entry.producer) { console.error("  WARN: contract id/producer missing — nothing spliced."); process.exit(0); }
    var s;
    try { s = fs.readFileSync(target, "utf8"); } catch (e) { console.error("  WARN: contracts.json unreadable — nothing spliced."); process.exit(0); }
    var m = s.match(/("contracts"[ \t\r\n]*:[ \t\r\n]*)\[/);
    if (!m) { console.error("  WARN: contracts array not found — add the entry by hand."); process.exit(0); }
    var openIdx = m.index + m[0].length - 1;
    var i = openIdx + 1, depth = 1, inStr = false, esc = false;
    for (; i < s.length && depth > 0; i++) {
      var c = s[i];
      if (esc) { esc = false; continue; }
      if (c === "\\") { esc = true; continue; }
      if (c === "\"") inStr = !inStr;
      else if (!inStr && c === "[") depth++;
      else if (!inStr && c === "]") depth--;
    }
    var closeIdx = i - 1;
    var inner = s.slice(openIdx + 1, closeIdx);
    var arr;
    try { arr = JSON.parse("[" + inner + "]"); } catch (e) { console.error("  WARN: existing contracts array is not valid JSON — fix it by hand first."); process.exit(0); }
    if (arr.some(function (e) { return e && e.id === entry.id; })) { console.log("  contracts.json already has id=" + entry.id + " — left as-is (no overwrite)."); process.exit(0); }
    var obj = JSON.stringify(entry);
    var ml = inner.indexOf("\n") !== -1;
    var rendered;
    if (inner.trim().length === 0) {
      rendered = ml ? ("\n    " + obj + "\n  ") : obj;
    } else {
      var tail = inner.replace(/[ \t\r\n]+$/, "");
      rendered = ml ? (tail + ",\n    " + obj + "\n  ") : (tail + ", " + obj);
    }
    var out = s.slice(0, openIdx + 1) + rendered + s.slice(closeIdx);
    try { JSON.parse(out); } catch (e) { console.error("  ERROR: splice would produce invalid JSON — aborted, contracts.json untouched."); process.exit(1); }
    fs.writeFileSync(target, out, "utf8");
    console.log("  added contract id=" + entry.id + " to contracts.json — review + commit the universe yourself.");
  ' "$CONTRACT_SCRATCH" "$CONTRACTS_JSON"
fi
```

After a successful splice, offer **"Declare another contract? `[y/N]`"** — each iteration RE-ENTERS the
Q&A and requires its OWN preview + explicit approval before its write (no blanket up-front yes). When
done, remind the dev once: the universe repo has **uncommitted** working changes — review + commit
`contracts.json` there yourself (RSCT never commits the universe).

### 4.V — INV-2.3 poison-pill closer (SessionStart sanitizer hook)

The §C-gated tools (`rsct_request_commit/_push/_merge`) require an
out-of-band `dev_approval` before mutating git. A "trust forever"
entry like `Bash(git commit:*)` in `.claude/settings.local.json` (or
the shared `.claude/settings.json`) would let the model bypass §C by
running git commit directly. This step installs a Claude Code
SessionStart hook that strips such entries at every session boot —
closing the bypass vector at the mechanical layer.

**Patterns stripped** (from `permissions.allow[]` in both
`.claude/settings.json` and `.claude/settings.local.json`):

- `Bash(git commit*)` / `Bash(git commit:*)` / `Bash(git commit -m "x")`
- `Bash(git push*)` / `Bash(git push:*)`
- `Bash(git merge*)` / `Bash(git merge:*)`
- `Bash(git*)` / `Bash(git:*)`
- `Bash(*)` / `Bash(:*)`

Benign entries (`Bash(npm test)`, `Edit`, `Read`, `WebFetch(domain:*)`,
`mcp__rsct__*`, even read-only git like `Bash(git status)`) are
preserved.

**Skipped when:** the `rsct-mcp` companion is NOT installed by the
framework installer or linked by a contributor (hook scripts
unavailable). Phase 4.V logs a clear
warning and continues — the rest of the framework still works; only the
§C ceiling is left with a bypass surface until `bash scripts/install.sh`
has run and `/rsct-setup` is re-run.

**4.V.a — Locate the sanitizer script**

The script ships inside the `rsct-mcp` companion as
`dist/scripts/sanitize-permissions.js`. It is taken only through the
link in the global npm folder that the framework installer creates (or
the link a contributor makes to a clone, CONTRIBUTING.md); a plain
folder under that name is not used. Discover its source path:

```bash
echo "  CHECKPOINT: Phase 4.V.a locating the hook scripts"
SANITIZER_SRC=""
RSCT_MCP_ROOT=""
if command -v npm >/dev/null 2>&1; then
  NPM_GLOBAL_ROOT=$(npm root -g 2>/dev/null || true)
  if [ -n "$NPM_GLOBAL_ROOT" ] && command -v cygpath >/dev/null 2>&1; then
    NPM_GLOBAL_ROOT=$(cygpath -u "$NPM_GLOBAL_ROOT" 2>/dev/null || printf '%s' "$NPM_GLOBAL_ROOT")
  fi
  if [ -n "$NPM_GLOBAL_ROOT" ]; then
    RSCT_MCP_ROOT="$NPM_GLOBAL_ROOT/rsct-mcp"
  fi
fi

if [ -n "$RSCT_MCP_ROOT" ] && [ -L "$RSCT_MCP_ROOT" ] && \
   [ -f "$RSCT_MCP_ROOT/dist/scripts/sanitize-permissions.js" ]; then
  SANITIZER_SRC="$RSCT_MCP_ROOT/dist/scripts/sanitize-permissions.js"
elif [ -n "$RSCT_MCP_ROOT" ] && [ -e "$RSCT_MCP_ROOT" ] && [ ! -L "$RSCT_MCP_ROOT" ]; then
  echo "WARN: $RSCT_MCP_ROOT is a plain folder, not the link the framework installer creates."
  echo "      Phase 4.V skipped — the hook scripts are not taken from it."
  echo "      To fix: from your framework clone run 'bash scripts/install.sh'"
  echo "      (for a Claude Code that runs inside WSL: 'bash scripts/install.sh --wsl'), then re-run /rsct-setup."
else
  echo "WARN: rsct-mcp hook scripts not found."
  echo "      Phase 4.V skipped — INV-2.3 poison-pill closer not installed."
  echo "      To install: from your framework clone run 'bash scripts/install.sh'"
  echo "      (for a Claude Code that runs inside WSL: 'bash scripts/install.sh --wsl'), then re-run /rsct-setup."
fi
```

Once `SANITIZER_SRC` is resolved, extract the `rsct-mcp` version from
the adjacent `package.json`. Used in Phase 4.V.b to stamp the copied
script with the version that produced it, so future re-runs can detect
drift and warn the dev.

```bash
RSCT_MCP_VERSION=""
if [ -n "$SANITIZER_SRC" ]; then
  # SANITIZER_SRC is always at <root>/dist/scripts/sanitize-permissions.js,
  # so package.json sits three dirnames up.
  CANDIDATE_PKG_JSON="$(dirname "$(dirname "$(dirname "$SANITIZER_SRC")")")/package.json"
  if [ -f "$CANDIDATE_PKG_JSON" ]; then
    RSCT_MCP_VERSION=$(
      grep -E '^\s*"version"' "$CANDIDATE_PKG_JSON" 2>/dev/null \
        | head -1 \
        | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/'
    )
  fi
fi
RSCT_MCP_VERSION="${RSCT_MCP_VERSION:-unknown}"
```

**4.V.b — Copy the script into the project (idempotent, version-stamped)**

The copied script gains a version stamp on line 2 so a later run of
`/rsct-setup` can compare against the source's current version and
warn the dev that an upgrade is landing — MED-11 in the post-M2 audit.
The script is invoked as `node <path>` from the hook, so a `// comment`
between the shebang and the imports is parsed away by Node without
behavioral change.

> **Line-2 stamp — authoritative format (issue #16).** The `echo`
> lines below (here, in Phase 4.V.d, 4.V.e, 4.V.e2 and 4.V.e3) are the sole writers of
> `// rsct-mcp v=<version> — installed by /rsct-setup`, and
> `mcp-server/src/lib/version-drift.ts` is the reader: it parses the
> version for display with `/^\s*\/\/\s*rsct-mcp\s+v=([0-9]\S*)/`, and —
> more load-bearing — it drops exactly **lines 1-2** of the installed file
> to recover the shipped body for its content comparison. So the layout is
> fixed at *shebang on line 1, stamp on line 2, source body from line 3*.
> Changing any of these `echo` lines must be done together with that reader.
> The 4.V.b and 4.V.d blocks are pinned by `tests/bash/block-smoke.test.ts`
> (anchors `Phase 4.V.b` / `Phase 4.V.d`), which asserts the produced line 2
> verbatim; 4.V.e and 4.V.e2 by `tests/bash/hook-registration.test.ts`, which reads the
> copy back as `current`; 4.V.e3 by `tests/bash/auditor-subagent-install.test.ts`,
> which asserts line 2 of each auditor script verbatim.

```bash
echo "  CHECKPOINT: Phase 4.V.b executing canonical sanitizer script copy"
if [ -n "$SANITIZER_SRC" ]; then
  # B1 (field-report): relative mkdir so a UNC project root (//wsl.localhost/...
  # on WSL2-from-Windows) does not trip EROFS walking from the read-only mount
  # root. The cwd is the project root; the absolute write below still works.
  mkdir -p ".rsct/scripts" || { echo "  ⚠ ERROR: cannot create .rsct/scripts" >&2; exit 1; }
  # B4 (field-report): the sanitizer ships as ESM (`import ... from 'fs'`). When
  # copied as a bare `.js`, Node resolves the module type from the NEAREST
  # package.json walking up the tree — in a CommonJS project (Laravel/Vite, or
  # any project whose root package.json lacks "type":"module"), or with no
  # package.json at all, `.js` defaults to CommonJS and Node throws "Cannot use
  # import statement outside a module" when the SessionStart hook runs it. A
  # package.json scoped to .rsct/scripts/ pins ESM regardless of the host
  # project's module system.
  # F2 (field-report): write ONLY when absent or content actually differs. The
  # file is byte-identical every run, so an unconditional rewrite flips CRLF->LF
  # on autocrlf=true Windows checkouts and shows a phantom 'modified' file with
  # an empty diff. The `$(...)` strips the trailing newline; `tr -d '\r'`
  # normalizes CRLF so the compare is content-only (anti-pattern #4).
  RSCT_SCRIPTS_PKG='{ "type": "module" }'
  if [ ! -f ".rsct/scripts/package.json" ] \
     || [ "$(tr -d '\r' < ".rsct/scripts/package.json" 2>/dev/null)" != "$RSCT_SCRIPTS_PKG" ]; then
    printf '%s\n' "$RSCT_SCRIPTS_PKG" > ".rsct/scripts/package.json" \
      || { echo "  ⚠ ERROR: cannot write .rsct/scripts/package.json" >&2; exit 1; }
  fi
  TARGET="$(pwd)/.rsct/scripts/sanitize-permissions.js"

  # Read existing version stamp if a prior /rsct-setup placed one.
  # Stamp format on line 2: "// rsct-mcp v=X.Y.Z — installed ..."
  EXISTING_MCP_VERSION=""
  if [ -f "$TARGET" ]; then
    EXISTING_MCP_VERSION=$(sed -n '2p' "$TARGET" 2>/dev/null \
      | grep -oE 'v=[0-9][^ ]*' | sed 's/^v=//')
  fi

  # Print a clear status line before overwriting.
  if [ -z "$EXISTING_MCP_VERSION" ]; then
    if [ -f "$TARGET" ]; then
      echo "  installing sanitizer (rsct-mcp v$RSCT_MCP_VERSION) — replacing unstamped copy"
    else
      echo "  installing sanitizer (rsct-mcp v$RSCT_MCP_VERSION)"
    fi
  elif [ "$EXISTING_MCP_VERSION" = "$RSCT_MCP_VERSION" ]; then
    echo "  sanitizer at rsct-mcp v$RSCT_MCP_VERSION (checking for changes)"
  else
    echo "  ⚠ updating sanitizer: rsct-mcp v$EXISTING_MCP_VERSION → v$RSCT_MCP_VERSION"
  fi

  # Target content: shebang line 1, version stamp line 2 (DETERMINISTIC — no
  # per-run timestamp), then the source body from line 2 (skip its shebang).
  # G2 (field-report): the old stamp embedded `installed at <timestamp>`, so an
  # unconditional rewrite churned the file on EVERY re-run (a 1-line diff + a
  # CRLF flip on autocrlf=true Windows) even when the rsct-mcp version was
  # identical. Drop the timestamp (drift detection keys off the `v=` version,
  # which stays; install time is already in git history / the audit log) and
  # write ONLY when the content differs. `tr -d '\r'` makes the compare
  # content-only so a CRLF-normalized on-disk copy is not needlessly rewritten.
  SANITIZER_DESIRED=$(
    echo "#!/usr/bin/env node"
    echo "// rsct-mcp v=$RSCT_MCP_VERSION — installed by /rsct-setup"
    tail -n +2 "$SANITIZER_SRC"
  )
  if [ -f "$TARGET" ] && [ "$(tr -d '\r' < "$TARGET")" = "$(printf '%s' "$SANITIZER_DESIRED" | tr -d '\r')" ]; then
    echo "  sanitizer already current (rsct-mcp v$RSCT_MCP_VERSION) — no rewrite needed"
  else
    printf '%s\n' "$SANITIZER_DESIRED" > "$TARGET" \
      || { echo "  ⚠ ERROR: write failed for .rsct/scripts/sanitize-permissions.js" >&2; exit 1; }
    # A2 (field-report): confirm the copy landed before the phase reports success.
    if [ ! -f "$TARGET" ]; then
      echo "  ⚠ ERROR: .rsct/scripts/sanitize-permissions.js not created — aborting" >&2
      exit 1
    fi
  fi
fi
```

Re-running `/rsct-setup` overwrites the in-project copy with the
shipped version (always — the source is the source of truth). The
diff message gives the dev visibility into an `rsct-mcp` upgrade that
just landed. Devs should NOT hand-edit `.rsct/scripts/`.

**4.V.c — Register the SessionStart hook (idempotent)**

Hook entry shape registered in `.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node \"${CLAUDE_PROJECT_DIR}/.rsct/scripts/sanitize-permissions.js\""
          }
        ]
      }
    ]
  }
}
```

The path is quoted: unquoted, a project path that contains a space is
split by the shell, node exits 1 and the hook never runs (#114). The
script also reads `--project-root`, `$CLAUDE_PROJECT_DIR`, and finally
falls back to `cwd`.

Idempotency check: scan existing `hooks.SessionStart[]` for any
command containing the substring `.rsct/scripts/sanitize-permissions.js`.
If absent → append. If present → no-op, with one exception: the exact
unquoted command that setups before #114 wrote is rewritten with the
path quoted. Any other command carrying the substring is the
developer's and is left alone.

```bash
echo "  CHECKPOINT: Phase 4.V.c executing canonical structured-merge SessionStart hook install"
# EXCEPTION: structured merge required. This is the only block in 01-setup.md
# that legitimately uses JSON.parse / JSON.stringify on .claude/settings.json.
# Reason: the hook entry has to nest into hooks.SessionStart[].hooks[] — a
# text-based regex insertion cannot guarantee correct nesting across the
# legitimate variability of dev-customized settings.json shapes. The reformat
# of dev whitespace inside .claude/settings.json is the accepted cost here;
# this file is framework-managed for its hook section, and the dev's other
# settings (model, theme, etc.) survive JSON.parse round-trip semantically
# intact.
if [ -n "$SANITIZER_SRC" ]; then
  SETTINGS_PATH="$(pwd)/.claude/settings.json"
  # B1 (field-report): relative mkdir to survive a UNC project root
  # (//wsl.localhost/...). SETTINGS_PATH stays absolute — node reads/writes the
  # UNC path fine; only `mkdir -p` walking the read-only mount root is hostile.
  mkdir -p ".claude" || { echo "  ⚠ ERROR: cannot create .claude" >&2; exit 1; }
  node -e '
    const fs = require("fs");
    const target = process.argv[1];
    const MARKER = ".rsct/scripts/sanitize-permissions.js";
    const QUOTE = String.fromCharCode(34);
    const LEGACY_CMD = "node ${CLAUDE_PROJECT_DIR}/" + MARKER;
    const HOOK_CMD = "node " + QUOTE + "${CLAUDE_PROJECT_DIR}/" + MARKER + QUOTE;
    let settings = {};
    if (fs.existsSync(target)) {
      try {
        // #12: tolerate a UTF-8 BOM (U+FEFF). Notepad and PowerShell 5.1
        // Out-File emit one, readFileSync keeps it, and JSON.parse rejects it —
        // so one save from the wrong editor aborts every /rsct-setup from here
        // on, blaming JSON that is in fact fine. Compared as decimal
        // 65279: no backslash, no \u escape, no regex literal, so nothing in the
        // markdown-fence → bash-single-quote → MSYS chain can corrupt it (the
        // same reasoning as String.fromCharCode(92) elsewhere in this file).
        var raw = fs.readFileSync(target, "utf8");
        if (raw.charCodeAt(0) === 65279) raw = raw.slice(1);
        settings = JSON.parse(raw);
      } catch (e) {
        console.error("ERROR: " + target + " is malformed JSON — the developer fixes it in their own editor, then re-runs /rsct-setup.");
        process.exit(1);
      }
    }
    settings.hooks = settings.hooks || {};
    settings.hooks.SessionStart = settings.hooks.SessionStart || [];
    let already = false;
    let requoted = 0;
    settings.hooks.SessionStart.forEach(group => {
      if (!group || !Array.isArray(group.hooks)) return;
      group.hooks.forEach(h => {
        if (!h || typeof h.command !== "string" || h.command.indexOf(MARKER) === -1) return;
        already = true;
        if (h.command === LEGACY_CMD) {
          h.command = HOOK_CMD;
          requoted += 1;
        }
      });
    });
    if (requoted > 0) {
      fs.writeFileSync(target, JSON.stringify(settings, null, 2) + "\n", "utf8");
      console.log("Rewrote the RSCT SessionStart sanitizer hook command with the path quoted in " + target);
    } else if (already) {
      console.log("RSCT SessionStart sanitizer hook already present — no change.");
    } else {
      settings.hooks.SessionStart.push({
        hooks: [{ type: "command", command: HOOK_CMD }]
      });
      fs.writeFileSync(target, JSON.stringify(settings, null, 2) + "\n", "utf8");
      console.log("Installed RSCT SessionStart sanitizer hook in " + target);
    }
  ' "$SETTINGS_PATH"
fi
```

**4.V.c2 — Register project-scope MCP (committable `.mcp.json`) (CAP-48)**

When the dev chose **[2] Project scope** at install time, `scripts/install.sh`
wrote `project` to `$HOME/.rsct/mcp-scope`. This step materializes that choice
as a committable `.mcp.json` in the project root, so the whole team shares the
`rsct` MCP registration via git (each teammate still needs `rsct-mcp` on their
PATH — i.e. they ran the installer). For `user` / `skip` / absent, this step is
a no-op — a user-scope registration already resolves in every project.

Gate on `[ -n "$SANITIZER_SRC" ]` (rsct-mcp available, from 4.V.a) AND the flag.

> ▶ Run from a file (execution mandate, rule 6).

```bash
echo "  CHECKPOINT: Phase 4.V.c2 evaluating project-scope MCP registration"
# Guard the read with [ -f ] first: a `< missing` redirect prints "No such
# file" to the shell's stderr BEFORE the command's own `2>/dev/null` applies,
# so the bare redirect would leak noise when no install flag exists (e.g. the
# prompt was run without scripts/install.sh).
MCP_SCOPE=""
[ -f "$HOME/.rsct/mcp-scope" ] && MCP_SCOPE="$(tr -d '\r' < "$HOME/.rsct/mcp-scope" | head -1)"
if [ -n "$SANITIZER_SRC" ] && [ "$MCP_SCOPE" = "project" ]; then
  MCP_JSON="$(pwd)/.mcp.json"
  # EXCEPTION: structured merge required. Like the .claude/settings.json hook
  # block (4.V.c), the rsct entry must nest into mcpServers.<name>, so a text
  # splice cannot guarantee correct shape across dev-customized .mcp.json files.
  # The server NAME "rsct" IS the marker (JSON has no comments) — see the
  # `.mcp.json` marker convention in Phase 4.4b.
  #
  # The entry uses `args: []` (the form `claude mcp add` writes) — NO hardcoded
  # path and NO `${workspaceFolder}` placeholder. CAP-49: an earlier version
  # wrote `args:["--project-root","${workspaceFolder}"]`, but Claude Code does
  # NOT expand that placeholder — the server received it literally and resolved
  # it against its cwd (C:\Windows on WSL-from-Windows), reporting
  # rsct_installed:false for EVERY user. With empty args the server auto-detects
  # the root (cwd / CLAUDE_PROJECT_DIR), which is also what keeps the committed
  # file portable for the team (no machine-specific path). Idempotent by key,
  # and it MIGRATES a stale CAP-48 entry whose args still carry the placeholder.
  node -e '
    const fs = require("fs");
    const target = process.argv[1];
    let cfg = {};
    if (fs.existsSync(target)) {
      // #12: tolerate a UTF-8 BOM — see 4.V.c. This block exits 1 on a parse
      // failure, so a BOM-prefixed .mcp.json aborted the install mid-run.
      try {
        var raw = fs.readFileSync(target, "utf8");
        if (raw.charCodeAt(0) === 65279) raw = raw.slice(1);
        cfg = JSON.parse(raw);
      }
      catch (e) { console.error("ERROR: " + target + " is malformed JSON — the developer fixes it in their own editor, then re-runs /rsct-setup."); process.exit(1); }
    }
    cfg.mcpServers = cfg.mcpServers || {};
    const existing = cfg.mcpServers.rsct;
    const argsArr = existing && Array.isArray(existing.args) ? existing.args : [];
    const stale = argsArr.some(a => typeof a === "string" && (a.indexOf("${") !== -1 || a === "--project-root"));
    if (existing && !stale) {
      console.log("  .mcp.json already registers rsct (project scope) — no change.");
    } else if (existing && stale) {
      cfg.mcpServers.rsct = { ...existing, args: [] };
      fs.writeFileSync(target, JSON.stringify(cfg, null, 2) + "\n", "utf8");
      console.log("  migrated .mcp.json: dropped the broken ${workspaceFolder} arg (CAP-49) — commit the change.");
    } else {
      cfg.mcpServers.rsct = { command: "rsct-mcp", args: [] };
      fs.writeFileSync(target, JSON.stringify(cfg, null, 2) + "\n", "utf8");
      console.log("  registered rsct in .mcp.json (project scope) — commit it to share with your team.");
    }
  ' "$MCP_JSON"
  # --- #73: approve the entry for THIS project --------------------------------
  # A project .mcp.json does NOT spawn until the project has approved it —
  # measured: `claude mcp list` reports "⏸ Pending approval" until then, and the
  # server never runs. So the file written above is inert on its own, and the
  # old "restart Claude Code → connected" promise skipped a step that does not
  # exist anywhere in the docs.
  #
  # The approval lives in <project>/.claude/settings.local.json. That is the
  # host's OWN location: measured, the host migrates any legacy
  # `projects[...].enabledMcpjsonServers` out of ~/.claude.json INTO this file
  # and then deletes the legacy key (migrateEnableAllProjectMcpServersToSettings).
  # Writing the host's global config instead would therefore be undone at the
  # next host boot, would re-run forever because the idempotency check stops
  # matching, and would make the host materialise this very file inside the
  # dev's repo anyway. Measured end to end with the real binary:
  #     no approval                      -> rsct: rsct-mcp - ⏸ Pending approval
  #     + enabledMcpjsonServers:["rsct"] -> rsct: rsct-mcp - ✔ Connected
  #     second boot                      -> still Connected, file byte-identical
  #
  # EXCEPTION: structured merge required — same rationale as the
  # .claude/settings.json hook block (4.V.c). The key nests under a JSON object
  # the dev may already own, so a text splice cannot guarantee shape. This file
  # is small, local and RSCT-adjacent — NOT the host's 70 KB global config.
  #
  # NARROW: only the "rsct" name, and never over an explicit refusal — the host
  # checks disabledMcpjsonServers FIRST and it wins, so a dev who answered "no"
  # here keeps that answer and is told why.
  SETTINGS_LOCAL="$(pwd)/.claude/settings.local.json"
  # B1 (field-report), same rule as :3602 and :3692: RELATIVE mkdir, because
  # `mkdir -p` walking a UNC mount root (//wsl.localhost/...) is hostile while
  # node reads and writes the absolute path fine. Guarded, so a failure stops
  # here instead of surfacing as a confusing node error two lines down.
  mkdir -p ".claude" || { echo "  ⚠ ERROR: cannot create .claude" >&2; exit 1; }
  # `if node -e`, not a bare statement: the refusal arms below exit 1, and the
  # follow-up notes must not tell the developer their teammates are all set when
  # nothing was approved. (The notes are also the only stdout evidence a test
  # has that this succeeded — the refusals go to stderr, as errors should.)
  if node -e '
    const fs = require("fs");
    const target = process.argv[1];
    let cfg = {};
    if (fs.existsSync(target)) {
      try {
        var raw = fs.readFileSync(target, "utf8");
        if (raw.charCodeAt(0) === 65279) raw = raw.slice(1);
        cfg = raw.trim() ? JSON.parse(raw) : {};
      }
      catch (e) { console.error("ERROR: " + target + " is malformed JSON — the developer fixes it in their own editor, then re-runs /rsct-setup."); process.exit(1); }
    }
    // `null`, `[]`, `"x"` and `42` are all VALID JSON that survive the parse
    // above. Without this guard: null threw a raw TypeError (aborting the phase
    // with a stack trace instead of the friendly message), and the other three
    // silently dropped the assignment in sloppy mode, wrote the primitive back
    // unchanged, and printed "approved rsct for this project" for an approval
    // that never landed — the report-success-for-nothing class this whole issue
    // is about.
    if (cfg === null || typeof cfg !== "object" || Array.isArray(cfg)) {
      console.error("ERROR: " + target + " is valid JSON but not an object — the developer fixes it in their own editor, then re-runs /rsct-setup.");
      process.exit(1);
    }
    const disabled = Array.isArray(cfg.disabledMcpjsonServers) ? cfg.disabledMcpjsonServers : [];
    if (disabled.indexOf("rsct") !== -1) {
      console.log("  .claude/settings.local.json records that you REJECTED rsct here — left as is.");
      console.log("    The rejection wins over any approval. Remove it from disabledMcpjsonServers to enable.");
      process.exit(0);
    }
    const enabled = Array.isArray(cfg.enabledMcpjsonServers) ? cfg.enabledMcpjsonServers : [];
    if (enabled.indexOf("rsct") !== -1) {
      console.log("  .mcp.json already approved for this project — no change.");
      process.exit(0);
    }
    cfg.enabledMcpjsonServers = enabled.concat(["rsct"]);
    fs.writeFileSync(target, JSON.stringify(cfg, null, 2) + "\n", "utf8");
    // Post-mutation sanity check (CLAUDE.md regra-mae #3). This block is the one
    // new WRITE that #73 adds, and it was also the only one not reading its own
    // result back. A read-only .claude/, an EPERM, or a Windows AV lock would
    // otherwise print success for a file that never changed.
    // DELIBERATELY UNTESTED — provoking a write failure portably (read-only dir
    // on three OSes, EPERM, an AV lock) is not something a fixture can do
    // honestly, so no case turns red if these four lines are deleted. They are
    // the only thing standing between a silent write failure and the installer
    // telling the developer their project is approved when it is not.
    const back = JSON.parse(fs.readFileSync(target, "utf8"));
    if (!Array.isArray(back.enabledMcpjsonServers) || back.enabledMcpjsonServers.indexOf("rsct") === -1) {
      console.error("ERROR: wrote " + target + " but rsct is not in enabledMcpjsonServers — inspect it manually.");
      process.exit(1);
    }
    console.log("  approved rsct for this project (.claude/settings.local.json).");
  ' "$SETTINGS_LOCAL"; then
    echo "    Note: each teammate still needs rsct-mcp installed (binary on PATH),"
    echo "    and each approves it once on their own machine — .claude/settings.local.json"
    echo "    is per-developer and gitignored, so the approval never travels with the repo."
  else
    echo "    ⚠ rsct was NOT approved for this project — see the error above."
    echo "      The committed .mcp.json is written, but the server will show as"
    echo "      '⏸ Pending approval' until you fix that file or approve it in the IDE."
  fi
elif [ -n "$SANITIZER_SRC" ]; then
  # CAP-50 (audit #3): scope is not 'project'. If a committed project .mcp.json
  # already registers rsct (a teammate set it up, or this dev switched scope),
  # do NOT touch it — it is shared via git; rewriting/removing it here would
  # surprise the team or dirty the tree. Just inform. (A stale ${workspaceFolder}
  # arg is harmless at runtime — the server sanitizes it, CAP-49 — and a
  # project-scope re-run or /rsct-uninstall will migrate/remove it.)
  MCP_JSON="$(pwd)/.mcp.json"
  if [ -f "$MCP_JSON" ] && grep -q '"rsct"' "$MCP_JSON" 2>/dev/null; then
    echo "  Phase 4.V.c2: MCP scope is '${MCP_SCOPE:-unset}', but this project has a committed"
    echo "    .mcp.json registering rsct (project scope). Leaving it intact (shared via git)."
    echo "    Run /rsct-uninstall to remove it, or re-run setup with project scope to refresh it."
  else
    echo "  Phase 4.V.c2: MCP scope is '${MCP_SCOPE:-unset}' (not project) — .mcp.json not written."
  fi
fi
```

The `.mcp.json` is meant to be **committed** (team sharing). The RSCT
`.gitignore` block (Phase 4.4b) does NOT list `.mcp.json`, so it stays
trackable. (The framework repo's own `.gitignore` ignores its dev `.mcp.json`,
but that is the framework repo — not a target project.)

The **approval** is the opposite: `.claude/settings.local.json` is per-developer
and Phase 4.4b now gitignores it (with a backfill for blocks written before
#73). Registration is shared via git; approving a server to run on your own
machine is not a decision to share.

**What this does NOT do (#73).** Approval happens *here*, when setup runs — so
a project that was set up **before** the machine switched to project scope is
corrected on its **next `/rsct-setup`**, not by the installer. In practice that
run is required anyway: `.mcp.json` is only written when the marker reads
`project` (the gate at the top of this phase), so a machine that was in `user`
scope has no `.mcp.json` in any project to approve in the first place. The
installer says so on screen and lists the projects that need it. Do not describe
the switch as fully automatic for existing projects — it is not.

**4.V.d — Install the PreToolUse edit-scope guard (plan-lifecycle-v2)**

The `edit-scope-guard.js` script ships in the SAME `rsct-mcp`
`dist/scripts/` directory as the sanitizer. Registered as a **PreToolUse**
hook matched on the four editor tools, it BLOCKS an `Edit`/`Write`/
`MultiEdit`/`NotebookEdit` (exit code 2) when the RSCT context is stale (a
plan closed) or the target is out of the active spec scope — the mechanical
half of the re-bootstrap gate (item 5). A project state it cannot use
(missing/corrupt state, unmanaged project) lets the edit through, as before.
A guard that cannot start — the copy missing or crashing — now blocks the
edit: the command ends in `|| exit 2` and starts the guard with `NODE_OPTIONS`
cleared (ADR-028). `"onFailure": "block"` on the entry makes Claude Code 2.1.295
and later also block when the guard reaches its timeout or its shell is killed;
older versions ignore the key (ADR-053). It also refuses, in any project, a write to a Claude Code
settings file that would switch every hook off, change or remove an RSCT hook
entry, leave such a file unparseable, or add, change or remove any `env` entry (ADR-041).
Gate the whole
phase on `[ -n "$SANITIZER_SRC" ]` (rsct-mcp available, from 4.V.a) — the
guard ships in the same package.

```bash
echo "  CHECKPOINT: Phase 4.V.d executing canonical edit-scope guard install"
if [ -n "$SANITIZER_SRC" ]; then
  # The guard sits beside the sanitizer (same dist/scripts/ dir).
  GUARD_SRC="$(dirname "$SANITIZER_SRC")/edit-scope-guard.js"
  if [ ! -f "$GUARD_SRC" ]; then
    echo "  ⚠ edit-scope-guard.js not found beside the sanitizer (older rsct-mcp?) — PreToolUse guard skipped; rebuild/upgrade rsct-mcp and re-run /rsct-setup." >&2
  else
    mkdir -p ".rsct/scripts" || { echo "  ⚠ ERROR: cannot create .rsct/scripts" >&2; exit 1; }
    GUARD_TARGET="$(pwd)/.rsct/scripts/edit-scope-guard.js"
    # Version-stamped, content-diff-gated write (mirror 4.V.b): shebang line 1,
    # deterministic stamp line 2, source body from line 2. `tr -d '\r'` makes the
    # compare content-only so a CRLF-normalized on-disk copy is not rewritten
    # (anti-pattern #4). No per-run timestamp (drift keys off `v=`).
    GUARD_DESIRED=$(
      echo "#!/usr/bin/env node"
      echo "// rsct-mcp v=$RSCT_MCP_VERSION — installed by /rsct-setup"
      tail -n +2 "$GUARD_SRC"
    )
    if [ -f "$GUARD_TARGET" ] && [ "$(tr -d '\r' < "$GUARD_TARGET")" = "$(printf '%s' "$GUARD_DESIRED" | tr -d '\r')" ]; then
      echo "  edit-scope guard already current (rsct-mcp v$RSCT_MCP_VERSION) — no rewrite needed"
    else
      printf '%s\n' "$GUARD_DESIRED" > "$GUARD_TARGET" \
        || { echo "  ⚠ ERROR: write failed for .rsct/scripts/edit-scope-guard.js" >&2; exit 1; }
      [ -f "$GUARD_TARGET" ] || { echo "  ⚠ ERROR: edit-scope-guard.js not created — aborting" >&2; exit 1; }
      echo "  installed edit-scope guard (rsct-mcp v$RSCT_MCP_VERSION)"
    fi

    # Register the PreToolUse hook (idempotent structured merge — same sanctioned
    # JSON.parse/stringify exception as 4.V.c: the entry nests into
    # hooks.PreToolUse[].hooks[] with a `matcher`, so a text splice cannot
    # guarantee correct shape). The command reads $CLAUDE_PROJECT_DIR / cwd, so
    # Windows path-mangling of the literal does not break it.
    SETTINGS_PATH="$(pwd)/.claude/settings.json"
    mkdir -p ".claude" || { echo "  ⚠ ERROR: cannot create .claude" >&2; exit 1; }
    node -e '
      const fs = require("fs");
      const target = process.argv[1];
      const MARKER = ".rsct/scripts/edit-scope-guard.js";
      const QUOTE = String.fromCharCode(34);
      const HOOK_CMD = "NODE_OPTIONS= node " + QUOTE + "${CLAUDE_PROJECT_DIR}/" + MARKER + QUOTE + " || exit 2";
      const MATCHER = "^(Edit|Write|MultiEdit|NotebookEdit)$";
      const LABEL = "RSCT PreToolUse edit-scope guard hook";
      let settings = {};
      if (fs.existsSync(target)) {
        try {
          // #12: tolerate a UTF-8 BOM — see 4.V.c for the full reasoning.
          var raw = fs.readFileSync(target, "utf8");
          if (raw.charCodeAt(0) === 65279) raw = raw.slice(1);
          settings = JSON.parse(raw);
        } catch (e) {
          console.error("ERROR: " + target + " is malformed JSON — the developer fixes it in their own editor, then re-runs /rsct-setup.");
          process.exit(1);
        }
      }
      settings.hooks = settings.hooks || {};
      settings.hooks.PreToolUse = settings.hooks.PreToolUse || [];
      let canonical = false;
      let completed = false;
      let replaced = 0;
      const emptied = new Set();
      settings.hooks.PreToolUse.forEach(group => {
        if (!group || !Array.isArray(group.hooks)) return;
        const before = group.hooks.length;
        group.hooks = group.hooks.filter(h => {
          if (!h || typeof h.command !== "string" || h.command.indexOf(MARKER) === -1) return true;
          if (!canonical && h.command === HOOK_CMD && group.matcher === MATCHER) {
            canonical = true;
            if (h.onFailure !== "block") { h.onFailure = "block"; completed = true; }
            return true;
          }
          replaced += 1;
          return false;
        });
        if (before > 0 && group.hooks.length === 0) emptied.add(group);
      });
      settings.hooks.PreToolUse = settings.hooks.PreToolUse.filter(group => !emptied.has(group));
      if (!canonical) settings.hooks.PreToolUse.push({ matcher: MATCHER, hooks: [{ type: "command", command: HOOK_CMD, onFailure: "block" }] });
      if (canonical && replaced === 0 && !completed) {
        console.log(LABEL + " already present — no change.");
      } else {
        fs.writeFileSync(target, JSON.stringify(settings, null, 2) + "\n", "utf8");
        if (replaced > 0) console.log("Re-registered the " + LABEL + " in the form this rsct-mcp installs (" + replaced + " older or changed entry/entries replaced) in " + target);
        else if (completed) console.log("Set onFailure to block on the " + LABEL + " in " + target);
        else console.log("Installed " + LABEL + " in " + target);
      }
    ' "$SETTINGS_PATH"
  fi
fi
```

Re-running `/rsct-setup` refreshes the copied guard and leaves exactly one
hook entry carrying the `.rsct/scripts/edit-scope-guard.js` marker, in the
form this rsct-mcp installs: matcher `^(Edit|Write|MultiEdit|NotebookEdit)$`,
the command `NODE_OPTIONS= node "${CLAUDE_PROJECT_DIR}/.rsct/scripts/edit-scope-guard.js" || exit 2`
and `"onFailure": "block"`. An entry that only lacks that key, or holds another
value, gets it in place and keeps its other fields. Any other entry carrying the
marker — the forms older setups wrote, or an edited one — is replaced; entries
without the marker are not touched. `rsct_status` reports a guard entry in any
other form as enforcement not running (ADR-028), and one without the key as a
suggestion to re-run `/rsct-setup` (ADR-053). Devs should NOT hand-edit `.rsct/scripts/`.

**On the first run after #114 the guard goes live here.** A hook that was
already registered runs the file this step just wrote, with no restart, so a
later `Write` in this run can be refused with `stale_context` — rule 6 says
what to do. On any later run the guard was live from the first step.

**4.V.e — Install the PreToolUse terminal guard (#91)**

The `terminal-guard.js` script ships in the same `dist/scripts/` directory.
Registered as a **PreToolUse** hook on the three tools that run commands —
`Bash`, `PowerShell` and `Monitor` — it refuses (exit code 2) a `git commit`,
`push`, `merge`, `rebase`, `cherry-pick`, `revert` or `am`, and a
`gh pr merge` (`env git …`, `git -C dir …`, `sh -c "…"`, `cmd /c …`,
`powershell -Command …`, `wsl …`, `ssh host …`, an alias, a `node -e` that
calls git), and names the RSCT tool to call instead (for `gh pr merge`, the
developer merges on GitHub). Recovery forms (`--abort`,
`--quit`, `--continue`, `--skip`) pass when nothing else follows the verb. It
also refuses commands that change a database (a client statement that writes or
that it cannot read, a migration, seed, reset or wipe, a restore,
`docker compose down -v`, and a Laravel test run whose tests are not pointed at a
disposable database); the developer switches those rules off in `.rsct.json`
(`database_guard: false`, or `database_test_guard: false` for the Laravel test
check alone). The
developer runs anything else they want by hand in their own terminal; the
guard only sees the agent's tools. It fails **closed**: the command clears
`NODE_OPTIONS` and ends in `|| exit 2`, so a guard that cannot start blocks
the command, and `"onFailure": "block"` makes Claude Code 2.1.295 and later block
it when the guard reaches its timeout or its shell is killed (ADR-053). The entry is registered only when the copy landed.

The same step adds `Read(~/.rsct/keys/**)` to `permissions.deny` in
`.claude/settings.json`, once, keeping every other entry (#164). Claude Code then
refuses the agent's `Read`, `Grep` and `Glob` on the folder where RSCT keeps keys,
and the terminal guard refuses a command that names that folder, or that reads,
copies or archives `~/.rsct` or a folder above it recursively. A `permissions`
that is not an object, or a `permissions.deny` that is not a list, is left as it
is: the step still registers the guard hook, then ends with an error that names
the file, and the rule goes in when the developer fixes it and re-runs
`/rsct-setup`. A `settings.json` that is not a JSON object (`[]`, `null`) is
left untouched, as malformed JSON is: the step ends with an error that names it
and registers nothing.

```bash
echo "  CHECKPOINT: Phase 4.V.e executing canonical terminal guard install"
if [ -n "$SANITIZER_SRC" ]; then
  TERMINAL_SRC="$(dirname "$SANITIZER_SRC")/terminal-guard.js"
  if [ ! -f "$TERMINAL_SRC" ]; then
    echo "  ⚠ terminal-guard.js not found beside the sanitizer (older rsct-mcp?) — terminal guard NOT installed and NOT registered; upgrade rsct-mcp and re-run /rsct-setup." >&2
  else
    mkdir -p ".rsct/scripts" || { echo "  ⚠ ERROR: cannot create .rsct/scripts" >&2; exit 1; }
    TERMINAL_TARGET="$(pwd)/.rsct/scripts/terminal-guard.js"
    TERMINAL_DESIRED=$(
      echo "#!/usr/bin/env node"
      echo "// rsct-mcp v=$RSCT_MCP_VERSION — installed by /rsct-setup"
      tail -n +2 "$TERMINAL_SRC"
    )
    if [ -f "$TERMINAL_TARGET" ] && [ "$(tr -d '\r' < "$TERMINAL_TARGET")" = "$(printf '%s' "$TERMINAL_DESIRED" | tr -d '\r')" ]; then
      echo "  terminal guard already current (rsct-mcp v$RSCT_MCP_VERSION) — no rewrite needed"
    else
      printf '%s\n' "$TERMINAL_DESIRED" > "$TERMINAL_TARGET" \
        || { echo "  ⚠ ERROR: write failed for .rsct/scripts/terminal-guard.js" >&2; exit 1; }
      [ -f "$TERMINAL_TARGET" ] || { echo "  ⚠ ERROR: terminal-guard.js not created — aborting" >&2; exit 1; }
      echo "  installed terminal guard (rsct-mcp v$RSCT_MCP_VERSION)"
    fi

    SETTINGS_PATH="$(pwd)/.claude/settings.json"
    mkdir -p ".claude" || { echo "  ⚠ ERROR: cannot create .claude" >&2; exit 1; }
    node -e '
      const fs = require("fs");
      const target = process.argv[1];
      const MARKER = ".rsct/scripts/terminal-guard.js";
      const QUOTE = String.fromCharCode(34);
      const HOOK_CMD = "NODE_OPTIONS= node " + QUOTE + "${CLAUDE_PROJECT_DIR}/" + MARKER + QUOTE + " || exit 2";
      const MATCHER = "^(Bash|PowerShell|Monitor)$";
      const LABEL = "RSCT PreToolUse terminal guard hook";
      let settings = {};
      if (fs.existsSync(target)) {
        try {
          var raw = fs.readFileSync(target, "utf8");
          if (raw.charCodeAt(0) === 65279) raw = raw.slice(1);
          settings = JSON.parse(raw);
        } catch (e) {
          console.error("ERROR: " + target + " is malformed JSON — the developer fixes it in their own editor, then re-runs /rsct-setup.");
          process.exit(1);
        }
      }
      if (settings === null || typeof settings !== "object" || Array.isArray(settings)) {
        console.error("ERROR: " + target + " is not a JSON object — the developer fixes it in their own editor, then re-runs /rsct-setup.");
        process.exit(1);
      }
      const KEY_RULE = "Read(~/.rsct/keys/**)";
      const perms = settings.permissions;
      const misshapen = perms !== undefined && (perms === null || typeof perms !== "object" || Array.isArray(perms) || (perms.deny !== undefined && !Array.isArray(perms.deny)));
      let ruled = false;
      if (!misshapen && (!perms || !perms.deny || perms.deny.indexOf(KEY_RULE) === -1)) {
        settings.permissions = perms || {};
        settings.permissions.deny = settings.permissions.deny || [];
        settings.permissions.deny.push(KEY_RULE);
        ruled = true;
      }
      settings.hooks = settings.hooks || {};
      settings.hooks.PreToolUse = settings.hooks.PreToolUse || [];
      let canonical = false;
      let completed = false;
      let replaced = 0;
      const emptied = new Set();
      settings.hooks.PreToolUse.forEach(group => {
        if (!group || !Array.isArray(group.hooks)) return;
        const before = group.hooks.length;
        group.hooks = group.hooks.filter(h => {
          if (!h || typeof h.command !== "string" || h.command.indexOf(MARKER) === -1) return true;
          if (!canonical && h.command === HOOK_CMD && group.matcher === MATCHER) {
            canonical = true;
            if (h.onFailure !== "block") { h.onFailure = "block"; completed = true; }
            return true;
          }
          replaced += 1;
          return false;
        });
        if (before > 0 && group.hooks.length === 0) emptied.add(group);
      });
      settings.hooks.PreToolUse = settings.hooks.PreToolUse.filter(group => !emptied.has(group));
      if (!canonical) settings.hooks.PreToolUse.push({ matcher: MATCHER, hooks: [{ type: "command", command: HOOK_CMD, onFailure: "block" }] });
      if (canonical && replaced === 0 && !completed && !ruled) {
        console.log(LABEL + (misshapen ? "" : " and the keys read rule") + " already present — no change.");
      } else {
        fs.writeFileSync(target, JSON.stringify(settings, null, 2) + "\n", "utf8");
        if (replaced > 0) console.log("Re-registered the " + LABEL + " in the form this rsct-mcp installs (" + replaced + " older or changed entry/entries replaced) in " + target);
        else if (completed) console.log("Set onFailure to block on the " + LABEL + " in " + target);
        else if (!canonical) console.log("Installed " + LABEL + " in " + target);
        if (ruled) console.log("Added " + KEY_RULE + " to permissions.deny in " + target + " — the agent cannot read the folder where RSCT keeps keys");
      }
      if (misshapen) {
        const wrong = perms === null || typeof perms !== "object" || Array.isArray(perms) ? "permissions in " + target + " is not an object" : "permissions.deny in " + target + " is not a list";
        console.error("ERROR: " + wrong + ", so " + KEY_RULE + " was not added — the developer fixes it in their own editor, then re-runs /rsct-setup.");
        process.exitCode = 1;
      }
    ' "$SETTINGS_PATH"
  fi
fi
```

**The terminal guard is live from the moment it is registered** — the next
`Bash`, `PowerShell` or `Monitor` call in this same run goes through it. Every bash block of
this prompt passes it (pinned by `tests/unit/terminal-guard-prompts.test.ts`);
the commit at the end of setup goes through `rsct_request_commit`.

**4.V.e2 — Install the PreToolUse governance guard (#164)**

The `governance-guard.js` script ships in the same `dist/scripts/` directory.
Registered as a **PreToolUse** hook on every tool whose name contains `notion`
(any case), it refuses (exit code 2) a Notion write that would change the org's
governance when the org keeps it in Notion, and a write it cannot judge then.
Reads through the claude.ai Notion connector pass without a check. In a project
whose universe never chose Notion, with no root in `universe.notion_roots` of
`.rsct.json` and no Notion key saved on the machine, every Notion call passes.
It fails **closed** like the terminal guard: the command clears `NODE_OPTIONS`
and ends in `|| exit 2`, and `"onFailure": "block"` blocks the call when the
guard reaches its timeout. The entry is registered only when the copy landed.

```bash
echo "  CHECKPOINT: Phase 4.V.e2 executing canonical governance guard install"
if [ -n "$SANITIZER_SRC" ]; then
  GOVERNANCE_SRC="$(dirname "$SANITIZER_SRC")/governance-guard.js"
  if [ ! -f "$GOVERNANCE_SRC" ]; then
    echo "  ⚠ governance-guard.js not found beside the sanitizer (older rsct-mcp?) — governance guard NOT installed and NOT registered; upgrade rsct-mcp and re-run /rsct-setup." >&2
  else
    mkdir -p ".rsct/scripts" || { echo "  ⚠ ERROR: cannot create .rsct/scripts" >&2; exit 1; }
    GOVERNANCE_TARGET="$(pwd)/.rsct/scripts/governance-guard.js"
    GOVERNANCE_DESIRED=$(
      echo "#!/usr/bin/env node"
      echo "// rsct-mcp v=$RSCT_MCP_VERSION — installed by /rsct-setup"
      tail -n +2 "$GOVERNANCE_SRC"
    )
    if [ -f "$GOVERNANCE_TARGET" ] && [ "$(tr -d '\r' < "$GOVERNANCE_TARGET")" = "$(printf '%s' "$GOVERNANCE_DESIRED" | tr -d '\r')" ]; then
      echo "  governance guard already current (rsct-mcp v$RSCT_MCP_VERSION) — no rewrite needed"
    else
      printf '%s\n' "$GOVERNANCE_DESIRED" > "$GOVERNANCE_TARGET" \
        || { echo "  ⚠ ERROR: write failed for .rsct/scripts/governance-guard.js" >&2; exit 1; }
      [ -f "$GOVERNANCE_TARGET" ] || { echo "  ⚠ ERROR: governance-guard.js not created — aborting" >&2; exit 1; }
      echo "  installed governance guard (rsct-mcp v$RSCT_MCP_VERSION)"
    fi

    # EXCEPTION: structured merge required — same as 4.V.c (the entry nests under a matcher).
    SETTINGS_PATH="$(pwd)/.claude/settings.json"
    mkdir -p ".claude" || { echo "  ⚠ ERROR: cannot create .claude" >&2; exit 1; }
    node -e '
      const fs = require("fs");
      const target = process.argv[1];
      const MARKER = ".rsct/scripts/governance-guard.js";
      const QUOTE = String.fromCharCode(34);
      const HOOK_CMD = "NODE_OPTIONS= node " + QUOTE + "${CLAUDE_PROJECT_DIR}/" + MARKER + QUOTE + " || exit 2";
      const MATCHER = "[Nn][Oo][Tt][Ii][Oo][Nn]";
      const LABEL = "RSCT PreToolUse governance guard hook";
      let settings = {};
      if (fs.existsSync(target)) {
        try {
          var raw = fs.readFileSync(target, "utf8");
          if (raw.charCodeAt(0) === 65279) raw = raw.slice(1);
          settings = JSON.parse(raw);
        } catch (e) {
          console.error("ERROR: " + target + " is malformed JSON — the developer fixes it in their own editor, then re-runs /rsct-setup.");
          process.exit(1);
        }
      }
      if (settings === null || typeof settings !== "object" || Array.isArray(settings)) {
        console.error("ERROR: " + target + " is not a JSON object — the developer fixes it in their own editor, then re-runs /rsct-setup.");
        process.exit(1);
      }
      settings.hooks = settings.hooks || {};
      settings.hooks.PreToolUse = settings.hooks.PreToolUse || [];
      let canonical = false;
      let completed = false;
      let replaced = 0;
      const emptied = new Set();
      settings.hooks.PreToolUse.forEach(group => {
        if (!group || !Array.isArray(group.hooks)) return;
        const before = group.hooks.length;
        group.hooks = group.hooks.filter(h => {
          if (!h || typeof h.command !== "string" || h.command.indexOf(MARKER) === -1) return true;
          if (!canonical && h.command === HOOK_CMD && group.matcher === MATCHER) {
            canonical = true;
            if (h.onFailure !== "block") { h.onFailure = "block"; completed = true; }
            return true;
          }
          replaced += 1;
          return false;
        });
        if (before > 0 && group.hooks.length === 0) emptied.add(group);
      });
      settings.hooks.PreToolUse = settings.hooks.PreToolUse.filter(group => !emptied.has(group));
      if (!canonical) settings.hooks.PreToolUse.push({ matcher: MATCHER, hooks: [{ type: "command", command: HOOK_CMD, onFailure: "block" }] });
      if (canonical && replaced === 0 && !completed) {
        console.log(LABEL + " already present — no change.");
      } else {
        fs.writeFileSync(target, JSON.stringify(settings, null, 2) + "\n", "utf8");
        if (replaced > 0) console.log("Re-registered the " + LABEL + " in the form this rsct-mcp installs (" + replaced + " older or changed entry/entries replaced) in " + target);
        else if (completed) console.log("Set onFailure to block on the " + LABEL + " in " + target);
        else console.log("Installed " + LABEL + " in " + target);
      }
    ' "$SETTINGS_PATH"
  fi
fi
```

**4.V.e3 — Install or remove the auditor subagent mode (#166)**

When the auditor is on (Phase 4.6c recorded a yes, or a `.rsct.json` here, above
or at `HEAD` already turns it on), RSCT hands each audit the machine auditor
cannot do to the `rsct-auditor` subagent. This step installs what that needs, in
this order: the three hook scripts from the same `dist/scripts/` directory
(`auditor-agent-guard.js`, `auditor-caller-guard.js`, `auditor-subagent-start.js`),
stamped like the guards above; the definition `.claude/agents/rsct-auditor.md`,
copied from `dist/agents/rsct-auditor.md`; then the three hook entries in
`.claude/settings.json`, in one write: two **PreToolUse** entries
(`^(Agent|Task|SendMessage)$` and `^mcp__rsct__rsct_auditor_(package|verdict)$`)
and one **SubagentStart** entry (`rsct-auditor`, any case). Like the guards, they
fail **closed** (`|| exit 2` and `"onFailure": "block"`). Nothing is registered
unless the three scripts and the definition ship in this rsct-mcp.

The definition is RSCT's when its frontmatter keeps the `rsct_version:` stamp and
its text without that line hashes to a text an RSCT version shipped (the list in
the block, the same rule as in `/rsct-uninstall`). RSCT's definition is replaced
when its text changed. A definition that is a link or sits in a `.claude/agents`
that is a link, was edited, or was not written by RSCT is kept, whether the
auditor is on or off. With the auditor on, the step names it and says how to get
the shipped text back; while it stays, the server refuses the subagent mode
(`definition_changed`) and each role falls to the agent's own review, unless its
text is the one this rsct-mcp ships. With the auditor off, only an RSCT copy that
was edited is named: anything else is not RSCT's and is left without a word.

When the auditor is off, the step removes the three entries from
`.claude/settings.json` in one write, reads both settings files again, and only
when no auditor entry is left in either removes the three scripts, then the
definition if it is RSCT's. An entry left in `.claude/settings.local.json` (which
setup never writes, ADR-053), or a settings file it cannot read, keeps the
scripts and the definition, and the step names the file: an entry without its
script refuses every call it sees. With the auditor off and nothing installed,
the step changes nothing and prints nothing after its CHECKPOINT. When the switch
cannot be read (`unknown`, Phase 1.10), nothing changes and the step says what
failed.

Claude Code reloads a changed settings file with no restart, and a changed
`.claude/agents/` within a few seconds, except one inside a folder added with
`--add-dir` or `/add-dir` and in a session run with `--disable-slash-commands`; a
`ConfigChange` hook can skip either reload without a word. When the scripts, the
definition and the three entries are in place, the step ends with a reminder: if the
next audited phase does not find the `rsct-auditor` subagent, or a notice says the
auditor subagent failed, declared by the agent (`no_caller` in the audit log),
restart Claude Code. A failed write of `.claude/settings.json` ends the step with
exit 1, the auditor on or off; with it off, the scripts and the definition stay.
When the step removes the scripts, it says to restart Claude Code if the session
goes on refusing calls for a missing script.

> ▶ Run from a file (execution mandate, rule 6).

```bash
echo "  CHECKPOINT: Phase 4.V.e3 installing or removing the auditor subagent mode (#166)"
AUDITOR_SWITCH=$(node -e '
function gitPassedOver(here, answer, git) {
  var fs = require("fs"), path = require("path");
  var bs = String.fromCharCode(92), win = process.platform === "win32";
  var real = function (p) { try { return fs.realpathSync.native(p); } catch (e) { return path.resolve(p); } };
  var spelled = function (p) {
    var s = path.resolve(p).split(bs).join("/");
    while (s.length > 1 && s.charAt(s.length - 1) === "/" && s.charAt(s.length - 2) !== ":") s = s.slice(0, -1);
    return win ? s.toLowerCase() : s;
  };
  var sameNode = function (a, b) {
    try { var x = fs.statSync(a, { bigint: true }), y = fs.statSync(b, { bigint: true }); return x.ino !== BigInt(0) && x.dev === y.dev && x.ino === y.ino; } catch (e) { return false; }
  };
  var sameDir = function (a, b) { return spelled(real(a)) === spelled(real(b)); };
  var same = function (a, b) { return sameDir(a, b) || sameNode(a, b); };
  var entry = function (d) { try { fs.lstatSync(path.join(d, ".git")); return true; } catch (e) { return e.code !== "ENOENT"; } };
  var gitfile = function (file, base) {
    var text;
    try { text = fs.readFileSync(file, "utf8"); } catch (e) { return null; }
    while (text.length > 0 && (text.charCodeAt(text.length - 1) === 10 || text.charCodeAt(text.length - 1) === 13)) text = text.slice(0, -1);
    if (text.indexOf("gitdir: ") !== 0 || text.length === 8) return null;
    var named = text.slice(8);
    return path.isAbsolute(named) ? named : path.resolve(base, named);
  };
  var designates = function (d, gitDir) {
    var e = path.join(d, ".git"), target = null;
    try {
      var seen = fs.lstatSync(e);
      if (seen.isDirectory()) target = e;
      else if (seen.isFile()) target = gitfile(e, d);
      else {
        var r = fs.realpathSync.native(e), t = fs.statSync(r);
        target = t.isDirectory() ? r : t.isFile() ? gitfile(r, d) : null;
      }
    } catch (x) { target = null; }
    return target !== null && same(target, gitDir);
  };
  var lines = function (text) { return text.split(String.fromCharCode(13)).join("").split(String.fromCharCode(10)); };
  var starts = function (text, words) {
    var all = lines(text);
    for (var i = 0; i < all.length; i++) for (var j = 0; j < words.length; j++) if (all[i].indexOf(words[j]) === 0) return true;
    return false;
  };
  var discovery = ["fatal: not a git repository (or any of the parent directories", "fatal: not a git repository (or any parent up to mount point"];
  var stops = ["fatal: detected dubious ownership in repository at ", "fatal: invalid gitfile format: ", "fatal: error opening " + String.fromCharCode(39), "fatal: not a git repository: ", "fatal: gitfile does not point to a valid repository: ", "fatal: Expected git repo version ", "fatal: unknown repository extension"];
  if (answer.state === "repo") {
    for (var d = here; ; ) {
      if (entry(d)) return designates(d, answer.gitDir) ? { state: "clear" } : { state: "found", at: d };
      if (same(d, answer.top)) return { state: "clear" };
      var up = path.dirname(d);
      if (up === d) return { state: "failed", detail: "git answered in a form RSCT cannot read" };
      d = up;
    }
  }
  if (entry(here)) return { state: "found", at: here };
  var mount = null, said = lines(answer.said), mp = "parent up to mount point ";
  for (var k = 0; k < said.length; k++) {
    if (said[k].indexOf("fatal: not a git repository (or any ") === 0 && said[k].indexOf(mp) >= 0) {
      var from = said[k].indexOf(mp) + mp.length, end = said[k].lastIndexOf(")");
      if (end > from) mount = said[k].slice(from, end);
      break;
    }
  }
  var ceilings = (process.env.GIT_CEILING_DIRECTORIES || "").split(path.delimiter);
  var stopsBefore = function (dir) {
    var between = [];
    for (var b = path.dirname(here); ; b = path.dirname(b)) { between.push(b); if (b === dir || path.dirname(b) === b) break; }
    for (var c = 0; c < ceilings.length; c++) {
      var raw = ceilings[c];
      if (raw === "" || !path.isAbsolute(raw)) continue;
      var cut = raw;
      while (cut.length > 0 && (cut.charAt(cut.length - 1) === "/" || cut.charAt(cut.length - 1) === bs)) cut = cut.slice(0, -1);
      if (cut === "" || (cut.length === 2 && cut.charAt(1) === ":")) cut = raw;
      for (var n = 0; n < between.length; n++) if (spelled(between[n]) === spelled(cut) || sameDir(between[n], cut)) return true;
    }
    return false;
  };
  var probeEnv = function (dir) {
    var env = {}, up = path.dirname(dir);
    for (var name in process.env) if (name.toUpperCase() !== "GIT_CEILING_DIRECTORIES" && name.toUpperCase() !== "LC_ALL" && name.toUpperCase() !== "LANGUAGE") env[name] = process.env[name];
    env.LC_ALL = "C";
    env.LANGUAGE = "";
    if (up !== dir) env.GIT_CEILING_DIRECTORIES = up;
    return env;
  };
  for (var dir = path.dirname(here); dir !== here; ) {
    if (mount !== null && (spelled(dir) === spelled(mount) || sameDir(dir, mount))) return { state: "clear" };
    if (entry(dir)) {
      var seen = git(here, ["-C", dir, "rev-parse", "--git-dir"], probeEnv(dir));
      if (seen.code === 0) {
        var out = lines(seen.out);
        if (out.length > 0 && out[out.length - 1] === "") out.pop();
        if (out.length !== 1 || out[0] === "") return { state: "failed", detail: "git answered in a form RSCT cannot read" };
        if (designates(dir, path.resolve(dir, out[0]))) return { state: "clear" };
      } else if (seen.code === 128 && !starts(seen.err, discovery)) {
        if (starts(seen.err, stops)) return { state: "clear" };
        return { state: "failed", detail: "git could not look at the .git at " + dir, run: seen };
      } else if (seen.code !== 128) {
        return { state: "failed", detail: "git could not look at the .git at " + dir, run: seen };
      }
      return stopsBefore(dir) ? { state: "clear" } : { state: "found", at: dir };
    }
    var next = path.dirname(dir);
    if (next === dir) return { state: "clear" };
    dir = next;
  }
  return { state: "clear" };
}
function auditorSwitch(start) {
  var fs = require("fs"), path = require("path"), cp = require("child_process");
  var slash = String.fromCharCode(92);
  var env = Object.assign({}, process.env, { LC_ALL: "C", LANGUAGE: "" });
  var git = function (cwd, args, own) {
    var r = cp.spawnSync("git", args, { cwd: cwd, env: own || env, encoding: "utf8" });
    return { code: r.error ? -1 : r.status, out: r.stdout || "", err: r.stderr || "" };
  };
  var unknown = function (detail) { return { state: "unknown", detail: detail }; };
  var said = function (r) {
    var lines = r.err.split(String.fromCharCode(10)), first = "", line = "", q = String.fromCharCode(34);
    for (var n = 0; n < lines.length && first === ""; n++) first = lines[n].trim();
    for (var i = 0; i < first.length && i < 200; i++) {
      var c = first.charCodeAt(i);
      line += c < 32 || c === 127 ? " " : c === 34 ? String.fromCharCode(39) : c === 92 ? "/" : first.charAt(i);
    }
    if (first.length > 200) line += "...";
    return line !== "" ? ": git said " + q + line + q : r.code === -1 ? ": git did not run" : "";
  };
  var passed = function (answer) {
    var seen = gitPassedOver(dir, answer, git);
    if (seen.state === "found") return unknown("a .git at " + seen.at.split(slash).join("/") + " that git did not use (git cannot read it, or it is not a repository)");
    if (seen.state === "failed") return unknown(seen.detail + (seen.run ? said(seen.run) : ""));
    return null;
  };
  var enabledIn = function (text) {
    var json;
    try { json = JSON.parse(text.charCodeAt(0) === 65279 ? text.slice(1) : text); } catch (e) { return null; }
    if (!json || typeof json !== "object" || Array.isArray(json) || !Object.prototype.hasOwnProperty.call(json, "auditor")) return false;
    var block = json.auditor;
    return !!block && typeof block === "object" && !Array.isArray(block) && block.enabled === true;
  };
  var dir, top, head = false;
  try { dir = fs.realpathSync.native(start); } catch (e) { return unknown(start + " cannot be resolved"); }
  top = dir;
  var inside = git(dir, ["rev-parse", "--is-inside-work-tree"]);
  var errLines = inside.err.split(String.fromCharCode(10)), outside = false;
  for (var k = 0; k < errLines.length; k++) {
    if (errLines[k].indexOf("fatal: not a git repository (or any of the parent directories") === 0 || errLines[k].indexOf("fatal: not a git repository (or any parent up to mount point") === 0) outside = true;
  }
  if (inside.code === 0 && inside.out.trim() === "true") {
    var shown = git(dir, ["rev-parse", "--git-dir", "--show-toplevel"]);
    if (shown.code !== 0) return unknown("git could not name the top of the repository" + said(shown));
    var named = shown.out.split(String.fromCharCode(13)).join("").split(String.fromCharCode(10));
    if (named.length > 0 && named[named.length - 1] === "") named.pop();
    if (named.length !== 2 || named[0] === "" || named[1] === "") return unknown("git answered in a form RSCT cannot read");
    var used = passed({ state: "repo", top: named[1], gitDir: path.resolve(dir, named[0]) });
    if (used !== null) return used;
    try { top = fs.realpathSync.native(named[1]); } catch (e) { return unknown(named[1] + " cannot be resolved"); }
    var verified = git(top, ["rev-parse", "--verify", "-q", "HEAD"]);
    if (verified.code !== 0 && verified.code !== 1) return unknown("git could not read HEAD" + said(verified));
    head = verified.code === 0;
  } else if (inside.code === 0) {
    return unknown("git found no work tree at " + dir);
  } else if (inside.code !== 128 || !outside) {
    return unknown("git could not tell whether " + dir + " is in a repository" + said(inside));
  } else {
    var alone = passed({ state: "not_a_repo", said: inside.err });
    if (alone !== null) return alone;
  }
  var on = [];
  for (var at = dir; ; at = path.dirname(at)) {
    var file = path.join(at, ".rsct.json");
    var rel = path.relative(top, file).split(slash).join("/");
    var text = null;
    try { text = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code !== "ENOENT" && e.code !== "ENOTDIR") return unknown(rel + " cannot be read"); }
    if (text !== null) {
      var copy = enabledIn(text);
      if (copy === null) return unknown(rel + " is not valid JSON");
      if (copy) on.push(rel);
    }
    if (head) {
      var listed = git(top, ["ls-tree", "HEAD", "--", rel]);
      if (listed.code !== 0) return unknown("git could not list " + rel + " at HEAD" + said(listed));
      if (listed.out.trim() !== "") {
        var blob = git(top, ["show", "HEAD:" + rel]);
        if (blob.code !== 0) return unknown("git could not read " + rel + " at HEAD" + said(blob));
        var held = enabledIn(blob.out);
        if (held === null) return unknown(rel + " at HEAD is not valid JSON");
        if (held) on.push(rel + " at HEAD");
      }
    }
    if (path.relative(top, at) === "" || path.dirname(at) === at) break;
  }
  return on.length > 0 ? { state: "on", detail: on.join(", ") } : { state: "off", detail: "" };
}
var found = auditorSwitch(process.argv[1]);
process.stdout.write(found.state + " " + found.detail);
' "$(pwd)" 2>/dev/null) || AUDITOR_SWITCH="unknown node could not read the auditor switch"
AUDITOR_EFFECTIVE="${AUDITOR_SWITCH%% *}"
AUDITOR_SOURCE="${AUDITOR_SWITCH#* }"
case "$AUDITOR_EFFECTIVE" in
  on|off|unknown) ;;
  *) AUDITOR_EFFECTIVE="unknown"; AUDITOR_SOURCE="the auditor switch could not be read" ;;
esac
auditor_definition_state() {
  node -e '
function rsctDefinition(text, shipped) {
  var published = [
    "20b67754b1e738f46255bbe7afcc0ab723be72952448b7e5674b2b319f5a94d9"
  ];
  var lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  var kept = [], inFront = false, version = null;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (i === 0 && line === "---") inFront = true;
    else if (inFront && line === "---") inFront = false;
    else if (inFront && version === null && /^rsct_version: [0-9A-Za-z.+-]+$/.test(line)) { version = line.slice(14); continue; }
    kept.push(line);
  }
  var hash = require("crypto").createHash("sha256").update(kept.join("\n"), "utf8").digest("hex");
  var known = published.indexOf(hash) !== -1 || (typeof shipped === "string" && hash === rsctDefinition(shipped).hash);
  return { version: version, hash: hash, rsct: version !== null && known };
}
var fs = require("fs"), file = process.argv[1], from = process.argv[2], st, text, shipped;
try { if (fs.lstatSync(require("path").dirname(file)).isSymbolicLink()) { process.stdout.write("link"); process.exit(0); } } catch (e) {}
try { st = fs.lstatSync(file); } catch (e) { process.stdout.write(e.code === "ENOENT" ? "absent" : "blocked"); process.exit(0); }
if (st.isSymbolicLink()) { process.stdout.write("link"); process.exit(0); }
if (!st.isFile()) { process.stdout.write("blocked"); process.exit(0); }
try { text = fs.readFileSync(file, "utf8"); } catch (e) { process.stdout.write("blocked"); process.exit(0); }
try { if (from) shipped = fs.readFileSync(from, "utf8"); } catch (e) { shipped = undefined; }
var found = rsctDefinition(text, shipped);
process.stdout.write(found.rsct ? "rsct " + found.version : found.version !== null ? "stamped " + found.version : typeof shipped === "string" && found.hash === rsctDefinition(shipped).hash ? "unstamped current" : "unstamped");
' "$1" "${2:-}" 2>/dev/null || echo "blocked"
}
AUDITOR_SCRIPTS="auditor-agent-guard.js auditor-caller-guard.js auditor-subagent-start.js"
AUDITOR_DEFINITION=".claude/agents/rsct-auditor.md"
AUDITOR_SHIPPED=""
[ -n "$SANITIZER_SRC" ] && AUDITOR_SHIPPED="$(dirname "$(dirname "$SANITIZER_SRC")")/agents/rsct-auditor.md"
if [ "$AUDITOR_EFFECTIVE" = "unknown" ]; then
  echo "  ⚠ the auditor switch could not be read ($AUDITOR_SOURCE): the subagent mode was left as it is. Fix that file or that git error, then re-run /rsct-setup." >&2
elif [ "$AUDITOR_EFFECTIVE" = "on" ]; then
  AUDITOR_READY=""
  if [ -z "$SANITIZER_SRC" ]; then
    echo "  ⚠ the auditor is on ($AUDITOR_SOURCE), but the rsct-mcp hook scripts were not found — the rsct-auditor subagent and its 3 hooks NOT installed; install rsct-mcp and re-run /rsct-setup." >&2
  elif [ ! -f "$AUDITOR_SHIPPED" ]; then
    echo "  ⚠ agents/rsct-auditor.md not found in rsct-mcp (older rsct-mcp?) — the subagent mode NOT installed and NOT registered; upgrade rsct-mcp and re-run /rsct-setup." >&2
  else
    AUDITOR_READY=1
    for AUDITOR_NAME in $AUDITOR_SCRIPTS; do
      [ -f "$(dirname "$SANITIZER_SRC")/$AUDITOR_NAME" ] || AUDITOR_READY=""
    done
    [ -n "$AUDITOR_READY" ] || echo "  ⚠ an auditor hook script is missing beside the sanitizer (older rsct-mcp?) — the subagent mode NOT installed and NOT registered; upgrade rsct-mcp and re-run /rsct-setup." >&2
  fi
  if [ -n "$AUDITOR_READY" ]; then
    mkdir -p ".rsct/scripts" || { echo "  ⚠ ERROR: cannot create .rsct/scripts" >&2; exit 1; }
    for AUDITOR_NAME in $AUDITOR_SCRIPTS; do
      AUDITOR_TARGET="$(pwd)/.rsct/scripts/$AUDITOR_NAME"
      AUDITOR_DESIRED=$(
        echo "#!/usr/bin/env node"
        echo "// rsct-mcp v=$RSCT_MCP_VERSION — installed by /rsct-setup"
        tail -n +2 "$(dirname "$SANITIZER_SRC")/$AUDITOR_NAME"
      )
      if [ -f "$AUDITOR_TARGET" ] && [ "$(tr -d '\r' < "$AUDITOR_TARGET")" = "$(printf '%s' "$AUDITOR_DESIRED" | tr -d '\r')" ]; then
        echo "  $AUDITOR_NAME already current (rsct-mcp v$RSCT_MCP_VERSION) — no rewrite needed"
      else
        printf '%s\n' "$AUDITOR_DESIRED" > "$AUDITOR_TARGET" \
          || { echo "  ⚠ ERROR: write failed for .rsct/scripts/$AUDITOR_NAME" >&2; exit 1; }
        [ -f "$AUDITOR_TARGET" ] || { echo "  ⚠ ERROR: $AUDITOR_NAME not created — aborting" >&2; exit 1; }
        echo "  installed $AUDITOR_NAME (rsct-mcp v$RSCT_MCP_VERSION)"
      fi
    done
    AUDITOR_DEF_STATE=$(auditor_definition_state "$AUDITOR_DEFINITION" "$AUDITOR_SHIPPED")
    AUDITOR_DEF_VERSION="${AUDITOR_DEF_STATE#* }"
    AUDITOR_DEF_OK=""
    if [ -L ".claude/agents" ]; then
      echo "  ⚠ .claude/agents is a link: RSCT does not write through links, so the rsct-auditor definition was NOT installed; make it a plain folder and re-run /rsct-setup." >&2
    else
      case "$AUDITOR_DEF_STATE" in
        absent|rsct\ *)
          if [ -f "$AUDITOR_DEFINITION" ] && [ "$(tr -d '\r' < "$AUDITOR_DEFINITION")" = "$(tr -d '\r' < "$AUDITOR_SHIPPED")" ]; then
            echo "  rsct-auditor definition already current — no rewrite needed"
          else
            mkdir -p ".claude/agents" || { echo "  ⚠ ERROR: cannot create .claude/agents" >&2; exit 1; }
            cp "$AUDITOR_SHIPPED" "$AUDITOR_DEFINITION" || { echo "  ⚠ ERROR: write failed for $AUDITOR_DEFINITION" >&2; exit 1; }
            echo "  installed the rsct-auditor definition in $AUDITOR_DEFINITION (rsct-mcp v$RSCT_MCP_VERSION)"
          fi
          AUDITOR_DEF_OK=1 ;;
        stamped\ *)
          echo "  ⚠ $AUDITOR_DEFINITION was changed after RSCT wrote it, so it was kept and the subagent mode stays off: installed by rsct-mcp v$AUDITOR_DEF_VERSION, this is v$RSCT_MCP_VERSION: if v$AUDITOR_DEF_VERSION is newer, update rsct-mcp; otherwise delete the file yourself and run /rsct-setup." >&2 ;;
        unstamped\ current)
          AUDITOR_DEF_OK=1
          echo "  ⚠ $AUDITOR_DEFINITION has the text this rsct-mcp ships but no rsct_version line, so RSCT cannot tell who wrote it: it was kept and the subagent mode can use it, but RSCT will not update it. To let RSCT manage it, delete it and run /rsct-setup." >&2 ;;
        unstamped)
          echo "  ⚠ $AUDITOR_DEFINITION was not written by RSCT (it has no rsct_version line), so it was kept and the subagent mode stays off: move it out of .claude/agents or delete it, then run /rsct-setup. To keep it as your own agent, give it another file name and another name: line, because Claude Code loads only one rsct-auditor." >&2 ;;
        link)
          echo "  ⚠ $AUDITOR_DEFINITION is a link: RSCT does not write through links, so it was kept and the subagent mode stays off: make it a plain file or delete it, then re-run /rsct-setup." >&2 ;;
        *)
          echo "  ⚠ $AUDITOR_DEFINITION could not be read or is not a plain file, so it was kept and the subagent mode stays off: fix or delete it, then re-run /rsct-setup." >&2 ;;
      esac
    fi
    # EXCEPTION: structured merge required — same as 4.V.c (the entries nest under a matcher).
    SETTINGS_PATH="$(pwd)/.claude/settings.json"
    mkdir -p ".claude" || { echo "  ⚠ ERROR: cannot create .claude" >&2; exit 1; }
    node -e '
      const fs = require("fs");
      const target = process.argv[1];
      const QUOTE = String.fromCharCode(34);
      const BS = String.fromCharCode(92);
      const command = name => "NODE_OPTIONS= node " + QUOTE + "${CLAUDE_PROJECT_DIR}/.rsct/scripts/" + name + QUOTE + " || exit 2";
      const WANTED = [
        { event: "PreToolUse", name: "auditor-agent-guard.js", matcher: "^(Agent|Task|SendMessage)$" },
        { event: "PreToolUse", name: "auditor-caller-guard.js", matcher: "^mcp__rsct__rsct_auditor_(package|verdict)$" },
        { event: "SubagentStart", name: "auditor-subagent-start.js", matcher: "[Rr][Ss][Cc][Tt]-[Aa][Uu][Dd][Ii][Tt][Oo][Rr]" }
      ];
      const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
      const load = () => {
        if (!fs.existsSync(target)) return {};
        var raw = fs.readFileSync(target, "utf8");
        if (raw.charCodeAt(0) === 65279) raw = raw.slice(1);
        return JSON.parse(raw);
      };
      let settings;
      try { settings = load(); } catch (e) {
        console.error("ERROR: " + target + " is malformed JSON — the auditor hooks were NOT registered; the developer fixes it in their own editor, then re-runs /rsct-setup.");
        process.exit(1);
      }
      if (!isObject(settings) || (settings.hooks !== undefined && !isObject(settings.hooks)) || WANTED.some(w => isObject(settings.hooks) && settings.hooks[w.event] !== undefined && !Array.isArray(settings.hooks[w.event]))) {
        console.error("ERROR: " + target + " is not a JSON object with a hooks object of lists — the auditor hooks were NOT registered; the developer fixes it in their own editor, then re-runs /rsct-setup.");
        process.exit(1);
      }
      settings.hooks = settings.hooks || {};
      const kept = new Set();
      let replaced = 0;
      let completed = 0;
      Object.keys(settings.hooks).forEach(event => {
        if (!Array.isArray(settings.hooks[event])) return;
        const emptied = new Set();
        settings.hooks[event].forEach(group => {
          if (!group || !Array.isArray(group.hooks)) return;
          const before = group.hooks.length;
          group.hooks = group.hooks.filter(h => {
            if (!h || typeof h.command !== "string") return true;
            const plain = h.command.split(BS).join("/");
            const w = WANTED.find(x => plain.indexOf(".rsct/scripts/" + x.name) !== -1);
            if (!w) return true;
            if (!kept.has(w) && event === w.event && h.command === command(w.name) && group.matcher === w.matcher) {
              kept.add(w);
              if (h.onFailure !== "block") { h.onFailure = "block"; completed += 1; }
              return true;
            }
            replaced += 1;
            return false;
          });
          if (before > 0 && group.hooks.length === 0) emptied.add(group);
        });
        settings.hooks[event] = settings.hooks[event].filter(group => !emptied.has(group));
      });
      const added = WANTED.filter(w => !kept.has(w));
      added.forEach(w => {
        settings.hooks[w.event] = settings.hooks[w.event] || [];
        settings.hooks[w.event].push({ matcher: w.matcher, hooks: [{ type: "command", command: command(w.name), onFailure: "block" }] });
      });
      if (added.length === 0 && replaced === 0 && completed === 0) {
        console.log("RSCT auditor hooks (2 PreToolUse, 1 SubagentStart) already present — no change.");
        process.exit(0);
      }
      fs.writeFileSync(target, JSON.stringify(settings, null, 2) + "\n", "utf8");
      let check;
      try { check = load(); } catch (e) { check = null; }
      const landed = isObject(check) && isObject(check.hooks) && WANTED.every(w => Array.isArray(check.hooks[w.event]) && check.hooks[w.event].some(g => g && g.matcher === w.matcher && Array.isArray(g.hooks) && g.hooks.some(h => h && h.command === command(w.name) && h.onFailure === "block")));
      if (!landed) {
        console.error("ERROR: the RSCT auditor hooks are not in " + target + " after the write — re-run /rsct-setup.");
        process.exit(1);
      }
      if (replaced > 0) console.log("Re-registered the RSCT auditor hooks in the form this rsct-mcp installs (" + replaced + " older or changed entry/entries replaced) in " + target);
      if (completed > 0) console.log("Set onFailure to block on " + completed + " RSCT auditor hook(s) in " + target);
      if (added.length > 0) console.log("Installed " + added.length + " RSCT auditor hook(s) (" + added.map(w => w.event + " " + w.name).join(", ") + ") in " + target);
    ' "$SETTINGS_PATH" || exit 1
    [ -z "$AUDITOR_DEF_OK" ] || echo "  If the next audited phase does not find the rsct-auditor subagent, or a notice says the auditor subagent failed, declared by the agent (no_caller in the audit log), restart Claude Code."
  fi
else
  AUDITOR_KEEP=$(node -e '
      const fs = require("fs");
      const BS = String.fromCharCode(92);
      const MARKERS = [".rsct/scripts/auditor-agent-guard.js", ".rsct/scripts/auditor-caller-guard.js", ".rsct/scripts/auditor-subagent-start.js"];
      const ours = h => !!h && typeof h.command === "string" && MARKERS.some(m => h.command.split(BS).join("/").indexOf(m) !== -1);
      const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
      const read = file => {
        if (!fs.existsSync(file)) return { absent: true };
        try {
          var raw = fs.readFileSync(file, "utf8");
          if (raw.charCodeAt(0) === 65279) raw = raw.slice(1);
          const data = JSON.parse(raw);
          return isObject(data) && (data.hooks === undefined || isObject(data.hooks)) ? { data: data } : { bad: true };
        } catch (e) { return { bad: true }; }
      };
      const holds = data => !!data.hooks && Object.keys(data.hooks).some(event => Array.isArray(data.hooks[event]) && data.hooks[event].some(g => g && Array.isArray(g.hooks) && g.hooks.some(ours)));
      const target = process.argv[1];
      const first = read(target);
      if (first.data && holds(first.data)) {
        const hooks = first.data.hooks;
        let removed = 0;
        Object.keys(hooks).forEach(event => {
          if (!Array.isArray(hooks[event])) return;
          const groups = hooks[event].filter(g => {
            if (!g || !Array.isArray(g.hooks)) return true;
            const before = g.hooks.length;
            g.hooks = g.hooks.filter(h => !ours(h));
            removed += before - g.hooks.length;
            return !(before > 0 && g.hooks.length === 0);
          });
          if (groups.length === 0 && hooks[event].length > 0) delete hooks[event];
          else hooks[event] = groups;
        });
        if (Object.keys(hooks).length === 0) delete first.data.hooks;
        try {
          fs.writeFileSync(target, JSON.stringify(first.data, null, 2) + "\n", "utf8");
          console.error("  removed " + removed + " RSCT auditor hook entr" + (removed === 1 ? "y" : "ies") + " from " + target);
        } catch (e) {
          console.error("  ⚠ ERROR: could not write " + target + " — the RSCT auditor hooks are still registered there.");
          process.stdout.write("unwritten " + target + "\n");
        }
      }
      process.argv.slice(1).forEach(file => {
        const now = read(file);
        if (now.bad) process.stdout.write("unreadable " + file + "\n");
        else if (now.data && holds(now.data)) process.stdout.write("held " + file + "\n");
      });
  ' "$(pwd)/.claude/settings.json" "$(pwd)/.claude/settings.local.json") || AUDITOR_KEEP="unreadable the settings files"
  AUDITOR_FOUND=""
  for AUDITOR_NAME in $AUDITOR_SCRIPTS; do
    [ -e ".rsct/scripts/$AUDITOR_NAME" ] && AUDITOR_FOUND=1
  done
  AUDITOR_DEF_STATE=$(auditor_definition_state "$AUDITOR_DEFINITION" "$AUDITOR_SHIPPED")
  case "$AUDITOR_KEEP" in
    *unwritten\ *)
      echo "  ⚠ the RSCT auditor hooks could not be removed from .claude/settings.json, so their scripts and the rsct-auditor definition were kept. Make that file writable, then re-run /rsct-setup." >&2
      exit 1 ;;
    *held\ *)
      echo "  ⚠ an RSCT auditor hook is still registered in a file RSCT does not change here:" >&2
      printf '%s\n' "$AUDITOR_KEEP" | sed -n 's/^held /      /p' >&2
      echo "    so its scripts and the rsct-auditor definition were kept (without them that hook refuses every call it sees). Remove that entry yourself, then re-run /rsct-setup." >&2 ;;
    *unreadable\ *)
      if [ -n "$AUDITOR_FOUND" ] || [ "${AUDITOR_DEF_STATE%% *}" = "rsct" ]; then
        echo "  ⚠ a settings file could not be read, so the RSCT auditor scripts and definition were kept (a hook entry there would refuse every call without them):" >&2
        printf '%s\n' "$AUDITOR_KEEP" | sed -n 's/^unreadable /      /p' >&2
        echo "    Fix that file in your own editor, then re-run /rsct-setup." >&2
      fi ;;
    *)
      AUDITOR_GONE=""
      for AUDITOR_NAME in $AUDITOR_SCRIPTS; do
        if [ -e ".rsct/scripts/$AUDITOR_NAME" ]; then
          rm -f ".rsct/scripts/$AUDITOR_NAME" && echo "  removed .rsct/scripts/$AUDITOR_NAME (the auditor is off)" && AUDITOR_GONE=1
        fi
      done
      case "$AUDITOR_DEF_STATE" in
        rsct\ *)
          rm -f "$AUDITOR_DEFINITION" && echo "  removed $AUDITOR_DEFINITION (the auditor is off)"
          rmdir ".claude/agents" 2>/dev/null || true ;;
        stamped\ *)
          echo "  ⚠ $AUDITOR_DEFINITION carries an RSCT stamp but its text was changed, so it was kept: delete it yourself if you no longer want it." >&2 ;;
      esac
      [ -z "$AUDITOR_GONE" ] || echo "  If Claude Code then refuses every Agent, Task or SendMessage call because an auditor script is missing, restart Claude Code: the session still runs the hook entries it read before." ;;
  esac
fi
```

**4.V.f — Verify**

After `/rsct-setup` completes, restart Claude Code so the hook is
loaded. Next session boot will:

1. Fire the SessionStart hook.
2. Run `node .rsct/scripts/sanitize-permissions.js`.
3. Strip any matching poison-pill entry from
   `.claude/settings{,.local}.json`.
4. Append a `sanitize.stripped` or `sanitize.malformed` line to
   `.rsct/audit.log` if anything was changed.
5. Exit 0 unconditionally — a malformed settings file logs to stderr
   but never blocks session start.

**INV-2.3 closes here.** Without 4.V, the §C ceiling has a "trust
forever" bypass surface; with 4.V, that surface is wiped at every
session boot.

---

## Phase 5 — Review and commit

1. Show CLAUDE.md diff — highlight migrated sections and new sections separately.
2. List all files created/modified — names only:
   - `.rsct.json` (with install block)
   - `documentation/` files (each with RSCT-GENERATED header)
   - memory entries (each with RSCT-GENERATED header)
3. **Stamp the §0 bootstrap marker** (C2, field-report) — when `rsct-mcp` is
   installed, call `mcp__rsct__rsct_status` **once now**. `/rsct-setup` does
   not call `rsct_status`/`rsct_load_context` on its normal path (the one
   exception is the `stale_context` case of rule 6), so `.rsct/phase-state.json`
   is created without a `bootstrap_at` stamp — and the very first
   `rsct_request_commit` / `_push` / `_merge` after setup then warns "bootstrap
   not detected" even though setup just ran. One `rsct_status` call stamps the
   marker (`stampBootstrapMarker`, CAP-31) and silences that spurious warning.
   Skip when `rsct-mcp` is not installed (no tool to call).
   - **Windows/WSL caveat (field-report F5):** the MCP server in THIS session is
     still running with the config from before setup. If a project-scope
     `.mcp.json` was just created or migrated this run (Phase 4.V.c2), the server
     has not reloaded it, and on WSL-from-Windows its cwd is `C:\Windows` — so a
     bare `rsct_status` may resolve the wrong root / `rsct_installed: false`.
     Pass `project_root` **explicitly** (the absolute project path) to this
     `rsct_status` call until Claude Code is restarted and the server reloads.
4. Run leak review — **tracked diff AND untracked new files**. `git diff` alone does not see
   the files setup just created (`documentation/`, `.rsct.json`, memory entries, the scripts):
   they are untracked until `git add`, so the block below scans both. It is the human review
   before the commit; the gate is `rsct_request_commit`'s INV-6 on the staged diff, which scans
   everything. Skipped here, as framework text that names secrets by design: `.rsct.json` (the
   `secrets_extra_patterns` names), a file whose first line carries `RSCT-GENERATED` (the §E/§H
   rules name secret, token, jwt and cpf), and a `.rsct/scripts/*.js` file whose line 2 is the
   stamp `// rsct-mcp v=<version> — installed by /rsct-setup` (Phase 4.V.b). Every other file
   is scanned, the developer's included. `grep -I` skips binary files and the trailing
   `/dev/null` makes `grep` print the file name. The block ends with the count of matched lines.

```bash
echo "  CHECKPOINT: Phase 5 scanning the diff and the new files for leaks (read-only)"
LEAK_RE="password|secret|token|api[_.]key|jwt|cpf|/home/[a-zA-Z]|C:\\\\Users\\\\"
LEAK_HITS=$(git diff 2>/dev/null | grep -ciE "$LEAK_RE")
git diff 2>/dev/null | grep -iE "$LEAK_RE"
while IFS= read -r f; do
  [ -f "$f" ] || continue
  case "$f" in
    .rsct.json) continue ;;
  esac
  head -n 1 "$f" 2>/dev/null | grep -q 'RSCT-GENERATED' && continue
  case "$f" in
    .rsct/scripts/*.js)
      case "$(sed -n 2p "$f" 2>/dev/null | tr -d '\r')" in
        "// rsct-mcp v="*" — installed by /rsct-setup") continue ;;
      esac ;;
  esac
  LEAK_N=$(grep -IciE "$LEAK_RE" "$f" 2>/dev/null)
  [ "${LEAK_N:-0}" -gt 0 ] || continue
  grep -IinE "$LEAK_RE" "$f" /dev/null
  LEAK_HITS=$((${LEAK_HITS:-0} + LEAK_N))
done < <(git ls-files --others --exclude-standard 2>/dev/null)
echo "  leak review: ${LEAK_HITS:-0} matched line(s) — read each one above before the commit"
```

5. Suggest commit message (subject line only, aim for < 72 chars — this is a subject-length rule; separately, `rsct_request_commit` caps the WHOLE message it is given, subject and trailers included, at `commit_message_max_lines` non-empty lines, 15 by default):
   ```
   chore: apply RSCT v1.0.0 [migrated: §X §Y] [added: §Z] + docs
   ```
   When §M is on, the message ends with the §M trailer (`Governed-by: …`), as §M says.
6. **Wait for updated OK** before `git add` / `commit` / `push`. Commit through
   `rsct_request_commit` and push through `rsct_request_push` — once 4.V.e has
   run, the terminal guard refuses a `git commit` or `git push` from the agent's
   terminal. When those tools are not available in this session — `rsct-mcp` not
   installed, or not loaded until the IDE restarts (step 8) — the developer
   commits and pushes in their own terminal.
7. If on protected branch: require explicit reconfirmed OK.
8. **Fresh-install pointer (DX-1):** if `rsct-mcp` was NOT installed/loaded during THIS run
   (so Phase 1.9b was skipped — typically the first `/rsct-setup`, before the IDE restart
   that loads the MCP), print: "RSCT installed. Restart the IDE and run `/rsct-setup` again —
   then I can detect the other repositories in your org and offer to set up shared governance
   (universe + contracts)." This is the honest second-run capability (the
   detector loads only after the restart). Skip this line when the MCP was already available
   this run (the orchestration already happened in Phase 3).

---

## Reminder: §B always includes §F and §G checks

When presenting any development plan in future sessions:

**§F check**: "Does this flow change persistent state? Is a reverse operation
needed? Who has permission to execute it?"

**§G check**: "Do you want automated tests included in this plan?"
- Yes → add test strategy as part of the plan options
- No → confirm manual tests before closing the task

---

## Reminder: this install is reversible

Everything `/rsct-setup` does to the project can be undone by `/rsct-uninstall`.
The robustness depends on:
- **RSCT markers** added by this setup (in CLAUDE.md sections and at the top
  of every generated file) — uninstall scans for these
- **`install.setup_commit_sha_before`** in `.rsct.json` — uninstall uses this
  to offer `git checkout` restore for migrated PT-BR sections
- **SHA256 in each file marker** — uninstall uses this to detect dev edits
  and protect modified files from accidental deletion

If any of these are missing or tampered with, uninstall will report the
issue and require user decision before acting.
