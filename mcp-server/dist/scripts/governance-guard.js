#!/usr/bin/env node
import { createRequire } from 'module';
import { readFileSync, existsSync, readdirSync, realpathSync, statSync, lstatSync, openSync, constants, fstatSync, readSync, closeSync, renameSync, appendFileSync, mkdirSync, writeFileSync, copyFileSync } from 'fs';
import { randomUUID, randomBytes } from 'crypto';
import { isAbsolute, resolve, join, dirname, relative, basename, win32, posix, sep, delimiter } from 'path';
import { AsyncLocalStorage } from 'async_hooks';
import { execFileSync, spawnSync } from 'child_process';
import 'string_decoder';
import { homedir } from 'os';
import 'http';
import https from 'https';
import tls from 'tls';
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
function spawnGitSyncBuffer(args, options) {
  return spawnSync("git", gitChildArgs(args), { ...options, env: gitChildEnv(options.env) });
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
  const said2 = firstLine(fatal ?? res.stderr);
  if (said2.length > 0) return said2;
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

// src/lib/dialog-text.ts
var SPEC_LABEL_LIMIT = 200;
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
  const said2 = failure.said === null ? "" : ` \u2014 git said: "${failure.said}"`;
  return `git could not confirm which repository this folder belongs to: ${failureWords(failure)}${said2}`;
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
function readableAuditPath(projectRoot, config) {
  const decision = decideAuditPath(projectRoot, config);
  return decision.anchor === "unavailable" ? null : decision.path;
}
function appendAuditEntry(projectRoot, entry, config) {
  if (config?.enabled === false) {
    return { ok: false, reason: "disabled" };
  }
  const decision = decideAuditPath(projectRoot, config);
  const path = decision.path;
  try {
    ensureParentDir(path);
    const origin = config?.stamp_origin === true ? auditOrigin(projectRoot) : null;
    const stamped = { ...entry, ...decision.anchor === "unavailable" && { anchor_unconfirmed: true }, ...origin !== null && { origin }, ts: (/* @__PURE__ */ new Date()).toISOString() };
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
var NOTION_KEY_SHAPE = /^(?:ntn|secret)_[A-Za-z0-9]{40,}$/;
var NOTION_KINDS = ["page", "database", "data_source", "row", "block"];
var MAX_KEY_BYTES = 1024;
var MAX_IDS_BYTES = 8 * 1024 * 1024;
var RENAME_TRIES = 6;
function notionHome() {
  return homedir();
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
function notionKeyDir(home = notionHome()) {
  return join(home, ".rsct", "keys", "notion");
}
function notionKeyPath(rootId, home = notionHome()) {
  return join(notionKeyDir(home), checkedId(rootId));
}
function notionIdsPath(rootId, home = notionHome()) {
  return join(notionKeyDir(home), `${checkedId(rootId)}.ids.json`);
}
function checkedId(rootId) {
  if (!/^[0-9a-f]{32}$/.test(rootId)) throw new Error("a Notion id must be 32 lowercase hex digits");
  return rootId;
}
function errorCode(err) {
  const code = err?.code;
  return typeof code === "string" ? code : "unknown error";
}
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function readRegular(path, max) {
  let info;
  try {
    info = lstatSync(path);
  } catch (err) {
    return errorCode(err) === "ENOENT" ? { kind: "absent" } : { kind: "unreadable", reason: errorCode(err) };
  }
  if (!info.isFile()) return { kind: "unreadable", reason: "not a regular file" };
  if (info.size > max) return { kind: "too_large" };
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (err) {
    return { kind: "unreadable", reason: errorCode(err) };
  }
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) return { kind: "unreadable", reason: "not a regular file" };
    if (opened.size > max) return { kind: "too_large" };
    const buf = Buffer.alloc(opened.size);
    let read = 0;
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, read);
      if (n === 0) break;
      read += n;
    }
    return { kind: "text", text: buf.subarray(0, read).toString("utf8") };
  } catch (err) {
    return { kind: "unreadable", reason: errorCode(err) };
  } finally {
    closeSync(fd);
  }
}
function readNotionKey(rootId, home = notionHome()) {
  const path = notionKeyPath(rootId, home);
  const read = readRegular(path, MAX_KEY_BYTES);
  if (read.kind === "absent") return { kind: "absent", path };
  if (read.kind === "unreadable") return { kind: "unreadable", path, reason: read.reason };
  if (read.kind === "too_large") return { kind: "invalid", path };
  const key = read.text.replace(/^\uFEFF/, "").trim();
  return NOTION_KEY_SHAPE.test(key) ? { kind: "key", key, path } : { kind: "invalid", path };
}
function renameWithRetry(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const code = errorCode(err);
      if (attempt >= RENAME_TRIES || !(code === "EPERM" || code === "EBUSY" || code === "EACCES")) throw err;
      sleepSync(25 * attempt);
    }
  }
}
function parseStoredIds(text, rootId) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw;
  if (r.format !== 1 || r.root !== rootId) return null;
  if (r.ids === null || typeof r.ids !== "object" || Array.isArray(r.ids)) return null;
  const ids = {};
  for (const [id, value] of Object.entries(r.ids)) {
    if (!/^[0-9a-f]{32}$/.test(id) || value === null || typeof value !== "object") return null;
    const v = value;
    if (!NOTION_KINDS.includes(v.kind) || !Number.isInteger(v.missed) || v.missed < 0) return null;
    ids[id] = { kind: v.kind, missed: v.missed };
  }
  if (!(rootId in ids)) return null;
  const stamp = (v) => v === null ? null : typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : void 0;
  const last = stamp(r.last_complete_walk);
  const updated = stamp(r.updated_at);
  if (last === void 0 || updated === void 0 || updated === null) return null;
  if (!(r.digest === null || typeof r.digest === "string" && /^[0-9a-f]{64}$/.test(r.digest))) return null;
  const parents = r.root_parents === void 0 ? [] : r.root_parents;
  if (!Array.isArray(parents) || !parents.every((p) => typeof p === "string" && /^[0-9a-f]{32}$/.test(p))) return null;
  return { format: 1, root: rootId, ids, last_complete_walk: last, digest: r.digest, root_parents: parents, updated_at: updated };
}
function moveAside(path) {
  const aside = `${path}.corrupt-${Date.now()}-${randomBytes(3).toString("hex")}`;
  try {
    renameWithRetry(path, aside);
    return aside;
  } catch {
    return null;
  }
}
function readStoredIds(rootId, home = notionHome(), moveCorrupt = true) {
  const path = notionIdsPath(rootId, home);
  const read = readRegular(path, MAX_IDS_BYTES);
  if (read.kind === "absent") return { kind: "none", path };
  if (read.kind === "text") {
    const record = parseStoredIds(read.text, rootId);
    if (record !== null) return { kind: "ok", path, record };
  }
  if (read.kind === "unreadable" || !moveCorrupt) return { kind: "corrupt", path, movedTo: null };
  return { kind: "corrupt", path, movedTo: moveAside(path) };
}

// src/lib/universe.ts
var MAX_UNIVERSE_JSON_BYTES = 1e6;
process.platform === "win32" || process.platform === "darwin";
function isUniverseDir(dir) {
  try {
    return statSync(dir).isDirectory() && existsSync(join(dir, ".universe.json"));
  } catch {
    return false;
  }
}
function normalizeOrg(org) {
  return org ? org.replace(/-\d*$/, "") : null;
}
function universeCandidates(projectRoot, basenames, home, includeOrgBlind) {
  const candidates = [];
  for (const b of basenames) candidates.push(resolve(projectRoot, "..", `${b}-universe`));
  candidates.push(resolve(projectRoot, "..", "universe"));
  for (const sub of ["projetos", "projects", "dev", "workspace"]) {
    for (const b of basenames) candidates.push(join(home, sub, `${b}-universe`));
  }
  return candidates;
}
function resolveUniverseRoot(config, projectRoot, opts = {}) {
  const uni = config?.universe;
  const home = opts.home ?? process.env.HOME ?? homedir();
  if (uni?.local && uni.local.trim().length > 0) {
    const local = isAbsolute(uni.local) ? uni.local : resolve(projectRoot, uni.local);
    return isUniverseDir(local) ? { kind: "found", path: local } : { kind: "configured-missing", path: local };
  }
  const name = uni?.name ?? null;
  const org = config?.app?.org ?? null;
  const inferred = normalizeOrg(org);
  const basenames = [...new Set([name, inferred, org].filter((x) => !!x))];
  const candidates = universeCandidates(projectRoot, basenames, home);
  for (const c of candidates) {
    if (c && isUniverseDir(c)) return { kind: "found", path: c };
  }
  return { kind: "none" };
}

