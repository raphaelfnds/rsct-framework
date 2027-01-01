#!/usr/bin/env node
import { createRequire } from 'module';
import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync, realpathSync, copyFileSync, statSync, lstatSync } from 'fs';
import { isAbsolute, resolve, join, dirname, basename, relative, sep, delimiter } from 'path';
import { AsyncLocalStorage } from 'async_hooks';
import { execFileSync } from 'child_process';
import 'string_decoder';
import { createHash } from 'crypto';

createRequire(import.meta.url);
function stripBom(text) {
  return text.charCodeAt(0) === 65279 ? text.slice(1) : text;
}
function ensureParentDir(filePath) {
  mkdirSync(dirname(filePath), { recursive: true });
}
var GIT_CHILD_CONFIG = ["-c", "core.fsmonitor="];
function gitChildArgs(args) {
  return [...GIT_CHILD_CONFIG, ...args];
}
function gitChildEnv(env = process.env) {
  return { ...env, GIT_NO_REPLACE_OBJECTS: "1" };
}
function runGitText(args, options) {
  return execFileSync("git", gitChildArgs(args), { ...options, encoding: "utf8", env: gitChildEnv(options.env) });
}
function canonicalPath(p) {
  let current = resolve(p);
  const tail = [];
  for (; ; ) {
    try {
      const real = (realpathSync.native ?? realpathSync)(current);
      return tail.length > 0 ? join(real, ...tail.reverse()) : real;
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(p);
      tail.push(basename(current));
      current = parent;
    }
  }
}
function comparable(p) {
  const abs = canonicalPath(p).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}
