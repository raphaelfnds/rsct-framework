#!/usr/bin/env node
import { createRequire } from 'module';
import { writeSync, readFileSync, existsSync, statSync, realpathSync, copyFileSync, appendFileSync, mkdirSync, writeFileSync, openSync, fstatSync, readSync, closeSync, lstatSync } from 'fs';
import { homedir } from 'os';
import { isAbsolute, resolve, dirname, sep, relative, join, basename, posix, delimiter } from 'path';
import { AsyncLocalStorage } from 'async_hooks';
import { execFileSync } from 'child_process';
import 'string_decoder';
import { randomUUID, createHash } from 'crypto';
import { cwd } from 'process';

createRequire(import.meta.url);
var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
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
function gitReadC(cwd2, args, input, env) {
  try {
    const stdout = runGitText(args, {
      cwd: cwd2,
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
function readMainWorktree(cwd2) {
  const res = gitReadC(cwd2, ["worktree", "list", "--porcelain"]);
  if (!res.ok) return { ok: false, ...failureOf(res) };
  const line = res.stdout.replace(/\r/g, "").split("\n")[0] ?? "";
  const root = line.startsWith("worktree ") ? line.slice("worktree ".length) : "";
  if (root.length === 0 || !isDirectory(root)) return { ok: false, cause: "unexpected_answer", said: null };
  return { ok: true, root: root.replace(/\\/g, "/") };
}
var LS_TREE_ENTRY = /^\d+ (\w+) ([0-9a-f]{40,64})\t/;
function headFileReader(place) {
  const top = place.top;
  let stop = null;
  let born = null;
  const fail = (said) => {
    stop = { state: "failed", said };
    return stop;
  };
  return (relFromTop) => {
    if (stop !== null) return stop;
    if (born === null) {
      const inside = gitReadC(top, ["rev-parse", "--is-inside-work-tree"]);
      if (!inside.ok) {
        if (notARepository(inside) && place.state === "not_a_repo") return stop = { state: "absent" };
        return fail(gitSaid(inside));
      }
      if (inside.stdout.trim() !== "true") return fail("git found no work tree here");
      const birth = readHeadBirth(top);
      if (birth.status === "unknown") return fail(birth.detail);
      born = birth.status === "born";
    }
    if (!born) return { state: "absent" };
    const listed = gitReadC(top, ["--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", relFromTop]);
    if (!listed.ok) return fail(gitSaid(listed));
    const entry = listed.stdout.split("\0").find((part) => part.length > 0);
    if (entry === void 0) return { state: "absent" };
    const m = LS_TREE_ENTRY.exec(entry);
    if (m === null) return fail("git ls-tree printed a line RSCT cannot read");
    if (m[1] !== "blob") return { state: "absent" };
    const blob = gitReadC(top, ["cat-file", "blob", m[2]]);
    return blob.ok ? { state: "present", text: blob.stdout } : fail(gitSaid(blob));
  };
}
var GIT_READ_TIMEOUT_MS = 3e4;
var CAPTURED_MESSAGE_MAX = 200;
new AsyncLocalStorage();
function firstLine(text) {
  const line = (text.split("\n").find((part) => part.trim().length > 0)?.trim() ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/"/g, "'");
  return line.length > CAPTURED_MESSAGE_MAX ? `${line.slice(0, CAPTURED_MESSAGE_MAX)}\u2026` : line;
}
var defaultGitExecutor = (cwd2, args) => {
  try {
    const stdout = runGitText(args, {
      cwd: cwd2,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024
    });
    return { ok: true, stdout, stderr: "", exitCode: 0 };
  } catch (err) {
    return normalizeGitExecError(err);
  }
};
function normalizeGitExecError(err) {
  if (err && typeof err === "object") {
    const e = err;
    const result = {
      ok: false,
      stdout: bufferOrStringToString(e.stdout),
      stderr: bufferOrStringToString(e.stderr),
      exitCode: typeof e.status === "number" ? e.status : -1
    };
    const message = e.message ?? (e.code ? `git exec failed: ${e.code}` : void 0);
    if (message) result.error = message;
    return result;
  }
  return { ok: false, stdout: "", stderr: "", exitCode: -1, error: String(err) };
}
function bufferOrStringToString(v) {
  if (v === void 0) return "";
  if (typeof v === "string") return v;
  return v.toString("utf8");
}
function readHeadBirth(projectRoot, executor = defaultGitExecutor) {
  const symbolic = executor(projectRoot, ["symbolic-ref", "-q", "HEAD"]);
  if (!symbolic.ok) {
    return symbolic.exitCode === 1 ? { status: "born" } : { status: "unknown", detail: `git symbolic-ref exited ${symbolic.exitCode}` };
  }
  const ref = symbolic.stdout.trim();
  if (!ref.startsWith("refs/heads/")) return { status: "unknown", detail: `HEAD names ${JSON.stringify(ref)}, not a branch` };
  const shown = executor(projectRoot, ["show-ref", "--verify", "--quiet", ref]);
  if (shown.ok) return { status: "born" };
  if (shown.exitCode === 1) return { status: "unborn", branch: ref.slice("refs/heads/".length) };
  return { status: "unknown", detail: `git show-ref exited ${shown.exitCode}` };
}

// src/lib/dialog-text.ts
var SPEC_LABEL_LIMIT = 200;
var DIALOG_PATH_LIMIT = 1e3;
var DIALOG_UNCUT = Number.POSITIVE_INFINITY;
var LINE_BREAK_CODES = [10, 11, 12, 13, 133, 8232, 8233];
var BREAK_RUNS = new RegExp(`[${String.fromCharCode(9, ...LINE_BREAK_CODES)}]+`, "g");
var FORMAT = new RegExp("\\p{Cf}", "gu");
var CONTROL = new RegExp("\\p{Cc}", "gu");
var MARK_PILE = new RegExp("(\\p{M}{4})\\p{M}+", "gu");
function specLabel(text, limit = SPEC_LABEL_LIMIT) {
  const flat = text.replace(FORMAT, "").replace(BREAK_RUNS, " ").replace(CONTROL, "").replace(MARK_PILE, "$1");
  const points = Array.from(flat);
  return points.length > limit ? `${points.slice(0, limit - 1).join("")}\u2026` : flat;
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
  const main = layout.isWorktree ? (deps.readMainWorktree ?? readMainWorktree)(projectRoot) : { ok: true, root: layout.toplevel };
  return { state: "repo", layout, identity, main };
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
function worktreeTopOf(projectRoot) {
  const r = resolution(projectRoot);
  if (r.state === "unknown") return r;
  const top = canonicalPath(r.state === "repo" ? r.layout.toplevel : projectRoot).replace(/\\/g, "/");
  return { state: r.state, top };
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
function resolveAuditPath(projectRoot, config) {
  return decideAuditPath(projectRoot, config).path;
}
function auditOrigin(projectRoot) {
  const where = worktreeTopOf(projectRoot);
  if (where.state === "unknown") return null;
  const worktree = where.top;
  return { worktree, project: relative(worktree, canonicalPath(projectRoot)).replace(/\\/g, "/") || "." };
}
function appendAuditEntry(projectRoot, entry, config) {
  if (config?.enabled === false) {
    return { ok: false, reason: "disabled" };
  }
  const decision2 = decideAuditPath(projectRoot, config);
  const path = decision2.path;
  try {
    ensureParentDir(path);
    const origin = config?.stamp_origin === true ? auditOrigin(projectRoot) : null;
    const stamped = { ...entry, ...decision2.anchor === "unavailable" && { anchor_unconfirmed: true }, ...origin !== null && { origin }, ts: (/* @__PURE__ */ new Date()).toISOString() };
    const line = `${JSON.stringify(stamped)}
`;
    appendFileSync(path, line, { encoding: "utf8" });
    protectRelocatedState(projectRoot);
    return { ok: true, path };
  } catch (err) {
    return {
      ok: false,
      reason: "write_failed",
      path,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
randomUUID();
var PHASE_STATE_RELATIVE = ".rsct/phase-state.json";
function phaseStatePath(projectRoot) {
  return join(projectRoot, PHASE_STATE_RELATIVE);
}
function readPhaseState(projectRoot) {
  const path = phaseStatePath(projectRoot);
  if (!existsSync(path)) {
    return { exists: false, state: null };
  }
  try {
    const raw = readFileSync(path, "utf8").replace(/^﻿/, "");
    if (raw.trim() === "") return { exists: true, state: null };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { exists: true, state: null, parse_error: "top-level value is not an object" };
    }
    return { exists: true, state: parsed };
  } catch (err) {
    return {
      exists: true,
      state: null,
      parse_error: err instanceof Error ? err.message : String(err)
    };
  }
}
var globMatcherCache = /* @__PURE__ */ new Map();
function globTokens(glob) {
  const tokens = [];
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        const atSegmentStart = i === 0 || glob[i - 1] === "/";
        const followedBySlash = glob[i + 2] === "/";
        if (atSegmentStart && followedBySlash && i + 3 < glob.length) {
          tokens.push({ kind: "segments" });
          i += 3;
        } else {
          tokens.push({ kind: "any" });
          i += followedBySlash ? 3 : 2;
        }
      } else {
        tokens.push({ kind: "star" });
        i++;
      }
    } else if (ch === "?") {
      tokens.push({ kind: "one" });
      i++;
    } else {
      tokens.push({ kind: "char", char: ch });
      i++;
    }
  }
  return tokens;
}
function isLineTerminator(ch) {
  return LINE_TERMINATORS.includes(ch);
}
function matchTokens(tokens, path) {
  const size = tokens.length + 1;
  let current = new Uint8Array(size * 2);
  let next = new Uint8Array(size * 2);
  const close = (states) => {
    for (let i = 0; i < tokens.length; i++) {
      const kind = tokens[i].kind;
      if (states[i * 2] === 1 && (kind === "star" || kind === "any" || kind === "segments")) states[(i + 1) * 2] = 1;
    }
  };
  current[0] = 1;
  close(current);
  for (let p = 0; p < path.length; p++) {
    const ch = path[p];
    next.fill(0);
    let alive = false;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (current[i * 2] === 1) {
        if (token.kind === "char" && token.char === ch) next[(i + 1) * 2] = 1;
        else if (token.kind === "one" && ch !== "/") next[(i + 1) * 2] = 1;
        else if (token.kind === "star" && ch !== "/") next[i * 2] = 1;
        else if (token.kind === "any" && !isLineTerminator(ch)) next[i * 2] = 1;
        else if (token.kind === "segments") next[i * 2 + (ch === "/" ? 0 : 1)] = 1;
      }
      if (token.kind === "segments" && current[i * 2 + 1] === 1) next[i * 2 + (ch === "/" ? 0 : 1)] = 1;
    }
    close(next);
    for (let s = 0; s < next.length; s++) if (next[s] === 1) alive = true;
    if (!alive) return false;
    const swap = current;
    current = next;
    next = swap;
  }
  return current[tokens.length * 2] === 1;
}
function literalRuns(tokens) {
  const runs = [];
  let run = "";
  for (const token of tokens) {
    if (token.kind === "char") {
      run += token.char;
    } else {
      if (run !== "") runs.push(run);
      run = "";
    }
  }
  if (run !== "") runs.push(run);
  const prefix = tokens[0]?.kind === "char" ? runs[0] ?? "" : "";
  const suffix = tokens[tokens.length - 1]?.kind === "char" ? runs[runs.length - 1] ?? "" : "";
  return { prefix, suffix, runs };
}
function mayMatch(literals, path) {
  if (!path.startsWith(literals.prefix) || !path.endsWith(literals.suffix)) return false;
  let from = 0;
  for (const run of literals.runs) {
    const at = path.indexOf(run, from);
    if (at < 0) return false;
    from = at + run.length;
  }
  return true;
}
function globToRegex(glob) {
  const cached = globMatcherCache.get(glob);
  if (cached) return cached;
  const tokens = globTokens(glob);
  const literals = literalRuns(tokens);
  const matcher = { test: (path) => mayMatch(literals, path) && matchTokens(tokens, path) };
  globMatcherCache.set(glob, matcher);
  return matcher;
}
var LINE_TERMINATORS = [10, 13, 8232, 8233].map((code) => String.fromCharCode(code));
function pathCarriesLineTerminator(path) {
  return LINE_TERMINATORS.some((terminator) => path.includes(terminator));
}
function toPosix(p) {
  return p.split("\\").join("/");
}
function matchesAnyGlob(path, globs, projectRoot) {
  const candidates = [toPosix(path)];
  for (const glob of globs) {
    const re = globToRegex(glob.replace(/\\/g, "/"));
    for (const candidate of candidates) {
      if (re.test(candidate)) return { matched: true, matched_glob: glob };
    }
  }
  return { matched: false };
}

// src/lib/edit-guard.ts
var PLAN_TRACKING_GLOBS = ["plan_*.md", "progress_*.md", "spec_*.md"];
function fileIdentity(path) {
  try {
    const stat = statSync(path, { bigint: true });
    return { dev: stat.dev, ino: stat.ino };
  } catch {
    return null;
  }
}
var nativeScopePaths = {
  isAbsolute: isAbsolute,
  relative: relative,
  resolve: resolve,
  sep: sep,
  dirname: dirname,
  canonical: canonicalPath,
  identity: fileIdentity
};
var BACKSLASH = String.fromCharCode(92);
var NETWORK_ROOT = BACKSLASH + BACKSLASH;
var GIT_BASH_DRIVE = /^\/([A-Za-z])\/(.*)$/;
function asTheClientReads(path, deps) {
  if (deps.sep !== BACKSLASH) return path;
  const drive = GIT_BASH_DRIVE.exec(path);
  return drive === null ? path : `${drive[1]}:${BACKSLASH}${drive[2]}`;
}
function sameFile(a, b, deps) {
  if (a === null || b === null || a.ino === 0n || a.ino !== b.ino) return false;
  return deps.sep === BACKSLASH || a.dev === b.dev;
}
function topOf(path, deps) {
  let current = path;
  for (; ; ) {
    const parent = deps.dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}
function locate(root, file, deps) {
  const fromRoot = deps.relative(root, file);
  if (deps.isAbsolute(fromRoot)) {
    return fromRoot.startsWith(NETWORK_ROOT) ? { where: "unverifiable" } : { where: "outside" };
  }
  if (fromRoot === ".." || fromRoot.startsWith(`..${deps.sep}`)) return { where: "outside" };
  return { where: "inside", path: fromRoot };
}
function pathBelowRootByIdentity(root, file, deps) {
  if (deps.relative(topOf(root, deps), topOf(file, deps)) !== "") return null;
  const rootIdentity = deps.identity(root);
  if (rootIdentity === null) return null;
  let current = file;
  for (; ; ) {
    if (sameFile(deps.identity(current), rootIdentity, deps)) return deps.relative(current, file);
    const parent = deps.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}
function judgeEditScope(args, deps = nativeScopePaths) {
  const { state } = args;
  if (state?.context_stale) return { status: "stale_context" };
  const scopeGlobs = state?.scope_globs ?? [];
  if (!args.stateExists || state === null || scopeGlobs.length === 0) {
    return { status: "unknown", why: "no_scope" };
  }
  if (pathCarriesLineTerminator(args.filePath)) {
    return { status: "out_of_scope", why: "line_terminator" };
  }
  const root = deps.canonical(args.projectRoot);
  const given = asTheClientReads(args.filePath, deps);
  const typed = deps.isAbsolute(given) ? deps.resolve(given) : deps.resolve(args.baseDir ?? args.projectRoot, given);
  if (locate(root, typed, deps).where === "unverifiable") {
    return { status: "out_of_scope", why: "network_path" };
  }
  const file = deps.canonical(typed);
  const located = locate(root, file, deps);
  if (located.where === "unverifiable") {
    return { status: "out_of_scope", why: "network_path" };
  }
  const belowRoot = located.where === "inside" ? located.path : pathBelowRootByIdentity(root, file, deps);
  if (belowRoot === null) {
    return { status: "unknown", why: "outside_project" };
  }
  if (matchesAnyGlob(belowRoot, PLAN_TRACKING_GLOBS).matched) {
    return { status: "in_scope", matched_glob: null };
  }
  const match = matchesAnyGlob(belowRoot, scopeGlobs);
  if (match.matched) return { status: "in_scope", matched_glob: match.matched_glob ?? null };
  return { status: "out_of_scope", why: "not_listed", judged_as: toPosix(belowRoot) };
}
function outOfScopeReason(path, verdict) {
  if (verdict.why === "not_listed") {
    return `'${path}' is OUTSIDE the active spec scope (judged as '${verdict.judged_as}' below the project root; entries are compared case-sensitively with that spelling) \u2014 expand scope_globs (with dev approval) or re-plan`;
  }
  if (verdict.why === "line_terminator") {
    return `'${path}' carries a line terminator in its name \u2014 no scope glob covers such a path`;
  }
  return `'${path}' is a network-style path on another root than the project \u2014 the guard cannot tell whether it points back into the project. Use the file's path under the project root, or a path on a local drive`;
}
function evaluateEditGuard(args) {
  try {
    if (!args.rsctInstalled) {
      return { decision: "allow", status: "unmanaged", reason: "no .rsct.json \u2014 unmanaged project" };
    }
    const read = readPhaseState(args.projectRoot);
    if (read.parse_error) {
      return { decision: "allow", status: "infra_error", reason: `phase-state unreadable: ${read.parse_error}` };
    }
    const verdict = judgeEditScope({
      projectRoot: args.projectRoot,
      filePath: args.filePath,
      ...args.cwd !== void 0 && { baseDir: args.cwd },
      state: read.state,
      stateExists: read.exists
    });
    if (verdict.status === "stale_context") {
      return {
        decision: "block",
        status: "stale_context",
        reason: "context is STALE (a plan closed / pivot) \u2014 run rsct_status + rsct_load_context before editing. If those tools are not available in this session, stop and tell the developer: the RSCT troubleshooting guide has the way out"
      };
    }
    if (verdict.status === "unknown") {
      return {
        decision: "allow",
        status: "unknown",
        reason: verdict.why === "outside_project" ? `'${args.filePath}' is outside the project \u2014 the phase scope does not govern it` : "no active phase scope to enforce"
      };
    }
    if (verdict.status === "in_scope") {
      return {
        decision: "allow",
        status: "in_scope",
        reason: verdict.matched_glob === null ? "plan-tracking file \u2014 always editable while a scope is active" : `in scope via '${verdict.matched_glob}'`
      };
    }
    return {
      decision: "block",
      status: "out_of_scope",
      reason: outOfScopeReason(args.filePath, verdict)
    };
  } catch (err) {
    return {
      decision: "allow",
      status: "infra_error",
      reason: `edit-guard fault: ${err instanceof Error ? err.message : String(err)}`
    };
  }
}
function resolveProjectRootFromArgs(options) {
  const { argv, env, cwd: cwd2 } = options;
  const idx = argv.indexOf("--project-root");
  if (idx !== -1) {
    const value = argv[idx + 1];
    if (value && value.length > 0) {
      return isAbsolute(value) ? value : resolve(cwd2, value);
    }
  }
  const fromEnv = env.CLAUDE_PROJECT_DIR;
  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }
  return cwd2;
}
var MAX_PACKAGE_BYTES = 1024 * 1024;
var MANAGERS = /* @__PURE__ */ new Map([
  ["npm", "npm"],
  ["pnpm", "pnpm"],
  ["yarn", "yarn"],
  ["yarnpkg", "yarn"],
  ["bun", "bun"],
  ["composer", "composer"],
  ["composer.phar", "composer"]
]);
var EXEC_RUNNERS = /* @__PURE__ */ new Set(["npx", "pnpx", "bunx"]);
var defaultPackageReader = (path) => {
  let st;
  try {
    st = statSync(path);
  } catch {
    return { kind: "missing" };
  }
  if (!st.isFile()) return { kind: "unreadable", reason: `${path} is not a regular file` };
  if (st.size > MAX_PACKAGE_BYTES) return { kind: "unreadable", reason: `${path} is larger than ${MAX_PACKAGE_BYTES / 1024} KiB` };
  try {
    return { kind: "text", text: readFileSync(path, "utf8") };
  } catch (e) {
    return { kind: "unreadable", reason: `${path} could not be read (${e.message})` };
  }
};
function findUp(dir, file, reader) {
  let current = resolve(dir);
  for (; ; ) {
    const path = join(current, file);
    const read = reader(path);
    if (read.kind !== "missing") return { path, read };
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}
function parsePackage(path, read) {
  if (read.kind === "unreadable") return { ok: false, reason: read.reason };
  const text = read.text.charCodeAt(0) === 65279 ? read.text.slice(1) : read.text;
  try {
    const json = JSON.parse(text);
    if (!json || typeof json !== "object" || Array.isArray(json)) return { ok: false, reason: `${path} is not a JSON object` };
    return { ok: true, json };
  } catch {
    return { ok: false, reason: `${path} is not valid JSON` };
  }
}
var MASK_PLACEHOLDER = "***MASKED***";
var LINE_KEYS = /* @__PURE__ */ new WeakMap();
var SECRET_KEY_PATTERN = /\b(jwt[._-]?secret|api[._-]?key|secret|token|password|bearer|credential)\b/i;
var LINE_VALUE_PATTERNS = [
  /\bsk-[a-zA-Z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bntn_[A-Za-z0-9]{40,}\b/,
  /\bsecret_[A-Za-z0-9]{40,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{36}\b/,
  /\bgithub_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}\b/,
  /(?<![A-Za-z0-9_-])ghs_[0-9]+_eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}/,
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}/,
  /\b[sr]k_(?:org_)?live_[A-Za-z0-9]{20,}\b/,
  /\bxox[bpe][.-][A-Za-z0-9.-]{10,}/,
  /\bxapp-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bnpm_[A-Za-z0-9]{36}\b/,
  /\bASIA[0-9A-Z]{16}\b/,
  /\bhf_[A-Za-z0-9]{30,}\b/
];
function compileExtraPatterns(patternStrings) {
  const compiled = [];
  const invalid = [];
  patternStrings.forEach((str, index) => {
    try {
      compiled.push({ id: `extra-${index}`, pattern: new RegExp(str) });
    } catch (err) {
      invalid.push({
        index,
        pattern: str,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });
  return { compiled, invalid };
}
var FILE_HEADER_REGEX = /^\+\+\+\s+(.+?)\s*$/;
var HUNK_HEADER_REGEX = /^@@\s+-\d+(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/;
var COMBINED_HUNK_HEADER_REGEX = /^(@{3,}) ((?:-\d+(?:,\d+)? )+)\+(\d+)(?:,(\d+))? \1/;
var COMMIT_ID_LINE = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;
var KEY_VALUE_REGEX = /["']?(?=[a-zA-Z])(?<![a-zA-Z][a-zA-Z0-9_.-]*?)([a-zA-Z](?=([a-zA-Z0-9_.-]+))\2)["']?\s*[:=]\s*["']?([^\s"',;}]+)["']?/g;
var EXCERPT_MAX_LENGTH = 160;
var C_ESCAPES = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "	", v: "\v", '"': '"', "\\": "\\" };
function unquoteGitPath(path) {
  if (path.length < 2 || !path.startsWith('"') || !path.endsWith('"')) return path;
  const chars = Array.from(path.slice(1, -1));
  const bytes = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch !== "\\" || i === chars.length - 1) {
      bytes.push(...Buffer.from(ch, "utf8"));
      continue;
    }
    const octal = chars.slice(i + 1, i + 4).join("");
    if (/^[0-7]{3}$/.test(octal)) {
      bytes.push(parseInt(octal, 8));
      i += 3;
      continue;
    }
    const next = chars[i + 1];
    bytes.push(...Buffer.from(C_ESCAPES[next] ?? `\\${next}`, "utf8"));
    i += 1;
  }
  return Buffer.from(bytes).toString("utf8");
}
function headerPath(raw) {
  const m = FILE_HEADER_REGEX.exec(raw);
  if (!m?.[1] || m[1] === "/dev/null") return null;
  const path = unquoteGitPath(m[1]);
  return path.startsWith("b/") ? path.slice(2) : path;
}
function normalizeDiffLine(raw) {
  const withoutNul = raw.includes("\0") ? raw.replace(/\0/g, "") : raw;
  return withoutNul.endsWith("\r") ? withoutNul.slice(0, -1) : withoutNul;
}
function scanDiffForSecrets(diff, extraPatterns = []) {
  const scanner = createDiffScanner(extraPatterns);
  for (const raw of diff.split("\n")) scanner.line(raw);
  return scanner.findings;
}
function holdsSecret(text, extraPatterns = []) {
  const lines = text.split(/\r\n|\r|\n/);
  return scanDiffForSecrets(["diff --git a/text b/text", "+++ b/text", `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join("\n"), extraPatterns).length > 0;
}
var ADDRESS_WITH_LOGIN = /:\/\/[^/?#\s@:]*:[^/?#\s@]+@|https?:\/\/[^/?#\s@]+@/i;
function looksSecret(value, extra, shown = specLabel(value, DIALOG_UNCUT)) {
  const both = `${value}
${shown}`;
  return ADDRESS_WITH_LOGIN.test(both) || holdsSecret(both, extra);
}
function someLineLooksSecret(text, extra) {
  return looksSecret(text, extra, text.split(/\r\n|\r|\n/).map((line) => specLabel(line, DIALOG_UNCUT)).join("\n"));
}
var LOGIN_IN_ADDRESS = /:\/\/([^/?#\s]+)@/g;
var NAME = /[A-Za-z_][A-Za-z0-9_.-]*/g;
var TYPED = /["'`]?\]?[?!]?[ \t]*:[ \t]*[A-Za-z_&*[][\w.<>[\]|, \t?&*']*=(?![=>])[ \t]*/y;
var DECLARED = /[ \t]+[A-Za-z_*[][\w.*[\]]*[ \t]*=(?![=>])[ \t]*/y;
var QUOTE_PREFIX = /(?:u8|[bBrRuUfFlL]{1,2}|[@$]{1,2}|\\)(?=["'`])/y;
var OPERATOR = /(?:\\?["'`])?\]?[ \t]*(:=|=>|===|!==|==|!=|=|:)[ \t]*/y;
var UNQUOTED = /[^\s"'`,;}\])&]+/y;
var NEXT_WORD = /[ \t]+[^\s"'`,;}\])&]+/y;
var KEY_PAIR = /^(?:private|secret|access|signing|encryption|master|client)_key$/i;
var AUTHORIZATION = /^authorization$/i;
var SCHEME_VALUE = /^(?:bearer|basic|token)$/i;
var TYPE_WORD = /^(?:string|number|boolean|bool|str|int|any|unknown|null|undefined|none|true|false)$/i;
var COMPARISON = /* @__PURE__ */ new Set(["===", "!==", "==", "!="]);
var QUOTES = /* @__PURE__ */ new Set(['"', "'", "`"]);
function everywhere(pattern) {
  return new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
}
function isUpper(c) {
  return c >= "A" && c <= "Z";
}
function isLower(c) {
  return c >= "a" && c <= "z";
}
function nameWords(key) {
  const words = [];
  let word = "";
  for (let i = 0; i < key.length; i++) {
    const c = key[i];
    if (c === "_" || c === "." || c === "-") {
      if (word.length > 0) words.push(word);
      word = "";
      continue;
    }
    const prev = key[i - 1] ?? "";
    const breaks = isUpper(c) && (isLower(prev) || prev >= "0" && prev <= "9" || isUpper(prev) && isLower(key[i + 1] ?? ""));
    if (breaks && word.length > 0) {
      words.push(word);
      word = "";
    }
    word += c;
  }
  if (word.length > 0) words.push(word);
  return words;
}
function namesSecret(key, authorization = true) {
  if (SECRET_KEY_PATTERN.test(key)) return true;
  const words = nameWords(key);
  return words.some((w, i) => {
    if (SECRET_KEY_PATTERN.test(w) || authorization && AUTHORIZATION.test(w)) return true;
    if (i === 0) return false;
    const pair = `${words[i - 1]}_${w}`;
    return SECRET_KEY_PATTERN.test(pair) || KEY_PAIR.test(pair);
  });
}
function closingQuote(line, quote, from) {
  for (let j = from; j < line.length; j++) {
    if (line[j] === "\\") {
      j++;
      continue;
    }
    if (line[j] !== quote) continue;
    if (line[j + 1] === quote) {
      j++;
      continue;
    }
    return j;
  }
  return -1;
}
function stickyAt(pattern, line, at) {
  pattern.lastIndex = at;
  return pattern.exec(line);
}
function assignmentSpans(line, isName = namesSecret) {
  const spans = [];
  let run = [-1, -1];
  let budget = 2 * line.length + 1024;
  let toEnd = false;
  const valueAt = (start, operator) => {
    const prefix = stickyAt(QUOTE_PREFIX, line, start);
    const open = prefix !== null ? start + prefix[0].length : start;
    const quote = line[open] ?? "";
    if (QUOTES.has(quote)) {
      const closing = closingQuote(line, quote, open + 1);
      const end2 = closing >= 0 ? closing : line.length;
      budget -= end2 - open;
      if (budget < 0 || closing < 0) {
        spans.push([open + 1, line.length]);
        toEnd = true;
      } else if (end2 > open + 1) {
        spans.push([open + 1, end2]);
      }
      return;
    }
    if (COMPARISON.has(operator)) return;
    if (start < run[0] || start >= run[1]) {
      const value = stickyAt(UNQUOTED, line, start);
      if (value === null) return;
      run = [start, start + value[0].length];
    }
    const word = run[1] - start <= 9 ? line.slice(start, run[1]) : "";
    if (TYPE_WORD.test(word)) return;
    let end = run[1];
    if (SCHEME_VALUE.test(word)) {
      const next = stickyAt(NEXT_WORD, line, end);
      if (next !== null) end += next[0].length;
    }
    spans.push([start, end]);
  };
  for (const m of line.matchAll(everywhere(NAME))) {
    if (toEnd) break;
    if (!isName(m[0])) continue;
    const after = m.index + m[0].length;
    const typed = stickyAt(TYPED, line, after) ?? stickyAt(DECLARED, line, after);
    if (typed !== null) valueAt(after + typed[0].length, "=");
    const plain = stickyAt(OPERATOR, line, after);
    if (plain !== null) valueAt(after + plain[0].length, plain[1]);
  }
  return spans;
}
function patternSpans(line, pattern, offset, spans) {
  for (const m of line.matchAll(everywhere(pattern))) if (m[0].length > 0) spans.push([offset + m.index, offset + m.index + m[0].length]);
}
function secretSpans(line, extra) {
  const spans = [];
  for (const pattern of LINE_VALUE_PATTERNS) patternSpans(line, pattern, 0, spans);
  const content = line.endsWith("\r") ? line.slice(0, -1) : line;
  const diffLine = /^[-+ ]/.test(content);
  for (const { pattern } of extra) {
    patternSpans(content, pattern, 0, spans);
    if (diffLine) patternSpans(content.slice(1), pattern, 1, spans);
  }
  for (const span of assignmentSpans(line)) spans.push(span);
  for (const m of line.matchAll(LOGIN_IN_ADDRESS)) spans.push([m.index + 3, m.index + 3 + m[1].length]);
  return spans;
}
function maskSpans(line, spans) {
  const merged = [];
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last !== void 0 && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  const pieces = [];
  let at = 0;
  for (const [start, end] of merged) {
    pieces.push(line.slice(at, start), MASK_PLACEHOLDER);
    at = end;
  }
  pieces.push(line.slice(at));
  return pieces.join("");
}
var CODE_FILE = /\.(?:[cm]?[jt]sx?|py|rb|go|java|kts?|cs|php|rs|swift|scala|c|cc|cpp|h|hpp|dart|lua|exs?|vue|svelte)$/i;
var SCHEME_WITH_WORD = /^(?:bearer|basic|token)[ \t]+\S/i;
var REFERENCE = /^(?:\$\{|\$\(|\$[A-Za-z_][A-Za-z0-9_]*$|%[A-Za-z_][A-Za-z0-9_]*%$)/;
var SECRET_WORD_HINT = /secret|key|token|password|bearer|credential|authorization/i;
var AUTHORIZATION_HINT = /authorization/i;
var lineValuesEverywhere = null;
function stringPositions(line) {
  const inside = new Uint8Array(line.length + 1);
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    inside[i] = quote === "" ? 0 : 1;
    const c = line[i];
    if (c === "\\") {
      if (i + 1 < line.length) inside[i + 1] = quote === "" ? 0 : 1;
      i++;
      continue;
    }
    if (quote === "" && QUOTES.has(c)) quote = c;
    else if (c === quote) quote = "";
  }
  inside[line.length] = quote === "" ? 0 : 1;
  return inside;
}
function namesOnlyAuthorization(name) {
  return !namesSecret(name, false) && namesSecret(name);
}
function literalSecretAssigned(file, line) {
  if (!SECRET_WORD_HINT.test(line)) return false;
  const code = CODE_FILE.test(file);
  let inside = null;
  const literal = ([start, end]) => {
    const value = line.slice(start, end);
    if (REFERENCE.test(value) || TYPE_WORD.test(value)) return false;
    if (!code) return true;
    if (QUOTES.has(line[start - 1] ?? "")) return !value.includes("${");
    inside ??= stringPositions(line);
    return inside[start] === 1;
  };
  if (assignmentSpans(line, (name) => namesSecret(name, false)).some(literal)) return true;
  if (!AUTHORIZATION_HINT.test(line)) return false;
  return assignmentSpans(line, namesOnlyAuthorization).some((span) => SCHEME_WITH_WORD.test(line.slice(span[0], span[1])) && literal(span));
}
function lineExcerpt(line, shown, extra) {
  const spans = secretSpans(line, extra);
  for (const text of shown) {
    for (let at = line.indexOf(text); at >= 0; at = line.indexOf(text, at + 1)) spans.push([at, at + text.length]);
  }
  const masked = spans.length > 0 ? maskSpans(line, spans) : line;
  return masked.length > EXCERPT_MAX_LENGTH ? `${masked.slice(0, EXCERPT_MAX_LENGTH - 3)}...` : masked;
}
function createDiffScanner(extraPatterns = []) {
  const findings = [];
  let currentFile = null;
  let currentCommit = null;
  let inHunk = false;
  let parents = 1;
  let oldLeft = [0];
  let newLeft = 0;
  let newLineNumber = 0;
  const found = (finding, content) => {
    const recorded = currentCommit === null ? finding : { ...finding, commit: currentCommit };
    LINE_KEYS.set(recorded, createHash("sha256").update(content).digest("hex"));
    findings.push(recorded);
  };
  const scanAddedLine = (file, lineNumber, content) => {
    const shown = [];
    let shape = false;
    LINE_VALUE_PATTERNS.forEach((pattern, i) => {
      if (!pattern.test(content)) return;
      lineValuesEverywhere ??= LINE_VALUE_PATTERNS.map(everywhere);
      for (const m of content.matchAll(lineValuesEverywhere[i])) {
        if (m[0].length === 0) continue;
        shown.push(m[0]);
        shape = true;
      }
    });
    let named = false;
    KEY_VALUE_REGEX.lastIndex = 0;
    let kv;
    while ((kv = KEY_VALUE_REGEX.exec(content)) !== null) {
      if (kv[1] && kv[3] && SECRET_KEY_PATTERN.test(kv[1])) {
        shown.push(kv[3]);
        named = true;
      }
    }
    if (!shape && !named) named = literalSecretAssigned(file, content);
    let extraHit = null;
    for (const { id, pattern } of extraPatterns) {
      pattern.lastIndex = 0;
      const m = pattern.exec(content);
      if (m && m[0].length > 0) {
        extraHit = { id, text: m[0] };
        shown.push(m[0]);
        break;
      }
    }
    if (!shape && !named && extraHit === null) return;
    const excerpt = lineExcerpt(content, shown, extraPatterns);
    if (shape) found({ file, line_number: lineNumber, reason: "value-shape", excerpt }, content);
    else if (named) found({ file, line_number: lineNumber, reason: "key-name", excerpt }, content);
    if (extraHit !== null) found({ file, line_number: lineNumber, reason: "extra-pattern", pattern_id: extraHit.id, excerpt }, content);
  };
  const hunkLine = (input) => {
    const raw = input === "" ? " ".repeat(parents) : input;
    const prefix = raw.slice(0, parents);
    if (prefix.length !== parents || !/^[ +-]+$/.test(prefix)) return false;
    const removed = prefix.includes("-");
    if (!removed) {
      if (currentFile && !prefix.includes(" ")) scanAddedLine(currentFile, newLineNumber, raw.slice(parents));
      newLineNumber++;
      newLeft--;
    }
    for (let i = 0; i < parents; i++) {
      if (prefix[i] === (removed ? "-" : " ")) oldLeft[i] = (oldLeft[i] ?? 0) - 1;
    }
    return true;
  };
  const openHunk = (counts, start, newCount) => {
    parents = counts.length;
    oldLeft = counts;
    newLineNumber = start;
    newLeft = newCount;
    inHunk = newLeft > 0 || oldLeft.some((n) => n > 0);
  };
  const line = (input) => {
    const raw = normalizeDiffLine(input);
    if (inHunk) {
      if (!hunkLine(raw) && !raw.startsWith("\\")) inHunk = false;
      if (inHunk) {
        if (newLeft <= 0 && oldLeft.every((n) => n <= 0)) inHunk = false;
        return;
      }
    }
    if (COMMIT_ID_LINE.test(raw)) {
      currentCommit = raw;
      currentFile = null;
      return;
    }
    if (raw.startsWith("diff ")) {
      currentFile = null;
      return;
    }
    const hunk = HUNK_HEADER_REGEX.exec(raw);
    if (hunk?.[2]) {
      openHunk([hunk[1] === void 0 ? 1 : parseInt(hunk[1], 10)], parseInt(hunk[2], 10), hunk[3] === void 0 ? 1 : parseInt(hunk[3], 10));
      return;
    }
    const combined = COMBINED_HUNK_HEADER_REGEX.exec(raw);
    if (combined?.[3]) {
      const ranges = combined[2].trim().split(" ").map((r) => r.includes(",") ? parseInt(r.slice(r.indexOf(",") + 1), 10) : 1);
      if (ranges.length === combined[1].length - 1) {
        openHunk(ranges, parseInt(combined[3], 10), combined[4] === void 0 ? 1 : parseInt(combined[4], 10));
        return;
      }
    }
    if (raw.startsWith("+++")) currentFile = headerPath(raw);
  };
  return { line, findings };
}

// src/lib/memory-command.ts
function askOutput(reason) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } });
}
function remembers(text) {
  const parsed = parsePackage(".rsct.json", { kind: "text", text });
  return parsed.ok && parsed.json.memory?.enabled === true ? parsed.json : null;
}
function projectWithMemory(start) {
  const found = findUp(start, ".rsct.json", defaultPackageReader);
  const config = found?.read.kind === "text" ? remembers(found.read.text) : null;
  if (found === null || config === null) return null;
  const listed = config.secrets_extra_patterns;
  const extra = compileExtraPatterns(Array.isArray(listed) ? listed.filter((item) => typeof item === "string") : []).compiled;
  return { root: dirname(found.path), holdsSecret: (text) => someLineLooksSecret(text, extra) };
}
var PASS = { block: false };
var GIT_FOLDER = "this write would change a file inside a git folder, where hooks, config and refs live; that is the developer's own edit";
function bareName(name) {
  const stream = name.indexOf(":");
  return (stream === -1 ? name : name.slice(0, stream)).replace(/[. ]+$/, "").toLowerCase();
}
function pathComponents(path) {
  return path.split(/[\\/]+/).filter((c) => c.length > 0).map((c, i) => i === 0 && /^[A-Za-z]:$/.test(c) ? c.toLowerCase() : bareName(c));
}
function exists(path, kind) {
  try {
    const st = statSync(path);
    return kind === "file" ? st.isFile() : st.isDirectory();
  } catch {
    return false;
  }
}
function holdsGitRepository(dir) {
  return exists(join(dir, "HEAD"), "file") && exists(join(dir, "objects"), "dir") && exists(join(dir, "refs"), "dir");
}
function judgeComponents(parts) {
  const name = parts[parts.length - 1] ?? "";
  const parent = parts[parts.length - 2] ?? "";
  if (parts.includes(".git")) return { block: true, reason: GIT_FOLDER };
  if (name === ".gitconfig" || name === "gitconfig" && parent === "etc" || (name === "config" || name === "attributes") && parent === "git") {
    return { block: true, reason: "this write would change a git configuration file, which can make git run programs; that is the developer's own edit" };
  }
  if (parts.includes(".rsct")) {
    return { block: true, reason: "this write would change RSCT's own state, guard scripts or installed server under .rsct/; that is the developer's own edit, /rsct-setup or the installer" };
  }
  if (name.split(".")[0] === "rsct-mcp" || parts.some((part, i) => part === "node_modules" && parts[i + 1] === "rsct-mcp")) {
    return { block: true, reason: "this write would change the rsct-mcp launcher or package that Claude Code starts as the RSCT server; that is the developer's own edit or the installer" };
  }
  return PASS;
}
function judgeProtectedPath(absolutePath) {
  const canonical = canonicalPath(absolutePath);
  for (const spelling of [resolve(absolutePath), canonical]) {
    const verdict = judgeComponents(pathComponents(spelling));
    if (verdict.block) return verdict;
  }
  let current = dirname(canonical);
  for (; ; ) {
    if (holdsGitRepository(current)) return { block: true, reason: GIT_FOLDER };
    const up = dirname(current);
    if (up === current) return PASS;
    current = up;
  }
}

// src/lib/memory-ask.ts
function isMemoryDocument(path) {
  const parts = pathComponents(path);
  if (/^(?:documentation|docs)\/decisions\.md$/.test(parts.slice(-2).join("/"))) return true;
  return parts.some((part, i) => part === "documentation" && parts[i + 1] === "knowledge");
}
function below(root, file) {
  const base = pathComponents(root);
  const parts = pathComponents(file);
  return parts.length > base.length && base.every((part, i) => parts[i] === part) ? parts.slice(base.length).join("/") : null;
}
function claudeProjects(transcript) {
  if (typeof transcript !== "string") return null;
  const parts = pathComponents(transcript);
  const at = parts.lastIndexOf("projects");
  return at === -1 ? null : parts.slice(0, at + 1);
}
function inClaudeMemory(file, transcript) {
  const parts = pathComponents(file);
  const own = claudeProjects(transcript);
  return parts.some(
    (part, i) => part === "projects" && parts[i + 2] === "memory" && i + 3 < parts.length && (parts[i - 1] === ".claude" || own !== null && own.length === i + 1 && own.every((piece, k) => parts[k] === piece))
  );
}
function memoryProjectOf(file, session, transcript) {
  const spellings2 = [resolve(file), canonicalPath(file)];
  if (spellings2.some((path) => inClaudeMemory(path, transcript))) return projectWithMemory(session);
  if (!spellings2.some(isMemoryDocument)) return null;
  for (const project of [projectWithMemory(session), projectWithMemory(dirname(resolve(file)))]) {
    if (project === null) continue;
    const inside = [below(resolve(project.root), spellings2[0]), below(canonicalPath(project.root), spellings2[1])];
    if (inside.some((path) => path !== null && isMemoryDocument(path))) return project;
  }
  return null;
}
function whyNotAsked(file, folders, call) {
  if (call.mode === "dontAsk") return "this session's permission mode (dontAsk) asks nothing";
  if (call.mode !== "auto" || inClaudeMemory(resolve(file), call.transcript) || inClaudeMemory(canonicalPath(file), call.transcript)) return null;
  const inside = folders.some((folder) => below(canonicalPath(folder), canonicalPath(file)) !== null);
  return inside ? null : "in this session's permission mode (auto) Claude Code judges by itself a file outside the folder it works in";
}
function askBeforeMemoryEdit(files, session, cwd2, call, added) {
  for (const file of files.map((given) => asTheClientReads(given, nativeScopePaths))) {
    const project = memoryProjectOf(file, session, call.transcript);
    if (project === null) continue;
    const label = specLabel(file, DIALOG_PATH_LIMIT);
    if (project.holdsSecret(added(file))) {
      return { exitCode: 2, message: `[rsct] Edit blocked (project_memory): the text this write adds to ${label} looks like it holds a credential, and the project memory never keeps one. Write it without the value; if it is not a credential, the developer makes the edit.` };
    }
    const why = whyNotAsked(file, [session, cwd2], call);
    if (why !== null) {
      return { exitCode: 2, message: `[rsct] Edit blocked (project_memory): ${label} is project memory, which needs the developer's answer, and ${why}. The developer changes the mode for this step, or makes the edit.` };
    }
    return { exitCode: 0, message: null, ask: `[rsct] Project memory: this write changes ${label}, which later sessions read as true. Approve it only if you want it to stay.` };
  }
  return null;
}

// node_modules/zod/v3/external.js
var external_exports = {};
__export(external_exports, {
  BRAND: () => BRAND,
  DIRTY: () => DIRTY,
  EMPTY_PATH: () => EMPTY_PATH,
  INVALID: () => INVALID,
  NEVER: () => NEVER,
  OK: () => OK,
  ParseStatus: () => ParseStatus,
  Schema: () => ZodType,
  ZodAny: () => ZodAny,
  ZodArray: () => ZodArray,
  ZodBigInt: () => ZodBigInt,
  ZodBoolean: () => ZodBoolean,
  ZodBranded: () => ZodBranded,
  ZodCatch: () => ZodCatch,
  ZodDate: () => ZodDate,
  ZodDefault: () => ZodDefault,
  ZodDiscriminatedUnion: () => ZodDiscriminatedUnion,
  ZodEffects: () => ZodEffects,
  ZodEnum: () => ZodEnum,
  ZodError: () => ZodError,
  ZodFirstPartyTypeKind: () => ZodFirstPartyTypeKind,
  ZodFunction: () => ZodFunction,
  ZodIntersection: () => ZodIntersection,
  ZodIssueCode: () => ZodIssueCode,
  ZodLazy: () => ZodLazy,
  ZodLiteral: () => ZodLiteral,
  ZodMap: () => ZodMap,
  ZodNaN: () => ZodNaN,
  ZodNativeEnum: () => ZodNativeEnum,
  ZodNever: () => ZodNever,
  ZodNull: () => ZodNull,
  ZodNullable: () => ZodNullable,
  ZodNumber: () => ZodNumber,
  ZodObject: () => ZodObject,
  ZodOptional: () => ZodOptional,
  ZodParsedType: () => ZodParsedType,
  ZodPipeline: () => ZodPipeline,
  ZodPromise: () => ZodPromise,
  ZodReadonly: () => ZodReadonly,
  ZodRecord: () => ZodRecord,
  ZodSchema: () => ZodType,
  ZodSet: () => ZodSet,
  ZodString: () => ZodString,
  ZodSymbol: () => ZodSymbol,
  ZodTransformer: () => ZodEffects,
  ZodTuple: () => ZodTuple,
  ZodType: () => ZodType,
  ZodUndefined: () => ZodUndefined,
  ZodUnion: () => ZodUnion,
  ZodUnknown: () => ZodUnknown,
  ZodVoid: () => ZodVoid,
  addIssueToContext: () => addIssueToContext,
  any: () => anyType,
  array: () => arrayType,
  bigint: () => bigIntType,
  boolean: () => booleanType,
  coerce: () => coerce,
  custom: () => custom,
  date: () => dateType,
  datetimeRegex: () => datetimeRegex,
  defaultErrorMap: () => en_default,
  discriminatedUnion: () => discriminatedUnionType,
  effect: () => effectsType,
  enum: () => enumType,
  function: () => functionType,
  getErrorMap: () => getErrorMap,
  getParsedType: () => getParsedType,
  instanceof: () => instanceOfType,
  intersection: () => intersectionType,
  isAborted: () => isAborted,
  isAsync: () => isAsync,
  isDirty: () => isDirty,
  isValid: () => isValid,
  late: () => late,
  lazy: () => lazyType,
  literal: () => literalType,
  makeIssue: () => makeIssue,
  map: () => mapType,
  nan: () => nanType,
  nativeEnum: () => nativeEnumType,
  never: () => neverType,
  null: () => nullType,
  nullable: () => nullableType,
  number: () => numberType,
  object: () => objectType,
  objectUtil: () => objectUtil,
  oboolean: () => oboolean,
  onumber: () => onumber,
  optional: () => optionalType,
  ostring: () => ostring,
  pipeline: () => pipelineType,
  preprocess: () => preprocessType,
  promise: () => promiseType,
  quotelessJson: () => quotelessJson,
  record: () => recordType,
  set: () => setType,
  setErrorMap: () => setErrorMap,
  strictObject: () => strictObjectType,
  string: () => stringType,
  symbol: () => symbolType,
  transformer: () => effectsType,
  tuple: () => tupleType,
  undefined: () => undefinedType,
  union: () => unionType,
  unknown: () => unknownType,
  util: () => util,
  void: () => voidType
});

// node_modules/zod/v3/helpers/util.js
var util;
(function(util2) {
  util2.assertEqual = (_) => {
  };
  function assertIs(_arg) {
  }
  util2.assertIs = assertIs;
  function assertNever(_x) {
    throw new Error();
  }
  util2.assertNever = assertNever;
  util2.arrayToEnum = (items) => {
    const obj = {};
    for (const item of items) {
      obj[item] = item;
    }
    return obj;
  };
  util2.getValidEnumValues = (obj) => {
    const validKeys = util2.objectKeys(obj).filter((k) => typeof obj[obj[k]] !== "number");
    const filtered = {};
    for (const k of validKeys) {
      filtered[k] = obj[k];
    }
    return util2.objectValues(filtered);
  };
  util2.objectValues = (obj) => {
    return util2.objectKeys(obj).map(function(e) {
      return obj[e];
    });
  };
  util2.objectKeys = typeof Object.keys === "function" ? (obj) => Object.keys(obj) : (object) => {
    const keys = [];
    for (const key in object) {
      if (Object.prototype.hasOwnProperty.call(object, key)) {
        keys.push(key);
      }
    }
    return keys;
  };
  util2.find = (arr, checker) => {
    for (const item of arr) {
      if (checker(item))
        return item;
    }
    return void 0;
  };
  util2.isInteger = typeof Number.isInteger === "function" ? (val) => Number.isInteger(val) : (val) => typeof val === "number" && Number.isFinite(val) && Math.floor(val) === val;
  function joinValues(array, separator = " | ") {
    return array.map((val) => typeof val === "string" ? `'${val}'` : val).join(separator);
  }
  util2.joinValues = joinValues;
  util2.jsonStringifyReplacer = (_, value) => {
    if (typeof value === "bigint") {
      return value.toString();
    }
    return value;
  };
})(util || (util = {}));
var objectUtil;
(function(objectUtil2) {
  objectUtil2.mergeShapes = (first, second) => {
    return {
      ...first,
      ...second
      // second overwrites first
    };
  };
})(objectUtil || (objectUtil = {}));
var ZodParsedType = util.arrayToEnum([
  "string",
  "nan",
  "number",
  "integer",
  "float",
  "boolean",
  "date",
  "bigint",
  "symbol",
  "function",
  "undefined",
  "null",
  "array",
  "object",
  "unknown",
  "promise",
  "void",
  "never",
  "map",
  "set"
]);
var getParsedType = (data) => {
  const t = typeof data;
  switch (t) {
    case "undefined":
      return ZodParsedType.undefined;
    case "string":
      return ZodParsedType.string;
    case "number":
      return Number.isNaN(data) ? ZodParsedType.nan : ZodParsedType.number;
    case "boolean":
      return ZodParsedType.boolean;
    case "function":
      return ZodParsedType.function;
    case "bigint":
      return ZodParsedType.bigint;
    case "symbol":
      return ZodParsedType.symbol;
    case "object":
      if (Array.isArray(data)) {
        return ZodParsedType.array;
      }
      if (data === null) {
        return ZodParsedType.null;
      }
      if (data.then && typeof data.then === "function" && data.catch && typeof data.catch === "function") {
        return ZodParsedType.promise;
      }
      if (typeof Map !== "undefined" && data instanceof Map) {
        return ZodParsedType.map;
      }
      if (typeof Set !== "undefined" && data instanceof Set) {
        return ZodParsedType.set;
      }
      if (typeof Date !== "undefined" && data instanceof Date) {
        return ZodParsedType.date;
      }
      return ZodParsedType.object;
    default:
      return ZodParsedType.unknown;
  }
};

// node_modules/zod/v3/ZodError.js
var ZodIssueCode = util.arrayToEnum([
  "invalid_type",
  "invalid_literal",
  "custom",
  "invalid_union",
  "invalid_union_discriminator",
  "invalid_enum_value",
  "unrecognized_keys",
  "invalid_arguments",
  "invalid_return_type",
  "invalid_date",
  "invalid_string",
  "too_small",
  "too_big",
  "invalid_intersection_types",
  "not_multiple_of",
  "not_finite"
]);
var quotelessJson = (obj) => {
  const json = JSON.stringify(obj, null, 2);
  return json.replace(/"([^"]+)":/g, "$1:");
};
var ZodError = class _ZodError extends Error {
  get errors() {
    return this.issues;
  }
  constructor(issues) {
    super();
    this.issues = [];
    this.addIssue = (sub) => {
      this.issues = [...this.issues, sub];
    };
    this.addIssues = (subs = []) => {
      this.issues = [...this.issues, ...subs];
    };
    const actualProto = new.target.prototype;
    if (Object.setPrototypeOf) {
      Object.setPrototypeOf(this, actualProto);
    } else {
      this.__proto__ = actualProto;
    }
    this.name = "ZodError";
    this.issues = issues;
  }
  format(_mapper) {
    const mapper = _mapper || function(issue) {
      return issue.message;
    };
    const fieldErrors = { _errors: [] };
    const processError = (error) => {
      for (const issue of error.issues) {
        if (issue.code === "invalid_union") {
          issue.unionErrors.map(processError);
        } else if (issue.code === "invalid_return_type") {
          processError(issue.returnTypeError);
        } else if (issue.code === "invalid_arguments") {
          processError(issue.argumentsError);
        } else if (issue.path.length === 0) {
          fieldErrors._errors.push(mapper(issue));
        } else {
          let curr = fieldErrors;
          let i = 0;
          while (i < issue.path.length) {
            const el = issue.path[i];
            const terminal = i === issue.path.length - 1;
            if (el === "_errors") {
              if (terminal)
                curr._errors.push(mapper(issue));
              i++;
              continue;
            }
            if (!Object.prototype.hasOwnProperty.call(curr, el)) {
              if (el === "__proto__") {
                Object.defineProperty(curr, el, {
                  value: { _errors: [] },
                  writable: true,
                  enumerable: true,
                  configurable: true
                });
              } else {
                curr[el] = { _errors: [] };
              }
            }
            curr = curr[el];
            if (terminal) {
              curr._errors.push(mapper(issue));
            }
            i++;
          }
        }
      }
    };
    processError(this);
    return fieldErrors;
  }
  static assert(value) {
    if (!(value instanceof _ZodError)) {
      throw new Error(`Not a ZodError: ${value}`);
    }
  }
  toString() {
    return this.message;
  }
  get message() {
    return JSON.stringify(this.issues, util.jsonStringifyReplacer, 2);
  }
  get isEmpty() {
    return this.issues.length === 0;
  }
  flatten(mapper = (issue) => issue.message) {
    const fieldErrors = /* @__PURE__ */ Object.create(null);
    const formErrors = [];
    for (const sub of this.issues) {
      if (sub.path.length > 0) {
        const firstEl = sub.path[0];
        fieldErrors[firstEl] = fieldErrors[firstEl] || [];
        fieldErrors[firstEl].push(mapper(sub));
      } else {
        formErrors.push(mapper(sub));
      }
    }
    return { formErrors, fieldErrors };
  }
  get formErrors() {
    return this.flatten();
  }
};
ZodError.create = (issues) => {
  const error = new ZodError(issues);
  return error;
};

// node_modules/zod/v3/locales/en.js
var errorMap = (issue, _ctx) => {
  let message;
  switch (issue.code) {
    case ZodIssueCode.invalid_type:
      if (issue.received === ZodParsedType.undefined) {
        message = "Required";
      } else {
        message = `Expected ${issue.expected}, received ${issue.received}`;
      }
      break;
    case ZodIssueCode.invalid_literal:
      message = `Invalid literal value, expected ${JSON.stringify(issue.expected, util.jsonStringifyReplacer)}`;
      break;
    case ZodIssueCode.unrecognized_keys:
      message = `Unrecognized key(s) in object: ${util.joinValues(issue.keys, ", ")}`;
      break;
    case ZodIssueCode.invalid_union:
      message = `Invalid input`;
      break;
    case ZodIssueCode.invalid_union_discriminator:
      message = `Invalid discriminator value. Expected ${util.joinValues(issue.options)}`;
      break;
    case ZodIssueCode.invalid_enum_value:
      message = `Invalid enum value. Expected ${util.joinValues(issue.options)}, received '${issue.received}'`;
      break;
    case ZodIssueCode.invalid_arguments:
      message = `Invalid function arguments`;
      break;
    case ZodIssueCode.invalid_return_type:
      message = `Invalid function return type`;
      break;
    case ZodIssueCode.invalid_date:
      message = `Invalid date`;
      break;
    case ZodIssueCode.invalid_string:
      if (typeof issue.validation === "object") {
        if ("includes" in issue.validation) {
          message = `Invalid input: must include "${issue.validation.includes}"`;
          if (typeof issue.validation.position === "number") {
            message = `${message} at one or more positions greater than or equal to ${issue.validation.position}`;
          }
        } else if ("startsWith" in issue.validation) {
          message = `Invalid input: must start with "${issue.validation.startsWith}"`;
        } else if ("endsWith" in issue.validation) {
          message = `Invalid input: must end with "${issue.validation.endsWith}"`;
        } else {
          util.assertNever(issue.validation);
        }
      } else if (issue.validation !== "regex") {
        message = `Invalid ${issue.validation}`;
      } else {
        message = "Invalid";
      }
      break;
    case ZodIssueCode.too_small:
      if (issue.type === "array")
        message = `Array must contain ${issue.exact ? "exactly" : issue.inclusive ? `at least` : `more than`} ${issue.minimum} element(s)`;
      else if (issue.type === "string")
        message = `String must contain ${issue.exact ? "exactly" : issue.inclusive ? `at least` : `over`} ${issue.minimum} character(s)`;
      else if (issue.type === "number")
        message = `Number must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${issue.minimum}`;
      else if (issue.type === "bigint")
        message = `Number must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${issue.minimum}`;
      else if (issue.type === "date")
        message = `Date must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${new Date(Number(issue.minimum))}`;
      else
        message = "Invalid input";
      break;
    case ZodIssueCode.too_big:
      if (issue.type === "array")
        message = `Array must contain ${issue.exact ? `exactly` : issue.inclusive ? `at most` : `less than`} ${issue.maximum} element(s)`;
      else if (issue.type === "string")
        message = `String must contain ${issue.exact ? `exactly` : issue.inclusive ? `at most` : `under`} ${issue.maximum} character(s)`;
      else if (issue.type === "number")
        message = `Number must be ${issue.exact ? `exactly` : issue.inclusive ? `less than or equal to` : `less than`} ${issue.maximum}`;
      else if (issue.type === "bigint")
        message = `BigInt must be ${issue.exact ? `exactly` : issue.inclusive ? `less than or equal to` : `less than`} ${issue.maximum}`;
      else if (issue.type === "date")
        message = `Date must be ${issue.exact ? `exactly` : issue.inclusive ? `smaller than or equal to` : `smaller than`} ${new Date(Number(issue.maximum))}`;
      else
        message = "Invalid input";
      break;
    case ZodIssueCode.custom:
      message = `Invalid input`;
      break;
    case ZodIssueCode.invalid_intersection_types:
      message = `Intersection results could not be merged`;
      break;
    case ZodIssueCode.not_multiple_of:
      message = `Number must be a multiple of ${issue.multipleOf}`;
      break;
    case ZodIssueCode.not_finite:
      message = "Number must be finite";
      break;
    default:
      message = _ctx.defaultError;
      util.assertNever(issue);
  }
  return { message };
};
var en_default = errorMap;

// node_modules/zod/v3/errors.js
var overrideErrorMap = en_default;
function setErrorMap(map) {
  overrideErrorMap = map;
}
function getErrorMap() {
  return overrideErrorMap;
}

// node_modules/zod/v3/helpers/parseUtil.js
var makeIssue = (params) => {
  const { data, path, errorMaps, issueData } = params;
  const fullPath = [...path, ...issueData.path || []];
  const fullIssue = {
    ...issueData,
    path: fullPath
  };
  if (issueData.message !== void 0) {
    return {
      ...issueData,
      path: fullPath,
      message: issueData.message
    };
  }
  let errorMessage = "";
  const maps = errorMaps.filter((m) => !!m).slice().reverse();
  for (const map of maps) {
    errorMessage = map(fullIssue, { data, defaultError: errorMessage }).message;
  }
  return {
    ...issueData,
    path: fullPath,
    message: errorMessage
  };
};
var EMPTY_PATH = [];
function addIssueToContext(ctx, issueData) {
  const overrideMap = getErrorMap();
  const issue = makeIssue({
    issueData,
    data: ctx.data,
    path: ctx.path,
    errorMaps: [
      ctx.common.contextualErrorMap,
      // contextual error map is first priority
      ctx.schemaErrorMap,
      // then schema-bound map if available
      overrideMap,
      // then global override map
      overrideMap === en_default ? void 0 : en_default
      // then global default map
    ].filter((x) => !!x)
  });
  ctx.common.issues.push(issue);
}
var ParseStatus = class _ParseStatus {
  constructor() {
    this.value = "valid";
  }
  dirty() {
    if (this.value === "valid")
      this.value = "dirty";
  }
  abort() {
    if (this.value !== "aborted")
      this.value = "aborted";
  }
  static mergeArray(status, results) {
    const arrayValue = [];
    for (const s of results) {
      if (s.status === "aborted")
        return INVALID;
      if (s.status === "dirty")
        status.dirty();
      arrayValue.push(s.value);
    }
    return { status: status.value, value: arrayValue };
  }
  static async mergeObjectAsync(status, pairs) {
    const syncPairs = [];
    for (const pair of pairs) {
      const key = await pair.key;
      const value = await pair.value;
      syncPairs.push({
        key,
        value
      });
    }
    return _ParseStatus.mergeObjectSync(status, syncPairs);
  }
  static mergeObjectSync(status, pairs) {
    const finalObject = {};
    for (const pair of pairs) {
      const { key, value } = pair;
      if (key.status === "aborted")
        return INVALID;
      if (value.status === "aborted")
        return INVALID;
      if (key.status === "dirty")
        status.dirty();
      if (value.status === "dirty")
        status.dirty();
      if (key.value !== "__proto__" && (typeof value.value !== "undefined" || pair.alwaysSet)) {
        finalObject[key.value] = value.value;
      }
    }
    return { status: status.value, value: finalObject };
  }
};
var INVALID = Object.freeze({
  status: "aborted"
});
var DIRTY = (value) => ({ status: "dirty", value });
var OK = (value) => ({ status: "valid", value });
var isAborted = (x) => x.status === "aborted";
var isDirty = (x) => x.status === "dirty";
var isValid = (x) => x.status === "valid";
var isAsync = (x) => typeof Promise !== "undefined" && x instanceof Promise;

// node_modules/zod/v3/helpers/errorUtil.js
var errorUtil;
(function(errorUtil2) {
  errorUtil2.errToObj = (message) => typeof message === "string" ? { message } : message || {};
  errorUtil2.toString = (message) => typeof message === "string" ? message : message?.message;
})(errorUtil || (errorUtil = {}));

// node_modules/zod/v3/types.js
var ParseInputLazyPath = class {
  constructor(parent, value, path, key) {
    this._cachedPath = [];
    this.parent = parent;
    this.data = value;
    this._path = path;
    this._key = key;
  }
  get path() {
    if (!this._cachedPath.length) {
      if (Array.isArray(this._key)) {
        this._cachedPath.push(...this._path, ...this._key);
      } else {
        this._cachedPath.push(...this._path, this._key);
      }
    }
    return this._cachedPath;
  }
};
var handleResult = (ctx, result) => {
  if (isValid(result)) {
    return { success: true, data: result.value };
  } else {
    if (!ctx.common.issues.length) {
      throw new Error("Validation failed but no issues detected.");
    }
    return {
      success: false,
      get error() {
        if (this._error)
          return this._error;
        const error = new ZodError(ctx.common.issues);
        this._error = error;
        return this._error;
      }
    };
  }
};
function processCreateParams(params) {
  if (!params)
    return {};
  const { errorMap: errorMap2, invalid_type_error, required_error, description } = params;
  if (errorMap2 && (invalid_type_error || required_error)) {
    throw new Error(`Can't use "invalid_type_error" or "required_error" in conjunction with custom error map.`);
  }
  if (errorMap2)
    return { errorMap: errorMap2, description };
  const customMap = (iss, ctx) => {
    const { message } = params;
    if (iss.code === "invalid_enum_value") {
      return { message: message ?? ctx.defaultError };
    }
    if (typeof ctx.data === "undefined") {
      return { message: message ?? required_error ?? ctx.defaultError };
    }
    if (iss.code !== "invalid_type")
      return { message: ctx.defaultError };
    return { message: message ?? invalid_type_error ?? ctx.defaultError };
  };
  return { errorMap: customMap, description };
}
var ZodType = class {
  get description() {
    return this._def.description;
  }
  _getType(input) {
    return getParsedType(input.data);
  }
  _getOrReturnCtx(input, ctx) {
    return ctx || {
      common: input.parent.common,
      data: input.data,
      parsedType: getParsedType(input.data),
      schemaErrorMap: this._def.errorMap,
      path: input.path,
      parent: input.parent
    };
  }
  _processInputParams(input) {
    return {
      status: new ParseStatus(),
      ctx: {
        common: input.parent.common,
        data: input.data,
        parsedType: getParsedType(input.data),
        schemaErrorMap: this._def.errorMap,
        path: input.path,
        parent: input.parent
      }
    };
  }
  _parseSync(input) {
    const result = this._parse(input);
    if (isAsync(result)) {
      throw new Error("Synchronous parse encountered promise.");
    }
    return result;
  }
  _parseAsync(input) {
    const result = this._parse(input);
    return Promise.resolve(result);
  }
  parse(data, params) {
    const result = this.safeParse(data, params);
    if (result.success)
      return result.data;
    throw result.error;
  }
  safeParse(data, params) {
    const ctx = {
      common: {
        issues: [],
        async: params?.async ?? false,
        contextualErrorMap: params?.errorMap
      },
      path: params?.path || [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType(data)
    };
    const result = this._parseSync({ data, path: ctx.path, parent: ctx });
    return handleResult(ctx, result);
  }
  "~validate"(data) {
    const ctx = {
      common: {
        issues: [],
        async: !!this["~standard"].async
      },
      path: [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType(data)
    };
    if (!this["~standard"].async) {
      try {
        const result = this._parseSync({ data, path: [], parent: ctx });
        return isValid(result) ? {
          value: result.value
        } : {
          issues: ctx.common.issues
        };
      } catch (err) {
        if (err?.message?.toLowerCase()?.includes("encountered")) {
          this["~standard"].async = true;
        }
        ctx.common = {
          issues: [],
          async: true
        };
      }
    }
    return this._parseAsync({ data, path: [], parent: ctx }).then((result) => isValid(result) ? {
      value: result.value
    } : {
      issues: ctx.common.issues
    });
  }
  async parseAsync(data, params) {
    const result = await this.safeParseAsync(data, params);
    if (result.success)
      return result.data;
    throw result.error;
  }
  async safeParseAsync(data, params) {
    const ctx = {
      common: {
        issues: [],
        contextualErrorMap: params?.errorMap,
        async: true
      },
      path: params?.path || [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType(data)
    };
    const maybeAsyncResult = this._parse({ data, path: ctx.path, parent: ctx });
    const result = await (isAsync(maybeAsyncResult) ? maybeAsyncResult : Promise.resolve(maybeAsyncResult));
    return handleResult(ctx, result);
  }
  refine(check, message) {
    const getIssueProperties = (val) => {
      if (typeof message === "string" || typeof message === "undefined") {
        return { message };
      } else if (typeof message === "function") {
        return message(val);
      } else {
        return message;
      }
    };
    return this._refinement((val, ctx) => {
      const result = check(val);
      const setError = () => ctx.addIssue({
        code: ZodIssueCode.custom,
        ...getIssueProperties(val)
      });
      if (typeof Promise !== "undefined" && result instanceof Promise) {
        return result.then((data) => {
          if (!data) {
            setError();
            return false;
          } else {
            return true;
          }
        });
      }
      if (!result) {
        setError();
        return false;
      } else {
        return true;
      }
    });
  }
  refinement(check, refinementData) {
    return this._refinement((val, ctx) => {
      if (!check(val)) {
        ctx.addIssue(typeof refinementData === "function" ? refinementData(val, ctx) : refinementData);
        return false;
      } else {
        return true;
      }
    });
  }
  _refinement(refinement) {
    return new ZodEffects({
      schema: this,
      typeName: ZodFirstPartyTypeKind.ZodEffects,
      effect: { type: "refinement", refinement }
    });
  }
  superRefine(refinement) {
    return this._refinement(refinement);
  }
  constructor(def) {
    this.spa = this.safeParseAsync;
    this._def = def;
    this.parse = this.parse.bind(this);
    this.safeParse = this.safeParse.bind(this);
    this.parseAsync = this.parseAsync.bind(this);
    this.safeParseAsync = this.safeParseAsync.bind(this);
    this.spa = this.spa.bind(this);
    this.refine = this.refine.bind(this);
    this.refinement = this.refinement.bind(this);
    this.superRefine = this.superRefine.bind(this);
    this.optional = this.optional.bind(this);
    this.nullable = this.nullable.bind(this);
    this.nullish = this.nullish.bind(this);
    this.array = this.array.bind(this);
    this.promise = this.promise.bind(this);
    this.or = this.or.bind(this);
    this.and = this.and.bind(this);
    this.transform = this.transform.bind(this);
    this.brand = this.brand.bind(this);
    this.default = this.default.bind(this);
    this.catch = this.catch.bind(this);
    this.describe = this.describe.bind(this);
    this.pipe = this.pipe.bind(this);
    this.readonly = this.readonly.bind(this);
    this.isNullable = this.isNullable.bind(this);
    this.isOptional = this.isOptional.bind(this);
    this["~standard"] = {
      version: 1,
      vendor: "zod",
      validate: (data) => this["~validate"](data)
    };
  }
  optional() {
    return ZodOptional.create(this, this._def);
  }
  nullable() {
    return ZodNullable.create(this, this._def);
  }
  nullish() {
    return this.nullable().optional();
  }
  array() {
    return ZodArray.create(this);
  }
  promise() {
    return ZodPromise.create(this, this._def);
  }
  or(option) {
    return ZodUnion.create([this, option], this._def);
  }
  and(incoming) {
    return ZodIntersection.create(this, incoming, this._def);
  }
  transform(transform) {
    return new ZodEffects({
      ...processCreateParams(this._def),
      schema: this,
      typeName: ZodFirstPartyTypeKind.ZodEffects,
      effect: { type: "transform", transform }
    });
  }
  default(def) {
    const defaultValueFunc = typeof def === "function" ? def : () => def;
    return new ZodDefault({
      ...processCreateParams(this._def),
      innerType: this,
      defaultValue: defaultValueFunc,
      typeName: ZodFirstPartyTypeKind.ZodDefault
    });
  }
  brand() {
    return new ZodBranded({
      typeName: ZodFirstPartyTypeKind.ZodBranded,
      type: this,
      ...processCreateParams(this._def)
    });
  }
  catch(def) {
    const catchValueFunc = typeof def === "function" ? def : () => def;
    return new ZodCatch({
      ...processCreateParams(this._def),
      innerType: this,
      catchValue: catchValueFunc,
      typeName: ZodFirstPartyTypeKind.ZodCatch
    });
  }
  describe(description) {
    const This = this.constructor;
    return new This({
      ...this._def,
      description
    });
  }
  pipe(target) {
    return ZodPipeline.create(this, target);
  }
  readonly() {
    return ZodReadonly.create(this);
  }
  isOptional() {
    return this.safeParse(void 0).success;
  }
  isNullable() {
    return this.safeParse(null).success;
  }
};
var cuidRegex = /^c[^\s-]{8,}$/i;
var cuid2Regex = /^[0-9a-z]+$/;
var ulidRegex = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
var uuidRegex = /^[0-9a-fA-F]{8}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{12}$/i;
var nanoidRegex = /^[a-z0-9_-]{21}$/i;
var jwtRegex = /^[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+\.[A-Za-z0-9-_]*$/;
var durationRegex = /^[-+]?P(?!$)(?:(?:[-+]?\d+Y)|(?:[-+]?\d+[.,]\d+Y$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:(?:[-+]?\d+W)|(?:[-+]?\d+[.,]\d+W$))?(?:(?:[-+]?\d+D)|(?:[-+]?\d+[.,]\d+D$))?(?:T(?=[\d+-])(?:(?:[-+]?\d+H)|(?:[-+]?\d+[.,]\d+H$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:[-+]?\d+(?:[.,]\d+)?S)?)??$/;
var emailRegex = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-\.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9\-]*\.)+[A-Z]{2,}$/i;
var _emojiRegex = `^[\\p{Extended_Pictographic}\\p{Emoji_Component}]+$`;
var emojiRegex;
var ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv4CidrRegex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/(3[0-2]|[12]?[0-9])$/;
var ipv6Regex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))$/;
var ipv6CidrRegex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64Regex = /^([0-9a-zA-Z+/]{4})*(([0-9a-zA-Z+/]{2}==)|([0-9a-zA-Z+/]{3}=))?$/;
var base64urlRegex = /^([0-9a-zA-Z-_]{4})*(([0-9a-zA-Z-_]{2}(==)?)|([0-9a-zA-Z-_]{3}(=)?))?$/;
var dateRegexSource = `((\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\\d|3[01])|(0[469]|11)-(0[1-9]|[12]\\d|30)|(02)-(0[1-9]|1\\d|2[0-8])))`;
var dateRegex = new RegExp(`^${dateRegexSource}$`);
function timeRegexSource(args) {
  let secondsRegexSource = `[0-5]\\d`;
  if (args.precision) {
    secondsRegexSource = `${secondsRegexSource}\\.\\d{${args.precision}}`;
  } else if (args.precision == null) {
    secondsRegexSource = `${secondsRegexSource}(\\.\\d+)?`;
  }
  const secondsQuantifier = args.precision ? "+" : "?";
  return `([01]\\d|2[0-3]):[0-5]\\d(:${secondsRegexSource})${secondsQuantifier}`;
}
function timeRegex(args) {
  return new RegExp(`^${timeRegexSource(args)}$`);
}
function datetimeRegex(args) {
  let regex = `${dateRegexSource}T${timeRegexSource(args)}`;
  const opts = [];
  opts.push(args.local ? `Z?` : `Z`);
  if (args.offset)
    opts.push(`([+-]\\d{2}:?\\d{2})`);
  regex = `${regex}(${opts.join("|")})`;
  return new RegExp(`^${regex}$`);
}
function isValidIP(ip, version) {
  if ((version === "v4" || !version) && ipv4Regex.test(ip)) {
    return true;
  }
  if ((version === "v6" || !version) && ipv6Regex.test(ip)) {
    return true;
  }
  return false;
}
function isValidJWT(jwt, alg) {
  if (!jwtRegex.test(jwt))
    return false;
  try {
    const [header] = jwt.split(".");
    if (!header)
      return false;
    const base64 = header.replace(/-/g, "+").replace(/_/g, "/").padEnd(header.length + (4 - header.length % 4) % 4, "=");
    const decoded = JSON.parse(atob(base64));
    if (typeof decoded !== "object" || decoded === null)
      return false;
    if ("typ" in decoded && decoded?.typ !== "JWT")
      return false;
    if (!decoded.alg)
      return false;
    if (alg && decoded.alg !== alg)
      return false;
    return true;
  } catch {
    return false;
  }
}
function isValidCidr(ip, version) {
  if ((version === "v4" || !version) && ipv4CidrRegex.test(ip)) {
    return true;
  }
  if ((version === "v6" || !version) && ipv6CidrRegex.test(ip)) {
    return true;
  }
  return false;
}
var ZodString = class _ZodString extends ZodType {
  _parse(input) {
    if (this._def.coerce) {
      input.data = String(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.string) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.string,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    const status = new ParseStatus();
    let ctx = void 0;
    for (const check of this._def.checks) {
      if (check.kind === "min") {
        if (input.data.length < check.value) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            minimum: check.value,
            type: "string",
            inclusive: true,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        if (input.data.length > check.value) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            maximum: check.value,
            type: "string",
            inclusive: true,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "length") {
        const tooBig = input.data.length > check.value;
        const tooSmall = input.data.length < check.value;
        if (tooBig || tooSmall) {
          ctx = this._getOrReturnCtx(input, ctx);
          if (tooBig) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_big,
              maximum: check.value,
              type: "string",
              inclusive: true,
              exact: true,
              message: check.message
            });
          } else if (tooSmall) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_small,
              minimum: check.value,
              type: "string",
              inclusive: true,
              exact: true,
              message: check.message
            });
          }
          status.dirty();
        }
      } else if (check.kind === "email") {
        if (!emailRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "email",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "emoji") {
        if (!emojiRegex) {
          emojiRegex = new RegExp(_emojiRegex, "u");
        }
        if (!emojiRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "emoji",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "uuid") {
        if (!uuidRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "uuid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "nanoid") {
        if (!nanoidRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "nanoid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "cuid") {
        if (!cuidRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "cuid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "cuid2") {
        if (!cuid2Regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "cuid2",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "ulid") {
        if (!ulidRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "ulid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "url") {
        try {
          new URL(input.data);
        } catch {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "url",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "regex") {
        check.regex.lastIndex = 0;
        const testResult = check.regex.test(input.data);
        if (!testResult) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "regex",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "trim") {
        input.data = input.data.trim();
      } else if (check.kind === "includes") {
        if (!input.data.includes(check.value, check.position)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { includes: check.value, position: check.position },
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "toLowerCase") {
        input.data = input.data.toLowerCase();
      } else if (check.kind === "toUpperCase") {
        input.data = input.data.toUpperCase();
      } else if (check.kind === "startsWith") {
        if (!input.data.startsWith(check.value)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { startsWith: check.value },
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "endsWith") {
        if (!input.data.endsWith(check.value)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { endsWith: check.value },
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "datetime") {
        const regex = datetimeRegex(check);
        if (!regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "datetime",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "date") {
        const regex = dateRegex;
        if (!regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "date",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "time") {
        const regex = timeRegex(check);
        if (!regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "time",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "duration") {
        if (!durationRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "duration",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "ip") {
        if (!isValidIP(input.data, check.version)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "ip",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "jwt") {
        if (!isValidJWT(input.data, check.alg)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "jwt",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "cidr") {
        if (!isValidCidr(input.data, check.version)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "cidr",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "base64") {
        if (!base64Regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "base64",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "base64url") {
        if (!base64urlRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "base64url",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return { status: status.value, value: input.data };
  }
  _regex(regex, validation, message) {
    return this.refinement((data) => regex.test(data), {
      validation,
      code: ZodIssueCode.invalid_string,
      ...errorUtil.errToObj(message)
    });
  }
  _addCheck(check) {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  email(message) {
    return this._addCheck({ kind: "email", ...errorUtil.errToObj(message) });
  }
  url(message) {
    return this._addCheck({ kind: "url", ...errorUtil.errToObj(message) });
  }
  emoji(message) {
    return this._addCheck({ kind: "emoji", ...errorUtil.errToObj(message) });
  }
  uuid(message) {
    return this._addCheck({ kind: "uuid", ...errorUtil.errToObj(message) });
  }
  nanoid(message) {
    return this._addCheck({ kind: "nanoid", ...errorUtil.errToObj(message) });
  }
  cuid(message) {
    return this._addCheck({ kind: "cuid", ...errorUtil.errToObj(message) });
  }
  cuid2(message) {
    return this._addCheck({ kind: "cuid2", ...errorUtil.errToObj(message) });
  }
  ulid(message) {
    return this._addCheck({ kind: "ulid", ...errorUtil.errToObj(message) });
  }
  base64(message) {
    return this._addCheck({ kind: "base64", ...errorUtil.errToObj(message) });
  }
  base64url(message) {
    return this._addCheck({
      kind: "base64url",
      ...errorUtil.errToObj(message)
    });
  }
  jwt(options) {
    return this._addCheck({ kind: "jwt", ...errorUtil.errToObj(options) });
  }
  ip(options) {
    return this._addCheck({ kind: "ip", ...errorUtil.errToObj(options) });
  }
  cidr(options) {
    return this._addCheck({ kind: "cidr", ...errorUtil.errToObj(options) });
  }
  datetime(options) {
    if (typeof options === "string") {
      return this._addCheck({
        kind: "datetime",
        precision: null,
        offset: false,
        local: false,
        message: options
      });
    }
    return this._addCheck({
      kind: "datetime",
      precision: typeof options?.precision === "undefined" ? null : options?.precision,
      offset: options?.offset ?? false,
      local: options?.local ?? false,
      ...errorUtil.errToObj(options?.message)
    });
  }
  date(message) {
    return this._addCheck({ kind: "date", message });
  }
  time(options) {
    if (typeof options === "string") {
      return this._addCheck({
        kind: "time",
        precision: null,
        message: options
      });
    }
    return this._addCheck({
      kind: "time",
      precision: typeof options?.precision === "undefined" ? null : options?.precision,
      ...errorUtil.errToObj(options?.message)
    });
  }
  duration(message) {
    return this._addCheck({ kind: "duration", ...errorUtil.errToObj(message) });
  }
  regex(regex, message) {
    return this._addCheck({
      kind: "regex",
      regex,
      ...errorUtil.errToObj(message)
    });
  }
  includes(value, options) {
    return this._addCheck({
      kind: "includes",
      value,
      position: options?.position,
      ...errorUtil.errToObj(options?.message)
    });
  }
  startsWith(value, message) {
    return this._addCheck({
      kind: "startsWith",
      value,
      ...errorUtil.errToObj(message)
    });
  }
  endsWith(value, message) {
    return this._addCheck({
      kind: "endsWith",
      value,
      ...errorUtil.errToObj(message)
    });
  }
  min(minLength, message) {
    return this._addCheck({
      kind: "min",
      value: minLength,
      ...errorUtil.errToObj(message)
    });
  }
  max(maxLength, message) {
    return this._addCheck({
      kind: "max",
      value: maxLength,
      ...errorUtil.errToObj(message)
    });
  }
  length(len, message) {
    return this._addCheck({
      kind: "length",
      value: len,
      ...errorUtil.errToObj(message)
    });
  }
  /**
   * Equivalent to `.min(1)`
   */
  nonempty(message) {
    return this.min(1, errorUtil.errToObj(message));
  }
  trim() {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, { kind: "trim" }]
    });
  }
  toLowerCase() {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, { kind: "toLowerCase" }]
    });
  }
  toUpperCase() {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, { kind: "toUpperCase" }]
    });
  }
  get isDatetime() {
    return !!this._def.checks.find((ch) => ch.kind === "datetime");
  }
  get isDate() {
    return !!this._def.checks.find((ch) => ch.kind === "date");
  }
  get isTime() {
    return !!this._def.checks.find((ch) => ch.kind === "time");
  }
  get isDuration() {
    return !!this._def.checks.find((ch) => ch.kind === "duration");
  }
  get isEmail() {
    return !!this._def.checks.find((ch) => ch.kind === "email");
  }
  get isURL() {
    return !!this._def.checks.find((ch) => ch.kind === "url");
  }
  get isEmoji() {
    return !!this._def.checks.find((ch) => ch.kind === "emoji");
  }
  get isUUID() {
    return !!this._def.checks.find((ch) => ch.kind === "uuid");
  }
  get isNANOID() {
    return !!this._def.checks.find((ch) => ch.kind === "nanoid");
  }
  get isCUID() {
    return !!this._def.checks.find((ch) => ch.kind === "cuid");
  }
  get isCUID2() {
    return !!this._def.checks.find((ch) => ch.kind === "cuid2");
  }
  get isULID() {
    return !!this._def.checks.find((ch) => ch.kind === "ulid");
  }
  get isIP() {
    return !!this._def.checks.find((ch) => ch.kind === "ip");
  }
  get isCIDR() {
    return !!this._def.checks.find((ch) => ch.kind === "cidr");
  }
  get isBase64() {
    return !!this._def.checks.find((ch) => ch.kind === "base64");
  }
  get isBase64url() {
    return !!this._def.checks.find((ch) => ch.kind === "base64url");
  }
  get minLength() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxLength() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
};
ZodString.create = (params) => {
  return new ZodString({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodString,
    coerce: params?.coerce ?? false,
    ...processCreateParams(params)
  });
};
function floatSafeRemainder(val, step) {
  const valDecCount = (val.toString().split(".")[1] || "").length;
  const stepDecCount = (step.toString().split(".")[1] || "").length;
  const decCount = valDecCount > stepDecCount ? valDecCount : stepDecCount;
  const valInt = Number.parseInt(val.toFixed(decCount).replace(".", ""));
  const stepInt = Number.parseInt(step.toFixed(decCount).replace(".", ""));
  return valInt % stepInt / 10 ** decCount;
}
var ZodNumber = class _ZodNumber extends ZodType {
  constructor() {
    super(...arguments);
    this.min = this.gte;
    this.max = this.lte;
    this.step = this.multipleOf;
  }
  _parse(input) {
    if (this._def.coerce) {
      input.data = Number(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.number) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.number,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    let ctx = void 0;
    const status = new ParseStatus();
    for (const check of this._def.checks) {
      if (check.kind === "int") {
        if (!util.isInteger(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: "integer",
            received: "float",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "min") {
        const tooSmall = check.inclusive ? input.data < check.value : input.data <= check.value;
        if (tooSmall) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            minimum: check.value,
            type: "number",
            inclusive: check.inclusive,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        const tooBig = check.inclusive ? input.data > check.value : input.data >= check.value;
        if (tooBig) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            maximum: check.value,
            type: "number",
            inclusive: check.inclusive,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "multipleOf") {
        if (floatSafeRemainder(input.data, check.value) !== 0) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_multiple_of,
            multipleOf: check.value,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "finite") {
        if (!Number.isFinite(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_finite,
            message: check.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return { status: status.value, value: input.data };
  }
  gte(value, message) {
    return this.setLimit("min", value, true, errorUtil.toString(message));
  }
  gt(value, message) {
    return this.setLimit("min", value, false, errorUtil.toString(message));
  }
  lte(value, message) {
    return this.setLimit("max", value, true, errorUtil.toString(message));
  }
  lt(value, message) {
    return this.setLimit("max", value, false, errorUtil.toString(message));
  }
  setLimit(kind, value, inclusive, message) {
    return new _ZodNumber({
      ...this._def,
      checks: [
        ...this._def.checks,
        {
          kind,
          value,
          inclusive,
          message: errorUtil.toString(message)
        }
      ]
    });
  }
  _addCheck(check) {
    return new _ZodNumber({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  int(message) {
    return this._addCheck({
      kind: "int",
      message: errorUtil.toString(message)
    });
  }
  positive(message) {
    return this._addCheck({
      kind: "min",
      value: 0,
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  negative(message) {
    return this._addCheck({
      kind: "max",
      value: 0,
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  nonpositive(message) {
    return this._addCheck({
      kind: "max",
      value: 0,
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  nonnegative(message) {
    return this._addCheck({
      kind: "min",
      value: 0,
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  multipleOf(value, message) {
    return this._addCheck({
      kind: "multipleOf",
      value,
      message: errorUtil.toString(message)
    });
  }
  finite(message) {
    return this._addCheck({
      kind: "finite",
      message: errorUtil.toString(message)
    });
  }
  safe(message) {
    return this._addCheck({
      kind: "min",
      inclusive: true,
      value: Number.MIN_SAFE_INTEGER,
      message: errorUtil.toString(message)
    })._addCheck({
      kind: "max",
      inclusive: true,
      value: Number.MAX_SAFE_INTEGER,
      message: errorUtil.toString(message)
    });
  }
  get minValue() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxValue() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
  get isInt() {
    return !!this._def.checks.find((ch) => ch.kind === "int" || ch.kind === "multipleOf" && util.isInteger(ch.value));
  }
  get isFinite() {
    let max = null;
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "finite" || ch.kind === "int" || ch.kind === "multipleOf") {
        return true;
      } else if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      } else if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return Number.isFinite(min) && Number.isFinite(max);
  }
};
ZodNumber.create = (params) => {
  return new ZodNumber({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodNumber,
    coerce: params?.coerce || false,
    ...processCreateParams(params)
  });
};
var ZodBigInt = class _ZodBigInt extends ZodType {
  constructor() {
    super(...arguments);
    this.min = this.gte;
    this.max = this.lte;
  }
  _parse(input) {
    if (this._def.coerce) {
      try {
        input.data = BigInt(input.data);
      } catch {
        return this._getInvalidInput(input);
      }
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.bigint) {
      return this._getInvalidInput(input);
    }
    let ctx = void 0;
    const status = new ParseStatus();
    for (const check of this._def.checks) {
      if (check.kind === "min") {
        const tooSmall = check.inclusive ? input.data < check.value : input.data <= check.value;
        if (tooSmall) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            type: "bigint",
            minimum: check.value,
            inclusive: check.inclusive,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        const tooBig = check.inclusive ? input.data > check.value : input.data >= check.value;
        if (tooBig) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            type: "bigint",
            maximum: check.value,
            inclusive: check.inclusive,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "multipleOf") {
        if (input.data % check.value !== BigInt(0)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_multiple_of,
            multipleOf: check.value,
            message: check.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return { status: status.value, value: input.data };
  }
  _getInvalidInput(input) {
    const ctx = this._getOrReturnCtx(input);
    addIssueToContext(ctx, {
      code: ZodIssueCode.invalid_type,
      expected: ZodParsedType.bigint,
      received: ctx.parsedType
    });
    return INVALID;
  }
  gte(value, message) {
    return this.setLimit("min", value, true, errorUtil.toString(message));
  }
  gt(value, message) {
    return this.setLimit("min", value, false, errorUtil.toString(message));
  }
  lte(value, message) {
    return this.setLimit("max", value, true, errorUtil.toString(message));
  }
  lt(value, message) {
    return this.setLimit("max", value, false, errorUtil.toString(message));
  }
  setLimit(kind, value, inclusive, message) {
    return new _ZodBigInt({
      ...this._def,
      checks: [
        ...this._def.checks,
        {
          kind,
          value,
          inclusive,
          message: errorUtil.toString(message)
        }
      ]
    });
  }
  _addCheck(check) {
    return new _ZodBigInt({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  positive(message) {
    return this._addCheck({
      kind: "min",
      value: BigInt(0),
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  negative(message) {
    return this._addCheck({
      kind: "max",
      value: BigInt(0),
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  nonpositive(message) {
    return this._addCheck({
      kind: "max",
      value: BigInt(0),
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  nonnegative(message) {
    return this._addCheck({
      kind: "min",
      value: BigInt(0),
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  multipleOf(value, message) {
    return this._addCheck({
      kind: "multipleOf",
      value,
      message: errorUtil.toString(message)
    });
  }
  get minValue() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxValue() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
};
ZodBigInt.create = (params) => {
  return new ZodBigInt({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodBigInt,
    coerce: params?.coerce ?? false,
    ...processCreateParams(params)
  });
};
var ZodBoolean = class extends ZodType {
  _parse(input) {
    if (this._def.coerce) {
      input.data = Boolean(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.boolean) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.boolean,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodBoolean.create = (params) => {
  return new ZodBoolean({
    typeName: ZodFirstPartyTypeKind.ZodBoolean,
    coerce: params?.coerce || false,
    ...processCreateParams(params)
  });
};
var ZodDate = class _ZodDate extends ZodType {
  _parse(input) {
    if (this._def.coerce) {
      input.data = new Date(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.date) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.date,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    if (Number.isNaN(input.data.getTime())) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_date
      });
      return INVALID;
    }
    const status = new ParseStatus();
    let ctx = void 0;
    for (const check of this._def.checks) {
      if (check.kind === "min") {
        if (input.data.getTime() < check.value) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            message: check.message,
            inclusive: true,
            exact: false,
            minimum: check.value,
            type: "date"
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        if (input.data.getTime() > check.value) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            message: check.message,
            inclusive: true,
            exact: false,
            maximum: check.value,
            type: "date"
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return {
      status: status.value,
      value: new Date(input.data.getTime())
    };
  }
  _addCheck(check) {
    return new _ZodDate({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  min(minDate, message) {
    return this._addCheck({
      kind: "min",
      value: minDate.getTime(),
      message: errorUtil.toString(message)
    });
  }
  max(maxDate, message) {
    return this._addCheck({
      kind: "max",
      value: maxDate.getTime(),
      message: errorUtil.toString(message)
    });
  }
  get minDate() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min != null ? new Date(min) : null;
  }
  get maxDate() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max != null ? new Date(max) : null;
  }
};
ZodDate.create = (params) => {
  return new ZodDate({
    checks: [],
    coerce: params?.coerce || false,
    typeName: ZodFirstPartyTypeKind.ZodDate,
    ...processCreateParams(params)
  });
};
var ZodSymbol = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.symbol) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.symbol,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodSymbol.create = (params) => {
  return new ZodSymbol({
    typeName: ZodFirstPartyTypeKind.ZodSymbol,
    ...processCreateParams(params)
  });
};
var ZodUndefined = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.undefined) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.undefined,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodUndefined.create = (params) => {
  return new ZodUndefined({
    typeName: ZodFirstPartyTypeKind.ZodUndefined,
    ...processCreateParams(params)
  });
};
var ZodNull = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.null) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.null,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodNull.create = (params) => {
  return new ZodNull({
    typeName: ZodFirstPartyTypeKind.ZodNull,
    ...processCreateParams(params)
  });
};
var ZodAny = class extends ZodType {
  constructor() {
    super(...arguments);
    this._any = true;
  }
  _parse(input) {
    return OK(input.data);
  }
};
ZodAny.create = (params) => {
  return new ZodAny({
    typeName: ZodFirstPartyTypeKind.ZodAny,
    ...processCreateParams(params)
  });
};
var ZodUnknown = class extends ZodType {
  constructor() {
    super(...arguments);
    this._unknown = true;
  }
  _parse(input) {
    return OK(input.data);
  }
};
ZodUnknown.create = (params) => {
  return new ZodUnknown({
    typeName: ZodFirstPartyTypeKind.ZodUnknown,
    ...processCreateParams(params)
  });
};
var ZodNever = class extends ZodType {
  _parse(input) {
    const ctx = this._getOrReturnCtx(input);
    addIssueToContext(ctx, {
      code: ZodIssueCode.invalid_type,
      expected: ZodParsedType.never,
      received: ctx.parsedType
    });
    return INVALID;
  }
};
ZodNever.create = (params) => {
  return new ZodNever({
    typeName: ZodFirstPartyTypeKind.ZodNever,
    ...processCreateParams(params)
  });
};
var ZodVoid = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.undefined) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.void,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodVoid.create = (params) => {
  return new ZodVoid({
    typeName: ZodFirstPartyTypeKind.ZodVoid,
    ...processCreateParams(params)
  });
};
var ZodArray = class _ZodArray extends ZodType {
  _parse(input) {
    const { ctx, status } = this._processInputParams(input);
    const def = this._def;
    if (ctx.parsedType !== ZodParsedType.array) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.array,
        received: ctx.parsedType
      });
      return INVALID;
    }
    if (def.exactLength !== null) {
      const tooBig = ctx.data.length > def.exactLength.value;
      const tooSmall = ctx.data.length < def.exactLength.value;
      if (tooBig || tooSmall) {
        addIssueToContext(ctx, {
          code: tooBig ? ZodIssueCode.too_big : ZodIssueCode.too_small,
          minimum: tooSmall ? def.exactLength.value : void 0,
          maximum: tooBig ? def.exactLength.value : void 0,
          type: "array",
          inclusive: true,
          exact: true,
          message: def.exactLength.message
        });
        status.dirty();
      }
    }
    if (def.minLength !== null) {
      if (ctx.data.length < def.minLength.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_small,
          minimum: def.minLength.value,
          type: "array",
          inclusive: true,
          exact: false,
          message: def.minLength.message
        });
        status.dirty();
      }
    }
    if (def.maxLength !== null) {
      if (ctx.data.length > def.maxLength.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_big,
          maximum: def.maxLength.value,
          type: "array",
          inclusive: true,
          exact: false,
          message: def.maxLength.message
        });
        status.dirty();
      }
    }
    if (ctx.common.async) {
      return Promise.all([...ctx.data].map((item, i) => {
        return def.type._parseAsync(new ParseInputLazyPath(ctx, item, ctx.path, i));
      })).then((result2) => {
        return ParseStatus.mergeArray(status, result2);
      });
    }
    const result = [...ctx.data].map((item, i) => {
      return def.type._parseSync(new ParseInputLazyPath(ctx, item, ctx.path, i));
    });
    return ParseStatus.mergeArray(status, result);
  }
  get element() {
    return this._def.type;
  }
  min(minLength, message) {
    return new _ZodArray({
      ...this._def,
      minLength: { value: minLength, message: errorUtil.toString(message) }
    });
  }
  max(maxLength, message) {
    return new _ZodArray({
      ...this._def,
      maxLength: { value: maxLength, message: errorUtil.toString(message) }
    });
  }
  length(len, message) {
    return new _ZodArray({
      ...this._def,
      exactLength: { value: len, message: errorUtil.toString(message) }
    });
  }
  nonempty(message) {
    return this.min(1, message);
  }
};
ZodArray.create = (schema, params) => {
  return new ZodArray({
    type: schema,
    minLength: null,
    maxLength: null,
    exactLength: null,
    typeName: ZodFirstPartyTypeKind.ZodArray,
    ...processCreateParams(params)
  });
};
function deepPartialify(schema) {
  if (schema instanceof ZodObject) {
    const newShape = {};
    for (const key in schema.shape) {
      const fieldSchema = schema.shape[key];
      newShape[key] = ZodOptional.create(deepPartialify(fieldSchema));
    }
    return new ZodObject({
      ...schema._def,
      shape: () => newShape
    });
  } else if (schema instanceof ZodArray) {
    return new ZodArray({
      ...schema._def,
      type: deepPartialify(schema.element)
    });
  } else if (schema instanceof ZodOptional) {
    return ZodOptional.create(deepPartialify(schema.unwrap()));
  } else if (schema instanceof ZodNullable) {
    return ZodNullable.create(deepPartialify(schema.unwrap()));
  } else if (schema instanceof ZodTuple) {
    return ZodTuple.create(schema.items.map((item) => deepPartialify(item)));
  } else {
    return schema;
  }
}
var ZodObject = class _ZodObject extends ZodType {
  constructor() {
    super(...arguments);
    this._cached = null;
    this.nonstrict = this.passthrough;
    this.augment = this.extend;
  }
  _getCached() {
    if (this._cached !== null)
      return this._cached;
    const shape = this._def.shape();
    const keys = util.objectKeys(shape);
    this._cached = { shape, keys };
    return this._cached;
  }
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.object) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    const { status, ctx } = this._processInputParams(input);
    const { shape, keys: shapeKeys } = this._getCached();
    const extraKeys = [];
    if (!(this._def.catchall instanceof ZodNever && this._def.unknownKeys === "strip")) {
      for (const key in ctx.data) {
        if (!shapeKeys.includes(key)) {
          extraKeys.push(key);
        }
      }
    }
    const pairs = [];
    for (const key of shapeKeys) {
      const keyValidator = shape[key];
      const value = ctx.data[key];
      pairs.push({
        key: { status: "valid", value: key },
        value: keyValidator._parse(new ParseInputLazyPath(ctx, value, ctx.path, key)),
        alwaysSet: key in ctx.data
      });
    }
    if (this._def.catchall instanceof ZodNever) {
      const unknownKeys = this._def.unknownKeys;
      if (unknownKeys === "passthrough") {
        for (const key of extraKeys) {
          pairs.push({
            key: { status: "valid", value: key },
            value: { status: "valid", value: ctx.data[key] }
          });
        }
      } else if (unknownKeys === "strict") {
        if (extraKeys.length > 0) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.unrecognized_keys,
            keys: extraKeys
          });
          status.dirty();
        }
      } else if (unknownKeys === "strip") ; else {
        throw new Error(`Internal ZodObject error: invalid unknownKeys value.`);
      }
    } else {
      const catchall = this._def.catchall;
      for (const key of extraKeys) {
        const value = ctx.data[key];
        pairs.push({
          key: { status: "valid", value: key },
          value: catchall._parse(
            new ParseInputLazyPath(ctx, value, ctx.path, key)
            //, ctx.child(key), value, getParsedType(value)
          ),
          alwaysSet: key in ctx.data
        });
      }
    }
    if (ctx.common.async) {
      return Promise.resolve().then(async () => {
        const syncPairs = [];
        for (const pair of pairs) {
          const key = await pair.key;
          const value = await pair.value;
          syncPairs.push({
            key,
            value,
            alwaysSet: pair.alwaysSet
          });
        }
        return syncPairs;
      }).then((syncPairs) => {
        return ParseStatus.mergeObjectSync(status, syncPairs);
      });
    } else {
      return ParseStatus.mergeObjectSync(status, pairs);
    }
  }
  get shape() {
    return this._def.shape();
  }
  strict(message) {
    errorUtil.errToObj;
    return new _ZodObject({
      ...this._def,
      unknownKeys: "strict",
      ...message !== void 0 ? {
        errorMap: (issue, ctx) => {
          const defaultError = this._def.errorMap?.(issue, ctx).message ?? ctx.defaultError;
          if (issue.code === "unrecognized_keys")
            return {
              message: errorUtil.errToObj(message).message ?? defaultError
            };
          return {
            message: defaultError
          };
        }
      } : {}
    });
  }
  strip() {
    return new _ZodObject({
      ...this._def,
      unknownKeys: "strip"
    });
  }
  passthrough() {
    return new _ZodObject({
      ...this._def,
      unknownKeys: "passthrough"
    });
  }
  // const AugmentFactory =
  //   <Def extends ZodObjectDef>(def: Def) =>
  //   <Augmentation extends ZodRawShape>(
  //     augmentation: Augmentation
  //   ): ZodObject<
  //     extendShape<ReturnType<Def["shape"]>, Augmentation>,
  //     Def["unknownKeys"],
  //     Def["catchall"]
  //   > => {
  //     return new ZodObject({
  //       ...def,
  //       shape: () => ({
  //         ...def.shape(),
  //         ...augmentation,
  //       }),
  //     }) as any;
  //   };
  extend(augmentation) {
    return new _ZodObject({
      ...this._def,
      shape: () => ({
        ...this._def.shape(),
        ...augmentation
      })
    });
  }
  /**
   * Prior to zod@1.0.12 there was a bug in the
   * inferred type of merged objects. Please
   * upgrade if you are experiencing issues.
   */
  merge(merging) {
    const merged = new _ZodObject({
      unknownKeys: merging._def.unknownKeys,
      catchall: merging._def.catchall,
      shape: () => ({
        ...this._def.shape(),
        ...merging._def.shape()
      }),
      typeName: ZodFirstPartyTypeKind.ZodObject
    });
    return merged;
  }
  // merge<
  //   Incoming extends AnyZodObject,
  //   Augmentation extends Incoming["shape"],
  //   NewOutput extends {
  //     [k in keyof Augmentation | keyof Output]: k extends keyof Augmentation
  //       ? Augmentation[k]["_output"]
  //       : k extends keyof Output
  //       ? Output[k]
  //       : never;
  //   },
  //   NewInput extends {
  //     [k in keyof Augmentation | keyof Input]: k extends keyof Augmentation
  //       ? Augmentation[k]["_input"]
  //       : k extends keyof Input
  //       ? Input[k]
  //       : never;
  //   }
  // >(
  //   merging: Incoming
  // ): ZodObject<
  //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
  //   Incoming["_def"]["unknownKeys"],
  //   Incoming["_def"]["catchall"],
  //   NewOutput,
  //   NewInput
  // > {
  //   const merged: any = new ZodObject({
  //     unknownKeys: merging._def.unknownKeys,
  //     catchall: merging._def.catchall,
  //     shape: () =>
  //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
  //     typeName: ZodFirstPartyTypeKind.ZodObject,
  //   }) as any;
  //   return merged;
  // }
  setKey(key, schema) {
    return this.augment({ [key]: schema });
  }
  // merge<Incoming extends AnyZodObject>(
  //   merging: Incoming
  // ): //ZodObject<T & Incoming["_shape"], UnknownKeys, Catchall> = (merging) => {
  // ZodObject<
  //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
  //   Incoming["_def"]["unknownKeys"],
  //   Incoming["_def"]["catchall"]
  // > {
  //   // const mergedShape = objectUtil.mergeShapes(
  //   //   this._def.shape(),
  //   //   merging._def.shape()
  //   // );
  //   const merged: any = new ZodObject({
  //     unknownKeys: merging._def.unknownKeys,
  //     catchall: merging._def.catchall,
  //     shape: () =>
  //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
  //     typeName: ZodFirstPartyTypeKind.ZodObject,
  //   }) as any;
  //   return merged;
  // }
  catchall(index) {
    return new _ZodObject({
      ...this._def,
      catchall: index
    });
  }
  pick(mask) {
    const shape = {};
    for (const key of util.objectKeys(mask)) {
      if (mask[key] && this.shape[key]) {
        shape[key] = this.shape[key];
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => shape
    });
  }
  omit(mask) {
    const shape = {};
    for (const key of util.objectKeys(this.shape)) {
      if (!mask[key]) {
        shape[key] = this.shape[key];
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => shape
    });
  }
  /**
   * @deprecated
   */
  deepPartial() {
    return deepPartialify(this);
  }
  partial(mask) {
    const newShape = {};
    for (const key of util.objectKeys(this.shape)) {
      const fieldSchema = this.shape[key];
      if (mask && !mask[key]) {
        newShape[key] = fieldSchema;
      } else {
        newShape[key] = fieldSchema.optional();
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => newShape
    });
  }
  required(mask) {
    const newShape = {};
    for (const key of util.objectKeys(this.shape)) {
      if (mask && !mask[key]) {
        newShape[key] = this.shape[key];
      } else {
        const fieldSchema = this.shape[key];
        let newField = fieldSchema;
        while (newField instanceof ZodOptional) {
          newField = newField._def.innerType;
        }
        newShape[key] = newField;
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => newShape
    });
  }
  keyof() {
    return createZodEnum(util.objectKeys(this.shape));
  }
};
ZodObject.create = (shape, params) => {
  return new ZodObject({
    shape: () => shape,
    unknownKeys: "strip",
    catchall: ZodNever.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
ZodObject.strictCreate = (shape, params) => {
  return new ZodObject({
    shape: () => shape,
    unknownKeys: "strict",
    catchall: ZodNever.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
ZodObject.lazycreate = (shape, params) => {
  return new ZodObject({
    shape,
    unknownKeys: "strip",
    catchall: ZodNever.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
var ZodUnion = class extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    const options = this._def.options;
    function handleResults(results) {
      for (const result of results) {
        if (result.result.status === "valid") {
          return result.result;
        }
      }
      for (const result of results) {
        if (result.result.status === "dirty") {
          ctx.common.issues.push(...result.ctx.common.issues);
          return result.result;
        }
      }
      const unionErrors = results.map((result) => new ZodError(result.ctx.common.issues));
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union,
        unionErrors
      });
      return INVALID;
    }
    if (ctx.common.async) {
      return Promise.all(options.map(async (option) => {
        const childCtx = {
          ...ctx,
          common: {
            ...ctx.common,
            issues: []
          },
          parent: null
        };
        return {
          result: await option._parseAsync({
            data: ctx.data,
            path: ctx.path,
            parent: childCtx
          }),
          ctx: childCtx
        };
      })).then(handleResults);
    } else {
      let dirty = void 0;
      const issues = [];
      for (const option of options) {
        const childCtx = {
          ...ctx,
          common: {
            ...ctx.common,
            issues: []
          },
          parent: null
        };
        const result = option._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: childCtx
        });
        if (result.status === "valid") {
          return result;
        } else if (result.status === "dirty" && !dirty) {
          dirty = { result, ctx: childCtx };
        }
        if (childCtx.common.issues.length) {
          issues.push(childCtx.common.issues);
        }
      }
      if (dirty) {
        ctx.common.issues.push(...dirty.ctx.common.issues);
        return dirty.result;
      }
      const unionErrors = issues.map((issues2) => new ZodError(issues2));
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union,
        unionErrors
      });
      return INVALID;
    }
  }
  get options() {
    return this._def.options;
  }
};
ZodUnion.create = (types, params) => {
  return new ZodUnion({
    options: types,
    typeName: ZodFirstPartyTypeKind.ZodUnion,
    ...processCreateParams(params)
  });
};
var getDiscriminator = (type) => {
  if (type instanceof ZodLazy) {
    return getDiscriminator(type.schema);
  } else if (type instanceof ZodEffects) {
    return getDiscriminator(type.innerType());
  } else if (type instanceof ZodLiteral) {
    return [type.value];
  } else if (type instanceof ZodEnum) {
    return type.options;
  } else if (type instanceof ZodNativeEnum) {
    return util.objectValues(type.enum);
  } else if (type instanceof ZodDefault) {
    return getDiscriminator(type._def.innerType);
  } else if (type instanceof ZodUndefined) {
    return [void 0];
  } else if (type instanceof ZodNull) {
    return [null];
  } else if (type instanceof ZodOptional) {
    return [void 0, ...getDiscriminator(type.unwrap())];
  } else if (type instanceof ZodNullable) {
    return [null, ...getDiscriminator(type.unwrap())];
  } else if (type instanceof ZodBranded) {
    return getDiscriminator(type.unwrap());
  } else if (type instanceof ZodReadonly) {
    return getDiscriminator(type.unwrap());
  } else if (type instanceof ZodCatch) {
    return getDiscriminator(type._def.innerType);
  } else {
    return [];
  }
};
var ZodDiscriminatedUnion = class _ZodDiscriminatedUnion extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.object) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const discriminator = this.discriminator;
    const discriminatorValue = ctx.data[discriminator];
    const option = this.optionsMap.get(discriminatorValue);
    if (!option) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union_discriminator,
        options: Array.from(this.optionsMap.keys()),
        path: [discriminator]
      });
      return INVALID;
    }
    if (ctx.common.async) {
      return option._parseAsync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
    } else {
      return option._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
    }
  }
  get discriminator() {
    return this._def.discriminator;
  }
  get options() {
    return this._def.options;
  }
  get optionsMap() {
    return this._def.optionsMap;
  }
  /**
   * The constructor of the discriminated union schema. Its behaviour is very similar to that of the normal z.union() constructor.
   * However, it only allows a union of objects, all of which need to share a discriminator property. This property must
   * have a different value for each object in the union.
   * @param discriminator the name of the discriminator property
   * @param types an array of object schemas
   * @param params
   */
  static create(discriminator, options, params) {
    const optionsMap = /* @__PURE__ */ new Map();
    for (const type of options) {
      const discriminatorValues = getDiscriminator(type.shape[discriminator]);
      if (!discriminatorValues.length) {
        throw new Error(`A discriminator value for key \`${discriminator}\` could not be extracted from all schema options`);
      }
      for (const value of discriminatorValues) {
        if (optionsMap.has(value)) {
          throw new Error(`Discriminator property ${String(discriminator)} has duplicate value ${String(value)}`);
        }
        optionsMap.set(value, type);
      }
    }
    return new _ZodDiscriminatedUnion({
      typeName: ZodFirstPartyTypeKind.ZodDiscriminatedUnion,
      discriminator,
      options,
      optionsMap,
      ...processCreateParams(params)
    });
  }
};
function mergeValues(a, b) {
  const aType = getParsedType(a);
  const bType = getParsedType(b);
  if (a === b) {
    return { valid: true, data: a };
  } else if (aType === ZodParsedType.object && bType === ZodParsedType.object) {
    const bKeys = util.objectKeys(b);
    const sharedKeys = util.objectKeys(a).filter((key) => bKeys.indexOf(key) !== -1);
    const newObj = { ...a, ...b };
    if (Object.prototype.hasOwnProperty.call(newObj, "__proto__"))
      delete newObj.__proto__;
    for (const key of sharedKeys) {
      if (key === "__proto__")
        continue;
      const sharedValue = mergeValues(a[key], b[key]);
      if (!sharedValue.valid) {
        return { valid: false };
      }
      newObj[key] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  } else if (aType === ZodParsedType.array && bType === ZodParsedType.array) {
    if (a.length !== b.length) {
      return { valid: false };
    }
    const newArray = [];
    for (let index = 0; index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues(itemA, itemB);
      if (!sharedValue.valid) {
        return { valid: false };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  } else if (aType === ZodParsedType.date && bType === ZodParsedType.date && +a === +b) {
    return { valid: true, data: a };
  } else {
    return { valid: false };
  }
}
var ZodIntersection = class extends ZodType {
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    const handleParsed = (parsedLeft, parsedRight) => {
      if (isAborted(parsedLeft) || isAborted(parsedRight)) {
        return INVALID;
      }
      const merged = mergeValues(parsedLeft.value, parsedRight.value);
      if (!merged.valid) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.invalid_intersection_types
        });
        return INVALID;
      }
      if (isDirty(parsedLeft) || isDirty(parsedRight)) {
        status.dirty();
      }
      return { status: status.value, value: merged.data };
    };
    if (ctx.common.async) {
      return Promise.all([
        this._def.left._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        }),
        this._def.right._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        })
      ]).then(([left, right]) => handleParsed(left, right));
    } else {
      return handleParsed(this._def.left._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      }), this._def.right._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      }));
    }
  }
};
ZodIntersection.create = (left, right, params) => {
  return new ZodIntersection({
    left,
    right,
    typeName: ZodFirstPartyTypeKind.ZodIntersection,
    ...processCreateParams(params)
  });
};
var ZodTuple = class _ZodTuple extends ZodType {
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.array) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.array,
        received: ctx.parsedType
      });
      return INVALID;
    }
    if (ctx.data.length < this._def.items.length) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.too_small,
        minimum: this._def.items.length,
        inclusive: true,
        exact: false,
        type: "array"
      });
      return INVALID;
    }
    const rest = this._def.rest;
    if (!rest && ctx.data.length > this._def.items.length) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.too_big,
        maximum: this._def.items.length,
        inclusive: true,
        exact: false,
        type: "array"
      });
      status.dirty();
    }
    const items = [...ctx.data].map((item, itemIndex) => {
      const schema = this._def.items[itemIndex] || this._def.rest;
      if (!schema)
        return null;
      return schema._parse(new ParseInputLazyPath(ctx, item, ctx.path, itemIndex));
    }).filter((x) => !!x);
    if (ctx.common.async) {
      return Promise.all(items).then((results) => {
        return ParseStatus.mergeArray(status, results);
      });
    } else {
      return ParseStatus.mergeArray(status, items);
    }
  }
  get items() {
    return this._def.items;
  }
  rest(rest) {
    return new _ZodTuple({
      ...this._def,
      rest
    });
  }
};
ZodTuple.create = (schemas, params) => {
  if (!Array.isArray(schemas)) {
    throw new Error("You must pass an array of schemas to z.tuple([ ... ])");
  }
  return new ZodTuple({
    items: schemas,
    typeName: ZodFirstPartyTypeKind.ZodTuple,
    rest: null,
    ...processCreateParams(params)
  });
};
var ZodRecord = class _ZodRecord extends ZodType {
  get keySchema() {
    return this._def.keyType;
  }
  get valueSchema() {
    return this._def.valueType;
  }
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.object) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const pairs = [];
    const keyType = this._def.keyType;
    const valueType = this._def.valueType;
    for (const key in ctx.data) {
      pairs.push({
        key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, key)),
        value: valueType._parse(new ParseInputLazyPath(ctx, ctx.data[key], ctx.path, key)),
        alwaysSet: key in ctx.data
      });
    }
    if (ctx.common.async) {
      return ParseStatus.mergeObjectAsync(status, pairs);
    } else {
      return ParseStatus.mergeObjectSync(status, pairs);
    }
  }
  get element() {
    return this._def.valueType;
  }
  static create(first, second, third) {
    if (second instanceof ZodType) {
      return new _ZodRecord({
        keyType: first,
        valueType: second,
        typeName: ZodFirstPartyTypeKind.ZodRecord,
        ...processCreateParams(third)
      });
    }
    return new _ZodRecord({
      keyType: ZodString.create(),
      valueType: first,
      typeName: ZodFirstPartyTypeKind.ZodRecord,
      ...processCreateParams(second)
    });
  }
};
var ZodMap = class extends ZodType {
  get keySchema() {
    return this._def.keyType;
  }
  get valueSchema() {
    return this._def.valueType;
  }
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.map) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.map,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const keyType = this._def.keyType;
    const valueType = this._def.valueType;
    const pairs = [...ctx.data.entries()].map(([key, value], index) => {
      return {
        key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, [index, "key"])),
        value: valueType._parse(new ParseInputLazyPath(ctx, value, ctx.path, [index, "value"]))
      };
    });
    if (ctx.common.async) {
      const finalMap = /* @__PURE__ */ new Map();
      return Promise.resolve().then(async () => {
        for (const pair of pairs) {
          const key = await pair.key;
          const value = await pair.value;
          if (key.status === "aborted" || value.status === "aborted") {
            return INVALID;
          }
          if (key.status === "dirty" || value.status === "dirty") {
            status.dirty();
          }
          finalMap.set(key.value, value.value);
        }
        return { status: status.value, value: finalMap };
      });
    } else {
      const finalMap = /* @__PURE__ */ new Map();
      for (const pair of pairs) {
        const key = pair.key;
        const value = pair.value;
        if (key.status === "aborted" || value.status === "aborted") {
          return INVALID;
        }
        if (key.status === "dirty" || value.status === "dirty") {
          status.dirty();
        }
        finalMap.set(key.value, value.value);
      }
      return { status: status.value, value: finalMap };
    }
  }
};
ZodMap.create = (keyType, valueType, params) => {
  return new ZodMap({
    valueType,
    keyType,
    typeName: ZodFirstPartyTypeKind.ZodMap,
    ...processCreateParams(params)
  });
};
var ZodSet = class _ZodSet extends ZodType {
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.set) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.set,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const def = this._def;
    if (def.minSize !== null) {
      if (ctx.data.size < def.minSize.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_small,
          minimum: def.minSize.value,
          type: "set",
          inclusive: true,
          exact: false,
          message: def.minSize.message
        });
        status.dirty();
      }
    }
    if (def.maxSize !== null) {
      if (ctx.data.size > def.maxSize.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_big,
          maximum: def.maxSize.value,
          type: "set",
          inclusive: true,
          exact: false,
          message: def.maxSize.message
        });
        status.dirty();
      }
    }
    const valueType = this._def.valueType;
    function finalizeSet(elements2) {
      const parsedSet = /* @__PURE__ */ new Set();
      for (const element of elements2) {
        if (element.status === "aborted")
          return INVALID;
        if (element.status === "dirty")
          status.dirty();
        parsedSet.add(element.value);
      }
      return { status: status.value, value: parsedSet };
    }
    const elements = [...ctx.data.values()].map((item, i) => valueType._parse(new ParseInputLazyPath(ctx, item, ctx.path, i)));
    if (ctx.common.async) {
      return Promise.all(elements).then((elements2) => finalizeSet(elements2));
    } else {
      return finalizeSet(elements);
    }
  }
  min(minSize, message) {
    return new _ZodSet({
      ...this._def,
      minSize: { value: minSize, message: errorUtil.toString(message) }
    });
  }
  max(maxSize, message) {
    return new _ZodSet({
      ...this._def,
      maxSize: { value: maxSize, message: errorUtil.toString(message) }
    });
  }
  size(size, message) {
    return this.min(size, message).max(size, message);
  }
  nonempty(message) {
    return this.min(1, message);
  }
};
ZodSet.create = (valueType, params) => {
  return new ZodSet({
    valueType,
    minSize: null,
    maxSize: null,
    typeName: ZodFirstPartyTypeKind.ZodSet,
    ...processCreateParams(params)
  });
};
var ZodFunction = class _ZodFunction extends ZodType {
  constructor() {
    super(...arguments);
    this.validate = this.implement;
  }
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.function) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.function,
        received: ctx.parsedType
      });
      return INVALID;
    }
    function makeArgsIssue(args, error) {
      return makeIssue({
        data: args,
        path: ctx.path,
        errorMaps: [ctx.common.contextualErrorMap, ctx.schemaErrorMap, getErrorMap(), en_default].filter((x) => !!x),
        issueData: {
          code: ZodIssueCode.invalid_arguments,
          argumentsError: error
        }
      });
    }
    function makeReturnsIssue(returns, error) {
      return makeIssue({
        data: returns,
        path: ctx.path,
        errorMaps: [ctx.common.contextualErrorMap, ctx.schemaErrorMap, getErrorMap(), en_default].filter((x) => !!x),
        issueData: {
          code: ZodIssueCode.invalid_return_type,
          returnTypeError: error
        }
      });
    }
    const params = { errorMap: ctx.common.contextualErrorMap };
    const fn = ctx.data;
    if (this._def.returns instanceof ZodPromise) {
      const me = this;
      return OK(async function(...args) {
        const error = new ZodError([]);
        const parsedArgs = await me._def.args.parseAsync(args, params).catch((e) => {
          error.addIssue(makeArgsIssue(args, e));
          throw error;
        });
        const result = await Reflect.apply(fn, this, parsedArgs);
        const parsedReturns = await me._def.returns._def.type.parseAsync(result, params).catch((e) => {
          error.addIssue(makeReturnsIssue(result, e));
          throw error;
        });
        return parsedReturns;
      });
    } else {
      const me = this;
      return OK(function(...args) {
        const parsedArgs = me._def.args.safeParse(args, params);
        if (!parsedArgs.success) {
          throw new ZodError([makeArgsIssue(args, parsedArgs.error)]);
        }
        const result = Reflect.apply(fn, this, parsedArgs.data);
        const parsedReturns = me._def.returns.safeParse(result, params);
        if (!parsedReturns.success) {
          throw new ZodError([makeReturnsIssue(result, parsedReturns.error)]);
        }
        return parsedReturns.data;
      });
    }
  }
  parameters() {
    return this._def.args;
  }
  returnType() {
    return this._def.returns;
  }
  args(...items) {
    return new _ZodFunction({
      ...this._def,
      args: ZodTuple.create(items).rest(ZodUnknown.create())
    });
  }
  returns(returnType) {
    return new _ZodFunction({
      ...this._def,
      returns: returnType
    });
  }
  implement(func) {
    const validatedFunc = this.parse(func);
    return validatedFunc;
  }
  strictImplement(func) {
    const validatedFunc = this.parse(func);
    return validatedFunc;
  }
  static create(args, returns, params) {
    return new _ZodFunction({
      args: args ? args : ZodTuple.create([]).rest(ZodUnknown.create()),
      returns: returns || ZodUnknown.create(),
      typeName: ZodFirstPartyTypeKind.ZodFunction,
      ...processCreateParams(params)
    });
  }
};
var ZodLazy = class extends ZodType {
  get schema() {
    return this._def.getter();
  }
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    const lazySchema = this._def.getter();
    return lazySchema._parse({ data: ctx.data, path: ctx.path, parent: ctx });
  }
};
ZodLazy.create = (getter, params) => {
  return new ZodLazy({
    getter,
    typeName: ZodFirstPartyTypeKind.ZodLazy,
    ...processCreateParams(params)
  });
};
var ZodLiteral = class extends ZodType {
  _parse(input) {
    if (input.data !== this._def.value) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_literal,
        expected: this._def.value
      });
      return INVALID;
    }
    return { status: "valid", value: input.data };
  }
  get value() {
    return this._def.value;
  }
};
ZodLiteral.create = (value, params) => {
  return new ZodLiteral({
    value,
    typeName: ZodFirstPartyTypeKind.ZodLiteral,
    ...processCreateParams(params)
  });
};
function createZodEnum(values, params) {
  return new ZodEnum({
    values,
    typeName: ZodFirstPartyTypeKind.ZodEnum,
    ...processCreateParams(params)
  });
}
var ZodEnum = class _ZodEnum extends ZodType {
  _parse(input) {
    if (typeof input.data !== "string") {
      const ctx = this._getOrReturnCtx(input);
      const expectedValues = this._def.values;
      addIssueToContext(ctx, {
        expected: util.joinValues(expectedValues),
        received: ctx.parsedType,
        code: ZodIssueCode.invalid_type
      });
      return INVALID;
    }
    if (!this._cache) {
      this._cache = new Set(this._def.values);
    }
    if (!this._cache.has(input.data)) {
      const ctx = this._getOrReturnCtx(input);
      const expectedValues = this._def.values;
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_enum_value,
        options: expectedValues
      });
      return INVALID;
    }
    return OK(input.data);
  }
  get options() {
    return this._def.values;
  }
  get enum() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  get Values() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  get Enum() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  extract(values, newDef = this._def) {
    return _ZodEnum.create(values, {
      ...this._def,
      ...newDef
    });
  }
  exclude(values, newDef = this._def) {
    return _ZodEnum.create(this.options.filter((opt) => !values.includes(opt)), {
      ...this._def,
      ...newDef
    });
  }
};
ZodEnum.create = createZodEnum;
var ZodNativeEnum = class extends ZodType {
  _parse(input) {
    const nativeEnumValues = util.getValidEnumValues(this._def.values);
    const ctx = this._getOrReturnCtx(input);
    if (ctx.parsedType !== ZodParsedType.string && ctx.parsedType !== ZodParsedType.number) {
      const expectedValues = util.objectValues(nativeEnumValues);
      addIssueToContext(ctx, {
        expected: util.joinValues(expectedValues),
        received: ctx.parsedType,
        code: ZodIssueCode.invalid_type
      });
      return INVALID;
    }
    if (!this._cache) {
      this._cache = new Set(util.getValidEnumValues(this._def.values));
    }
    if (!this._cache.has(input.data)) {
      const expectedValues = util.objectValues(nativeEnumValues);
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_enum_value,
        options: expectedValues
      });
      return INVALID;
    }
    return OK(input.data);
  }
  get enum() {
    return this._def.values;
  }
};
ZodNativeEnum.create = (values, params) => {
  return new ZodNativeEnum({
    values,
    typeName: ZodFirstPartyTypeKind.ZodNativeEnum,
    ...processCreateParams(params)
  });
};
var ZodPromise = class extends ZodType {
  unwrap() {
    return this._def.type;
  }
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.promise && ctx.common.async === false) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.promise,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const promisified = ctx.parsedType === ZodParsedType.promise ? ctx.data : Promise.resolve(ctx.data);
    return OK(promisified.then((data) => {
      return this._def.type.parseAsync(data, {
        path: ctx.path,
        errorMap: ctx.common.contextualErrorMap
      });
    }));
  }
};
ZodPromise.create = (schema, params) => {
  return new ZodPromise({
    type: schema,
    typeName: ZodFirstPartyTypeKind.ZodPromise,
    ...processCreateParams(params)
  });
};
var ZodEffects = class extends ZodType {
  innerType() {
    return this._def.schema;
  }
  sourceType() {
    return this._def.schema._def.typeName === ZodFirstPartyTypeKind.ZodEffects ? this._def.schema.sourceType() : this._def.schema;
  }
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    const effect = this._def.effect || null;
    const checkCtx = {
      addIssue: (arg) => {
        addIssueToContext(ctx, arg);
        if (arg.fatal) {
          status.abort();
        } else {
          status.dirty();
        }
      },
      get path() {
        return ctx.path;
      }
    };
    checkCtx.addIssue = checkCtx.addIssue.bind(checkCtx);
    if (effect.type === "preprocess") {
      const processed = effect.transform(ctx.data, checkCtx);
      if (ctx.common.async) {
        return Promise.resolve(processed).then(async (processed2) => {
          if (status.value === "aborted")
            return INVALID;
          const result = await this._def.schema._parseAsync({
            data: processed2,
            path: ctx.path,
            parent: ctx
          });
          if (result.status === "aborted")
            return INVALID;
          if (result.status === "dirty")
            return DIRTY(result.value);
          if (status.value === "dirty")
            return DIRTY(result.value);
          return result;
        });
      } else {
        if (status.value === "aborted")
          return INVALID;
        const result = this._def.schema._parseSync({
          data: processed,
          path: ctx.path,
          parent: ctx
        });
        if (result.status === "aborted")
          return INVALID;
        if (result.status === "dirty")
          return DIRTY(result.value);
        if (status.value === "dirty")
          return DIRTY(result.value);
        return result;
      }
    }
    if (effect.type === "refinement") {
      const executeRefinement = (acc) => {
        const result = effect.refinement(acc, checkCtx);
        if (ctx.common.async) {
          return Promise.resolve(result);
        }
        if (result instanceof Promise) {
          throw new Error("Async refinement encountered during synchronous parse operation. Use .parseAsync instead.");
        }
        return acc;
      };
      if (ctx.common.async === false) {
        const inner = this._def.schema._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (inner.status === "aborted")
          return INVALID;
        if (inner.status === "dirty")
          status.dirty();
        executeRefinement(inner.value);
        return { status: status.value, value: inner.value };
      } else {
        return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((inner) => {
          if (inner.status === "aborted")
            return INVALID;
          if (inner.status === "dirty")
            status.dirty();
          return executeRefinement(inner.value).then(() => {
            return { status: status.value, value: inner.value };
          });
        });
      }
    }
    if (effect.type === "transform") {
      if (ctx.common.async === false) {
        const base = this._def.schema._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (!isValid(base))
          return INVALID;
        const result = effect.transform(base.value, checkCtx);
        if (result instanceof Promise) {
          throw new Error(`Asynchronous transform encountered during synchronous parse operation. Use .parseAsync instead.`);
        }
        return { status: status.value, value: result };
      } else {
        return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((base) => {
          if (!isValid(base))
            return INVALID;
          return Promise.resolve(effect.transform(base.value, checkCtx)).then((result) => ({
            status: status.value,
            value: result
          }));
        });
      }
    }
    util.assertNever(effect);
  }
};
ZodEffects.create = (schema, effect, params) => {
  return new ZodEffects({
    schema,
    typeName: ZodFirstPartyTypeKind.ZodEffects,
    effect,
    ...processCreateParams(params)
  });
};
ZodEffects.createWithPreprocess = (preprocess, schema, params) => {
  return new ZodEffects({
    schema,
    effect: { type: "preprocess", transform: preprocess },
    typeName: ZodFirstPartyTypeKind.ZodEffects,
    ...processCreateParams(params)
  });
};
var ZodOptional = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType === ZodParsedType.undefined) {
      return OK(void 0);
    }
    return this._def.innerType._parse(input);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodOptional.create = (type, params) => {
  return new ZodOptional({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodOptional,
    ...processCreateParams(params)
  });
};
var ZodNullable = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType === ZodParsedType.null) {
      return OK(null);
    }
    return this._def.innerType._parse(input);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodNullable.create = (type, params) => {
  return new ZodNullable({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodNullable,
    ...processCreateParams(params)
  });
};
var ZodDefault = class extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    let data = ctx.data;
    if (ctx.parsedType === ZodParsedType.undefined) {
      data = this._def.defaultValue();
    }
    return this._def.innerType._parse({
      data,
      path: ctx.path,
      parent: ctx
    });
  }
  removeDefault() {
    return this._def.innerType;
  }
};
ZodDefault.create = (type, params) => {
  return new ZodDefault({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodDefault,
    defaultValue: typeof params.default === "function" ? params.default : () => params.default,
    ...processCreateParams(params)
  });
};
var ZodCatch = class extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    const newCtx = {
      ...ctx,
      common: {
        ...ctx.common,
        issues: []
      }
    };
    const result = this._def.innerType._parse({
      data: newCtx.data,
      path: newCtx.path,
      parent: {
        ...newCtx
      }
    });
    if (isAsync(result)) {
      return result.then((result2) => {
        return {
          status: "valid",
          value: result2.status === "valid" ? result2.value : this._def.catchValue({
            get error() {
              return new ZodError(newCtx.common.issues);
            },
            input: newCtx.data
          })
        };
      });
    } else {
      return {
        status: "valid",
        value: result.status === "valid" ? result.value : this._def.catchValue({
          get error() {
            return new ZodError(newCtx.common.issues);
          },
          input: newCtx.data
        })
      };
    }
  }
  removeCatch() {
    return this._def.innerType;
  }
};
ZodCatch.create = (type, params) => {
  return new ZodCatch({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodCatch,
    catchValue: typeof params.catch === "function" ? params.catch : () => params.catch,
    ...processCreateParams(params)
  });
};
var ZodNaN = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.nan) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.nan,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return { status: "valid", value: input.data };
  }
};
ZodNaN.create = (params) => {
  return new ZodNaN({
    typeName: ZodFirstPartyTypeKind.ZodNaN,
    ...processCreateParams(params)
  });
};
var BRAND = /* @__PURE__ */ Symbol("zod_brand");
var ZodBranded = class extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    const data = ctx.data;
    return this._def.type._parse({
      data,
      path: ctx.path,
      parent: ctx
    });
  }
  unwrap() {
    return this._def.type;
  }
};
var ZodPipeline = class _ZodPipeline extends ZodType {
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.common.async) {
      const handleAsync = async () => {
        const inResult = await this._def.in._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (inResult.status === "aborted")
          return INVALID;
        if (inResult.status === "dirty") {
          status.dirty();
          return DIRTY(inResult.value);
        } else {
          return this._def.out._parseAsync({
            data: inResult.value,
            path: ctx.path,
            parent: ctx
          });
        }
      };
      return handleAsync();
    } else {
      const inResult = this._def.in._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
      if (inResult.status === "aborted")
        return INVALID;
      if (inResult.status === "dirty") {
        status.dirty();
        return {
          status: "dirty",
          value: inResult.value
        };
      } else {
        return this._def.out._parseSync({
          data: inResult.value,
          path: ctx.path,
          parent: ctx
        });
      }
    }
  }
  static create(a, b) {
    return new _ZodPipeline({
      in: a,
      out: b,
      typeName: ZodFirstPartyTypeKind.ZodPipeline
    });
  }
};
var ZodReadonly = class extends ZodType {
  _parse(input) {
    const result = this._def.innerType._parse(input);
    const freeze = (data) => {
      if (isValid(data)) {
        data.value = Object.freeze(data.value);
      }
      return data;
    };
    return isAsync(result) ? result.then((data) => freeze(data)) : freeze(result);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodReadonly.create = (type, params) => {
  return new ZodReadonly({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodReadonly,
    ...processCreateParams(params)
  });
};
function cleanParams(params, data) {
  const p = typeof params === "function" ? params(data) : typeof params === "string" ? { message: params } : params;
  const p2 = typeof p === "string" ? { message: p } : p;
  return p2;
}
function custom(check, _params = {}, fatal) {
  if (check)
    return ZodAny.create().superRefine((data, ctx) => {
      const r = check(data);
      if (r instanceof Promise) {
        return r.then((r2) => {
          if (!r2) {
            const params = cleanParams(_params, data);
            const _fatal = params.fatal ?? fatal ?? true;
            ctx.addIssue({ code: "custom", ...params, fatal: _fatal });
          }
        });
      }
      if (!r) {
        const params = cleanParams(_params, data);
        const _fatal = params.fatal ?? fatal ?? true;
        ctx.addIssue({ code: "custom", ...params, fatal: _fatal });
      }
      return;
    });
  return ZodAny.create();
}
var late = {
  object: ZodObject.lazycreate
};
var ZodFirstPartyTypeKind;
(function(ZodFirstPartyTypeKind2) {
  ZodFirstPartyTypeKind2["ZodString"] = "ZodString";
  ZodFirstPartyTypeKind2["ZodNumber"] = "ZodNumber";
  ZodFirstPartyTypeKind2["ZodNaN"] = "ZodNaN";
  ZodFirstPartyTypeKind2["ZodBigInt"] = "ZodBigInt";
  ZodFirstPartyTypeKind2["ZodBoolean"] = "ZodBoolean";
  ZodFirstPartyTypeKind2["ZodDate"] = "ZodDate";
  ZodFirstPartyTypeKind2["ZodSymbol"] = "ZodSymbol";
  ZodFirstPartyTypeKind2["ZodUndefined"] = "ZodUndefined";
  ZodFirstPartyTypeKind2["ZodNull"] = "ZodNull";
  ZodFirstPartyTypeKind2["ZodAny"] = "ZodAny";
  ZodFirstPartyTypeKind2["ZodUnknown"] = "ZodUnknown";
  ZodFirstPartyTypeKind2["ZodNever"] = "ZodNever";
  ZodFirstPartyTypeKind2["ZodVoid"] = "ZodVoid";
  ZodFirstPartyTypeKind2["ZodArray"] = "ZodArray";
  ZodFirstPartyTypeKind2["ZodObject"] = "ZodObject";
  ZodFirstPartyTypeKind2["ZodUnion"] = "ZodUnion";
  ZodFirstPartyTypeKind2["ZodDiscriminatedUnion"] = "ZodDiscriminatedUnion";
  ZodFirstPartyTypeKind2["ZodIntersection"] = "ZodIntersection";
  ZodFirstPartyTypeKind2["ZodTuple"] = "ZodTuple";
  ZodFirstPartyTypeKind2["ZodRecord"] = "ZodRecord";
  ZodFirstPartyTypeKind2["ZodMap"] = "ZodMap";
  ZodFirstPartyTypeKind2["ZodSet"] = "ZodSet";
  ZodFirstPartyTypeKind2["ZodFunction"] = "ZodFunction";
  ZodFirstPartyTypeKind2["ZodLazy"] = "ZodLazy";
  ZodFirstPartyTypeKind2["ZodLiteral"] = "ZodLiteral";
  ZodFirstPartyTypeKind2["ZodEnum"] = "ZodEnum";
  ZodFirstPartyTypeKind2["ZodEffects"] = "ZodEffects";
  ZodFirstPartyTypeKind2["ZodNativeEnum"] = "ZodNativeEnum";
  ZodFirstPartyTypeKind2["ZodOptional"] = "ZodOptional";
  ZodFirstPartyTypeKind2["ZodNullable"] = "ZodNullable";
  ZodFirstPartyTypeKind2["ZodDefault"] = "ZodDefault";
  ZodFirstPartyTypeKind2["ZodCatch"] = "ZodCatch";
  ZodFirstPartyTypeKind2["ZodPromise"] = "ZodPromise";
  ZodFirstPartyTypeKind2["ZodBranded"] = "ZodBranded";
  ZodFirstPartyTypeKind2["ZodPipeline"] = "ZodPipeline";
  ZodFirstPartyTypeKind2["ZodReadonly"] = "ZodReadonly";
})(ZodFirstPartyTypeKind || (ZodFirstPartyTypeKind = {}));
var instanceOfType = (cls, params = {
  message: `Input not instance of ${cls.name}`
}) => custom((data) => data instanceof cls, params);
var stringType = ZodString.create;
var numberType = ZodNumber.create;
var nanType = ZodNaN.create;
var bigIntType = ZodBigInt.create;
var booleanType = ZodBoolean.create;
var dateType = ZodDate.create;
var symbolType = ZodSymbol.create;
var undefinedType = ZodUndefined.create;
var nullType = ZodNull.create;
var anyType = ZodAny.create;
var unknownType = ZodUnknown.create;
var neverType = ZodNever.create;
var voidType = ZodVoid.create;
var arrayType = ZodArray.create;
var objectType = ZodObject.create;
var strictObjectType = ZodObject.strictCreate;
var unionType = ZodUnion.create;
var discriminatedUnionType = ZodDiscriminatedUnion.create;
var intersectionType = ZodIntersection.create;
var tupleType = ZodTuple.create;
var recordType = ZodRecord.create;
var mapType = ZodMap.create;
var setType = ZodSet.create;
var functionType = ZodFunction.create;
var lazyType = ZodLazy.create;
var literalType = ZodLiteral.create;
var enumType = ZodEnum.create;
var nativeEnumType = ZodNativeEnum.create;
var promiseType = ZodPromise.create;
var effectsType = ZodEffects.create;
var optionalType = ZodOptional.create;
var nullableType = ZodNullable.create;
var preprocessType = ZodEffects.createWithPreprocess;
var pipelineType = ZodPipeline.create;
var ostring = () => stringType().optional();
var onumber = () => numberType().optional();
var oboolean = () => booleanType().optional();
var coerce = {
  string: ((arg) => ZodString.create({ ...arg, coerce: true })),
  number: ((arg) => ZodNumber.create({ ...arg, coerce: true })),
  boolean: ((arg) => ZodBoolean.create({
    ...arg,
    coerce: true
  })),
  bigint: ((arg) => ZodBigInt.create({ ...arg, coerce: true })),
  date: ((arg) => ZodDate.create({ ...arg, coerce: true }))
};
var NEVER = INVALID;

// src/lib/project-root.ts
var TRUST_ALLOWED_TOOL_NAMES = [
  "rsct_request_commit",
  "rsct_request_push",
  "rsct_request_merge",
  "rsct_phase_verification_complete",
  "rsct_phase_research_complete",
  "rsct_phase_spec_complete",
  "rsct_phase_code_complete",
  "rsct_phase_review_complete",
  "rsct_phase_test_complete",
  "rsct_phase_abandon",
  "rsct_capture_issue",
  "rsct_plan_authorize"
];
var RsctApprovalModesSchema = external_exports.object({
  timestamp_skew_seconds: external_exports.number().int().min(60).max(600).optional(),
  fabrication_signal_threshold_ms: external_exports.number().int().min(100).max(5e3).optional(),
  trust_allowed_for: external_exports.array(external_exports.enum(TRUST_ALLOWED_TOOL_NAMES)).optional(),
  plan_token_ttl_minutes: external_exports.number().int().min(5).max(480).optional(),
  plan_token_max_actions: external_exports.number().int().min(1).max(100).optional()
}).strip();
var RsctAuditConfigSchema = external_exports.object({
  enabled: external_exports.literal(true).optional(),
  path: external_exports.string().min(1).optional()
}).strict();
var RsctMemoryConfigSchema = external_exports.object({ enabled: external_exports.boolean() }).strip().optional().catch(() => ({ enabled: false, unreadable: true }));
var RsctConfigSchema = external_exports.object({
  rsct_version: external_exports.string().min(1),
  app: external_exports.object({
    name: external_exports.string().min(1),
    org: external_exports.string().min(1)
  }),
  universe: external_exports.object({
    name: external_exports.string().min(1).optional(),
    local: external_exports.string().min(1).optional(),
    remote: external_exports.string().min(1).optional()
  }).optional(),
  topology: external_exports.object({
    mode: external_exports.enum(["mono", "monorepo", "multi-repo"]),
    confirmed_at: external_exports.string().optional(),
    detected_signals: external_exports.array(external_exports.string().min(1)).optional()
  }).strict().optional(),
  protected_branches: external_exports.array(external_exports.string().min(1)).min(1).optional(),
  test_framework: external_exports.string().optional(),
  plan_file_retention: external_exports.enum(["ephemeral", "documented"]).optional(),
  commit_message_max_lines: external_exports.number().optional().catch(void 0),
  sql_dialect: external_exports.enum(["postgresql", "mysql", "none"]).optional(),
  public_api: external_exports.array(external_exports.string().min(1)).optional().catch(void 0),
  install: external_exports.object({
    applied_at: external_exports.string().optional(),
    mode: external_exports.string().optional(),
    setup_commit_sha_before: external_exports.string().optional(),
    canonical_source_added: external_exports.boolean().optional(),
    create_universe_declined_at: external_exports.string().min(1).optional()
  }).optional(),
  mcp: external_exports.object({
    server: external_exports.string().optional(),
    version: external_exports.string().optional(),
    registered_at: external_exports.string().optional()
  }).optional(),
  approval_modes: RsctApprovalModesSchema.optional(),
  audit: RsctAuditConfigSchema.optional(),
  memory: RsctMemoryConfigSchema,
  protected_patterns_extra: external_exports.array(external_exports.string().min(1)).optional(),
  secrets_extra_patterns: external_exports.array(external_exports.string().min(1)).optional()
}).strip();
function resolveProjectRoot(explicitRoot) {
  const direct = sanitizeRoot(explicitRoot, "project_root argument") ?? sanitizeRoot(readLaunchOverride(), "launch override (--project-root / RSCT_PROJECT_ROOT)");
  if (direct) return buildResolution(direct);
  const claudeDir = sanitizeRoot(process.env.CLAUDE_PROJECT_DIR, "CLAUDE_PROJECT_DIR");
  const startDir = claudeDir ?? resolve(cwd());
  if (claudeDir) {
    warnOnce(
      "CLAUDE_PROJECT_DIR:used",
      `resolving project root from CLAUDE_PROJECT_DIR ("${claudeDir}"). Pass an explicit project_root if this is wrong.`
    );
  }
  let dir = startDir;
  while (true) {
    if (existsSync(join(dir, ".rsct.json"))) {
      return buildResolution(dir);
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return buildResolution(startDir);
    }
    dir = parent;
  }
}
function buildResolution(root) {
  const config = readRsctConfig(root);
  return { root, rsct_installed: config !== null, config };
}
var PLACEHOLDER_RE = /\$\{[^}]*\}/;
var warnedSources = /* @__PURE__ */ new Set();
function warnOnce(key, message) {
  if (warnedSources.has(key)) return;
  warnedSources.add(key);
  process.stderr.write(`[rsct] ${message}
`);
}
function sanitizeRoot(value, sourceLabel) {
  if (!value || value.trim().length === 0) return void 0;
  if (PLACEHOLDER_RE.test(value)) {
    warnOnce(
      `${sourceLabel}:placeholder`,
      `${sourceLabel} contains an unsubstituted placeholder ("${value}") \u2014 ignoring it. Fix the MCP launch config (e.g. .mcp.json): use "args": [] and let the server auto-detect, or pass a real absolute path.`
    );
    return void 0;
  }
  if (!isAbsolute(value)) {
    warnOnce(
      `${sourceLabel}:relative`,
      `${sourceLabel} is a relative path ("${value}") \u2014 ignoring it; an absolute path is required (a relative path would resolve against the server cwd, e.g. C:\\Windows on WSL).`
    );
    return void 0;
  }
  return value;
}
function readLaunchOverride() {
  const envRoot = process.env.RSCT_PROJECT_ROOT;
  if (envRoot && envRoot.length > 0) return envRoot;
  const idx = process.argv.indexOf("--project-root");
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return void 0;
}
function readRsctConfig(projectRoot) {
  const path = join(projectRoot, ".rsct.json");
  if (!existsSync(path)) return null;
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const parsed = parseRsctConfigText(raw);
  if (parsed.ok) return memoryEnabled(parsed.config) ? { ...parsed.config, audit: { ...parsed.config.audit, stamp_origin: true } } : parsed.config;
  if (parsed.reason === "malformed") emitConfigViolation(projectRoot, "malformed", { error: parsed.error });
  else emitConfigViolation(projectRoot, "bounds_violation", { validation_errors: parsed.issues });
  return null;
}
function memoryEnabled(config) {
  return config?.memory?.enabled === true;
}
function parseRsctConfigText(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ok: false, reason: "malformed", error: err instanceof Error ? err.message : String(err) };
  }
  const validation = RsctConfigSchema.safeParse(parsed);
  if (!validation.success) {
    return {
      ok: false,
      reason: "bounds_violation",
      issues: validation.error.issues.map((issue) => ({ path: issue.path.join(".") || "(root)", code: issue.code, message: issue.message }))
    };
  }
  return { ok: true, config: validation.data };
}
var VIOLATION_AUDIT_CONFIG = { enabled: true };
var VIOLATION_REPEAT_MS = 60 * 60 * 1e3;
var VIOLATION_TAIL_BYTES = 64 * 1024;
function emitConfigViolation(projectRoot, reason, extras) {
  const event = reason === "malformed" ? "rsct_json.malformed" : "rsct_json.bounds_violation";
  process.stderr.write(
    `[rsct] .rsct.json rejected (${reason}); falling back to rsct_installed=false. See audit log for details.
`
  );
  const entry = { event, reason, ...extras };
  if (recordedWithinRepeatWindow(projectRoot, entry)) return;
  appendAuditEntry(projectRoot, entry, VIOLATION_AUDIT_CONFIG);
}
function recordedWithinRepeatWindow(projectRoot, candidate) {
  try {
    const wanted = JSON.stringify(candidate);
    const tail = readTail(resolveAuditPath(projectRoot, VIOLATION_AUDIT_CONFIG), VIOLATION_TAIL_BYTES);
    const now = Date.now();
    return tail.split("\n").some((line) => {
      const stamped = parseStampedEntry(line);
      if (stamped === null || stamped.body !== wanted) return false;
      const age = now - stamped.at;
      return age >= 0 && age <= VIOLATION_REPEAT_MS;
    });
  } catch {
    return false;
  }
}
function parseStampedEntry(line) {
  try {
    const { ts, ...rest } = JSON.parse(line);
    const at = typeof ts === "string" ? Date.parse(ts) : Number.NaN;
    return Number.isNaN(at) ? null : { at, body: JSON.stringify(rest) };
  } catch {
    return null;
  }
}
function readTail(path, maxBytes) {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, size - length);
    return buffer.toString("utf8", 0, read);
  } finally {
    closeSync(fd);
  }
}