// src/lib/contract-facts.ts
var UNIVERSE_BASELINE_EVENT = "universe.baseline";
var UNIVERSE_DEFAULT_REF = "refs/rsct/default";
var PIECE = 120;
function shortPath(path) {
  return specLabel(path.replace(/\\/g, "/"), PIECE);
}
function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function str(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}
function configFacts(text, where, dir, written) {
  if (text === null) return null;
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return { where, dir, written, mode: null, app: null, org: null, universeName: null, universeLocal: null, universeRemote: null, notionRoots: [], notionRootsBroken: text.includes("notion_roots") };
  }
  const o = asObject(parsed);
  const anchors = notionAnchors(o.universe);
  return {
    where,
    dir,
    written,
    mode: str(asObject(o.topology).mode),
    app: str(asObject(o.app).name),
    org: str(asObject(o.app).org),
    universeName: str(asObject(o.universe).name),
    universeLocal: str(asObject(o.universe).local),
    universeRemote: str(asObject(o.universe).remote),
    notionRoots: anchors.roots,
    notionRootsBroken: anchors.broken
  };
}
function git(executor, cwd2, args) {
  const r = executor(cwd2, args);
  return r.ok ? r.stdout : null;
}
function blobAt(executor, cwd2, rev, path) {
  const listed = executor(cwd2, ["ls-tree", "-z", rev, "--", path]);
  if (!listed.ok) return { state: "failed" };
  const entry = listed.stdout.split("\0").find((e) => e.length > 0);
  if (entry === void 0) return { state: "missing" };
  const sha = /^\d+ blob ([0-9a-f]{40,64})\t/.exec(entry)?.[1];
  if (sha === void 0) return { state: "missing" };
  const blob = executor(cwd2, ["cat-file", "blob", sha]);
  return blob.ok ? { state: "present", text: blob.stdout } : { state: "failed" };
}
function readConfigSources(projectRoot, config, executor) {
  const top = git(executor, projectRoot, ["rev-parse", "--show-toplevel"])?.trim() || null;
  const root = canonicalPath(resolve(projectRoot));
  const topDir = top !== null ? canonicalPath(resolve(top)) : root;
  const dirs = [];
  let current = root;
  let written = resolve(projectRoot);
  for (; ; ) {
    dirs.push({ dir: current, written });
    if (rootKey(current) === rootKey(topDir)) break;
    const up = dirname(current);
    if (up === current) break;
    current = up;
    const writtenUp = dirname(written);
    written = rootKey(writtenUp) === rootKey(up) ? writtenUp : up;
  }
  const sources = [];
  for (const { dir, written: writtenDir } of dirs) {
    const file = join(dir, ".rsct.json");
    let working = null;
    try {
      working = existsSync(file) ? readFileSync(file, "utf8") : null;
    } catch {
      working = null;
    }
    const fromWorking = configFacts(working, `${shortPath(relative(topDir, file) || ".rsct.json")} (working tree)`, dir, writtenDir);
    if (fromWorking !== null) sources.push(fromWorking);
    if (top !== null) {
      const rel = relative(topDir, file).replace(/\\/g, "/");
      const blob = blobAt(executor, topDir, "HEAD", rel);
      if (blob.state === "present") {
        const fromHead = configFacts(blob.text, `${shortPath(rel)} (HEAD)`, dir, writtenDir);
        if (fromHead !== null) sources.push(fromHead);
      }
    }
  }
  if (sources.length === 0 && config !== null) {
    sources.push({
      where: ".rsct.json",
      dir: root,
      written: resolve(projectRoot),
      mode: config.topology?.mode ?? null,
      app: config.app?.name ?? null,
      org: config.app?.org ?? null,
      universeName: config.universe?.name ?? null,
      universeLocal: config.universe?.local ?? null,
      universeRemote: str(asObject(config.universe).remote),
      notionRoots: [],
      notionRootsBroken: false
    });
  }
  return sources;
}
var CASE_BLIND = process.platform === "win32" || process.platform === "darwin";
function rootKey(path) {
  const key = canonicalPath(path).replace(/\\/g, "/").replace(/\/+$/, "");
  return CASE_BLIND ? key.toLowerCase() : key;
}
function scopeRecord(value) {
  const o = asObject(value);
  if (typeof o.mode !== "boolean" || !Array.isArray(o.apps) || !Array.isArray(o.roots)) return null;
  const apps = o.apps.filter((a) => typeof a === "string");
  const roots = [];
  for (const r of o.roots) {
    const root = asObject(r);
    if (typeof root.path !== "string") return null;
    const id = (v) => typeof v === "string" ? v : null;
    const contracts = {};
    for (const [k, v] of Object.entries(asObject(root.contracts))) if (typeof v === "string") contracts[k] = v;
    roots.push({ path: root.path, branch: id(root.branch), head: id(root.head), upstream_ref: id(root.upstream_ref), upstream: id(root.upstream), default_branch: id(root.default_branch), contracts });
  }
  return { mode: o.mode, apps, roots };
}
function newestUniverseEntry(projectRoot, wanted, auditConfig) {
  let raw = "";
  try {
    const path = readableAuditPath(projectRoot, auditConfig);
    if (path !== null && existsSync(path)) raw = readFileSync(path, "utf8");
  } catch {
    raw = "";
  }
  let newest = null;
  for (const line of raw.split("\n")) {
    if (!line.includes("universe.")) continue;
    try {
      const entry = asObject(JSON.parse(line.replace(/\r$/, "")));
      if (wanted(entry.event)) newest = entry;
    } catch {
      continue;
    }
  }
  return newest;
}
function readBaseline(projectRoot, auditConfig) {
  const entry = newestUniverseEntry(projectRoot, (event) => event === UNIVERSE_BASELINE_EVENT, auditConfig);
  const scopes = {};
  for (const [key, value] of Object.entries(asObject(entry?.scopes))) {
    const scope2 = scopeRecord(value);
    if (scope2 !== null) scopes[key] = scope2;
  }
  return { scopes, at: str(entry?.ts) };
}
function universeRoots(sources, recorded, home) {
  const roots = /* @__PURE__ */ new Map();
  const fromReal = /* @__PURE__ */ new Map();
  const fromWritten = /* @__PURE__ */ new Map();
  const namedBy = /* @__PURE__ */ new Map();
  for (const s of sources) {
    const mini = { app: { name: s.app ?? "", org: s.org ?? "" }, universe: { name: s.universeName ?? void 0, local: s.universeLocal ?? void 0 } };
    for (const [dir, into] of [[s.dir, fromReal], [s.written, fromWritten]]) {
      const found = resolveUniverseRoot(mini, dir, home !== void 0 ? { home } : {});
      if (found.kind !== "found") continue;
      const key = rootKey(found.path);
      roots.set(key, found.path);
      into.set(key, found.path);
      namedBy.set(key, [.../* @__PURE__ */ new Set([...namedBy.get(key) ?? [], s.dir])]);
    }
  }
  for (const r of recorded?.roots ?? []) {
    if (!roots.has(rootKey(r.path)) && isUniverseDir(r.path)) roots.set(rootKey(r.path), r.path);
  }
  return { roots, fromReal, fromWritten, namedBy };
}
function contractUniverses(args) {
  const sources = readConfigSources(args.projectRoot, args.config, args.executor);
  const recorded = readBaseline(args.projectRoot, args.config?.audit).scopes[rootKey(args.projectRoot)];
  const { roots, namedBy } = universeRoots(sources, recorded, args.home);
  return {
    multiRepo: sources.some((s) => s.mode === "multi-repo"),
    roots: [...roots.values()],
    namedBy,
    remotes: [...new Set(sources.map((s) => s.universeRemote).filter((r) => r !== null))],
    notionRoots: [...new Set(sources.flatMap((s) => s.notionRoots))],
    notionRootsBroken: sources.some((s) => s.notionRootsBroken)
  };
}