function sameDirectory(a, b) {
  return comparable(a) === comparable(b);
}
function hasGitEntry(dir) {
  try {
    return lstatSync(join(dir, ".git"), { throwIfNoEntry: false }) !== void 0;
  } catch {
    return true;
  }
}
var CONFIRMED = { ok: true };
function unused(dir) {
  return { ok: false, failure: { cause: "unused_git", said: null, at: dir.replace(/\\/g, "/") } };
}
function gitfileTarget(file, base) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const line = text.replace(/[\r\n]+$/, "");
  if (!line.startsWith("gitdir: ")) return null;
  const named = line.slice("gitdir: ".length);
  if (named.length === 0) return null;
  return isAbsolute(named) ? named : resolve(base, named);
}
function designated(dir) {
  const entry = join(dir, ".git");
  try {
    const seen = lstatSync(entry);
    if (seen.isDirectory()) return entry;
    if (seen.isFile()) return gitfileTarget(entry, dir);
    const real = (realpathSync.native ?? realpathSync)(entry);
    const target = statSync(real);
    if (target.isDirectory()) return real;
    return target.isFile() ? gitfileTarget(real, dir) : null;
  } catch {
    return null;
  }
}
function sameNode(a, b) {
  try {
    const x = statSync(a, { bigint: true });
    const y = statSync(b, { bigint: true });
    return x.ino !== 0n && x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}
function sameFolder(a, b) {
  return sameDirectory(a, b) || sameNode(a, b);
}
function designates(dir, gitDir) {
  const target = designated(dir);
  return target !== null && sameFolder(target, gitDir);
}
function checkRepoAnswer(real, toplevel, gitDir) {
  for (let dir = real; ; ) {
    if (hasGitEntry(dir)) return designates(dir, gitDir) ? CONFIRMED : unused(dir);
    if (sameFolder(dir, toplevel)) return CONFIRMED;
    const up = dirname(dir);
    if (up === dir) return { ok: false, failure: { cause: "unexpected_answer", said: null } };
    dir = up;
  }
}
var MOUNT_POINT = "parent up to mount point ";
function mountPointOf(stderr) {
  const line = stderr.split("\n").find((text) => text.startsWith("fatal: not a git repository (or any ") && text.includes(MOUNT_POINT));
  if (line === void 0) return null;
  const start = line.indexOf(MOUNT_POINT) + MOUNT_POINT.length;
  const end = line.lastIndexOf(")");
  return end > start ? line.slice(start, end) : null;
}
function ceilingEntry(entry) {
  if (entry.length === 0 || !isAbsolute(entry)) return null;
  const trimmed = entry.replace(/[\\/]+$/, "");
  return trimmed.length === 0 || /^[A-Za-z]:$/.test(trimmed) ? entry : trimmed;
}
function spelledAlike(a, b) {
  const norm = (p) => {
    const abs = resolve(p).replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? abs.toLowerCase() : abs;
  };
  return norm(a) === norm(b);
}
function ceilingStopsBefore(real, dir, ceilings) {
  if (ceilings === void 0 || ceilings.length === 0) return false;
  const between = [];
  for (let d = dirname(real); ; d = dirname(d)) {
    between.push(d);
    if (d === dir || dirname(d) === d) break;
  }
  return ceilings.split(delimiter).map(ceilingEntry).some((ceiling) => ceiling !== null && between.some((d) => spelledAlike(d, ceiling) || sameDirectory(d, ceiling)));
}
function checkNotARepoAnswer(real, stderr, probe, ceilings) {
  if (hasGitEntry(real)) return unused(real);
  const mount = mountPointOf(stderr);
  for (let dir = dirname(real); dir !== real; ) {
    if (mount !== null && (spelledAlike(dir, mount) || sameDirectory(dir, mount))) return CONFIRMED;
    if (hasGitEntry(dir)) {
      const seen = probe(dir);
      if (seen.kind === "failed") return { ok: false, failure: seen.failure };
      if (seen.kind === "stopped") return CONFIRMED;
      if (seen.kind === "answered" && designates(dir, seen.gitDir)) return CONFIRMED;
      return ceilingStopsBefore(real, dir, ceilings) ? CONFIRMED : unused(dir);
    }
    const up = dirname(dir);
    if (up === dir) return CONFIRMED;
    dir = up;
  }
  return CONFIRMED;
}
function gitReadC(cwd, args, input, env) {
  try {
    const stdout = runGitText(args, {
      cwd,
      input: input ?? "",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: GIT_READ_TIMEOUT_MS,
      env: env ?? { ...process.env, LC_ALL: "C" },
      windowsHide: true,
      maxBuffer: GIT_READ_MAX_BUFFER
    });
    return { ok: true, stdout, stderr: "", status: 0, code: null };
  } catch (error) {
    const thrown = error;
    return { ok: false, stdout: "", stderr: String(thrown.stderr ?? ""), status: thrown.status ?? null, code: typeof thrown.code === "string" ? thrown.code : null };
  }
}
var GIT_READ_MAX_BUFFER = 16 * 1024 * 1024;
var NOT_A_REPOSITORY = /^fatal: not a git repository \(or any (?:of the parent directories|parent up to mount point)/m;
function notARepository(res) {
  return res.status === 128 && NOT_A_REPOSITORY.test(res.stderr);
}
var LAYOUT_ARGS = ["rev-parse", "--is-inside-work-tree", "--git-dir", "--git-common-dir", "--show-toplevel"];
function isDirectory(p) {
  try {
    return statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
}
function gitSaid(res) {
  const lines = res.stderr.split("\n");
  const fatal = lines.find((line) => /^fatal: /.test(line.trim()));
  const said = firstLine(fatal ?? res.stderr);
  if (said.length > 0) return said;
  if (res.code !== null) return `git was stopped (${res.code})`;
  return res.status !== null ? `git exited ${res.status}` : null;
}
function failureOf(res) {
  if (res.code === "ENOENT") return { cause: "git_missing", said: null };
  const cause = /detected dubious ownership/.test(res.stderr) ? "not_trusted" : /must be run in a work tree/.test(res.stderr) ? "no_work_tree" : "git_failed";
  return { cause, said: gitSaid(res) };
}
function failedLayout(res) {
  return { state: "unknown", ...failureOf(res) };
}
var STOPS_AT_THE_FOLDER = [
  /^fatal: detected dubious ownership in repository at /m,
  /^fatal: invalid gitfile format: /m,
  /^fatal: error opening '/m,
  /^fatal: not a git repository: /m,
  /^fatal: gitfile does not point to a valid repository: /m,
  /^fatal: Expected git repo version /m,
  /^fatal: unknown repository extension/m
];
function envWithCeiling(ceiling) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name.toUpperCase() !== "GIT_CEILING_DIRECTORIES" && name.toUpperCase() !== "LC_ALL") env[name] = value;
  }
  return { ...env, LC_ALL: "C", ...ceiling === null ? {} : { GIT_CEILING_DIRECTORIES: ceiling } };
}
function probeFolder(from, dir) {
  const up = dirname(dir);
  const res = gitReadC(from, ["-C", dir, "rev-parse", "--git-dir"], void 0, envWithCeiling(up === dir ? null : up));
  if (res.ok) {
    const lines = res.stdout.replace(/\r/g, "").replace(/\n$/, "").split("\n");
    if (lines.length !== 1 || lines[0].length === 0) return { kind: "failed", failure: { cause: "unexpected_answer", said: null } };
    return { kind: "answered", gitDir: resolve(dir, lines[0]) };
  }
  if (notARepository(res)) return { kind: "skipped" };
  if (res.status === 128 && STOPS_AT_THE_FOLDER.some((words) => words.test(res.stderr))) return { kind: "stopped" };
  return { kind: "failed", failure: failureOf(res) };
}
function checkedLayout(check, layout) {
  return check.ok ? layout : { state: "unknown", ...check.failure };
}
function readRepositoryLayout(projectRoot) {
  if (!isDirectory(projectRoot)) return { state: "unknown", cause: "folder_missing", said: null };
  const res = gitReadC(projectRoot, LAYOUT_ARGS);
  const real = canonicalPath(projectRoot);
  if (!res.ok) {
    if (!notARepository(res)) return failedLayout(res);
    return checkedLayout(checkNotARepoAnswer(real, res.stderr, (dir) => probeFolder(projectRoot, dir), process.env.GIT_CEILING_DIRECTORIES), { state: "not_a_repo" });
  }
  const unexpected = { state: "unknown", cause: "unexpected_answer", said: null };
  const lines = res.stdout.replace(/\r/g, "").replace(/\n$/, "").split("\n");
  if (lines.length !== 4 || lines.some((line) => line.length === 0)) return unexpected;
  if (lines[0] === "false") return { state: "unknown", cause: "no_work_tree", said: null };
  if (lines[0] !== "true") return unexpected;
  const gitDir = resolve(real, lines[1]);
  const commonDir = resolve(real, lines[2]);
  const toplevel = lines[3].replace(/\\/g, "/");
  if (!isDirectory(gitDir) || !isDirectory(commonDir) || !isDirectory(toplevel)) return unexpected;
  const isWorktree = !sameDirectory(gitDir, commonDir);
  return checkedLayout(checkRepoAnswer(real, toplevel, gitDir), { state: "repo", toplevel, gitDir, commonDir, isWorktree, name: isWorktree ? basename(gitDir) : null });
}
function readMainWorktree(cwd) {
  const res = gitReadC(cwd, ["worktree", "list", "--porcelain"]);
  if (!res.ok) return { ok: false, ...failureOf(res) };
  const line = res.stdout.replace(/\r/g, "").split("\n")[0] ?? "";
  const root = line.startsWith("worktree ") ? line.slice("worktree ".length) : "";
  if (root.length === 0 || !isDirectory(root)) return { ok: false, cause: "unexpected_answer", said: null };
  return { ok: true, root: root.replace(/\\/g, "/") };
}
var GIT_READ_TIMEOUT_MS = 3e4;
var CAPTURED_MESSAGE_MAX = 200;
new AsyncLocalStorage();
function firstLine(text) {
  const line = (text.split("\n").find((part) => part.trim().length > 0)?.trim() ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/"/g, "'");
  return line.length > CAPTURED_MESSAGE_MAX ? `${line.slice(0, CAPTURED_MESSAGE_MAX)}\u2026` : line;
}
var scope = new AsyncLocalStorage();
function inCallScope(run) {
  return scope.run({}, run);
}
function callMemo() {
  const byCall = /* @__PURE__ */ new WeakMap();
  return {
    get(key) {
      const call = scope.getStore();
      return call === void 0 ? void 0 : byCall.get(call)?.get(key);
    },
    set(key, value) {
      const call = scope.getStore();
      if (call === void 0) return;
      const kept = byCall.get(call) ?? /* @__PURE__ */ new Map();
      kept.set(key, value);
      byCall.set(call, kept);
    }
  };
}

// src/lib/repo-anchor.ts
var SHARED_ANCHORS = ["audit.log", "approvals-seen.json", "approvals-seen.json.tmp", "reports/"];
var SHARED_STATE_IGNORE = `${[...SHARED_ANCHORS, ".gitignore"].join("\n")}
`;
function protectRelocatedState(projectRoot) {
  try {
    const anchor = anchorFor(projectRoot);
    if (anchor.status !== "relocated") return;
    const dir = join(anchor.root, ".rsct");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".gitignore"), SHARED_STATE_IGNORE, { encoding: "utf8", flag: "wx" });
  } catch {
  }
}
function withMain(projectRoot, layout, deps) {
  if (layout.state !== "repo") return layout;
  const identity = layout.commonDir.replace(/\\/g, "/");
  const main2 = layout.isWorktree ? (deps.readMainWorktree ?? readMainWorktree)(projectRoot) : { ok: true, root: layout.toplevel };
  return { state: "repo", layout, identity, main: main2 };
}
var reference = /* @__PURE__ */ new Map();
var thisCall = callMemo();
var CHANGED = { state: "unknown", cause: "repository_changed", said: null };
function sameLayout(a, b) {
  return a.isWorktree === b.isWorktree && sameDirectory(a.toplevel, b.toplevel) && sameDirectory(a.gitDir, b.gitDir) && sameDirectory(a.commonDir, b.commonDir);
}
function initializedHere(projectRoot, fresh) {
  return fresh.state === "repo" && fresh.main.ok && sameDirectory(fresh.main.root, projectRoot);
}
function compared(projectRoot, kept) {
  const layout = readRepositoryLayout(projectRoot);
  if (layout.state === "unknown") return { answer: layout, keep: false };
  if (kept?.state === "not_a_repo" && layout.state === "not_a_repo") return { answer: kept, keep: false };
  if (kept?.state === "repo" && layout.state === "repo" && sameLayout(kept.layout, layout)) return { answer: kept, keep: false };
  const fresh = withMain(projectRoot, layout, {});
  if (fresh.state === "repo" && !fresh.main.ok) return { answer: fresh, keep: false };
  if (kept === void 0) return { answer: fresh, keep: true };
  if (kept.state === "not_a_repo" && initializedHere(projectRoot, fresh)) return { answer: fresh, keep: true };
  return { answer: CHANGED, keep: false };
}
function resolution(projectRoot) {
  const key = canonicalPath(projectRoot);
  const mine = thisCall.get(key);
  if (mine !== void 0) return mine;
  const { answer, keep } = compared(projectRoot, reference.get(key));
  if (keep) reference.set(key, answer);
  thisCall.set(key, answer);
  return answer;
}
var NOT_A_REPOSITORY_DETAIL = "not a git repository \u2014 no repository identity exists, so the shared anchors stay at the project root";
var FAILURE_WORDS = {
  repository_changed: "the repository this folder belongs to changed since the server started; restart Claude Code to use the new one",
  git_failed: "git failed",
  git_missing: "git could not be started (is it installed and on the PATH?)",
  folder_missing: "the folder does not exist",
  not_trusted: "git refuses the folder because another user owns it",
  no_work_tree: "git found no work tree here (a bare repository, or a folder inside .git)",
  unexpected_answer: "git answered in a form RSCT cannot read"
};
function failureWords(failure) {
  if (failure.cause !== "unused_git") return FAILURE_WORDS[failure.cause];
  const at = failure.at === void 0 ? "" : ` at ${failure.at}`;
  return `a .git${at} that git did not use (git cannot read it, or it is not a repository)`;
}
function unconfirmedDetail(failure) {
  const said = failure.said === null ? "" : ` \u2014 git said: "${failure.said}"`;
  return `git could not confirm which repository this folder belongs to: ${failureWords(failure)}${said}`;
}
function unconfirmed(here, failure) {
  return { status: "unavailable", root: here, identity: null, detail: unconfirmedDetail(failure), cause: failure.cause };
}
function anchorOf(projectRoot, r) {
  const here = resolve(projectRoot);
  if (r.state === "not_a_repo") return { status: "not-applicable", root: here, identity: null, detail: NOT_A_REPOSITORY_DETAIL, cause: null };
  if (r.state === "unknown") return unconfirmed(here, r);
  if (!r.main.ok) return unconfirmed(here, r.main);
  const root = canonicalPath(r.main.root);
  if (sameDirectory(root, projectRoot)) return { status: "same", root: here, identity: r.identity, detail: null, cause: null };
  return {
    status: "relocated",
    root,
    identity: r.identity,
    detail: `shared RSCT state resolves at ${root.replace(/\\/g, "/")}, the repository this action lands in \u2014 not at the declared project root`,
    cause: null
  };
}
function anchorFor(projectRoot) {
  return anchorOf(projectRoot, resolution(projectRoot));
}