// src/lib/auditor-frontmatter.ts
var SUBAGENT_NAME = "rsct-auditor";
function frontmatterText(text) {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let first = 0;
  while (first < lines.length && lines[first].trim() === "") first += 1;
  if (lines[first]?.trim() !== "---") return "";
  const body = [];
  for (let i = first + 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "---") break;
    body.push(lines[i]);
  }
  return body.join("\n");
}
function declaresAuditor(text) {
  const front = frontmatterText(text);
  if (front.toLowerCase().includes(SUBAGENT_NAME)) return true;
  const lines = front.split("\n");
  if (lines.some((line) => line.includes('"') && line.includes("\\"))) return true;
  return lines.some((line, i) => {
    const m = /^\s*(['"]?)(name|agent)\1\s*:(.*)$/i.exec(line);
    if (m === null) return false;
    let value = m[3];
    for (let j = i + 1; j < lines.length && /^\s/.test(lines[j]); j += 1) value += `
${lines[j]}`;
    return value.includes("\\") || value.trim().startsWith("*");
  });
}
function canonicalNotionId(value) {
  const v = value.trim();
  if (/^[0-9a-fA-F]{32}$/.test(v)) return v.toLowerCase();
  if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(v)) return v.replace(/-/g, "").toLowerCase();
  return null;
}
function notionAnchors(universe) {
  if (universe === null || typeof universe !== "object" || Array.isArray(universe)) return { roots: [], broken: false };
  const u = universe;
  if (!Object.prototype.hasOwnProperty.call(u, "notion_roots")) return { roots: [], broken: false };
  if (!Array.isArray(u.notion_roots)) return { roots: [], broken: true };
  const roots = u.notion_roots.map((v) => typeof v === "string" ? canonicalNotionId(v) : null);
  return { roots: [...new Set(roots.filter((r) => r !== null))], broken: roots.some((r) => r === null) };
}

// src/lib/universe.ts
process.platform === "win32" || process.platform === "darwin";

// src/lib/contract-facts.ts
process.platform === "win32" || process.platform === "darwin";

// src/lib/auditor-project.ts
var AUDITOR_TIERS = ["trivial", "small", "standard", "complex"];
var DEFAULT_AUDITOR_TIERS = ["small", "standard", "complex"];
var FIELDS = ["enabled", "tiers", "local_only", "require_eval"];
var OFF = { enabled: false, tiers: [], local_only: false, require_eval: false, warnings: [] };
function isTier(value) {
  return typeof value === "string" && AUDITOR_TIERS.includes(value);
}
function readAuditorBlock(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { enabled: false, tiers: [...DEFAULT_AUDITOR_TIERS], local_only: false, require_eval: false, warnings: ['"auditor" is not a JSON object, so the auditor is off'] };
  }
  const block = raw;
  const warnings = [];
  for (const key of Object.keys(block)) if (!FIELDS.includes(key)) warnings.push(`"auditor.${key}" is not a known field and is ignored`);
  if (block.enabled !== void 0 && typeof block.enabled !== "boolean") warnings.push('"auditor.enabled" is not true or false, so the auditor is off');
  const flag = (name) => {
    const value = block[name];
    if (value === void 0 || typeof value === "boolean") return value === true;
    warnings.push(`"auditor.${name}" is not true or false and counts as false`);
    return false;
  };
  let tiers = [...DEFAULT_AUDITOR_TIERS];
  if (block.tiers !== void 0) {
    const listed = block.tiers;
    if (Array.isArray(listed) && listed.length > 0 && listed.every(isTier)) tiers = AUDITOR_TIERS.filter((t) => listed.includes(t));
    else warnings.push('"auditor.tiers" is not a list of trivial, small, standard and complex, so the default (small, standard, complex) applies');
  }
  return { enabled: block.enabled === true, tiers, local_only: flag("local_only"), require_eval: flag("require_eval"), warnings };
}
function blockOf(json) {
  return json !== null && Object.prototype.hasOwnProperty.call(json, "auditor") ? readAuditorBlock(json.auditor) : null;
}
function jsonOf(text) {
  if (text === null) return null;
  const parsed = parsePackage(".rsct.json", { kind: "text", text });
  return parsed.ok ? parsed.json : null;
}
function textOrNull(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
function assumedOn(because) {
  return { enabled: true, tiers: [...AUDITOR_TIERS], local_only: true, require_eval: true, warnings: [`the auditor is taken as on, for every tier and with local_only and require_eval, because ${because}`] };
}
function effectiveAuditor(projectRoot, readHead = headFileReader) {
  const place = worktreeTopOf(projectRoot);
  if (place.state === "unknown") return assumedOn(unconfirmedDetail(place));
  const top = place.top;
  const atHead = readHead(place);
  const found = [];
  for (let dir = canonicalPath(projectRoot); ; dir = dirname(dir)) {
    const file = join(dir, ".rsct.json");
    const rel = relative(top, file).replace(/\\/g, "/");
    const copy = blockOf(jsonOf(textOrNull(file)));
    if (copy !== null) found.push({ block: copy, label: rel });
    const committed = atHead(rel);
    if (committed.state === "failed") return assumedOn(`git could not read ${rel} at HEAD${committed.said === null ? "" : ` \u2014 git said: "${committed.said}"`}`);
    const head = blockOf(jsonOf(committed.state === "present" ? committed.text : null));
    if (head !== null) found.push({ block: head, label: `${rel} at HEAD` });
    if (relative(top, dir) === "" || dirname(dir) === dir) break;
  }
  if (found.length === 0) return OFF;
  const on = found.filter((f) => f.block.enabled);
  const warnings = found.flatMap((f) => f.block.warnings.map((w) => `${w} (${f.label})`));
  if (on.length === 0) return { ...OFF, warnings };
  return {
    enabled: true,
    tiers: AUDITOR_TIERS.filter((t) => on.some((f) => f.block.tiers.includes(t))),
    local_only: on.some((f) => f.block.local_only),
    require_eval: on.some((f) => f.block.require_eval),
    warnings
  };
}
function auditorLoosening(before, after) {
  const was = blockOf(before);
  const now = blockOf(after);
  if (was?.enabled === true && now?.enabled !== true) return "switch the auditor off";
  if (was?.enabled === true && now?.enabled === true && was.tiers.some((t) => !now.tiers.includes(t))) return "take a tier out of the auditor";
  const inUse = was?.enabled === true || now?.enabled === true;
  const flags = (b) => `${b?.local_only === true}/${b?.require_eval === true}`;
  if (inUse && flags(was) !== flags(now)) return "change local_only or require_eval of the auditor";
  return null;
}
var KEY_READ_RULE = "Read(~/.rsct/keys/**)";
var GREP_LONG = /* @__PURE__ */ new Set(["--regexp", "--file", "--max-count", "--after-context", "--before-context", "--context", "--directories", "--devices", "--include", "--exclude", "--exclude-dir", "--exclude-from", "--label", "--binary-files", "--group-separator"]);
var SEARCH_LONG = /* @__PURE__ */ new Set([
  ...GREP_LONG,
  "--glob",
  "--iglob",
  "--type",
  "--type-not",
  "--threads",
  "--replace",
  "--encoding",
  "--max-columns",
  "--max-depth",
  "--ignore-file",
  "--pre",
  "--pre-glob",
  "--sort",
  "--sortr",
  "--path-separator",
  "--type-add",
  "--type-clear",
  "--context-separator",
  "--field-match-separator",
  "--field-context-separator",
  "--dfa-size-limit",
  "--regex-size-limit",
  "--max-filesize",
  "--engine",
  "--colors",
  "--hostname-bin",
  "--hyperlink-format",
  "--ignore-dir",
  "--ignore",
  "--depth",
  "--path-to-ignore",
  "--pager",
  "--file-search-regex",
  "--match",
  "--type-set"
]);
new Set([...SEARCH_LONG, "--color", "--maxdepth", "--generate"].filter((f) => f !== "--ignore"));
var COUNTED_LONG = /* @__PURE__ */ new Set(["--after", "--before", "--context", "--proximate"]);
new Set([...SEARCH_LONG].filter((f) => !COUNTED_LONG.has(f)));
var DB_CLIENTS = /* @__PURE__ */ new Map([
  ["psql", { mode: "sql", sqlFlags: /^(-[^dhpUFPoTRLvw]*c|--command)$/, attachedSql: /^(?:-c|--command=)([\s\S]+)$/, unreadable: /^(-[A-Za-z]*f|--file|--file=.*)$/ }],
  ["mysql", { mode: "sql", sqlFlags: /^(-[^uphPSD]*e|--execute|--init-command)$/, attachedSql: /^(?:-e|--execute=|--init-command=)([\s\S]+)$/ }],
  ["mariadb", { mode: "sql", sqlFlags: /^(-[^uphPSD]*e|--execute|--init-command)$/, attachedSql: /^(?:-e|--execute=|--init-command=)([\s\S]+)$/ }],
  ["mysqlsh", { mode: "sql", sqlFlags: /^(-[^uphPSD]*e|--execute)$/, attachedSql: /^(?:-e|--execute=)([\s\S]+)$/, unreadable: /^(-f|--file|--js|--py|--python)$/ }],
  ["sqlite3", { mode: "sqlite", unreadable: /^(-init|-cmd)$/ }],
  ["sqlite", { mode: "sqlite", unreadable: /^(-init|-cmd)$/ }],
  ["mongosh", { mode: "mongo", sqlFlags: /^(--eval|-e)$/, attachedSql: /^(?:--eval=)([\s\S]+)$/, unreadable: /^(-f|--file)$/ }],
  ["mongo", { mode: "mongo", sqlFlags: /^(--eval|-e)$/, attachedSql: /^(?:--eval=)([\s\S]+)$/ }],
  ["redis-cli", { mode: "redis" }],
  ["valkey-cli", { mode: "redis" }],
  ["cqlsh", { mode: "sql", sqlFlags: /^(-e|--execute)$/, attachedSql: /^(?:--execute=)([\s\S]+)$/, unreadable: /^(-f|--file)$/ }],
  ["clickhouse-client", { mode: "sql", sqlFlags: /^(-q|--query)$/, attachedSql: /^(?:-q|--query=)([\s\S]+)$/, unreadable: /^(--queries-file)$/ }],
  ["sqlcmd", { mode: "sql", sqlFlags: /^(-Q|-q)$/, attachedSql: /^(?:-Q|-q)([\s\S]+)$/, unreadable: /^-i$/ }],
  ["mssql-cli", { mode: "sql", sqlFlags: /^(-Q|--query)$/, attachedSql: /^(?:--query=)([\s\S]+)$/, unreadable: /^(-i|--input-file)$/ }],
  ["usql", { mode: "sql", sqlFlags: /^(-c|--command)$/, attachedSql: /^(?:-c|--command=)([\s\S]+)$/, unreadable: /^(-f|--file)$/ }]
]);
var SEQUELIZE = { refuse: /* @__PURE__ */ new Set(["db:migrate", "db:migrate:undo", "db:migrate:undo:all", "db:seed", "db:seed:all", "db:seed:undo", "db:seed:undo:all", "db:drop", "db:create"]) };
var TYPEORM = { refuse: /* @__PURE__ */ new Set(["migration:run", "migration:revert", "schema:sync", "schema:drop", "query"]) };
var MYSQL_ADMIN = {
  refuse: /* @__PURE__ */ new Set([
    "drop",
    "create",
    "shutdown",
    "kill",
    "password",
    "reload",
    "refresh",
    "flush-hosts",
    "flush-logs",
    "flush-privileges",
    "flush-tables",
    "flush-threads",
    "flush-status",
    "start-replica",
    "stop-replica",
    "start-slave",
    "stop-slave"
  ])
};
var MIKRO_ORM = { refuse: /* @__PURE__ */ new Set(["migration:up", "migration:down", "migration:fresh", "schema:drop", "schema:fresh", "schema:update", "schema:create", "seeder:run"]) };
var MIGRATION_TOOLS = /* @__PURE__ */ new Map([
  ["prisma", { refusePrefix: ["migrate dev", "migrate deploy", "migrate reset", "db push", "db execute", "db seed"] }],
  ["sequelize", SEQUELIZE],
  ["sequelize-cli", SEQUELIZE],
  ["knex", { refuse: /* @__PURE__ */ new Set(["migrate:latest", "migrate:up", "migrate:down", "migrate:rollback", "seed:run"]) }],
  ["typeorm", TYPEORM],
  ["typeorm-ts-node-commonjs", TYPEORM],
  ["typeorm-ts-node-esm", TYPEORM],
  ["drizzle-kit", { refuse: /* @__PURE__ */ new Set(["push", "migrate", "drop"]) }],
  ["alembic", { refuse: /* @__PURE__ */ new Set(["upgrade", "downgrade", "stamp"]), readOnlyFlags: /* @__PURE__ */ new Set(["--sql"]) }],
  ["flyway", { refuse: /* @__PURE__ */ new Set(["migrate", "clean", "undo", "baseline", "repair"]) }],
  ["dbmate", { refuse: /* @__PURE__ */ new Set(["up", "down", "drop", "migrate", "rollback"]) }],
  ["goose", { refuse: /* @__PURE__ */ new Set(["up", "up-by-one", "up-to", "down", "down-to", "reset", "redo"]) }],
  ["atlas", { refusePrefix: ["schema apply", "migrate apply"] }],
  ["node-pg-migrate", { refuse: /* @__PURE__ */ new Set(["up", "down", "redo"]) }],
  ["db-migrate", { refuse: /* @__PURE__ */ new Set(["up", "down", "reset"]) }],
  ["migrate", { refuse: /* @__PURE__ */ new Set(["up", "down", "drop", "force", "goto"]) }],
  ["sqlx", { refusePrefix: ["migrate run", "migrate revert", "database reset", "database drop", "database create"] }],
  ["diesel", { refusePrefix: ["migration run", "migration revert", "migration redo", "database reset", "database setup", "database drop"] }],
  ["phinx", { refuse: /* @__PURE__ */ new Set(["migrate", "rollback"]), refusePrefix: ["seed:run"] }],
  ["supabase", { refusePrefix: ["db reset", "db push", "migration up", "migration repair"] }],
  ["wrangler", { refusePrefix: ["d1 migrations apply", "d1 delete", "d1 time-travel restore"] }],
  ["turso", { refusePrefix: ["db destroy"] }],
  ["pscale", { refusePrefix: ["database delete", "branch delete"] }],
  ["planetscale", { refusePrefix: ["database delete", "branch delete"] }],
  ["mikro-orm", MIKRO_ORM],
  ["mikro-orm-esm", MIKRO_ORM],
  ["mysqladmin", MYSQL_ADMIN],
  ["mariadb-admin", MYSQL_ADMIN]
]);
var WRITE_PROGRAMS = /* @__PURE__ */ new Set(["mysqlimport", "mongoimport", "mongorestore", "dropdb", "createdb", "vacuumdb", "reindexdb", "clusterdb", "dropuser", "createuser"]);
var LARAVEL_TEST = /* @__PURE__ */ new Set(["phpunit", "pest", "paratest"]);

// src/lib/terminal-guard.ts
var GIT_VALUE_OPTIONS = /* @__PURE__ */ new Set(["-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--list-cmds", "--attr-source"]);
var WRAPPERS = /* @__PURE__ */ new Set(["sudo", "doas", "env", "command", "exec", "nohup", "time", "nice", "xargs", "builtin"]);
/* @__PURE__ */ new Set([...WRAPPERS, "timeout", "busybox", "stdbuf", "ionice", "chrt", "taskset"]);
new Set(
  "add am annotate apply archive backfill bisect blame branch bugreport bundle cat-file check-attr check-ignore check-mailmap check-ref-format checkout checkout-index cherry cherry-pick citool clean clone column commit commit-graph commit-tree config count-objects credential credential-cache credential-store describe diagnose diff diff-files diff-index diff-pairs diff-tree difftool fast-export fast-import fetch fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck fsck-objects gc get-tar-commit-id grep gui hash-object help hook http-backend http-fetch http-push imap-send index-pack init init-db instaweb interpret-trailers last-modified log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-one-file merge-tree mergetool mktag mktree multi-pack-index mv name-rev notes pack-objects pack-redundant pack-refs patch-id prune prune-packed pull push quiltimport range-diff read-tree rebase receive-pack reflog refs remote repack replace replay repo request-pull rerere reset restore rev-list rev-parse revert rm scalar send-email send-pack sh-i18n sh-setup shortlog show show-branch show-index show-ref sparse-checkout stage stash status stripspace submodule switch symbolic-ref tag unpack-file unpack-objects update-index update-ref update-server-info upload-archive upload-pack var verify-commit verify-pack verify-tag version whatchanged worktree write-tree".split(" ")
);
var POSIX_SHELLS = /* @__PURE__ */ new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "fish", "csh", "tcsh", "yash", "posh"]);
var POWERSHELLS = /* @__PURE__ */ new Set(["powershell", "pwsh", "powershell_ise"]);
var WSL_VALUE_OPTIONS = /* @__PURE__ */ new Set(["-d", "--distribution", "-u", "--user", "--cd", "--shell-type", "--distribution-id"]);
/* @__PURE__ */ new Set([...WSL_VALUE_OPTIONS, "--parent-console"]);
var NODE_CODE_FLAG = { separate: /^(-e|--eval|-p|--print|-pe|-ep)$/, attached: /^--(?:eval|print)=(.*)$/s };
var PYTHON_CODE_FLAG = {
  separate: /^-[bBdEhiIOPqsSuvVxR]*c$/,
  attached: /^-[bBdEhiIOPqsSuvVxR]*c(.+)$/s,
  switches: /^-[bBdEhiIOPqsSuvVxR]+$/
};
var INTERPRETER_FLAGS = /* @__PURE__ */ new Map([
  ["node", NODE_CODE_FLAG],
  ["nodejs", NODE_CODE_FLAG],
  ["bun", NODE_CODE_FLAG],
  ["tsx", NODE_CODE_FLAG],
  ["ts-node", NODE_CODE_FLAG],
  ["python", PYTHON_CODE_FLAG],
  ["python3", PYTHON_CODE_FLAG],
  ["python2", PYTHON_CODE_FLAG],
  ["py", PYTHON_CODE_FLAG],
  ["pythonw", PYTHON_CODE_FLAG],
  ["perl", { separate: /^-[acnpstTuUvwWXl0-9fg]*[eE]$/, attached: /^-[acnpstTuUvwWXl0-9fg]*[eE](.+)$/s, switches: /^-[acnpstTuUvwWXl0-9fg]+$/ }],
  ["ruby", { separate: /^-[acdlnpsSvwyU0-9]*e$/, attached: /^-[acdlnpsSvwyU0-9]*e(.+)$/s, switches: /^-[acdlnpsSvwyU0-9]+$/ }],
  ["php", { separate: /^-r$/, attached: /^-r(.+)$/s, switches: /^-[aChHiqsvw]+$/ }]
]);
["-C", ...GIT_VALUE_OPTIONS].join("|");
function decodeUnicodeEscapes(text) {
  return text.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}