// src/lib/governance-guard.ts
var NOTION_CONNECTOR_PREFIX = "mcp__claude_ai_Notion__";
var NOTION_CONNECTOR_SOURCE = "claudeai";
var CONNECTOR_READS = /* @__PURE__ */ new Set([
  "notion-calendar-list-calendar-resources",
  "notion-calendar-list-calendars",
  "notion-calendar-list-contacts",
  "notion-calendar-list-coworkers-events",
  "notion-calendar-list-events",
  "notion-download-attachment",
  "notion-download-skill",
  "notion-fetch",
  "notion-get-async-task",
  "notion-get-comments",
  "notion-get-context",
  "notion-get-enabled-skills",
  "notion-get-file-content",
  "notion-get-file-download-urls",
  "notion-get-groups",
  "notion-get-self",
  "notion-get-setup-guide",
  "notion-get-sidebar-tabs",
  "notion-get-suggested-edit",
  "notion-get-teams",
  "notion-get-tool-access",
  "notion-get-users",
  "notion-get-version-changes",
  "notion-list-page-backlinks",
  "notion-list-pages",
  "notion-memory-search",
  "notion-query-data-sources",
  "notion-search",
  "notion-view-version"
]);
var CONNECTOR_PERSONAL = /* @__PURE__ */ new Set([
  "notion-calendar-cancel-events",
  "notion-calendar-create-events",
  "notion-calendar-update-events",
  "notion-complete-mcp-setup",
  "notion-create-attachment",
  "notion-create-file-upload",
  "notion-update-page-favorites",
  "notion-update-sidebar-tabs",
  "notion-update-skill-settings"
]);
var FREE_TEXT_KEYS = /* @__PURE__ */ new Set([
  "anchor",
  "comment",
  "content",
  "context",
  "customName",
  "description",
  "emoji",
  "eventSummary",
  "filename",
  "icon",
  "intent",
  "label",
  "location",
  "markdown",
  "name",
  "new_str",
  "new_text",
  "old_str",
  "old_text",
  "query",
  "rich_text",
  "selection_with_ellipsis",
  "summary",
  "title"
]);
var IGNORED_KEYS = /* @__PURE__ */ new Set([
  "accountId",
  "calendarEvent",
  "calendarId",
  "cursor",
  "eventId",
  "file_upload",
  "file_upload_id",
  "file_upload_ids",
  "source_file_id",
  "task_id",
  "teamspace_id",
  "teamspace_ids",
  "template_id",
  "workspace"
]);
var INDIRECT_KEYS = /* @__PURE__ */ new Map([
  ["comment_id", "a comment"],
  ["reply_to_comment_id", "a comment"],
  ["discussion_id", "a discussion"],
  ["view_id", "a view"],
  ["dashboard_view_id", "a view"],
  ["viewId", "a view"],
  ["viewUrl", "a view"],
  ["folder_id", "a folder"],
  ["suggested_edit_url", "a suggested edit"],
  ["upload_token", "an upload"]
]);
var TARGET_KEYS = /* @__PURE__ */ new Set([
  "data_source_id",
  "databaseUrl",
  "database_id",
  "database_ids",
  "meetingNote",
  "page",
  "page_id",
  "page_ids",
  "page_or_database_ids",
  "page_url",
  "parent_page_id",
  "url"
]);
var JUDGED_BY_PAGE = /* @__PURE__ */ new Map([
  ["notion-create-comment", /* @__PURE__ */ new Set(["discussion_id", "reply_to_comment_id"])],
  ["notion-upload-skill", /* @__PURE__ */ new Set(["upload_token"])]
]);
var CREATES_WITHOUT_PARENT = /* @__PURE__ */ new Set(["notion-create-pages", "notion-create-database"]);
var ROOT_PARENT_DESTRUCTIVE = /* @__PURE__ */ new Map([
  ["notion-delete-pages", /* @__PURE__ */ new Set(["page_ids"])],
  ["notion-delete-databases", /* @__PURE__ */ new Set(["database_ids"])],
  ["notion-move-pages", /* @__PURE__ */ new Set(["page_or_database_ids"])],
  ["notion-restore-version", /* @__PURE__ */ new Set(["page"])],
  ["notion-update-data-source", /* @__PURE__ */ new Set(["data_source_id"])],
  ["notion-update-page", /* @__PURE__ */ new Set(["page_id"])]
]);
var DELETES_ONLY_WITH_FLAG = /* @__PURE__ */ new Set(["notion-update-data-source", "notion-update-page"]);
var DELETING_FLAGS = ["allow_deleting_content", "in_trash"];
var ID = /(view:\/\/|[?&]v=)?(?<![0-9A-Fa-f])([0-9A-Fa-f]{8}-?[0-9A-Fa-f]{4}-?[0-9A-Fa-f]{4}-?[0-9A-Fa-f]{4}-?[0-9A-Fa-f]{12})(?![0-9A-Fa-f])/g;
var TAG_OPEN = /<([a-z][a-z0-9_-]*)/gi;
var TAG_ATTRIBUTE = /\s*(?:([a-z][a-z0-9_-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?|[^\s<>a-z])/iy;
var LINK_ATTRIBUTES = /* @__PURE__ */ new Set(["url", "data-source-url", "view-url"]);
var TEXT_TAG = /^(?:mention(?:-.*)?|link-preview)$/;
var ENTITY_TAGS = /* @__PURE__ */ new Set(["page", "database", "synced-block", "synced-block-reference"]);
function classifyTool(name, source) {
  const prefixed = name.startsWith(NOTION_CONNECTOR_PREFIX);
  const connector = prefixed && source === NOTION_CONNECTOR_SOURCE;
  const short = prefixed ? name.slice(NOTION_CONNECTOR_PREFIX.length) : name;
  if (!connector) return { cls: "write", connector: false, short, prefixWithoutSource: prefixed && (source === void 0 || source === null) };
  if (CONNECTOR_READS.has(short)) return { cls: "read", connector: true, short, prefixWithoutSource: false };
  if (CONNECTOR_PERSONAL.has(short)) return { cls: "personal", connector: true, short, prefixWithoutSource: false };
  return { cls: "write", connector: true, short, prefixWithoutSource: false };
}
function tokens(text) {
  const out = [];
  for (const m of text.matchAll(ID)) {
    const hex = m[2].replace(/-/g, "").toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(hex)) continue;
    out.push({ id: hex, view: m[1] !== void 0 });
  }
  const plain = out.filter((t) => !t.view);
  return plain.length > 0 ? plain : out;
}
function tagLinks(text) {
  const links = [];
  for (const open of text.matchAll(TAG_OPEN)) {
    const tag = open[1].toLowerCase().replace(/_/g, "-");
    if (TEXT_TAG.test(tag)) continue;
    const urls = [];
    TAG_ATTRIBUTE.lastIndex = open.index + open[0].length;
    for (let m = TAG_ATTRIBUTE.exec(text); m !== null; m = TAG_ATTRIBUTE.exec(text)) {
      const value = m[2] ?? m[3] ?? m[4];
      if (m[1] !== void 0 && value !== void 0 && LINK_ATTRIBUTES.has(m[1].toLowerCase())) urls.push(value);
    }
    if (urls.length > 0) links.push({ tag, urls });
  }
  return links;
}
function analyzeInput(kind, input) {
  const analysis = { targets: [], aside: [], cantTell: [], noParentCreate: false };
  const judgedByPage = kind.connector ? JUDGED_BY_PAGE.get(kind.short) ?? /* @__PURE__ */ new Set() : /* @__PURE__ */ new Set();
  const seen = /* @__PURE__ */ new Set();
  const addTarget = (t, key) => {
    const mark = `${key} ${t.id}`;
    if (seen.has(mark)) return;
    seen.add(mark);
    analysis.targets.push({ id: t.id, key });
  };
  const cannot = (why) => {
    if (!analysis.cantTell.includes(why)) analysis.cantTell.push(why);
  };
  const fromValue = (text, key, known) => {
    const found = tokens(text);
    if (found.length === 0) {
      if (known) cannot(`its "${key}" does not hold a Notion id or link RSCT can read`);
      return;
    }
    if (found.every((t) => t.view)) {
      cannot("it names a Notion view, and RSCT cannot tell which database a view belongs to");
      return;
    }
    for (const t of found) addTarget(t, key);
  };
  const fromText = (text, key) => {
    for (const link of tagLinks(text)) {
      if (link.tag === "folder") {
        cannot("it names a folder, and RSCT cannot tell which page a folder belongs to");
        continue;
      }
      const read = link.urls.map((url) => ({ url, view: tokens(url)[0]?.view }));
      const named = read.some((r) => r.view === false);
      for (const r of read) if (!named || r.view !== true) fromValue(r.url, key, ENTITY_TAGS.has(link.tag));
    }
  };
  const walk = (value, at) => {
    if (typeof value === "string") {
      if (at.inText) {
        fromText(value, at.key);
        return;
      }
      const known = !at.inProperties && (TARGET_KEYS.has(at.key) || (at.parentKey === "parent" || at.parentKey === "new_parent") && /_id$/.test(at.key));
      fromValue(value, at.key, known);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item, { ...at, names: false });
      return;
    }
    if (value === null || typeof value !== "object") return;
    for (const [k, v] of Object.entries(value)) {
      if (at.names) {
        walk(v, { key: k, parentKey: at.key, inProperties: true, names: false, inText: false });
        continue;
      }
      if (IGNORED_KEYS.has(k)) {
        if (!kind.connector) for (const t of tokens(JSON.stringify(v) ?? "")) analysis.aside.push({ id: t.id, key: k });
        continue;
      }
      if (!at.inProperties && judgedByPage.has(k)) continue;
      const indirect = INDIRECT_KEYS.get(k);
      if (indirect !== void 0) {
        const discussion = typeof v === "string" && /^discussion:\/\//.test(v) ? tokens(v) : [];
        if (k === "discussion_id" && discussion.length > 1) {
          for (const t of discussion) addTarget(t, k);
          continue;
        }
        if (v !== void 0 && v !== null) cannot(`it names ${indirect}, and RSCT cannot tell which page ${indirect} belongs to`);
        continue;
      }
      const entering = !at.inProperties && k === "properties";
      const text = !at.inProperties && !entering && kind.connector && (at.inText || FREE_TEXT_KEYS.has(k));
      walk(v, { key: k, parentKey: at.key, inProperties: at.inProperties || entering, names: entering, inText: text });
    }
  };
  walk(input, { key: "", parentKey: "", inProperties: false, names: false, inText: false });
  if (kind.connector && kind.short === "notion-create-meeting-note") {
    if (input.calendarEvent !== void 0 && input.calendarEvent !== null) cannot("a meeting note tied to a calendar event is filed where that event's notes go, which RSCT cannot see");
    else if (input.parent === void 0 || input.parent === null) cannot("a meeting note without a parent goes to the default meetings database, which RSCT cannot see");
  }
  if (kind.connector && CREATES_WITHOUT_PARENT.has(kind.short)) {
    const parent = input.parent;
    const teamspace = parent !== null && typeof parent === "object" && typeof parent.teamspace_id === "string";
    analysis.noParentCreate = parent === void 0 || parent === null || parent === "memory" || teamspace;
  }
  return analysis;
}
function rootParentHits(kind, input, analysis, rootParents) {
  if (rootParents.size === 0) return [];
  const hits = (keys2) => [...new Set([...analysis.targets, ...analysis.aside].filter((t) => (keys2 === null || keys2.has(t.key)) && rootParents.has(t.id)).map((t) => t.id))];
  if (!kind.connector) return hits(null);
  const keys = ROOT_PARENT_DESTRUCTIVE.get(kind.short);
  if (keys === void 0) return [];
  if (DELETES_ONLY_WITH_FLAG.has(kind.short) && DELETING_FLAGS.every((flag) => input[flag] === void 0 || input[flag] === false)) return [];
  return hits(keys);
}
function knownGovernance(id, known) {
  if (known.roots.has(id)) return id;
  return known.listed.get(id) ?? null;
}
var MAX_URL = 2e3;
var NOTION_HOSTS = /* @__PURE__ */ new Set(["app.notion.com", "notion.so", "www.notion.so"]);
var GOVERNANCE_GIT_TIMEOUT_MS = 1e4;
var GOVERNANCE_GIT_MAX_BUFFER = 8 * 1024 * 1024;
var GOVERNANCE_GIT_OPTIONS = ["-c", "core.askPass=", "-c", "credential.helper=", "-c", "credential.interactive=never"];
var SAID_MAX = 200;
var FILE = ".universe.json";
var NOT_JSON = "the file is not valid JSON";
var SCRUBBED_ENV = /* @__PURE__ */ new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_INDEX_FILE",
  "GIT_NAMESPACE",
  "GIT_GRAFT_FILE",
  "GIT_SHALLOW_FILE",
  "GIT_REPLACE_REF_BASE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_PREFIX",
  "GIT_CONFIG",
  "GIT_ASKPASS",
  "SSH_ASKPASS"
]);
var HIDDEN_IN_MESSAGE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
var UNIVERSE_SETTING = { source: "universe", url: null, root: null, problem: null, saysNotion: false, fileLevel: false };
function governanceGitEnv(base, ceiling, platform = process.platform) {
  const windows = platform === "win32";
  const userCeiling = windows ? Object.entries(base).find(([name]) => name.toUpperCase() === "GIT_CEILING_DIRECTORIES")?.[1] : base.GIT_CEILING_DIRECTORIES;
  const delimiter2 = (windows ? win32 : posix).delimiter;
  const pinned = {
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    SSH_ASKPASS_REQUIRE: "never",
    GIT_NO_LAZY_FETCH: "1",
    LC_ALL: "C",
    ...ceiling === null ? {} : { GIT_CEILING_DIRECTORIES: userCeiling ? `${ceiling}${delimiter2}${userCeiling}` : ceiling }
  };
  const env = { ...base };
  for (const name of Object.keys(env)) {
    const upper = name.toUpperCase();
    if (SCRUBBED_ENV.has(upper) || upper !== name && upper in pinned) delete env[name];
  }
  return { ...env, ...pinned };
}
function runGovernanceGit(cwd2, args, input, ceiling, maxBuffer = GOVERNANCE_GIT_MAX_BUFFER) {
  const r = spawnGitSyncBuffer([...GOVERNANCE_GIT_OPTIONS, ...args], {
    cwd: cwd2,
    input,
    env: governanceGitEnv(process.env, ceiling),
    stdio: ["pipe", "pipe", "pipe"],
    timeout: GOVERNANCE_GIT_TIMEOUT_MS,
    maxBuffer,
    windowsHide: true
  });
  return governanceGitResult(r);
}
function governanceGitResult(r) {
  const stderr = r.stderr === null || r.stderr === void 0 ? "" : r.stderr.toString("utf8");
  const code = r.error?.code;
  if (r.error !== void 0 && !((code === "EPIPE" || code === "EOF") && typeof r.status === "number")) {
    return {
      ok: false,
      stdout: Buffer.alloc(0),
      stderr: code === "ENOBUFS" ? "its answer was larger than RSCT reads" : code === "ENOENT" ? "git was not found" : `git was stopped (${code ?? r.error.message})`,
      exitCode: typeof r.status === "number" ? r.status : -1,
      missingGit: code === "ENOENT"
    };
  }
  const exitCode = typeof r.status === "number" ? r.status : -1;
  return { ok: exitCode === 0, stdout: r.stdout, stderr, exitCode, missingGit: false };
}
var defaultGovernanceGit = (cwd2, args, input, ceiling) => runGovernanceGit(cwd2, args, input, ceiling);
function governanceCeiling(top) {
  if (top === null) return null;
  const up = dirname(top);
  return up === top ? null : up;
}
function nearestGitDir(start) {
  let dir;
  try {
    dir = realpathSync(start);
  } catch {
    dir = resolve(start);
  }
  for (; ; ) {
    if (hasGitEntry(dir)) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}
function notionPage(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_URL) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") return null;
  if (!NOTION_HOSTS.has(url.hostname) || url.searchParams.has("p")) return null;
  const segment = url.pathname.split("/").filter((s) => s.length > 0).pop() ?? "";
  const id = /(?:^|-)([0-9a-f]{32})$/i.exec(segment)?.[1];
  if (id === void 0) return null;
  return { url: `https://${url.hostname}${url.pathname}`, id: id.toLowerCase() };
}
function invalidSetting(problem, opts = {}) {
  return { source: "invalid", url: null, root: null, problem, saysNotion: opts.saysNotion ?? false, fileLevel: opts.fileLevel ?? false };
}
function parseGovernanceSetting(text) {
  if (text.length > MAX_UNIVERSE_JSON_BYTES) return invalidSetting("the file is larger than RSCT reads", { fileLevel: true });
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return invalidSetting(NOT_JSON, { fileLevel: true });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return invalidSetting("the file is not a JSON object", { fileLevel: true });
  if (!Object.prototype.hasOwnProperty.call(parsed, "governance")) return UNIVERSE_SETTING;
  const governance = parsed.governance;
  if (!governance || typeof governance !== "object" || Array.isArray(governance)) return invalidSetting('"governance" is not an object');
  const o = governance;
  if (o.source === "universe") return UNIVERSE_SETTING;
  if (o.source !== "notion") return invalidSetting('"governance.source" is neither "universe" nor "notion"');
  const page = notionPage(o.notion_url);
  if (page === null) {
    return invalidSetting(
      `"governance.notion_url" is not the link of a Notion page (https://app.notion.com/p/\u2026 or https://www.notion.so/\u2026, the page's own link, not one opened in a side peek)`,
      { saysNotion: true }
    );
  }
  return { source: "notion", url: page.url, root: page.id, problem: null, saysNotion: true, fileLevel: false };
}
function readWorkingTree(universeRoot) {
  const path = join(universeRoot, FILE);
  if (!existsSync(path)) return null;
  try {
    if (statSync(path).size > MAX_UNIVERSE_JSON_BYTES) return invalidSetting("the file is larger than RSCT reads", { fileLevel: true });
    return parseGovernanceSetting(readFileSync(path, "utf8"));
  } catch {
    return invalidSetting("the file could not be read", { fileLevel: true });
  }
}
function parseBatch(out, count) {
  const items = [];
  let pos = 0;
  for (let i = 0; i < count; i++) {
    const end = out.indexOf(10, pos);
    if (end < 0) return null;
    const header2 = out.subarray(pos, end).toString("utf8");
    pos = end + 1;
    const link = /^(symlink|dangling|loop|notdir) (\d+)$/.exec(header2);
    if (link !== null) {
      const size2 = Number(link[2]);
      if (pos + size2 + 1 > out.length) return null;
      items.push({ oid: "", type: link[1], body: Buffer.alloc(0) });
      pos += size2 + 1;
      continue;
    }
    const found = /^([0-9a-f]{40,64}) ([a-z]+) (\d+)$/.exec(header2);
    if (found === null) {
      if (/ (missing|ambiguous)$/.test(header2)) {
        items.push(null);
        continue;
      }
      return null;
    }
    const size = Number(found[3]);
    if (pos + size + 1 > out.length) return null;
    items.push({ oid: found[1], type: found[2], body: out.subarray(pos, pos + size) });
    pos += size + 1;
  }
  return items;
}
function said(stderr) {
  const lines = stderr.split("\n").map((part) => part.trim()).filter((part) => part.length > 0);
  const line = (lines.find((part) => /^(fatal|error):/i.test(part)) ?? lines[0] ?? "no message").replace(HIDDEN_IN_MESSAGE, " ").replace(/"/g, "'");
  const chars = Array.from(line);
  return chars.length > SAID_MAX ? `${chars.slice(0, SAID_MAX).join("")}\u2026` : line;
}
function notARepository2(result) {
  return result.missingGit || result.exitCode === 128 && /not a git repository/i.test(result.stderr);
}
function versionLabel(where) {
  if (where === "default branch") return "the default branch of the universe's remote, as last fetched";
  return where === "HEAD" ? "HEAD" : "the working tree";
}
function describeSetting(setting) {
  if (setting.source === "notion") return `"notion" (root page ${setting.root})`;
  return setting.source === "universe" ? '"universe"' : "an invalid setting";
}
function settingKey(setting) {
  return `${setting.source}:${setting.root ?? ""}`;
}
function baseKey(git2, head, main) {
  const base = git2(["merge-base", head, main]);
  const oid = base.ok ? base.stdout.toString("utf8").trim() : "";
  if (!/^[0-9a-f]{40,64}$/.test(oid)) return null;
  const read = git2(["cat-file", "--batch", "--follow-symlinks"], `${oid}:./${FILE}
`);
  const item = read.ok ? parseBatch(read.stdout, 1)?.[0] : void 0;
  if (item === null) return "absent";
  if (item === void 0 || item.type !== "blob") return null;
  const setting = parseGovernanceSetting(item.body.toString("utf8"));
  return setting.fileLevel ? null : settingKey(setting);
}
function refProblems(stderr, ref) {
  return stderr.split("\n").filter((line) => /^(warning|error|fatal):/i.test(line.trim()) && line.includes(ref));
}
function headWithoutCommit(git2) {
  if (git2(["rev-parse", "--verify", "-q", "HEAD"]).exitCode !== 1) return "HEAD points at a commit git cannot read, so RSCT cannot tell what it says there.";
  const refs = git2(["for-each-ref", "--format=%(objecttype)"]);
  const reported = refProblems(refs.stderr, "refs/");
  if (refs.ok && reported.length === 0) return null;
  return `git reports a ref of the universe it cannot read (${said(reported.length > 0 ? reported.join("\n") : refs.stderr)}), so RSCT cannot tell what HEAD or the default branch of its remote say there.`;
}
function readItem(item, label) {
  if (item.type === "blob") {
    const setting = parseGovernanceSetting(item.body.toString("utf8"));
    if (!setting.fileLevel) return setting;
    const hint = setting.problem === NOT_JSON ? "; a Git LFS pointer or an encrypted file looks like this" : "";
    return `${FILE} could not be read as JSON from ${label} (${setting.problem}${hint}), so RSCT cannot tell what it says there.`;
  }
  const why = item.type === "symlink" ? "it is a link that leads outside the repository" : item.type === "loop" ? "it is a link that loops" : item.type === "dangling" ? "it is a link to a path that does not exist there" : item.type === "notdir" ? "a folder on its path is not a folder there" : "it is not a file";
  return `${FILE} could not be read from ${label} (${why}), so RSCT cannot tell what it says there.`;
}
function readGovernanceSource(universeRoot, run = defaultGovernanceGit) {
  const versions = [];
  const skipped = [];
  const unread = [];
  let head = null;
  let main = null;
  const top = nearestGitDir(universeRoot);
  const ceiling = governanceCeiling(top);
  const git2 = (args, input = "") => run(universeRoot, args, input, ceiling);
  const batch = git2(["cat-file", "--batch", "--follow-symlinks"], `${UNIVERSE_DEFAULT_REF}^{commit}
HEAD
${UNIVERSE_DEFAULT_REF}:./${FILE}
HEAD:./${FILE}
`);
  if (!batch.ok) {
    if (top !== null || !notARepository2(batch)) unread.push(`git could not read the universe (${said(batch.stderr)}), so RSCT read only its working tree.`);
  } else {
    const items = parseBatch(batch.stdout, 4);
    if (items === null) {
      unread.push("git answered in a form RSCT could not read, so RSCT read only the working tree of the universe.");
    } else {
      main = items[0]?.type === "commit" ? items[0].oid : null;
      head = items[1]?.type === "commit" ? items[1].oid : null;
      const headProblem = head === null ? headWithoutCommit(git2) : null;
      if (headProblem !== null) unread.push(headProblem);
      const defaultRef = main === null ? git2(["rev-parse", "--verify", "-q", UNIVERSE_DEFAULT_REF]) : null;
      if (defaultRef !== null && (defaultRef.exitCode !== 1 || refProblems(defaultRef.stderr, UNIVERSE_DEFAULT_REF).length > 0)) {
        unread.push("The default branch of the universe's remote, as last fetched, points at something git cannot read as a commit, so RSCT cannot tell what it says there.");
      }
      for (const [where, rev, item] of [["default branch", main, items[2]], ["HEAD", head, items[3]]]) {
        if (rev === null) continue;
        if (item !== null && item !== void 0) {
          const read = readItem(item, versionLabel(where));
          if (typeof read === "string") unread.push(read);
          else versions.push({ where, setting: read });
          continue;
        }
        const listed = git2(["ls-tree", "-z", rev, "--", FILE]);
        if (listed.ok && listed.stdout.length === 0) {
          if (versions.length === 0) skipped.push(`${FILE} is not committed in ${versionLabel(where)}.`);
        } else {
          unread.push(`${FILE} could not be read from ${versionLabel(where)}, so RSCT cannot tell what it says there.`);
        }
      }
    }
  }
  const working = readWorkingTree(universeRoot);
  if (working !== null && !working.fileLevel) versions.push({ where: "working tree", setting: working });
  const effective = versions[0];
  const result = {
    source: "universe",
    notionUrl: null,
    rootId: null,
    anyNotion: versions.some((v) => v.setting.saysNotion),
    notionRoots: [...new Set(versions.map((v) => v.setting.root).filter((r) => r !== null))],
    notionWithoutRoot: versions.some((v) => v.setting.saysNotion && v.setting.root === null),
    diverges: new Set(versions.map((v) => settingKey(v.setting))).size > 1,
    unread: unread.length > 0,
    shown: false,
    lead: null,
    notes: [],
    found: versions.length > 0 || unread.length > 0 || working !== null,
    workingTree: working,
    copy: working === null ? "absent" : working.fileLevel ? "unreadable" : effective !== void 0 && settingKey(working) === settingKey(effective.setting) ? "same" : "differs",
    fromDefaultBranch: effective?.where === "default branch"
  };
  if (effective === void 0) {
    if (!result.unread) return result;
    result.source = "invalid";
    result.shown = true;
    result.lead = `RSCT could not read the universe's ${FILE} in any version, so it cannot tell where governance lives.`;
    result.notes.push(...unread);
    return result;
  }
  const setting = effective.setting;
  result.source = setting.source;
  result.notionUrl = setting.url;
  result.rootId = setting.root;
  result.shown = setting.source !== "universe" || result.diverges || result.unread;
  if (!result.shown) return result;
  if (setting.source === "notion") {
    result.lead = `Governance lives in Notion (root page ${setting.root}); rsct_get_universe returns it and how to read it.`;
    if (existsSync(join(universeRoot, "docs", "governance"))) result.notes.push("The universe's docs/governance/ is not read.");
  } else if (setting.source === "invalid") {
    result.lead = `The governance setting in the universe's ${FILE} (${versionLabel(effective.where)}) is invalid: ${setting.problem}. RSCT reads no governance until it is fixed there.`;
  }
  result.notes.push(...skipped.map((s) => `${s} RSCT reads ${versionLabel(effective.where)}.`), ...unread);
  if (result.diverges) {
    const seen = versions.map((v) => `${describeSetting(v.setting)} in ${versionLabel(v.where)}`).join("; ");
    result.notes.push(`The universe's ${FILE} does not say the same in every version: ${seen}. RSCT follows ${versionLabel(effective.where)}.`);
    const headVersion = versions.find((v) => v.where === "HEAD");
    if (effective.where === "default branch" && headVersion !== void 0 && head !== null && main !== null && settingKey(headVersion.setting) !== settingKey(setting)) {
      const base = baseKey(git2, head, main);
      if (base === settingKey(headVersion.setting)) {
        if (result.copy === "differs" && working !== null && settingKey(working) === base) result.copy = "behind";
        result.notes.push("This copy of the universe does not have the change made in the default branch of its remote, and RSCT already follows that branch.");
      } else if (base === settingKey(setting)) {
        const sent = git2(["for-each-ref", "--contains", head, "--format=%(refname)", "refs/remotes"]);
        if (sent.ok && sent.stdout.toString("utf8").trim().length === 0) {
          result.notes.push("HEAD has a change that was not sent to the universe's remote: it takes effect once it is merged into the default branch and rsct_universe_sync fetches it.");
        } else {
          result.notes.push("If the change in HEAD is already merged into the default branch of the remote, run rsct_universe_sync to fetch it; if not, it takes effect once it is merged.");
        }
      } else {
        result.notes.push("HEAD and the default branch of the remote both changed it, or their common version could not be read: once HEAD is merged into the default branch and rsct_universe_sync fetches it, the merged version decides.");
      }
    }
    const committed = headVersion ?? versions.find((v) => v.where === "default branch");
    const workingVersion = versions.find((v) => v.where === "working tree");
    if (committed !== void 0 && workingVersion !== void 0 && settingKey(committed.setting) !== settingKey(workingVersion.setting) && settingKey(workingVersion.setting) !== settingKey(setting)) {
      result.notes.push(
        effective.where === "default branch" ? "The working tree has a change that is not committed: it takes effect once it is committed and merged into the default branch of the universe's remote." : "The working tree has a change that is not committed: RSCT follows the committed version."
      );
    }
  }
  return result;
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
var NOTION_HOST = "api.notion.com";
var NOTION_VERSION = "2026-12-01";
var REQUEST_TIMEOUT_MS = 15e3;
var MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
var MAX_RETRY_AFTER_S = 10;
var MAX_RETRIES = 2;
var QUERY_INTERVAL_MS = 350;
function supportsProxyEnv(version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (m === null) return false;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  if (major >= 25) return true;
  if (major === 24) return minor >= 5;
  if (major === 22) return minor >= 21;
  return false;
}
function envValue(env, name) {
  const lower = env[name.toLowerCase()];
  if (lower !== void 0 && lower.trim() !== "") return lower.trim();
  const upper = env[name];
  return upper !== void 0 && upper.trim() !== "" ? upper.trim() : void 0;
}
function bypassesProxy(noProxy, host = NOTION_HOST, targetPort = 443) {
  if (noProxy === void 0) return false;
  for (const raw of noProxy.split(/[,\s]+/)) {
    let entry = raw.trim().toLowerCase();
    if (entry === "") continue;
    if (entry === "*") return true;
    const port = /:(\d+)$/.exec(entry);
    if (port !== null) {
      if (port[1] !== String(targetPort)) continue;
      entry = entry.slice(0, -port[0].length);
    }
    entry = entry.replace(/^\*?\./, "");
    if (host === entry || host.endsWith(`.${entry}`)) return true;
  }
  return false;
}
function proxyPlan(env, nodeVersion, host = NOTION_HOST, port = 443) {
  const value = envValue(env, "HTTPS_PROXY") ?? envValue(env, "ALL_PROXY");
  if (value === void 0) return { kind: "direct" };
  if (bypassesProxy(envValue(env, "NO_PROXY"), host, port)) return { kind: "direct" };
  let url = null;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  if (url === null || url.protocol !== "http:" && url.protocol !== "https:" || url.hostname === "") {
    return { kind: "refused", failure: "proxy", detail: "the proxy set in HTTPS_PROXY (or ALL_PROXY) is not an http:// or https:// address, so it cannot be used" };
  }
  if (!supportsProxyEnv(nodeVersion)) {
    return { kind: "refused", failure: "proxy_unsupported", detail: `Node ${nodeVersion} cannot send this read through a proxy; Node 22.21 or later on 22, or 24.5 or later, can` };
  }
  return { kind: "proxy", url: value };
}
var caMemo;
function caBundle() {
  if (caMemo === void 0) {
    const get = tls.getCACertificates;
    try {
      caMemo = typeof get === "function" ? [.../* @__PURE__ */ new Set([...get("default"), ...get("system")])] : null;
    } catch {
      caMemo = null;
    }
  }
  return caMemo ?? void 0;
}
function tagged(code) {
  return Object.assign(new Error(code), { code });
}
function httpsTransport(plan) {
  return nodeTransport({ host: NOTION_HOST, port: 443 }, plan);
}
function nodeTransport(target, plan) {
  const client = https;
  let agent;
  return (req) => new Promise((resolve11, reject) => {
    agent ??= new https.Agent({
      keepAlive: true,
      rejectUnauthorized: true,
      ca: caBundle(),
      ...plan.kind === "proxy" ? { proxyEnv: { HTTPS_PROXY: plan.url } } : {}
    });
    let settled = false;
    const settle = (done) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.signal.removeEventListener("abort", onAbort);
      done();
    };
    const fail = (err) => {
      r.destroy(err);
      settle(() => reject(err));
    };
    const onAbort = () => fail(tagged("ABORT_ERR"));
    const r = client.request(
      { host: target.host, port: target.port, method: req.method, path: req.path, headers: req.headers, agent },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size > req.maxBytes) {
            fail(tagged("ERR_RSCT_TOO_LARGE"));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => settle(() => resolve11({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) })));
        res.on("error", (err) => settle(() => reject(err)));
      }
    );
    const timer = setTimeout(() => fail(tagged("ERR_RSCT_TIMEOUT")), req.timeoutMs);
    r.on("error", (err) => settle(() => reject(err)));
    if (req.signal.aborted) onAbort();
    else req.signal.addEventListener("abort", onAbort, { once: true });
    if (req.body !== void 0) r.write(req.body);
    r.end();
  });
}
var CERT_CODES = /* @__PURE__ */ new Set([
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_UNTRUSTED",
  "CERT_REJECTED",
  "ERR_TLS_CERT_ALTNAME_INVALID"
]);
var CONNECT_CODES = /* @__PURE__ */ new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "EPIPE"]);
function transportFailure(err, plan, deadlineHit) {
  const code = String(err?.code ?? "");
  if (code === "ERR_RSCT_TOO_LARGE") return "too_large";
  if (deadlineHit) return "deadline";
  if (code === "ERR_RSCT_TIMEOUT" || code === "ETIMEDOUT" || code === "ABORT_ERR") return "timeout";
  if (code.startsWith("ERR_PROXY")) return "proxy";
  if (CERT_CODES.has(code) || code.startsWith("CERT_") || code.startsWith("ERR_SSL") || code.startsWith("ERR_TLS")) return "certificate";
  if (plan.kind === "proxy" && CONNECT_CODES.has(code)) return "proxy";
  return "network";
}
function header(headers, name) {
  const v = headers[name];
  return Array.isArray(v) ? v[0] : v;
}
function parseObject(body) {
  try {
    const v = JSON.parse(body.toString("utf8"));
    return v !== null && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}
function retryAfterSeconds(value) {
  if (value === void 0 || !/^\s*\d+\s*$/.test(value)) return null;
  return Number(value.trim());
}
var NotionClient = class {
  constructor(opts) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = opts.random ?? Math.random;
    this.deadline = this.now() + opts.deadlineMs;
    this.plan = proxyPlan(opts.env ?? process.env, opts.nodeVersion ?? process.version);
    this.transport = opts.transport ?? httpsTransport(this.plan);
  }
  opts;
  used = 0;
  active = 0;
  waiting = [];
  pausedUntil = 0;
  lastQueryAt = 0;
  lastStartAt = 0;
  deadline;
  abort = new AbortController();
  plan;
  transport;
  now;
  sleep;
  random;
  get requestsUsed() {
    return this.used;
  }
  get refusedPlan() {
    return this.plan.kind === "refused" ? this.plan : null;
  }
  get(path) {
    return this.request("GET", path, void 0);
  }
  post(path, body) {
    return this.request("POST", path, JSON.stringify(body));
  }
  cancel() {
    this.abort.abort();
  }
  async acquire() {
    if (this.active < this.opts.concurrency) {
      this.active++;
      return;
    }
    await new Promise((resolve11) => this.waiting.push(resolve11));
  }
  release() {
    const next = this.waiting.shift();
    if (next !== void 0) next();
    else this.active--;
  }
  async waitTurn(isQuery) {
    for (; ; ) {
      const t2 = this.now();
      const until = Math.max(
        this.pausedUntil,
        isQuery ? this.lastQueryAt + QUERY_INTERVAL_MS : 0,
        this.opts.minIntervalMs !== void 0 ? this.lastStartAt + this.opts.minIntervalMs : 0
      );
      if (until <= t2) break;
      await this.sleep(Math.min(until - t2, Math.max(0, this.deadline - t2)));
      if (this.now() >= this.deadline) return;
    }
    const t = this.now();
    if (isQuery) this.lastQueryAt = t;
    this.lastStartAt = t;
  }
  async request(method, path, body) {
    const fail = (failure, status = null, code = null) => ({ ok: false, failure, status, code });
    if (this.plan.kind === "refused") return fail(this.plan.failure);
    await this.acquire();
    try {
      const isQuery = method === "POST" && /^\/data_sources\/[0-9a-f-]+\/query/.test(path);
      for (let attempt = 0; ; attempt++) {
        if (this.abort.signal.aborted || this.now() >= this.deadline) return fail("deadline");
        if (this.used >= this.opts.budget) return fail("budget");
        await this.waitTurn(isQuery);
        if (this.now() >= this.deadline) return fail("deadline");
        if (this.used >= this.opts.budget) return fail("budget");
        this.used++;
        let res;
        try {
          res = await this.transport({
            method,
            path: `/v1${path}`,
            headers: {
              Authorization: `Bearer ${this.opts.key}`,
              "Notion-Version": NOTION_VERSION,
              Accept: "application/json",
              ...body !== void 0 ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)) } : {}
            },
            body,
            timeoutMs: Math.max(1, Math.min(REQUEST_TIMEOUT_MS, this.deadline - this.now())),
            maxBytes: MAX_RESPONSE_BYTES,
            signal: this.abort.signal
          });
        } catch (err2) {
          return fail(transportFailure(err2, this.plan, this.now() >= this.deadline || this.abort.signal.aborted));
        }
        const status = res.status;
        if (status >= 200 && status < 300) {
          const json = parseObject(res.body);
          return json === null ? fail("bad_response", status) : { ok: true, json };
        }
        const err = parseObject(res.body);
        const code = typeof err?.code === "string" ? err.code : null;
        const extra = err?.additional_data;
        const reason = extra !== null && typeof extra === "object" ? extra.rate_limit_reason : void 0;
        if (status === 429 || status === 529) {
          if (reason === "public_api_request_blocked") return fail("blocked", status, code);
          const limited = status === 529 ? "unavailable" : reason === "public_api_space_request_rate_limit" ? "rate_workspace" : "rate_key";
          const after = retryAfterSeconds(header(res.headers, "retry-after"));
          if (attempt >= MAX_RETRIES || after !== null && after > MAX_RETRY_AFTER_S) return fail(limited, status, code);
          const wait = (after ?? 2 ** attempt) * 1e3 + Math.floor(this.random() * 500);
          this.pausedUntil = Math.max(this.pausedUntil, this.now() + wait);
          continue;
        }
        if (status === 401) return fail("key", status, code);
        if (status === 403) return fail(code === "workspace_credits_exhausted" || code === "agent_credit_limit_reached" ? "credits" : "capability", status, code);
        if (status === 404) return fail("not_found", status, code);
        if (status === 400) return fail("invalid", status, code);
        if (status >= 500) return fail("unavailable", status, code);
        return fail("bad_response", status, code);
      }
    } finally {
      this.release();
    }
  }
};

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
    const [header2] = jwt.split(".");
    if (!header2)
      return false;
    const base64 = header2.replace(/-/g, "+").replace(/_/g, "/").padEnd(header2.length + (4 - header2.length % 4) % 4, "=");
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