// src/lib/audit-log.ts
var DEFAULT_RELATIVE_PATH = ".rsct/audit.log";
var WINDOWS_FORBIDDEN = /[<>"|?*]/;
var PORT_DIGITS = `0-9${String.fromCharCode(185, 178, 179)}`;
var WINDOWS_RESERVED = new RegExp(`^(?:con|prn|aux|nul|com[${PORT_DIGITS}]|lpt[${PORT_DIGITS}]|conin\\$|conout\\$)(?:\\..*)?$`, "i");
function unusableTail(base, candidate) {
  const tail = relative(base, candidate);
  if (tail === "") return "not_a_file";
  const windows = process.platform === "win32";
  if (windows && tail.includes(":")) return "stream";
  if (new RegExp("\\p{Cc}", "u").test(tail)) return "name";
  const segments = tail.split(sep);
  if (windows) {
    if (WINDOWS_FORBIDDEN.test(tail)) return "name";
    if (segments.some((s) => WINDOWS_RESERVED.test(s) || /[. ]$/.test(s))) return "name";
  }
  for (let i = 1; i < segments.length; i += 1) {
    if (statSync(join(base, ...segments.slice(0, i)), { throwIfNoEntry: false })?.isDirectory() === false) return "not_a_file";
  }
  return statSync(candidate, { throwIfNoEntry: false })?.isFile() === false ? "not_a_file" : null;
}
var migrationAttempted = /* @__PURE__ */ new Set();
function migrateLegacyLog(projectRoot, base, target) {
  if (sameDirectory(projectRoot, base)) return;
  const key = resolve(projectRoot);
  if (migrationAttempted.has(key)) return;
  migrationAttempted.add(key);
  const legacy = join(resolve(projectRoot), DEFAULT_RELATIVE_PATH);
  try {
    if (!existsSync(legacy) || existsSync(target)) return;
    ensureParentDir(target);
    copyFileSync(legacy, target);
    appendFileSync(
      target,
      JSON.stringify({
        ts: (/* @__PURE__ */ new Date()).toISOString(),
        event: "audit_log.migrated",
        from: legacy.replace(/\\/g, "/"),
        to: target.replace(/\\/g, "/"),
        reason: "anchor bound to the repository (#92); history carried forward"
      }) + "\n",
      "utf8"
    );
    protectRelocatedState(projectRoot);
  } catch {
  }
}
function decideAuditPath(projectRoot, config) {
  const anchor = anchorFor(projectRoot);
  const base = anchor.root;
  const fallback = join(base, DEFAULT_RELATIVE_PATH);
  migrateLegacyLog(projectRoot, base, fallback);
  const configured = config?.path;
  if (configured && configured.length > 0) {
    const candidate = isAbsolute(configured) ? resolve(configured) : resolve(base, configured);
    if (!isInside(base, candidate)) {
      return { path: fallback, base, escaped: candidate, unusable: null, anchor: anchor.status };
    }
    let reason;
    try {
      reason = unusableTail(base, candidate);
    } catch {
      reason = "not_a_file";
    }
    if (reason !== null) {
      return { path: fallback, base, escaped: null, unusable: { path: configured, reason }, anchor: anchor.status };
    }
    return { path: candidate, base, escaped: null, unusable: null, anchor: anchor.status };
  }
  return { path: fallback, base, escaped: null, unusable: null, anchor: anchor.status };
}
function isInside(base, candidate) {
  if (sameDirectory(base, candidate)) return true;
  const b = resolve(base).replace(/\\/g, "/").replace(/\/+$/, "");
  const c = resolve(candidate).replace(/\\/g, "/");
  const prefix = process.platform === "win32" ? b.toLowerCase() + "/" : b + "/";
  const target = process.platform === "win32" ? c.toLowerCase() : c;
  return target.startsWith(prefix);
}
function resolveProjectRootFromArgs(options) {
  const { argv, env, cwd } = options;
  const idx = argv.indexOf("--project-root");
  if (idx !== -1) {
    const value = argv[idx + 1];
    if (value && value.length > 0) {
      return isAbsolute(value) ? value : resolve(cwd, value);
    }
  }
  const fromEnv = env.CLAUDE_PROJECT_DIR;
  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }
  return cwd;
}
function hashSettingsContent(text) {
  return createHash("sha256").update(stripBom(text).replace(/\r/g, "")).digest("hex");
}
function readTextOrNull(path) {
  try {
    if (!existsSync(path)) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
function hashSettingsFile(projectRoot) {
  const text = readTextOrNull(join(projectRoot, ".claude", "settings.json"));
  return text === null ? null : hashSettingsContent(text);
}

// src/lib/sanitize-permissions.ts
var GIT_GLOBAL_OPT = [
  `-[cC]\\s+(?:"[^"]*"|'[^']*'|[^\\s)]+)`,
  '--(?:git-dir|work-tree|exec-path|namespace)=(?:"[^"]*"|[^\\s)]+)',
  "--(?:no-pager|paginate|bare|literal-pathspecs|no-replace-objects)",
  "-p\\b"
].join("|");
var GIT_GLOBALS = `(?:\\s+(?:${GIT_GLOBAL_OPT}))*`;
var POISON_PILL_PATTERNS = [
  new RegExp(`^Bash\\(\\s*git${GIT_GLOBALS}\\s+(?:commit|push|merge|rebase|cherry-pick|revert)(?![\\w-])`, "i"),
  /^Bash\(\s*git(?:\s+-[^\s:*)]*)*\s*[:*]/i,
  /^Bash\(\s*[:*]/i,
  /^Bash\(\s*[^)]*?[/\\]git\s+(commit|push|merge|rebase|cherry-pick|revert)(?![\w-])/i,
  /^Bash\(\s*(?:sh|bash|zsh|dash|fish|ksh|csh)\s+-c\b[^)]*\bgit\s+(commit|push|merge|rebase|cherry-pick|revert)(?![\w-])/i,
  /^Bash\([^)]*\*[^)]*\bgit\b[^)]*\*/i,
  /^Bash\(\s*(?:[^)]*?[/\\])?gh\s+pr\s+merge(?![\w-])/i
];
var SETTINGS_FILES = ["settings.json", "settings.local.json"];
function isPoisonPill(entry) {
  if (typeof entry !== "string") return false;
  return POISON_PILL_PATTERNS.some((re) => re.test(entry));
}
function isAbsoluteEntry(v) {
  return typeof v === "string" && (isAbsolute(v) || /^[A-Za-z]:[\\/]/.test(v));
}
var MACHINE_HOME_RE = new RegExp(
  [
    "[A-Za-z]:[\\\\/]{1,2}[Uu][Ss][Ee][Rr][Ss][\\\\/]",
    `(^|[\\s"'=(,;])/home/`,
    `(^|[\\s"'=(,;])/Users/`,
    "/mnt/[a-z]/[Uu]sers/",
    "//wsl\\.localhost/",
    "\\\\\\\\wsl\\.localhost\\\\"
  ].join("|")
);
function containsMachinePath(v) {
  return typeof v === "string" && MACHINE_HOME_RE.test(v);
}
function migrateAbsoluteEntries(projectRoot, key, matches, audit) {
  const settingsPath = join(projectRoot, ".claude", "settings.json");
  if (!existsSync(settingsPath)) return null;
  let settings;
  try {
    settings = JSON.parse(stripBom(readFileSync(settingsPath, "utf8")));
  } catch {
    return null;
  }
  const dirs = settings.permissions?.[key];
  if (!Array.isArray(dirs) || dirs.length === 0) return null;
  const absolute = dirs.filter(matches);
  if (absolute.length === 0) return null;
  const localPath = join(projectRoot, ".claude", "settings.local.json");
  let local = {};
  if (existsSync(localPath)) {
    try {
      local = JSON.parse(stripBom(readFileSync(localPath, "utf8")));
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      audit({ event: "sanitize.migration_skipped", file: settingsPath, reason: "local_malformed", error });
      return { path: settingsPath, status: "migration_skipped", error: `settings.local.json malformed: ${error}` };
    }
  }
  const localPerms = local.permissions && typeof local.permissions === "object" ? { ...local.permissions } : {};
  const localDirs = Array.isArray(localPerms[key]) ? localPerms[key] : [];
  const localSet = new Set(localDirs.filter((x) => typeof x === "string"));
  const toAdd = absolute.filter((a) => !localSet.has(a));
  const nextLocal = {
    ...local,
    permissions: { ...localPerms, [key]: [...localDirs, ...toAdd] }
  };
  try {
    mkdirSync(dirname(localPath), { recursive: true });
    writeFileSync(localPath, JSON.stringify(nextLocal, null, 2) + "\n", "utf8");
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    audit({ event: "sanitize.migration_skipped", file: settingsPath, reason: "local_write_failed", error });
    return { path: settingsPath, status: "migration_skipped", error: `settings.local.json write failed: ${error}` };
  }
  const keptDirs = dirs.filter((d) => !matches(d));
  const nextSettings = {
    ...settings,
    permissions: { ...settings.permissions, [key]: keptDirs }
  };
  try {
    writeFileSync(settingsPath, JSON.stringify(nextSettings, null, 2) + "\n", "utf8");
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    audit({ event: "sanitize.migration_skipped", file: settingsPath, reason: "source_write_failed", error });
    return { path: settingsPath, status: "migration_skipped", error: `settings.json write failed: ${error}` };
  }
  audit({ event: "sanitize.migrated", file: settingsPath, key, migrated: absolute, to: localPath, count: absolute.length });
  return { path: settingsPath, status: "migrated", stripped: absolute };
}
function mergeMigrations(results) {
  const present = results.filter((r) => r !== null);
  if (present.length === 0) return null;
  const skipped = present.find((r) => r.status === "migration_skipped");
  if (skipped) return skipped;
  const stripped = present.flatMap((r) => r.stripped ?? []);
  return { path: present[0].path, status: "migrated", stripped };
}
function sanitize(projectRoot, options = {}) {
  const now = options.now ?? /* @__PURE__ */ new Date();
  const audit = options.auditWriter ?? ((entry) => defaultAuditWriter(projectRoot, entry, now));
  const result = { projectRoot, files: [] };
  const migration = mergeMigrations([
    migrateAbsoluteEntries(projectRoot, "additionalDirectories", isAbsoluteEntry, audit),
    migrateAbsoluteEntries(projectRoot, "allow", containsMachinePath, audit)
  ]);
  if (migration) result.files.push(migration);
  for (const name of SETTINGS_FILES) {
    const path = join(projectRoot, ".claude", name);
    if (!existsSync(path)) {
      result.files.push({ path, status: "absent" });
      continue;
    }
    let raw;
    try {
      raw = readFileSync(path, "utf8");
    } catch (err) {
      result.files.push({
        path,
        status: "malformed",
        error: err instanceof Error ? err.message : String(err)
      });
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(stripBom(raw));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.files.push({ path, status: "malformed", error: message });
      audit({ event: "sanitize.malformed", file: path, error: message });
      continue;
    }
    const allow = parsed.permissions?.allow;
    if (!Array.isArray(allow) || allow.length === 0) {
      result.files.push({ path, status: "no_change" });
      continue;
    }
    const stripped = [];
    const kept = [];
    for (const entry of allow) {
      if (isPoisonPill(entry)) {
        stripped.push(entry);
      } else {
        kept.push(entry);
      }
    }
    if (stripped.length === 0) {
      result.files.push({ path, status: "no_change" });
      continue;
    }
    const nextPermissions = { ...parsed.permissions ?? {}, allow: kept };
    const next = { ...parsed, permissions: nextPermissions };
    try {
      writeFileSync(path, JSON.stringify(next, null, 2) + "\n", "utf8");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.files.push({ path, status: "malformed", error: message, stripped });
      continue;
    }
    result.files.push({ path, status: "sanitized", stripped });
    audit({
      event: "sanitize.stripped",
      file: path,
      stripped,
      count: stripped.length
    });
  }
  const baselineHash = anchorFor(projectRoot).status === "unavailable" ? null : hashSettingsFile(projectRoot);
  if (baselineHash !== null) {
    audit({ event: "settings.baseline", file: join(projectRoot, ".claude", "settings.json"), hash: baselineHash });
  }
  return result;
}
function resolveAuditLogPath(projectRoot) {
  let configured;
  try {
    const raw = stripBom(readFileSync(join(projectRoot, ".rsct.json"), "utf8"));
    const cfg = JSON.parse(raw);
    if (typeof cfg.audit?.path === "string" && cfg.audit.path.length > 0) {
      configured = cfg.audit.path;
    }
  } catch {
  }
  return decideAuditPath(projectRoot, configured === void 0 ? void 0 : { path: configured });
}
function defaultAuditWriter(projectRoot, entry, now) {
  try {
    const decision = resolveAuditLogPath(projectRoot);
    const auditPath = decision.path;
    mkdirSync(dirname(auditPath), { recursive: true });
    const stamped = { ...entry, ...decision.anchor === "unavailable" && { anchor_unconfirmed: true }, ts: now.toISOString() };
    appendFileSync(auditPath, JSON.stringify(stamped) + "\n", "utf8");
    protectRelocatedState(projectRoot);
  } catch {
  }
}
function main(options) {
  const projectRoot = resolveProjectRootFromArgs({
    argv: options.argv,
    env: options.env,
    cwd: options.cwd
  });
  const result = sanitize(projectRoot);
  for (const file of result.files) {
    if (file.status === "sanitized") {
      const count = file.stripped?.length ?? 0;
      const label = count === 1 ? "entry" : "entries";
      options.stderr(
        `[rsct-sanitize] stripped ${count} poison-pill ${label} from ${file.path}`
      );
    } else if (file.status === "malformed") {
      options.stderr(
        `[rsct-sanitize] could not process ${file.path}: ${file.error ?? "unknown error"}`
      );
    } else if (file.status === "migrated") {
      const count = file.stripped?.length ?? 0;
      const label = count === 1 ? "path" : "paths";
      options.stderr(
        `[rsct-sanitize] migrated ${count} machine-absolute ${label} from ${file.path} to settings.local.json (keep machine paths out of the versioned file)`
      );
    } else if (file.status === "migration_skipped") {
      options.stderr(
        `[rsct-sanitize] skipped migrating absolute paths from ${file.path}: ${file.error ?? "unknown error"} (settings.json left untouched)`
      );
    }
  }
  return 0;
}

// src/scripts/sanitize-permissions.ts
process.exit(
  inCallScope(
    () => main({
      argv: process.argv.slice(2),
      env: process.env,
      cwd: process.cwd(),
      stderr: (msg) => process.stderr.write(msg + "\n")
    })
  )
);
//# sourceMappingURL=sanitize-permissions.js.map
//# sourceMappingURL=sanitize-permissions.js.map