/* @__PURE__ */ new Set([
  ...POSIX_SHELLS,
  ...POWERSHELLS,
  ...INTERPRETER_FLAGS.keys(),
  "cmd",
  "wsl",
  "ssh",
  "su",
  "script",
  "eval",
  "env",
  "deno",
  "invoke-expression",
  "iex",
  "start-process",
  "saps",
  "start",
  "source",
  "."
]);
var DB_ENV_KEYS = /* @__PURE__ */ new Set(["DB_CONNECTION", "DB_DATABASE", "DB_URL", "DATABASE_URL"]);
/* @__PURE__ */ new Set([...DB_ENV_KEYS, "APP_ENV", "APP_CONFIG_CACHE", "PHPRC", "PHP_INI_SCAN_DIR"]);
/* @__PURE__ */ new Set([
  "git",
  "gh",
  "corepack",
  "artisan",
  "rails",
  "rake",
  "flask",
  "manage.py",
  "django-admin",
  ...MANAGERS.keys(),
  ...EXEC_RUNNERS,
  ...DB_CLIENTS.keys(),
  ...WRITE_PROGRAMS,
  ...MIGRATION_TOOLS.keys(),
  ...LARAVEL_TEST
]);

// src/lib/settings-write-guard.ts
var RSCT_HOOK_MARKERS = [
  ".rsct/scripts/sanitize-permissions.js",
  ".rsct/scripts/edit-scope-guard.js",
  ".rsct/scripts/terminal-guard.js",
  ".rsct/scripts/governance-guard.js",
  ".rsct/scripts/auditor-agent-guard.js",
  ".rsct/scripts/auditor-caller-guard.js",
  ".rsct/scripts/auditor-subagent-start.js"
];
var PASS2 = { block: false };
var EDITOR_TOOLS = /* @__PURE__ */ new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
var COMMAND_KEYS = [
  "statusLine",
  "apiKeyHelper",
  "awsAuthRefresh",
  "awsCredentialExport",
  "gcpAuthRefresh",
  "otelHeadersHelper",
  "fileSuggestion",
  "policyHelper",
  "processWrapper",
  "sshHostCommands",
  "spellcheck",
  "sandbox",
  "enabledPlugins",
  "extraKnownMarketplaces",
  "pluginConfigs",
  "appendPlugins",
  "prependPlugins",
  "enableAllProjectMcpServers",
  "enabledMcpjsonServers",
  "disabledMcpjsonServers",
  "allowedMcpServers",
  "deniedMcpServers",
  "managedMcpServers",
  "allowManagedHooksOnly",
  "allowedChannelPlugins",
  "disableCommandPluginSources"
];
var NAMED_KEYS = new RegExp(`\\b(hooks|${COMMAND_KEYS.join("|")})\\b`, "i");
var WHOLE_FILES = /* @__PURE__ */ new Map([
  [".mcp.json", "the project MCP server registrations"],
  [".claude.json", "Claude Code's MCP servers, approvals and folder trust"],
  ["managed-settings.json", "managed Claude Code settings"],
  ["managed-mcp.json", "managed MCP servers"]
]);
function readOrNull(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
function bare(name) {
  return bareName(name);
}
function realOrNull(path) {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}
function namesSettingsFile(path) {
  const name = bare(basename(path));
  return (name === "settings.json" || name === "settings.local.json") && bare(basename(dirname(path))) === ".claude";
}
function namesRsctConfig(path) {
  return bare(basename(path)) === ".rsct.json";
}
function driveForm(path) {
  const share = /^(?:\\\\\?\\UNC\\|[\\/]{2})[^\\/]+[\\/]([A-Za-z])\$(?:[\\/](.*))?$/.exec(path);
  return share === null ? null : `${share[1]}:\\${share[2] ?? ""}`;
}
function inClaudeFolder(path, configDir) {
  const parts = pathComponents(path);
  const real = canonicalPath(resolve(configDir));
  return [real, driveForm(real)].flatMap((dir) => {
    const base = dir === null ? [] : pathComponents(dir);
    if (base.length === 0 || parts.length <= base.length || !base.every((c, i) => parts[i] === c)) return [];
    return [[...base, ".claude", ...parts.slice(base.length)].join("/")];
  });
}
function spellings(filePath, configDirs) {
  const lexical = resolve(filePath);
  const realDir = realOrNull(dirname(lexical));
  const found = [canonicalPath(lexical), lexical, realOrNull(lexical), realDir === null ? null : join(realDir, basename(lexical))].filter((c) => c !== null);
  const plain = [...found, ...found.map(driveForm).filter((c) => c !== null)];
  return [...plain, ...plain.flatMap((p) => configDirs.flatMap((dir) => inClaudeFolder(p, dir)))];
}
function anySpellingNames(filePath, names, configDirs) {
  return spellings(filePath, configDirs).some(names);
}
function firstSpelling(filePath, judge, configDirs) {
  for (const candidate of spellings(filePath, configDirs)) {
    const found = judge(candidate);
    if (found !== null) return found;
  }
  return null;
}
function bareParts(path) {
  return pathComponents(path);
}
function wholeFileKind(path) {
  const parts = bareParts(path);
  const name = parts[parts.length - 1] ?? "";
  const named = WHOLE_FILES.get(name);
  if (named !== void 0) return named;
  if (parts.includes("managed-settings.d")) return "managed Claude Code settings";
  if (parts.includes(".claude-plugin")) return "a Claude Code plugin definition";
  for (let i = 0; i < parts.length - 1; i++) {
    if (parts[i] !== ".claude") continue;
    if (parts[i + 1] === "plugins") return "an installed Claude Code plugin";
    if (name === "hooks.json") return "Claude Code hooks";
  }
  return null;
}
function judgeClaudeConfigFile(toolName, filePath, configDirs = []) {
  if (!EDITOR_TOOLS.has(toolName)) return PASS2;
  const kind = firstSpelling(filePath, wholeFileKind, configDirs);
  if (kind === null) return PASS2;
  return { block: true, reason: `this write would change ${kind}, which Claude Code runs or loads; that is the developer's own edit` };
}
function assetKind(path) {
  const parts = bareParts(path);
  const name = parts[parts.length - 1] ?? "";
  for (let i = 0; i < parts.length - 2; i++) {
    if (parts[i] !== ".claude") continue;
    const area = parts[i + 1];
    if (area === "skills" && name === "skill.md") return "skill";
    if (area === "commands" && name.endsWith(".md")) return "command";
    if (area === "agents" && name.endsWith(".md")) return "agent";
  }
  return null;
}
function frontmatter(text) {
  const body = lf(text).replace(/^﻿/, "");
  if (!body.startsWith("---")) return "";
  const rest = body.slice(body.indexOf("\n") === -1 ? body.length : body.indexOf("\n") + 1);
  const close = /^---[ \t]*$/m.exec(rest);
  return close ? rest.slice(0, close.index) : rest;
}
function shellLines(text) {
  const inline = lf(text).match(/!`[^`]*`/g) ?? [];
  const fenced = text.match(/^```!.*$[\s\S]*?^```/gm) ?? [];
  return JSON.stringify([...inline, ...fenced].sort());
}
function judgeClaudeAssetWrite(toolName, input, filePath, read = readOrNull, configDirs = []) {
  if (!EDITOR_TOOLS.has(toolName)) return PASS2;
  const kind = firstSpelling(filePath, assetKind, configDirs);
  if (kind === null) return PASS2;
  if (toolName === "NotebookEdit") return { block: true, reason: `a Claude Code ${kind} file cannot be edited as a notebook` };
  const current = lf(read(filePath) ?? "");
  const applied = resultingText(toolName, input, current);
  if (applied === null) return PASS2;
  if (applied.missed) return { block: true, reason: INEXACT_EDIT };
  const before = frontmatter(current);
  const after = frontmatter(applied.text);
  if (before !== after && [before, after].some((part) => /hooks|mcpservers|\\/i.test(part))) {
    return { block: true, reason: `this write would change the front matter of a Claude Code ${kind} where it names hooks or MCP servers, which run commands, or holds an escape that could spell them; that is the developer's own edit` };
  }
  if (shellLines(current) !== shellLines(applied.text)) {
    return { block: true, reason: `this write would add, change or remove a !\`command\` line in a Claude Code ${kind}, which runs before its text reaches the model; that is the developer's own edit` };
  }
  return PASS2;
}
function isAuditorDefinitionPath(path) {
  const parts = bareParts(path);
  if (parts[parts.length - 1] !== "rsct-auditor.md") return null;
  for (let i = 0; i < parts.length - 2; i++) if (parts[i] === ".claude" && parts[i + 1] === "agents") return true;
  return null;
}
function namesAuditor(text, kind) {
  return frontmatter(text).toLowerCase().includes("rsct-auditor") || kind === "agent" && declaresAuditor(text);
}
function judgeAuditorAssetWrite(toolName, input, filePath, auditorOn, read = readOrNull, configDirs = []) {
  if (!EDITOR_TOOLS.has(toolName)) return PASS2;
  const kind = firstSpelling(filePath, assetKind, configDirs);
  if (kind === null) return PASS2;
  const official = firstSpelling(filePath, isAuditorDefinitionPath, configDirs) === true;
  const current = lf(read(filePath) ?? "");
  const applied = resultingText(toolName, input, current);
  if (!official && !namesAuditor(current, kind) && !(applied !== null && namesAuditor(applied.text, kind))) return PASS2;
  if (!auditorOn()) return PASS2;
  return {
    block: true,
    reason: official ? "this write would change the definition of the rsct-auditor subagent while the auditor is on; that is the developer's own edit" : "this write would change a Claude Code agent, skill or command whose front matter names rsct-auditor while the auditor is on; that is the developer's own edit"
  };
}
function isClaudeSettingsFile(filePath, configDirs = []) {
  return anySpellingNames(filePath, namesSettingsFile, configDirs);
}
function applyEdit(applied, edit) {
  if (!edit || typeof edit !== "object") return applied;
  const e = edit;
  if (typeof e.old_string !== "string" || typeof e.new_string !== "string") return applied;
  const from = lf(e.old_string);
  const to = lf(e.new_string);
  const text = applied.text;
  if (from === "") return { text: text === "" ? to : text, missed: applied.missed || text !== "" };
  if (!text.includes(from)) return { text, missed: true };
  return { text: e.replace_all === true ? text.split(from).join(to) : text.replace(from, () => to), missed: applied.missed };
}
function lf(text) {
  return text.replace(/\r\n/g, "\n");
}
function resultingText(toolName, input, current) {
  if (toolName === "Write") return typeof input.content === "string" ? { text: input.content, missed: false } : null;
  if (toolName === "Edit") return applyEdit({ text: current, missed: false }, input);
  if (toolName === "MultiEdit") {
    if (!Array.isArray(input.edits)) return null;
    return input.edits.reduce((applied, edit) => applyEdit(applied, edit), { text: current, missed: false });
  }
  return null;
}
function addedText(toolName, input, filePath) {
  const current = lf(readOrNull(filePath) ?? "");
  const applied = resultingText(toolName, input, current);
  if (applied === null || applied.missed) {
    const edits = Array.isArray(input.edits) ? input.edits : [];
    return [input.content, input.new_string, input.new_source, ...edits.map((edit) => edit?.new_string)].filter((text) => typeof text === "string").join("\n");
  }
  const before = new Set(current.split("\n"));
  return lf(applied.text).split("\n").filter((line) => !before.has(line)).join("\n");
}
var INEXACT_EDIT = "this edit does not quote the file exactly, so the guard cannot tell what it would write; an edit of this file must match its text exactly";
function parseObject(text) {
  try {
    const parsed = JSON.parse(text.replace(/^﻿/, ""));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
function envEntries(json) {
  const env = json?.env;
  return env && typeof env === "object" && !Array.isArray(env) ? env : {};
}
function changedEnvKey(before, after) {
  const was = envEntries(before);
  const now = envEntries(after);
  for (const key of /* @__PURE__ */ new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (!Object.hasOwn(was, key) || !Object.hasOwn(now, key) || stable(was[key]) !== stable(now[key])) return key;
  }
  return null;
}
function markersIn(text) {
  return decodeUnicodeEscapes(text).replace(/\\\\/g, "/").replace(/\\/g, "/");
}
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
function rsctEntries(json) {
  const hooks = json.hooks;
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return [];
  const found = [];
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (!group || typeof group !== "object") continue;
      const g = group;
      if (!Array.isArray(g.hooks)) continue;
      for (const hook of g.hooks) {
        const command = hook && typeof hook === "object" ? hook.command : void 0;
        if (typeof command !== "string") continue;
        const marker = RSCT_HOOK_MARKERS.find((m) => markersIn(command).includes(m));
        if (marker !== void 0) found.push({ key: stable([event, g.matcher === void 0 || g.matcher === "" ? null : g.matcher, hook]), marker });
      }
    }
  }
  return found;
}
function holdsKeyRule(json) {
  const permissions = json?.permissions;
  if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) return false;
  const deny = permissions.deny;
  return Array.isArray(deny) && deny.includes(KEY_READ_RULE);
}
function hooksShape(hooks) {
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return stable(hooks);
  const shaped = {};
  for (const [event, groups] of Object.entries(hooks)) {
    shaped[event] = Array.isArray(groups) ? groups.map((group) => {
      if (!group || typeof group !== "object" || Array.isArray(group)) return group;
      const { matcher, ...rest } = group;
      return matcher === void 0 || matcher === "" ? rest : { matcher, ...rest };
    }) : groups;
  }
  return stable(shaped);
}
function changedRsctEntry(before, after) {
  const remaining = rsctEntries(after).map((e) => e.key);
  for (const entry of rsctEntries(before)) {
    const at = remaining.indexOf(entry.key);
    if (at === -1) return entry.marker;
    remaining.splice(at, 1);
  }
  return null;
}
var DATABASE_SWITCH_KEYS = ["database_guard", "database_test_guard"];
function remembers2(json) {
  const memory = json?.memory;
  return typeof memory === "object" && memory !== null && memory.enabled === true;
}
function judgeRsctConfigWrite(toolName, input, filePath, read = readOrNull) {
  if (!EDITOR_TOOLS.has(toolName)) return PASS2;
  if (!anySpellingNames(filePath, namesRsctConfig, [])) return PASS2;
  if (toolName === "NotebookEdit") return { block: true, reason: ".rsct.json cannot be edited as a notebook" };
  const current = lf(read(filePath) ?? "");
  const applied = resultingText(toolName, input, current);
  if (applied === null) return PASS2;
  if (applied.missed) return { block: true, reason: INEXACT_EDIT };
  const after = applied.text;
  const afterJson = parseObject(after);
  const beforeJson = parseObject(current);
  if (beforeJson !== null && afterJson === null || parseRsctConfigText(current).ok && !parseRsctConfigText(after).ok) {
    return { block: true, reason: "this write would leave a .rsct.json RSCT rejects (unparseable, or outside its schema), which switches every RSCT edit check off; that is the developer's own edit" };
  }
  if (afterJson !== null && stable((beforeJson ?? {}).audit) !== stable(afterJson.audit)) {
    return { block: true, reason: `this write would change where or whether RSCT keeps its audit log ("audit" in .rsct.json); that is the developer's own edit` };
  }
  if (remembers2(beforeJson) && !remembers2(afterJson)) {
    return { block: true, reason: `this write would switch the project memory off ("memory" in .rsct.json); that is the developer's own edit` };
  }
  const loosening = auditorLoosening(beforeJson, afterJson);
  if (loosening !== null) {
    return { block: true, reason: `this write would ${loosening} ("auditor" in .rsct.json); that is the developer's own edit` };
  }
  if (afterJson !== null && beforeJson !== null) {
    const before = notionAnchors(beforeJson.universe);
    const kept = new Set(notionAnchors(afterJson.universe).roots);
    const listOf = (universe) => stable(universe?.notion_roots);
    if (before.roots.some((root) => !kept.has(root)) || before.broken && listOf(beforeJson.universe) !== listOf(afterJson.universe)) {
      return { block: true, reason: `this write would take a Notion governance root out of "universe.notion_roots" in .rsct.json, or change a list there that RSCT cannot read; it tells RSCT which Notion pages the agent must not change, so that is the developer's own edit` };
    }
  }
  for (const key of DATABASE_SWITCH_KEYS) {
    const offAfter = afterJson ? afterJson[key] === false : new RegExp(`"${key}"\\s*:\\s*false`, "i").test(decodeUnicodeEscapes(after));
    const offBefore = beforeJson !== null && beforeJson[key] === false;
    if (offAfter && !offBefore) {
      return { block: true, reason: `this write would switch the database guard off ("${key}": false in .rsct.json); that is the developer's own edit` };
    }
  }
  return PASS2;
}
function judgeSettingsWrite(toolName, input, filePath, read = readOrNull, configDirs = []) {
  if (!EDITOR_TOOLS.has(toolName)) return PASS2;
  if (!isClaudeSettingsFile(filePath, configDirs)) return PASS2;
  if (toolName === "NotebookEdit") return { block: true, reason: "a Claude Code settings file cannot be edited as a notebook" };
  const current = lf(read(filePath) ?? "");
  const applied = resultingText(toolName, input, current);
  if (applied === null) return PASS2;
  if (applied.missed) return { block: true, reason: INEXACT_EDIT };
  const after = applied.text;
  const afterJson = parseObject(after);
  const beforeJson = parseObject(current);
  const decodedAfter = decodeUnicodeEscapes(after);
  const hooksOff = afterJson ? afterJson.disableAllHooks === true : /"disableAllHooks"\s*:\s*true/i.test(decodedAfter);
  if (hooksOff) {
    return { block: true, reason: `this write would switch every Claude Code hook off ("disableAllHooks": true); that is the developer's own edit` };
  }
  if (beforeJson && rsctEntries(beforeJson).length > 0) {
    if (!afterJson) {
      return {
        block: true,
        reason: "this write would leave a Claude Code settings file that holds RSCT hooks unreadable; that is the developer's own edit"
      };
    }
    const changed = changedRsctEntry(beforeJson, afterJson);
    if (changed !== null) {
      return {
        block: true,
        reason: `this write would change or remove the RSCT hook entry for ${basename(changed)}; that is the developer's own edit, or /rsct-setup and /rsct-uninstall`
      };
    }
  } else {
    const beforeMarkers = markersIn(current);
    const afterMarkers = markersIn(after);
    for (const marker of RSCT_HOOK_MARKERS) {
      if (beforeMarkers.includes(marker) && !afterMarkers.includes(marker)) {
        return {
          block: true,
          reason: `this write would remove the RSCT hook for ${basename(marker)}; removing an RSCT hook is the developer's own edit, or /rsct-uninstall`
        };
      }
    }
  }
  if (holdsKeyRule(beforeJson) && !holdsKeyRule(afterJson)) {
    return {
      block: true,
      reason: `this write would remove ${KEY_READ_RULE} from permissions.deny, or leave the file unreadable, and that rule keeps the agent out of the folder where RSCT keeps keys; that is the developer's own edit, or /rsct-uninstall`
    };
  }
  if (!afterJson) {
    if (/"env"\s*:/i.test(decodedAfter)) {
      return { block: true, reason: "this write would leave a Claude Code settings file unreadable with an env block in it; every env entry is the developer's own edit" };
    }
    const held = beforeJson !== null && ["hooks", ...COMMAND_KEYS].some((k) => Object.hasOwn(beforeJson, k));
    if (held || NAMED_KEYS.test(decodedAfter)) {
      return { block: true, reason: "this write would leave a Claude Code settings file unreadable where it holds or names hooks or a key that runs a command; that is the developer's own edit" };
    }
    return PASS2;
  }
  const envKey = changedEnvKey(beforeJson, afterJson);
  if (envKey !== null) {
    return { block: true, reason: `this write would add, change or remove env.${envKey} in a Claude Code settings file; every env entry is the developer's own edit` };
  }
  const was = beforeJson ?? {};
  if (hooksShape(was.hooks) !== hooksShape(afterJson.hooks)) {
    return { block: true, reason: "this write would add, change or remove a hook entry in a Claude Code settings file; hooks run commands, so that is the developer's own edit" };
  }
  const key = COMMAND_KEYS.find((k) => stable(was[k]) !== stable(afterJson[k]));
  if (key !== void 0) {
    return { block: true, reason: `this write would add, change or remove ${key} in a Claude Code settings file; it runs a command or loads code, so that is the developer's own edit` };
  }
  return PASS2;
}