// src/lib/governance-guard-hook.ts
var PREFIX = "[rsct] Notion write blocked";
var LOOKUP_LIMIT = 12;
var LOOKUP_BUDGET = 2 * LOOKUP_LIMIT;
var LOOKUP_DEADLINE_MS = 5e3;
var LOOKUP_CONCURRENCY = 6;
var GATHER_DEADLINE_MS = 1e4;
var NO_OTHER_ROUTE = "The developer makes this change in Notion themselves; do not reach it another way (the browser, Claude in Chrome, computer use, the Notion API, a terminal command or an artifact).";
var PASS = { exitCode: 0, message: null };
function refuse(reason, tail = NO_OTHER_ROUTE) {
  return { exitCode: 2, message: tail.length > 0 ? `${PREFIX}: ${reason}. ${tail}` : `${PREFIX}: ${reason}.` };
}
function machineRoots(home) {
  let names;
  try {
    names = readdirSync(notionKeyDir(home));
  } catch (err) {
    const code = err?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { roots: [], movedAside: /* @__PURE__ */ new Set(), problem: null };
    return { roots: [], movedAside: /* @__PURE__ */ new Set(), problem: `RSCT could not list the folder where Notion keys are kept (${typeof code === "string" ? code : "unknown error"})` };
  }
  const roots = /* @__PURE__ */ new Set();
  const movedAside = /* @__PURE__ */ new Set();
  for (const name of names) {
    const m = /^([0-9a-f]{32})(?:$|\.ids\.json$|(\.ids\.json\.corrupt-))/.exec(name);
    if (m === null) continue;
    roots.add(m[1]);
    if (m[2] !== void 0) movedAside.add(m[1]);
  }
  return { roots: [...roots], movedAside, problem: null };
}
function gather(projectDir, home, deps) {
  const resolution2 = resolveProjectRoot(projectDir);
  const found = contractUniverses({ projectRoot: resolution2.root, config: resolution2.config, executor: deps.executor ?? defaultGitExecutor, ...deps.home !== void 0 ? { home: deps.home } : {} });
  const universeRoots2 = /* @__PURE__ */ new Set();
  let unread = false;
  let withoutRoot = false;
  for (const path of found.roots) {
    const source = readGovernanceSource(path, deps.governanceGit ?? defaultGovernanceGit);
    for (const r of source.notionRoots) universeRoots2.add(r);
    unread ||= source.unread;
    withoutRoot ||= source.notionWithoutRoot;
  }
  const projectRoots = [.../* @__PURE__ */ new Set([...universeRoots2, ...found.notionRoots])];
  const protection = { projectRoots, roots: new Set(projectRoots), listed: /* @__PURE__ */ new Map(), rootParents: /* @__PURE__ */ new Map(), cantTell: [], lookupBlocked: [], keys: /* @__PURE__ */ new Map() };
  if (withoutRoot) protection.cantTell.push("a version of the universe's .universe.json says the governance lives in Notion, but its link is not one RSCT can read");
  if (found.notionRootsBroken) protection.cantTell.push('"universe.notion_roots" in a version of .rsct.json is not a list of Notion ids RSCT can read');
  if (unread && projectRoots.length > 0) protection.cantTell.push("git could not read every version of the universe (rsct_status says why)");
  const machine = machineRoots(home);
  if (machine.problem !== null) protection.cantTell.push(machine.problem);
  for (const root of machine.roots) protection.roots.add(root);
  for (const root of protection.roots) {
    const full = projectRoots.includes(root);
    const ids = readStoredIds(root, home, false);
    if (ids.kind === "ok") {
      for (const id of Object.keys(ids.record.ids)) protection.listed.set(id, root);
      for (const id of ids.record.root_parents) protection.rootParents.set(id, root);
    } else if (ids.kind === "corrupt" || !full && machine.movedAside.has(root)) {
      const why = `the saved list of governance ids for root ${root} could not be read; the developer runs \`rsct-mcp notion-key --refresh\` in their own terminal`;
      if (full) protection.lookupBlocked.push(why);
      else protection.cantTell.push(why);
    } else if (full) {
      protection.lookupBlocked.push(`no walk of governance root ${root} is saved on this machine; the developer runs \`rsct-mcp notion-key\` in their own terminal (RSCT must be installed there)`);
    }
    if (!full) continue;
    const key = readNotionKey(root, home);
    if (key.kind === "key") protection.keys.set(root, key.key);
    else protection.lookupBlocked.push(`no Notion key for governance root ${root} is saved on this machine; the developer runs \`rsct-mcp notion-key\` in their own terminal (RSCT must be installed there)`);
  }
  return protection;
}
async function lookup(client, target) {
  const block = await client.get(`/blocks/${target.id}`);
  if (block.ok) return "governance";
  if (block.failure === "not_found") {
    const ds = await client.get(`/data_sources/${target.id}`);
    if (ds.ok) return "governance";
    return ds.failure === "not_found" || ds.failure === "invalid" && ds.code === "validation_error" ? "not" : "cant";
  }
  if (block.failure === "invalid") {
    const db = await client.get(`/databases/${target.id}`);
    return db.ok ? "governance" : "cant";
  }
  return "cant";
}
async function lookupAll(targets, protection, env, deps) {
  for (const [, key] of protection.keys) {
    const client = new NotionClient({
      key,
      budget: LOOKUP_BUDGET,
      deadlineMs: LOOKUP_DEADLINE_MS,
      concurrency: LOOKUP_CONCURRENCY,
      env,
      ...deps.transport !== void 0 ? { transport: deps.transport } : {},
      ...deps.nodeVersion !== void 0 ? { nodeVersion: deps.nodeVersion } : {},
      ...deps.now !== void 0 ? { now: deps.now } : {},
      ...deps.sleep !== void 0 ? { sleep: deps.sleep } : {}
    });
    const verdicts = await Promise.all(targets.map((t) => lookup(client, t)));
    const hit = verdicts.findIndex((v) => v === "governance");
    if (hit >= 0) return { governance: targets[hit].id, cant: false };
    if (verdicts.includes("cant")) return { governance: null, cant: true };
  }
  return { governance: null, cant: false };
}
function routeHint(kind) {
  if (kind.prefixWithoutSource) return ". This Claude Code does not say which server a tool comes from, so RSCT counts every Notion tool as a write: update Claude Code to 2.1.274 or later";
  if (!kind.connector) return ". This tool does not come from the claude.ai Notion connector, so RSCT counts it as a write; read the governance with rsct_get_universe instead";
  return "";
}
async function judge(toolName, kind, input, protection, env, deps) {
  const analysis = analyzeInput(kind, input);
  const hint = routeHint(kind);
  const cannot = (why) => refuse(`RSCT cannot tell whether ${toolName} would change the org's governance in Notion: ${why}${hint}`);
  if (analysis.cantTell.length > 0) return cannot(analysis.cantTell.join("; "));
  if (analysis.targets.length === 0) {
    if (analysis.noParentCreate) return PASS;
    return cannot("it names no page, database or data source RSCT can check");
  }
  if (protection.cantTell.length > 0) return cannot(protection.cantTell.join("; "));
  const parents = rootParentHits(kind, input, analysis, protection.rootParents);
  if (parents.length > 0) {
    return refuse(`${toolName} could delete, move or rewrite page ${parents[0]}, which holds the governance root ${protection.rootParents.get(parents[0])}, and the governance goes with it${hint}`);
  }
  const known = { roots: protection.roots, listed: protection.listed };
  const unknown = [];
  for (const t of [...analysis.targets, ...analysis.aside]) {
    const root = knownGovernance(t.id, known);
    if (root !== null) return refuse(`${toolName} would change the org's governance in Notion (${t.id} is under the governance root ${root})${hint}`);
    if (!unknown.some((u) => u.id === t.id)) unknown.push(t);
  }
  if (protection.projectRoots.length === 0 || unknown.length === 0) return PASS;
  if (protection.lookupBlocked.length > 0) return cannot(protection.lookupBlocked.join("; "));
  if (unknown.length > LOOKUP_LIMIT) return cannot(`it names ${unknown.length} pages, more than the ${LOOKUP_LIMIT} RSCT checks in one call; split it`);
  const looked = await lookupAll(unknown, protection, env, deps);
  if (looked.governance !== null) return refuse(`${toolName} would change the org's governance in Notion (the governance key can see ${looked.governance})${hint}`);
  if (looked.cant) return cannot("Notion did not answer in time, or answered in a way RSCT cannot read");
  return PASS;
}
async function decideGovernance(rawStdin, env, cwd2, deps = {}) {
  try {
    let payload;
    try {
      payload = JSON.parse(rawStdin);
    } catch {
      return refuse("the guard could not read the tool call it was given, so nothing ran", "");
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return refuse("the guard could not read the tool call it was given, so nothing ran", "");
    const p = payload;
    if (typeof p.tool_name !== "string") return refuse("the tool call names no tool, so nothing ran", "");
    const server = p.mcp_server && typeof p.mcp_server === "object" ? p.mcp_server.source : void 0;
    const kind = classifyTool(p.tool_name, server);
    if (kind.cls !== "write") return PASS;
    const started = (deps.now ?? Date.now)();
    const callCwd = typeof p.cwd === "string" && p.cwd.length > 0 ? p.cwd : cwd2;
    const projectDir = resolveProjectRootFromArgs({ argv: [], env, cwd: callCwd });
    const protection = gather(projectDir, deps.home ?? notionHome(), deps);
    if (protection.roots.size === 0 && protection.cantTell.length === 0) return PASS;
    if ((deps.now ?? Date.now)() - started > GATHER_DEADLINE_MS) {
      return refuse(`RSCT cannot tell whether ${p.tool_name} would change the org's governance in Notion: reading the universe took too long`);
    }
    const input = p.tool_input && typeof p.tool_input === "object" && !Array.isArray(p.tool_input) ? p.tool_input : {};
    return await judge(p.tool_name, kind, input, protection, env, deps);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return {
      exitCode: 2,
      message: `${PREFIX}: the governance guard failed (${why}), so nothing ran. STOP and tell the developer: they can make the change in Notion themselves. If every Notion tool is refused, they repair the guard: in their own editor, remove the entry that runs governance-guard.js from .claude/settings.json or .claude/settings.local.json, then run /rsct-setup again.`
    };
  }
}

// src/scripts/governance-guard.ts
function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}
void inCallScope(() => decideGovernance(readStdin(), process.env, process.cwd())).then((decision) => {
  if (decision.message) process.stderr.write(`${decision.message}
`);
  process.exit(decision.exitCode);
});
//# sourceMappingURL=governance-guard.js.map
//# sourceMappingURL=governance-guard.js.map