// src/lib/edit-scope-hook.ts
function samePath(a, b) {
  return pathComponents(canonicalPath(a)).join("/") === pathComponents(canonicalPath(b)).join("/");
}
function endsWithAuditPath(absolute, configured) {
  const normalized = posix.normalize(configured.replace(/\\/g, "/"));
  if (normalized === ".." || normalized.startsWith("../")) return false;
  const tail = pathComponents(normalized).filter((c) => c.length > 0);
  const parts = pathComponents(canonicalPath(absolute));
  return tail.length > 0 && parts.length >= tail.length && tail.every((c, i) => parts[parts.length - tail.length + i] === c);
}
function configFolders(env, cwd2) {
  const value = env.CLAUDE_CONFIG_DIR ?? "";
  if (value === "") return [];
  const forms = /^~(?=$|[\\/])/.test(value) ? [value, join(homedir(), value.slice(1))] : [value];
  const bases = [cwd2, env.CLAUDE_PROJECT_DIR].filter((b) => typeof b === "string" && b.length > 0);
  return [...new Set(forms.flatMap((form) => isAbsolute(form) ? [resolve(form)] : bases.map((b) => resolve(b, form))))];
}
function decide(rawStdin, env, cwd2, evaluate = evaluateEditGuard) {
  try {
    const trimmed = rawStdin.trim();
    if (!trimmed) return { exitCode: 0, message: null };
    let payload;
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== "object") return { exitCode: 0, message: null };
      payload = parsed;
    } catch {
      return { exitCode: 0, message: null };
    }
    const toolInput = payload.tool_input && typeof payload.tool_input === "object" ? payload.tool_input : {};
    const paths = [toolInput.file_path, toolInput.notebook_path].filter(
      (value) => typeof value === "string" && value.length > 0
    );
    if (paths.length === 0) return { exitCode: 0, message: null };
    const cwdForResolve = typeof payload.cwd === "string" && payload.cwd.length > 0 ? payload.cwd : cwd2;
    const toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
    const absolutes = paths.map((filePath) => isAbsolute(filePath) ? filePath : resolve(cwdForResolve, filePath));
    const configDirs = configFolders(env, cwdForResolve);
    for (const absolute of absolutes) {
      const guarded = judgeProtectedPath(absolute);
      if (guarded.block) return { exitCode: 2, message: `[rsct] Edit blocked (protected_path): ${guarded.reason}` };
      const configFile = judgeClaudeConfigFile(toolName, absolute, configDirs);
      if (configFile.block) return { exitCode: 2, message: `[rsct] Edit blocked (claude_settings): ${configFile.reason}` };
      const settingsWrite = judgeSettingsWrite(toolName, toolInput, absolute, void 0, configDirs);
      if (settingsWrite.block) return { exitCode: 2, message: `[rsct] Edit blocked (claude_settings): ${settingsWrite.reason}` };
      const configWrite = judgeRsctConfigWrite(toolName, toolInput, absolute);
      if (configWrite.block) return { exitCode: 2, message: `[rsct] Edit blocked (rsct_config): ${configWrite.reason}` };
      const asset = judgeClaudeAssetWrite(toolName, toolInput, absolute, void 0, configDirs);
      if (asset.block) return { exitCode: 2, message: `[rsct] Edit blocked (claude_settings): ${asset.reason}` };
      const auditorAsset = judgeAuditorAssetWrite(toolName, toolInput, absolute, () => effectiveAuditor(resolveProjectRootFromArgs({ argv: [], env, cwd: cwdForResolve })).enabled, void 0, configDirs);
      if (auditorAsset.block) return { exitCode: 2, message: `[rsct] Edit blocked (claude_settings): ${auditorAsset.reason}` };
    }
    const projectRoot = resolveProjectRootFromArgs({ argv: [], env, cwd: cwdForResolve });
    const resolution2 = resolveProjectRoot(projectRoot);
    const configuredAudit = resolution2.config?.audit?.path;
    if (configuredAudit !== void 0) {
      const decision2 = decideAuditPath(resolution2.root, resolution2.config?.audit);
      const touched = decision2.anchor === "unavailable" ? (absolute) => endsWithAuditPath(absolute, configuredAudit) : (absolute) => samePath(absolute, decision2.path);
      if (absolutes.some(touched)) {
        return { exitCode: 2, message: "[rsct] Edit blocked (protected_path): this write would change RSCT's audit log; that is the developer's own edit" };
      }
    }
    for (const filePath of paths) {
      const guard = evaluate({
        projectRoot: resolution2.root,
        rsctInstalled: resolution2.rsct_installed,
        filePath,
        cwd: cwdForResolve
      });
      if (guard.decision === "block") {
        return { exitCode: 2, message: `[rsct] Edit blocked (${guard.status}): ${guard.reason}` };
      }
    }
    const call = { mode: payload.permission_mode, transcript: payload.transcript_path };
    return askBeforeMemoryEdit(absolutes, projectRoot, cwdForResolve, call, (file) => addedText(toolName, toolInput, file)) ?? { exitCode: 0, message: null };
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return {
      exitCode: 2,
      message: `[rsct] Edit blocked (guard_failed): the edit-scope guard failed (${why}), so the edit did not run. STOP and tell the developer: they can make the edit themselves. If every edit is refused, they repair the guard: in their own editor, remove the entry that runs edit-scope-guard.js from .claude/settings.json or .claude/settings.local.json, then run /rsct-setup again.`
    };
  }
}

// src/scripts/edit-scope-guard.ts
function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}
var decision = inCallScope(() => decide(readStdin(), process.env, process.cwd()));
if (decision.ask !== void 0) writeSync(1, `${askOutput(decision.ask)}
`);
if (decision.message) process.stderr.write(`${decision.message}
`);
process.exit(decision.exitCode);
//# sourceMappingURL=edit-scope-guard.js.map
//# sourceMappingURL=edit-scope-guard.js.map