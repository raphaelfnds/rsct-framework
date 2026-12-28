#!/usr/bin/env node
import { createRequire } from 'module';
import { writeSync, readFileSync, statSync, realpathSync, readdirSync, accessSync, constants, existsSync } from 'fs';
import { homedir } from 'os';
import { resolve, join, dirname, basename, posix, isAbsolute } from 'path';
import { createHash } from 'crypto';
import { spawnSync } from 'child_process';

createRequire(import.meta.url);
var MAX_PACKAGE_BYTES = 1024 * 1024;
var MAX_LISTED = 200;
var MAX_LISTED_DIRS = 2e3;
var MAX_LIST_DEPTH = 5;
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
var PACKAGE_FILE_NAME = /\b(?:package\.json5?|package\.yaml|composer\.json|packag~\d+\.(?:jso|yam)|compos~\d+\.jso)\b/i;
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
var defaultPackageLister = (root, file) => {
  const files = [];
  let dirs = 0;
  let complete = true;
  const walk = (dir, depth) => {
    if (!complete) return;
    if (++dirs > MAX_LISTED_DIRS) {
      complete = false;
      return;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isFile() || e.name !== file) continue;
      if (files.length >= MAX_LISTED) {
        complete = false;
        return;
      }
      files.push(join(dir, e.name));
    }
    if (depth >= MAX_LIST_DEPTH) return;
    for (const e of entries) {
      if (e.isDirectory() && e.name !== "node_modules" && e.name !== "vendor" && !e.name.startsWith(".")) walk(join(dir, e.name), depth + 1);
    }
  };
  walk(root, 0);
  return { files, complete };
};
function resolveFolder(base, target) {
  let t = target;
  if (t === "~" || t.startsWith("~/") || t.startsWith("~\\")) t = join(homedir(), t.slice(1));
  if (process.platform === "win32") {
    const drive = /^\/([a-zA-Z])(?:\/(.*))?$/.exec(t);
    if (drive) t = `${drive[1].toUpperCase()}:\\${drive[2] ?? ""}`;
  }
  if (isAbsolute(t)) return resolve(t);
  return base === void 0 ? void 0 : resolve(base, t);
}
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
function repoRoot(dir, reader) {
  let current = resolve(dir);
  for (; ; ) {
    if (reader(join(current, ".git")).kind !== "missing") return current;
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
function scriptsOf(json) {
  const s = json.scripts;
  return s && typeof s === "object" && !Array.isArray(s) ? s : null;
}
function scriptTexts(manager, json, name) {
  const scripts = scriptsOf(json);
  if (scripts === null || !Object.prototype.hasOwnProperty.call(scripts, name)) return [];
  if (manager !== "composer") {
    const v = scripts[name];
    return typeof v === "string" ? [v] : [];
  }
  return composerTexts(scripts, name, /* @__PURE__ */ new Set());
}
function composerTexts(scripts, name, seen) {
  if (seen.has(name) || !Object.prototype.hasOwnProperty.call(scripts, name)) return [];
  seen.add(name);
  const raw = scripts[name];
  const items = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : [];
  const texts = [];
  for (const item of items) {
    const s = item.trim();
    if (s.startsWith("@putenv")) continue;
    if (s.startsWith("@php ")) texts.push(`php ${s.slice(5)}`);
    else if (s.startsWith("@composer ")) texts.push(`composer ${s.slice(10)}`);
    else if (s.startsWith("@")) texts.push(...composerTexts(scripts, s.slice(1).split(/\s+/)[0], seen));
    else if (/^[A-Za-z_\\][\w\\]*::\w+$/.test(s)) continue;
    else texts.push(s);
  }
  return texts;
}
var INSTALL_WORDS = /* @__PURE__ */ new Set([
  "install",
  "i",
  "in",
  "ins",
  "inst",
  "insta",
  "instal",
  "isnt",
  "isnta",
  "isntal",
  "isntall",
  "add",
  "ci",
  "clean-install",
  "ic",
  "install-clean",
  "isntall-clean",
  "install-test",
  "it",
  "install-ci-test",
  "cit",
  "clean-install-test",
  "sit",
  "update",
  "up",
  "upgrade",
  "udpate",
  "rebuild",
  "rb",
  "link",
  "ln",
  "remove",
  "rm",
  "r",
  "un",
  "uninstall",
  "unlink",
  "dedupe",
  "ddp",
  "prune"
]);
var INSTALL_LIFECYCLE = ["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare", "dependencies"];
var TEST_LIFECYCLE = ["pretest", "test", "posttest"];
var COMPOSER_INSTALL_EVENTS = [
  "pre-install-cmd",
  "post-install-cmd",
  "pre-update-cmd",
  "post-update-cmd",
  "pre-autoload-dump",
  "post-autoload-dump",
  "pre-operations-exec",
  "pre-pool-create",
  "pre-package-install",
  "post-package-install",
  "pre-package-update",
  "post-package-update",
  "pre-package-uninstall",
  "post-package-uninstall"
];
var COMPOSER_EVENT_WORDS = /* @__PURE__ */ new Set(["install", "i", "update", "u", "upgrade", "require", "r", "remove", "rm", "dump-autoload", "dumpautoload", "reinstall", "create-project"]);
var COMPOSER_CREATE_PROJECT_EVENTS = ["post-root-package-install", "post-create-project-cmd"];
var NO_SCRIPT_SWITCHES = /* @__PURE__ */ new Set(["--no-scripts", "--ignore-scripts", "--ignore-scripts=true"]);
var COMPOSER_ARCHIVE_EVENTS = ["pre-archive-cmd", "post-archive-cmd"];
var DIRECT_LIFECYCLE = /* @__PURE__ */ new Map([
  ["test", TEST_LIFECYCLE],
  ["start", ["prestart", "start", "poststart"]],
  ["stop", ["prestop", "stop", "poststop"]],
  ["restart", ["prerestart", "restart", "postrestart", "prestop", "stop", "poststop", "prestart", "start", "poststart"]],
  ["publish", ["prepublishOnly", "prepack", "prepare", "postpack", "publish", "postpublish"]],
  ["pack", ["prepack", "prepare", "postpack"]]
]);
var VERSION_HOOKS = ["preversion", "version", "postversion"];
var WRITE_SUBWORDS = /* @__PURE__ */ new Set(["set", "delete", "fix"]);
var FOLDER_OPTIONS = /* @__PURE__ */ new Map([
  ["npm", /* @__PURE__ */ new Set(["--prefix", "-C"])],
  ["pnpm", /* @__PURE__ */ new Set(["-C", "--dir"])],
  ["yarn", /* @__PURE__ */ new Set(["--cwd"])],
  ["bun", /* @__PURE__ */ new Set(["--cwd"])],
  ["composer", /* @__PURE__ */ new Set(["-d", "--working-dir"])]
]);
var WORKSPACE_SWITCHES = /* @__PURE__ */ new Map([
  ["npm", /* @__PURE__ */ new Set(["--workspaces", "-ws", "--include-workspace-root"])],
  ["pnpm", /* @__PURE__ */ new Set(["-r", "--recursive"])],
  ["yarn", /* @__PURE__ */ new Set()],
  ["bun", /* @__PURE__ */ new Set()],
  ["composer", /* @__PURE__ */ new Set()]
]);
var WORKSPACE_VALUES = /* @__PURE__ */ new Map([
  ["npm", /* @__PURE__ */ new Set(["-w", "--workspace"])],
  ["pnpm", /* @__PURE__ */ new Set(["--filter", "-F"])],
  ["yarn", /* @__PURE__ */ new Set(["--filter", "-F"])],
  ["bun", /* @__PURE__ */ new Set(["--filter", "-F"])],
  ["composer", /* @__PURE__ */ new Set()]
]);
var GLOBAL_SWITCHES = /* @__PURE__ */ new Set(["-g", "--global", "--location=global", "--localtion=global"]);
var WORKSPACE_WORDS = /* @__PURE__ */ new Set(["workspace", "workspaces"]);
var RUN_WORDS = /* @__PURE__ */ new Set(["run", "run-script", "rum", "urn"]);
var VALUE_OPTIONS = /* @__PURE__ */ new Set(["--loglevel", "--registry", "--userconfig", "--globalconfig", "--cache", "--tag", "--otp", "--access", "--scope", "--reporter"]);
var EXEC_WORDS = /* @__PURE__ */ new Set(["exec", "x", "dlx"]);
var EXEC_VALUE_OPTIONS = /* @__PURE__ */ new Set(["-p", "--package", "-w", "--workspace", "--prefix", "-C", "--dir", "--filter", "-F", "--cwd", "--registry"]);
var EXEC_CODE_OPTIONS = /* @__PURE__ */ new Set(["-c", "--call", "--shell-mode"]);
var NO_TAG_SWITCHES = /* @__PURE__ */ new Set(["--no-git-tag-version", "--git-tag-version=false"]);
var COMPOSER_BUILTINS = /* @__PURE__ */ new Set([
  "about",
  "archive",
  "audit",
  "browse",
  "home",
  "bump",
  "check-platform-reqs",
  "clear-cache",
  "clearcache",
  "config",
  "create-project",
  "depends",
  "why",
  "diagnose",
  "dump-autoload",
  "dumpautoload",
  "exec",
  "fund",
  "global",
  "help",
  "init",
  "install",
  "i",
  "licenses",
  "list",
  "outdated",
  "prohibits",
  "why-not",
  "reinstall",
  "remove",
  "require",
  "run-script",
  "run",
  "search",
  "self-update",
  "selfupdate",
  "show",
  "info",
  "status",
  "suggests",
  "update",
  "u",
  "upgrade",
  "validate"
]);
var YARN_BUILTINS = /* @__PURE__ */ new Set([
  "add",
  "audit",
  "autoclean",
  "bin",
  "cache",
  "check",
  "config",
  "constraints",
  "create",
  "dedupe",
  "dlx",
  "exec",
  "explain",
  "generate-lock-entry",
  "global",
  "help",
  "import",
  "info",
  "init",
  "install",
  "licenses",
  "link",
  "list",
  "login",
  "logout",
  "node",
  "npm",
  "outdated",
  "owner",
  "pack",
  "patch",
  "patch-commit",
  "plugin",
  "policies",
  "publish",
  "rebuild",
  "remove",
  "set",
  "stage",
  "tag",
  "team",
  "unlink",
  "unplug",
  "up",
  "upgrade",
  "upgrade-interactive",
  "version",
  "versions",
  "why",
  "workspace",
  "workspaces",
  "run"
]);
var PNPM_BUILTINS = /* @__PURE__ */ new Set([
  "add",
  "audit",
  "bin",
  "config",
  "create",
  "dedupe",
  "deploy",
  "dlx",
  "doctor",
  "env",
  "exec",
  "fetch",
  "import",
  "init",
  "install",
  "i",
  "install-test",
  "it",
  "licenses",
  "link",
  "list",
  "ls",
  "outdated",
  "pack",
  "patch",
  "patch-commit",
  "prune",
  "publish",
  "rebuild",
  "remove",
  "rm",
  "root",
  "server",
  "setup",
  "store",
  "unlink",
  "update",
  "up",
  "why",
  "version",
  "ci",
  "run",
  "test",
  "t",
  "start",
  "restart",
  "stop"
]);
var BUN_BUILTINS = /* @__PURE__ */ new Set([
  "test",
  "install",
  "i",
  "add",
  "a",
  "remove",
  "rm",
  "x",
  "build",
  "init",
  "create",
  "upgrade",
  "pm",
  "link",
  "unlink",
  "outdated",
  "publish",
  "patch",
  "repl",
  "exec",
  "run",
  "update",
  "audit",
  "info",
  "why"
]);
var FALLBACK_BUILTINS = /* @__PURE__ */ new Map([
  ["yarn", YARN_BUILTINS],
  ["pnpm", PNPM_BUILTINS],
  ["bun", BUN_BUILTINS]
]);
function withHooks(name) {
  return [`pre${name}`, name, `post${name}`];
}
function planExecRunner(args) {
  return execFrom(args, 0);
}
function execFrom(args, from) {
  const execCode = [];
  let k = from;
  while (k < args.length) {
    const a = args[k];
    if (a === "--") return { execAt: k + 1 < args.length ? k + 1 : null, execCode };
    const eq = /^(--[\w-]+)=(.*)$/s.exec(a);
    if (eq) {
      if (EXEC_CODE_OPTIONS.has(eq[1])) execCode.push({ at: k, value: eq[2] });
      k++;
      continue;
    }
    if (EXEC_CODE_OPTIONS.has(a)) {
      if (k + 1 < args.length) execCode.push({ at: k + 1, value: args[k + 1] });
      k += 2;
      continue;
    }
    if (a.startsWith("-")) {
      k += EXEC_VALUE_OPTIONS.has(a) ? 2 : 1;
      continue;
    }
    return { execAt: k, execCode };
  }
  return { execAt: null, execCode };
}
function planManager(manager, args) {
  const folderOptions = FOLDER_OPTIONS.get(manager);
  const workspaceSwitches = WORKSPACE_SWITCHES.get(manager);
  const workspaceValues = WORKSPACE_VALUES.get(manager);
  const words = [];
  const folders = [];
  const switches = /* @__PURE__ */ new Set();
  let workspaces = false;
  let global = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === "--") break;
    const eq = /^(--?[\w-]+)=(.*)$/s.exec(a);
    if (eq) {
      switches.add(a);
      if (GLOBAL_SWITCHES.has(a.toLowerCase())) global = true;
      if (folderOptions.has(eq[1])) folders.push({ at: k, value: eq[2] });
      if (workspaceValues.has(eq[1])) workspaces = true;
      continue;
    }
    if (a.startsWith("-") && a !== "-") {
      const takesValue = folderOptions.has(a) || workspaceValues.has(a) || VALUE_OPTIONS.has(a);
      if (manager !== "composer" && !takesValue && /^(true|false)$/.test(args[k + 1] ?? "")) {
        switches.add(`${a}=${args[k + 1]}`);
        k++;
        continue;
      }
      switches.add(a);
      if (GLOBAL_SWITCHES.has(a)) global = true;
      if (workspaceSwitches.has(a)) workspaces = true;
      if (folderOptions.has(a)) {
        if (k + 1 < args.length) folders.push({ at: k + 1, value: args[k + 1] });
        k++;
      } else if (workspaceValues.has(a)) {
        workspaces = true;
        if (args[k + 1] !== void 0 && !args[k + 1].startsWith("-")) k++;
      } else if (VALUE_OPTIONS.has(a)) k++;
      continue;
    }
    words.push({ value: a, at: k });
  }
  const file = manager === "composer" ? "composer.json" : "package.json";
  const first = words[0]?.value;
  const lifecycleFirst = (manager === "npm" || manager === "pnpm") && (first === "t" || first === "tst") ? "test" : first;
  const builtins = FALLBACK_BUILTINS.get(manager);
  let nameWord;
  const names = /* @__PURE__ */ new Set();
  if (manager === "composer") {
    if ((first === "run" || first === "run-script") && words[1] !== void 0) nameWord = words[1];
    else if (first !== void 0 && !COMPOSER_BUILTINS.has(first)) nameWord = words[0];
    if (first !== void 0 && COMPOSER_EVENT_WORDS.has(first)) for (const n of COMPOSER_INSTALL_EVENTS) names.add(n);
    if (first === "create-project") for (const n of COMPOSER_CREATE_PROJECT_EVENTS) names.add(n);
    if (first === "archive") for (const n of COMPOSER_ARCHIVE_EVENTS) names.add(n);
    if (nameWord !== void 0) names.add(nameWord.value);
  } else {
    if (RUN_WORDS.has(first ?? "")) nameWord = words[1];
    else if (manager === "yarn" && first === "workspace") nameWord = words[2];
    else if (manager === "yarn" && first === "workspaces") {
      const at = words.findIndex((w) => w.value === "run");
      nameWord = at !== -1 ? words[at + 1] : void 0;
    } else if (manager !== "npm" && first !== void 0 && !builtins.has(first) && !(manager === "bun" && /[./\\]/.test(first))) {
      nameWord = words[0];
    }
    if (first !== void 0) {
      if (INSTALL_WORDS.has(first)) for (const n of INSTALL_LIFECYCLE) names.add(n);
      for (const n of DIRECT_LIFECYCLE.get(lifecycleFirst ?? first) ?? []) names.add(n);
      if (first === "version" && (words.length > 1 || manager === "yarn")) for (const n of VERSION_HOOKS) names.add(n);
    }
    if (manager === "yarn" && words.length === 0) for (const n of INSTALL_LIFECYCLE) names.add(n);
    if (nameWord !== void 0) for (const n of withHooks(nameWord.value)) names.add(n);
  }
  if (manager === "yarn" && WORKSPACE_WORDS.has(first ?? "")) workspaces = true;
  if ((manager === "npm" || manager === "composer") && [...switches].some((s) => NO_SCRIPT_SWITCHES.has(s))) {
    names.clear();
    if (nameWord !== void 0) names.add(nameWord.value);
    if (lifecycleFirst !== void 0 && ["test", "start", "stop", "restart"].includes(lifecycleFirst)) names.add(lifecycleFirst);
  }
  const nameAt = [...new Set([words[0]?.at, nameWord?.at].filter((n) => n !== void 0))];
  const versionAt = words.findIndex((w) => w.value === "version");
  const versionIsCommand = versionAt === 0 || manager === "yarn" && WORKSPACE_WORDS.has(first ?? "") && versionAt > 0 || manager === "bun" && first === "pm" && versionAt === 1;
  let versionCommit = false;
  if (manager !== "composer" && versionIsCommand && !(manager === "bun" && versionAt === 0)) {
    const noTag = [...switches].some((s) => NO_TAG_SWITCHES.has(s)) || args.some((a, j) => a === "--git-tag-version" && args[j + 1] === "false");
    versionCommit = !noTag && (manager === "yarn" || words.length > versionAt + 1);
  }
  const writesPackage = isPackageWrite(manager, first, words);
  let exec = { execAt: null, execCode: [] };
  if (manager === "bun" && first === "exec") {
    if (words[1] !== void 0) exec = { execAt: null, execCode: [words[1]] };
  } else if (first !== void 0 && EXEC_WORDS.has(first) && (manager !== "composer" || first === "exec")) {
    exec = execFrom(args, words[0].at + 1);
  } else if (first !== void 0 && builtins !== void 0) {
    if (first === "run" && words[1] !== void 0) exec = { execAt: words[1].at, execCode: [] };
    else if (!builtins.has(first)) exec = { execAt: words[0].at, execCode: [] };
  }
  return { file, names: [...names], named: nameWord !== void 0, nameAt, folders, workspaces, versionCommit, writesPackage, global, ...exec };
}
function isPackageWrite(manager, first, words) {
  if (first === void 0) return false;
  if (manager === "composer") return first === "init" || first === "config" && words.length >= 3;
  if (first === "init" || first === "innit" || first === "create" || first === "set-script") return true;
  if ((manager === "npm" || manager === "pnpm") && first === "pkg") return WRITE_SUBWORDS.has(words[1]?.value ?? "");
  return false;
}

// src/lib/database-switches.ts
var ON = { database: true, test: true };
function readDatabaseSwitches(start, reader = defaultPackageReader) {
  const found = findUp(start, ".rsct.json", reader);
  if (found === null) return ON;
  const parsed = parsePackage(found.path, found.read);
  if (!parsed.ok) return ON;
  return { database: parsed.json.database_guard !== false, test: parsed.json.database_test_guard !== false };
}
var KEY_READ_RULE = "Read(~/.rsct/keys/**)";
var MAY_NAME = /rsct/i;
var MAY_SPLIT = /rsct|keys/i;
var MAY_REACH = /rsct|[*?[{$%`]/i;
var KEYS_PATH = /\.rsct[. ]*[\\/]+(?:\.[\\/]+)*keys\b/i;
var RSCT_HOME_KEYS = /\$(?:\{RSCT_HOME(?::?[-=?][^}]*)?\}|RSCT_HOME\b)[\\/]+(?:\.[\\/]+)*keys\b/i;
var QUOTED_RSCT = /(["'`])(?:[^"'`\n]*[\\/])?\.rsct[\\/. ]*\1/i;
var QUOTED_KEYS = /(["'`])[\\/]?keys(?:[\\/][^"'`\n]*)?\1/i;
var HOME_PREFIX = /^(?:~|\$(?:HOME|USERPROFILE|HOMEPATH|HOMEDRIVE\$HOMEPATH|env:(?:USERPROFILE|HOME|HOMEPATH|HOMEDRIVE\$env:HOMEPATH))|\$\{(?:HOME|USERPROFILE|HOMEPATH)(?::?[-=?][^}]*)?\}|\$\{env:(?:USERPROFILE|HOME|HOMEPATH)\}|\$\{env:HOMEDRIVE\}\$\{env:HOMEPATH\}|\$\{HOMEDRIVE\}\$\{HOMEPATH\}|%(?:USERPROFILE|HOMEPATH|HOMEDRIVE%%HOMEPATH)%)(?=$|[\\/])/i;
var RSCT_PREFIX = /^(?:\$RSCT_HOME|\$\{RSCT_HOME(?::?[-=?][^}]*)?\})(?=$|[\\/])/i;
var DYNAMIC_PIECE = /[$%`]/;
var DYNAMIC_SPAN = /\$\{[^}]*\}|\$\([^)]*\)?|\$\w+(?::\w+)?|\$[@*#?$!-]|%[^%]+%|`[^`]*`?/g;
var ROOTED = /^(?:[\\/~$%]|[a-zA-Z]:[\\/])/;
var GLOB_PIECE = /[*?[{]/;
var DOT_GLOB = /(?:^|[\\/])\.[^\\/]*[*?[{]/;
var NOT_RSCT = /^(?!\.rsct$).*$/s;
var LEAVES_BASE = /^(?:[\\/~$%]|[a-zA-Z]:[\\/])/;
var MAX_PATH_CHARS = 4096;
var MAX_PIECES = 256;
var MAX_BRACES = 64;
var NULL_TARGETS = /* @__PURE__ */ new Set(["/dev/null", "nul", "nul:", "$null"]);
var GREP_FAMILY = /* @__PURE__ */ new Set(["grep", "egrep", "fgrep", "ggrep", "gegrep", "gfgrep", "rgrep", "zgrep", "zegrep", "zfgrep", "ugrep", "ug"]);
var GREP_SHORT = "efmABCdD";
var GREP_LONG = /* @__PURE__ */ new Set(["--regexp", "--file", "--max-count", "--after-context", "--before-context", "--context", "--directories", "--devices", "--include", "--exclude", "--exclude-dir", "--exclude-from", "--label", "--binary-files", "--group-separator"]);
var RG_SHORT = "efgtTmABCjrEMd";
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
var RG_LONG = new Set([...SEARCH_LONG, "--color", "--maxdepth", "--generate"].filter((f) => f !== "--ignore"));
var COUNTED_LONG = /* @__PURE__ */ new Set(["--after", "--before", "--context", "--proximate"]);
var OTHER_LONG = new Set([...SEARCH_LONG].filter((f) => !COUNTED_LONG.has(f)));
var OTHER_SEARCHERS = /* @__PURE__ */ new Set(["ag", "ack", "ack-grep", "pt", "sift"]);
var DIFF_LONG = /* @__PURE__ */ new Set(["--exclude", "--exclude-from", "--ignore-matching-lines", "--show-function-line", "--label", "--starting-file", "--width", "--ifdef", "--to-file", "--from-file", "--unified", "--context", "--tabsize", "--horizon-lines", "--line-format", "--old-line-format", "--new-line-format", "--unchanged-line-format", "--old-group-format", "--new-group-format", "--changed-group-format", "--unchanged-group-format", "--palette"]);
var FD_LONG = /* @__PURE__ */ new Set(["--and", "--extension", "--type", "--max-depth", "--min-depth", "--exact-depth", "--exclude", "--threads", "--color", "--size", "--changed-within", "--changed-before", "--change-newer-than", "--change-older-than", "--owner", "--base-directory", "--search-path", "--path-separator", "--ignore-file", "--max-results", "--format", "--batch-size"]);
var TAR_LONG = /* @__PURE__ */ new Set(["--file", "--directory", "--files-from", "--exclude-from", "--exclude", "--newer", "--after-date", "--label", "--owner", "--group", "--mode", "--mtime", "--transform", "--use-compress-program", "--blocking-factor", "--index-file", "--listed-incremental", "--suffix", "--volno-file", "--tape-length", "--rsh-command", "--info-script", "--format"]);
var COPY_LONG = /* @__PURE__ */ new Set(["--target-directory", "--suffix"]);
var RSYNC_LONG = /* @__PURE__ */ new Set(["--exclude", "--include", "--filter", "--rsh", "--rsync-path", "--log-file", "--files-from", "--password-file", "--link-dest", "--compare-dest", "--copy-dest", "--partial-dir", "--temp-dir", "--chown", "--chmod", "--usermap", "--groupmap", "--port", "--timeout", "--contimeout", "--bwlimit", "--max-size", "--min-size", "--block-size", "--backup-dir", "--suffix", "--out-format", "--info", "--debug", "--exclude-from", "--include-from", "--remote-option", "--modify-window"]);
var FIND_EXEC = /* @__PURE__ */ new Set(["-exec", "-execdir", "-ok", "-okdir"]);
var FIND_FILE_OUTPUT = /* @__PURE__ */ new Set(["-fprint", "-fprint0", "-fprintf", "-fls"]);
var GCI_VALUES = ["path", "literalpath", "pspath", "lp", "filter", "include", "exclude", "depth", "attributes"];
var COPY_ITEM_VALUES = ["path", "literalpath", "pspath", "lp", "destination", "filter", "include", "exclude", "credential", "tosession", "fromsession"];
var COMPRESS_VALUES = ["path", "literalpath", "pspath", "lp", "destinationpath", "compressionlevel"];
var PATH_PARAMS = ["path", "literalpath", "pspath"];
var COMMON_VALUES = ["erroraction", "warningaction", "informationaction", "progressaction", "errorvariable", "warningvariable", "informationvariable", "outvariable", "outbuffer", "pipelinevariable", "ea", "infa", "proga", "ev", "wv", "iv", "ov", "ob", "pv"];
var ITEM_GETTERS = /* @__PURE__ */ new Set(["get-item", "gi", "get-childitem", "gci"]);
var PATH_GETTERS = /* @__PURE__ */ new Set(["resolve-path", "rvpa", "convert-path", "cvpa"]);
var JOIN_VALUES = ["path", "childpath", "additionalchildpath"];
function defaultKeyHomes(env = process.env) {
  const homes = [homedir(), env.HOME, env.USERPROFILE].filter((h) => typeof h === "string" && h.length > 0);
  return [.../* @__PURE__ */ new Set([...homes, ...homes.map(realHome)])];
}
function realHome(home) {
  try {
    return realpathSync(home);
  } catch {
    return home;
  }
}
function keyFolders(homes, platform) {
  const windows = platform === "win32";
  const rsct = [];
  const seen = /* @__PURE__ */ new Set();
  for (const home of homes) {
    const pieces = splitPath(`${home}/.rsct`, windows);
    if (pieces === null) continue;
    const id = pieces.join("/");
    if (seen.has(id)) continue;
    seen.add(id);
    rsct.push(pieces);
  }
  return { windows, homes: [...homes], rsct, keys: rsct.map((r) => [...r, "keys"]), near: /* @__PURE__ */ new Map(), pieces: /* @__PURE__ */ new Map(), far: /* @__PURE__ */ new Map(), stays: /* @__PURE__ */ new Map() };
}
function namesKeyFolder(text) {
  if (!MAY_NAME.test(text)) return false;
  const t = text.split(KEY_READ_RULE).join(" ");
  return KEYS_PATH.test(t) || RSCT_HOME_KEYS.test(t) || QUOTED_RSCT.test(t) && QUOTED_KEYS.test(t);
}
function splitsKeyFolder(values) {
  let rsct = false;
  let keys = false;
  for (const value of values) {
    if (!MAY_SPLIT.test(value)) continue;
    const w = value.replace(/\\/g, "/").replace(/\/+$/, "").replace(/[. ]+$/, "").toLowerCase();
    if (w === ".rsct" || w.endsWith("/.rsct")) rsct = true;
    if (w === "keys" || w.startsWith("keys/") || w === "./keys" || w.startsWith("./keys/")) keys = true;
  }
  return rsct && keys;
}
function reachesKeyFolder(value, base, folders) {
  if (!MAY_REACH.test(value) && !nearKeys(base, folders)) return false;
  const at = cachedPiece(folders);
  return patternsOf(value, base, folders).some((p) => folders.keys.some((k) => within(p, k, at)));
}
function nearKeys(base, folders) {
  if (base === void 0) return false;
  let near = folders.near.get(base);
  if (near === void 0) {
    near = insideRsctFolder(base, void 0, folders);
    folders.near.set(base, near);
  }
  return near;
}
function coversRsctFolder(value, base, folders) {
  const at = cachedPiece(folders);
  return patternsOf(value, base, folders).some((p) => folders.rsct.some((r) => upTo(p, r, at)) || folders.keys.some((k) => within(p, k, at)));
}
function insideRsctFolder(value, base, folders) {
  const at = cachedPiece(folders);
  return patternsOf(value, base, folders).some((p) => folders.rsct.some((r) => within(p, r, at)));
}
function entersRsctFolder(value, base, folders) {
  return wordPaths(value, base, folders.homes).some((path) => {
    const pieces = splitPath(path, folders.windows);
    const at = cachedPiece(folders);
    return pieces !== null && folders.rsct.some((r) => within(pieces, r, (c) => c !== "**" && DYNAMIC_PIECE.test(c) ? NOT_RSCT : at(c)));
  });
}
function nextKeyBases(target, bases, folders) {
  const paths = [...new Set(bases.flatMap((b) => wordPaths(target, b, folders.homes)))];
  return paths.length > 0 ? paths : null;
}
function isOpaque(value) {
  return /^[$%`]/.test(value) && HOME_PREFIX.exec(value) === null;
}
function isNullTarget(value) {
  return NULL_TARGETS.has(value.toLowerCase());
}
function pipedItemRoots(name, args, fed = null) {
  if (name === "join-path") return joinedPath(powerShellScan(args, JOIN_VALUES));
  if (!ITEM_GETTERS.has(name) && !PATH_GETTERS.has(name) && name !== "ls" && name !== "dir") return null;
  const roots = powerShellRoots(powerShellScan(args, GCI_VALUES));
  if (roots.length > 0) return roots;
  if (fed !== null) return [...fed];
  return name === "get-item" || name === "gi" || PATH_GETTERS.has(name) ? null : ["."];
}
function traversalOf(name, args, dialect, piped) {
  const powershell = dialect === "powershell";
  const fed = (roots) => roots.length === 0 && piped !== void 0 ? [...piped] : roots;
  if (GREP_FAMILY.has(name)) {
    const s = scan(args, GREP_SHORT, GREP_LONG);
    const always = name === "ugrep" || name === "ug" || name === "rgrep";
    const recursive = always || s.short.has("r") || s.short.has("R") || s.long.includes("--recursive") || s.long.includes("--dereference-recursive") || s.valued.some(([f, v]) => (f === "-d" || f === "--directories") && v === "recurse");
    if (!recursive) return null;
    return { roots: searchRoots(s, explicitPattern(s)), lists: false };
  }
  if (name === "rg") {
    const s = scan(args, RG_SHORT, RG_LONG);
    const files = s.long.includes("--files");
    return { roots: searchRoots(s, files || explicitPattern(s)), lists: files };
  }
  if (OTHER_SEARCHERS.has(name)) {
    const values = name === "ag" ? "mGgp" : "mGg";
    const readings = [args, countedArgs(args)].map((a) => scan(a, values, OTHER_LONG));
    const files = readings.some((s) => s.valued.some(([f]) => f === "-g")) || (name === "ack" || name === "ack-grep") && readings[0].short.has("f");
    return { roots: [...new Set(readings.flatMap((s) => searchRoots(s, files || s.valued.some(([f]) => f === "--match"))))], lists: files };
  }
  if (name === "git") return gitTraversal(args);
  if (name === "diff" || name === "gdiff" || name === "colordiff") {
    const s = scan(args, "UCxXIFLSWD", DIFF_LONG);
    if (!s.short.has("r") && !s.long.includes("--recursive")) return null;
    const files = s.valued.filter(([f]) => f === "--to-file" || f === "--from-file").map(([, v]) => v);
    return { roots: [...s.operands, ...files], lists: false };
  }
  if (name === "find" && !powershell || name === "gfind") return findTraversal(args);
  if (name === "fd" || name === "fdfind") return fdTraversal(args);
  if (name === "tar" || name === "bsdtar" || name === "gtar") return tarTraversal(args);
  if (name === "zip") {
    const s = scan(zipSources(args), "bntPZsO", /* @__PURE__ */ new Set());
    const recursive = s.short.has("r") || s.short.has("R") || s.long.includes("--recurse-paths") || s.long.includes("--recurse-patterns");
    const patterns = s.short.has("R") || s.long.includes("--recurse-patterns");
    return recursive ? { roots: patterns ? [...s.operands.slice(1), "."] : s.operands.slice(1), lists: false } : null;
  }
  if (name === "7z" || name === "7za" || name === "7zz" || name === "7zr") {
    const ops = args.filter((a) => !a.startsWith("-"));
    const recursive = args.some((a) => /^-r0?$/i.test(a));
    return ops[0] === "a" || ops[0] === "u" ? { roots: recursive ? ops.slice(2).map(wildcardParent) : ops.slice(2), lists: false } : null;
  }
  if (name === "cp" && !powershell || name === "gcp") {
    const s = scan(args, "tS", COPY_LONG);
    const recursive = s.short.has("r") || s.short.has("R") || s.short.has("a") || s.long.includes("--recursive") || s.long.includes("--archive");
    return recursive ? { roots: sources(s), lists: false } : null;
  }
  if (name === "mv" && !powershell || name === "gmv") return { roots: sources(scan(args, "tS", COPY_LONG)), lists: false };
  if (name === "ln" || name === "gln") {
    const s = scan(args, "tS", COPY_LONG);
    return { roots: s.operands.length === 1 ? s.operands : sources(s), lists: false };
  }
  if (name === "rsync") {
    const s = scan(args, "efBTM", RSYNC_LONG);
    const recursive = s.short.has("r") || s.short.has("a") || s.long.includes("--recursive") || s.long.includes("--archive");
    return recursive ? { roots: s.operands.slice(0, -1).filter(isLocal), lists: false } : null;
  }
  if (name === "scp") {
    const s = scan(args, "cFiJlmoPSDX", /* @__PURE__ */ new Set());
    return s.short.has("r") ? { roots: s.operands.slice(0, -1).filter(isLocal), lists: false } : null;
  }
  if (name === "ditto") return { roots: scan(args, "", /* @__PURE__ */ new Set(["--arch"])).operands.slice(0, -1), lists: false };
  if (name === "get-childitem" || name === "gci" || powershell && (name === "ls" || name === "dir")) {
    const p = powerShellScan(args, GCI_VALUES);
    const recursive = recurses(p, true) || p.named.some(([n]) => isPrefix(n, "depth"));
    if (!recursive) return null;
    const roots = fed(powerShellRoots(p)).map(wildcardParent);
    return { roots: roots.length > 0 ? roots : ["."], lists: true };
  }
  if (name === "copy-item" || name === "cpi" || name === "copy" || powershell && name === "cp") {
    const p = powerShellScan(args, COPY_ITEM_VALUES);
    return recurses(p, false) ? { roots: fed(powerShellRoots(p)), lists: false } : null;
  }
  if (name === "move-item" || name === "mi" || name === "move" || powershell && name === "mv") {
    return { roots: fed(powerShellRoots(powerShellScan(args, COPY_ITEM_VALUES))), lists: false };
  }
  if (name === "compress-archive") return { roots: fed(powerShellRoots(powerShellScan(args, COMPRESS_VALUES))), lists: false };
  if (name === "robocopy" || name === "xcopy") {
    const positional = args.filter((a) => slashPieces(a) === null);
    const recursive = args.some((a) => slashPieces(a)?.some((x) => x === "s" || x === "e" || x === "mir") === true);
    return recursive && positional.length > 0 ? { roots: [wildcardParent(positional[0])], lists: false } : null;
  }
  if (name === "findstr") {
    const options = args.filter(isSlashOption);
    if (!options.some((o) => /^\/\/?[a-z]*s[a-z]*$/i.test(o))) return null;
    const positional = args.filter((a) => !isSlashOption(a));
    const specs = options.some((o) => /^\/\/?[cg]:/i.test(o)) ? positional : positional.slice(1);
    const folders = options.filter((o) => /^\/\/?d:/i.test(o)).flatMap((o) => o.slice(o.indexOf(":") + 1).split(";"));
    return { roots: folders.length > 0 ? folders : specs.map(specRoot), lists: false };
  }
  if (name === "dir" && !powershell) {
    if (!args.some((a) => slashPieces(a)?.includes("s") === true)) return null;
    const positional = args.filter((a) => slashPieces(a) === null);
    return { roots: positional.length > 0 ? positional.map(wildcardParent) : ["."], lists: true };
  }
  return null;
}
function scan(args, shortValues, longValues) {
  const operands = [];
  const short = /* @__PURE__ */ new Set();
  const long = [];
  const valued = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === "--") {
      operands.push(...args.slice(k + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq === -1 ? a : a.slice(0, eq);
      long.push(name);
      if (eq !== -1) valued.push([name, a.slice(eq + 1)]);
      else if (longValues.has(name) && k + 1 < args.length) valued.push([name, args[++k]]);
      continue;
    }
    if (a.length > 1 && a.startsWith("-")) {
      const letters = a.slice(1);
      for (let j = 0; j < letters.length; j++) {
        const l = letters[j];
        short.add(l);
        if (shortValues.includes(l)) {
          const attached = letters.slice(j + 1);
          if (attached.length > 0) valued.push([`-${l}`, attached]);
          else if (k + 1 < args.length) valued.push([`-${l}`, args[++k]]);
          break;
        }
      }
      continue;
    }
    operands.push(a);
  }
  return { operands, short, long, valued };
}
function countedArgs(args) {
  const out = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if ((/^-[A-Za-z]*[ABCp]$/.test(a) || COUNTED_LONG.has(a)) && /^\d+$/.test(args[k + 1] ?? "")) out.push(`${a}=${args[++k]}`);
    else out.push(a);
  }
  return out;
}
function zipSources(args) {
  let list = false;
  return args.filter((a) => {
    if (a.startsWith("-")) list = /^(?:-[xi]|--exclude|--include)$/.test(a);
    return !list;
  });
}
function explicitPattern(s) {
  return s.valued.some(([f]) => f === "-e" || f === "-f" || f === "--regexp" || f === "--file");
}
function searchRoots(s, explicit) {
  const roots = explicit ? s.operands : s.operands.slice(1);
  return roots.length > 0 ? roots : ["."];
}
function sources(s) {
  return s.valued.some(([f]) => f === "-t" || f === "--target-directory") ? s.operands : s.operands.slice(0, -1);
}
function isLocal(p) {
  return /^[a-zA-Z]:[\\/]/.test(p) || !/^[^\\/]*:/.test(p);
}
function gitTraversal(args) {
  let k = 0;
  let dir;
  while (k < args.length && args[k].startsWith("-")) {
    const a = args[k];
    if (a === "-C" && k + 1 < args.length) {
      const v = args[k + 1];
      dir = dir === void 0 || ROOTED.test(v) ? v : joinPath(dir, v);
    }
    if (/^-[Cc]$/.test(a) || a === "--git-dir" || a === "--work-tree" || a === "--namespace") k++;
    k++;
  }
  const t = gitVerb(args[k], args.slice(k + 1));
  return t === null || dir === void 0 ? t : { ...t, roots: t.roots.map((r) => ROOTED.test(r) ? r : joinPath(dir, r)) };
}
function gitVerb(verb, rest) {
  const noIndex = rest.includes("--no-index");
  const others = rest.filter((a) => a !== "--no-index");
  if (verb === "grep" && noIndex) {
    const s = scan(others, GREP_SHORT, GREP_LONG);
    return { roots: searchRoots(s, explicitPattern(s)), lists: false };
  }
  if (verb !== "diff") return null;
  const operands = scan(others, "UlSO", DIFF_LONG).operands;
  return noIndex || operands.length === 2 ? { roots: operands, lists: false } : null;
}
function findTraversal(args) {
  let k = 0;
  const roots = [];
  while (k < args.length && /^-(?:[HLPEXdsx]+|O\d*|D|f)$/.test(args[k])) {
    if (args[k] === "-f" && k + 1 < args.length) roots.push(args[k + 1]);
    if (args[k] === "-D" || args[k] === "-f") k++;
    k++;
  }
  if (args[k] === "--") k++;
  while (k < args.length && !/^[-(!)]/.test(args[k]) && args[k] !== "\\(") roots.push(args[k++]);
  return { roots: roots.length > 0 ? roots : ["."], lists: !args.some((a) => FIND_EXEC.has(a) || FIND_FILE_OUTPUT.has(a)) };
}
function fdTraversal(args) {
  const execAt = args.findIndex((a) => /^(?:-x|-X|--exec|--exec-batch)$/.test(a) || /^--exec(?:-batch)?=/.test(a));
  const end = execAt === -1 ? -1 : args.indexOf(";", execAt + 1);
  const s = scan(execAt === -1 ? args : [...args.slice(0, execAt), ...end === -1 ? [] : args.slice(end + 1)], "etdEjcSo", FD_LONG);
  const extra = s.valued.filter(([f]) => f === "--search-path" || f === "--base-directory").map(([, v]) => v);
  const roots = [...s.operands.slice(1), ...extra];
  return { roots: roots.length > 0 ? roots : ["."], lists: execAt === -1 };
}
function nextDir(dir, value) {
  return ROOTED.test(value) || dir === "." ? value : joinPath(dir, value);
}
function tarTraversal(args) {
  let creates = false;
  let dir = ".";
  const roots = [];
  let k = 0;
  if (args.length > 0 && !args[0].startsWith("-")) {
    k = 1;
    for (const l of args[0]) {
      if ("cru".includes(l)) creates = true;
      if (l === "C") {
        const v = args[k++];
        if (v !== void 0) dir = nextDir(dir, v);
      } else if ("fbTXN".includes(l)) k++;
    }
  }
  for (; k < args.length; k++) {
    const a = args[k];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq === -1 ? a : a.slice(0, eq);
      if (name === "--create" || name === "--append" || name === "--update") creates = true;
      const value = eq !== -1 ? a.slice(eq + 1) : TAR_LONG.has(name) ? args[++k] : void 0;
      if (name === "--directory" && value !== void 0) dir = nextDir(dir, value);
      continue;
    }
    if (a.length > 1 && a.startsWith("-")) {
      const letters = a.slice(1);
      for (let j = 0; j < letters.length; j++) {
        const l = letters[j];
        if ("cru".includes(l)) creates = true;
        if ("CfbTXN".includes(l)) {
          const attached = letters.slice(j + 1);
          const value = attached.length > 0 ? attached : args[++k];
          if (l === "C" && value !== void 0) dir = nextDir(dir, value);
          break;
        }
      }
      continue;
    }
    for (const form of braceForms(a) ?? [a]) roots.push(ROOTED.test(form) ? form : joinPath(dir, form));
  }
  return creates ? { roots, lists: false } : null;
}
function powerShellScan(args, own) {
  const values = [...own, ...COMMON_VALUES];
  const named = [];
  const switches = [];
  const positional = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    const m = /^-([A-Za-z][\w-]*)(?::(.*))?$/.exec(a);
    if (m === null) {
      positional.push(a);
      continue;
    }
    const name = m[1].toLowerCase();
    if (m[2] !== void 0) named.push([name, m[2]]);
    else if (values.some((v) => isPrefix(name, v)) && k + 1 < args.length) named.push([name, args[++k]]);
    else switches.push(name);
  }
  return { named, switches, positional };
}
function joinedPath(p) {
  const named = (full) => p.named.find(([n]) => isPrefix(n, full))?.[1];
  const parts = [named("path") ?? p.positional[0], named("childpath") ?? p.positional[named("path") === void 0 ? 1 : 0], named("additionalchildpath")];
  const given = parts.filter((x) => x !== void 0 && x.length > 0);
  return given.length > 0 ? [given.join("/")] : null;
}
function powerShellRoots(p) {
  const values = p.named.filter(([n]) => n === "lp" || PATH_PARAMS.some((v) => isPrefix(n, v))).map(([, v]) => v);
  if (values.length === 0 && p.positional.length > 0) values.push(p.positional[0]);
  return values.flatMap((v) => v.split(",")).map((v) => v.trim().replace(/^(["'])([\s\S]*)\1$/, "$2")).filter((v) => v.length > 0);
}
function isPrefix(name, full) {
  return name.length > 0 && full.startsWith(name);
}
function slashPieces(a) {
  if (/^\/\/?[a-z](?:\/[a-z])+$/i.test(a)) return a.split("/").filter((x) => x.length > 0).map((x) => x.toLowerCase());
  return isSlashOption(a) ? [a.replace(/^\/\/?/, "").replace(/:[\s\S]*$/, "").toLowerCase()] : null;
}
function isSlashOption(a) {
  return /^\/\/?[A-Za-z?]+(?::.*)?$/.test(a);
}
function recurses(p, alias) {
  const named = (n) => isPrefix(n, "recurse") || alias && n === "s";
  return p.switches.some(named) || p.named.some(([n, v]) => named(n) && v.trim().toLowerCase() !== "$false");
}
function specRoot(spec) {
  const s = spec.replace(/\\/g, "/");
  const at = s.lastIndexOf("/");
  const last = s.slice(at + 1);
  if (!/[*?]/.test(last)) return s;
  return at === -1 ? "." : at === 0 ? "/" : s.slice(0, at);
}
function wildcardParent(path) {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (!/[*?[]/.test(path.slice(at + 1))) return path;
  const drive = /^[a-zA-Z]:/.test(path);
  if (at === -1) return drive ? path.slice(0, 2) : ".";
  return at === 0 || at === 2 && drive ? path.slice(0, at + 1) : path.slice(0, at);
}
function patternsOf(value, base, folders) {
  if (base !== void 0 && farFromRsct(base, folders) && staysUnder(value, folders)) return [];
  const out = [];
  for (const path of wordPaths(value, base, folders.homes)) {
    const pieces = splitPath(path, folders.windows);
    if (pieces !== null) out.push(pieces);
  }
  return out;
}
function farFromRsct(base, folders) {
  let far = folders.far.get(base);
  if (far === void 0) {
    const pieces = folders.windows && /^[\\/]mnt[\\/]*$/.test(base) ? null : splitPath(base, folders.windows);
    const at = cachedPiece(folders);
    far = pieces !== null && !folders.rsct.some((r) => upTo(pieces, r, at) || within(pieces, r, at));
    folders.far.set(base, far);
  }
  return far;
}
function staysUnder(value, folders) {
  let stays = folders.stays.get(value);
  if (stays === void 0) {
    stays = pathForms(value).every((form) => !LEAVES_BASE.test(form) && !form.split(/[\\/]/).includes(".."));
    folders.stays.set(value, stays);
  }
  return stays;
}
function cachedPiece(folders) {
  return (c) => {
    let piece2 = folders.pieces.get(c);
    if (piece2 === void 0) {
      piece2 = pieceOf(c);
      folders.pieces.set(c, piece2);
    }
    return piece2;
  };
}
function wordPaths(value, base, homes) {
  if (value.length === 0 || value.length > MAX_PATH_CHARS || /[\r\n]/.test(value)) return [];
  return pathForms(value).flatMap((v) => plainPaths(v, base, homes));
}
function pathForms(value) {
  const forms = braceForms(value) ?? [value];
  const dotted = forms.flatMap((v) => dotForms(v) ?? [v]);
  return dotted.length > MAX_BRACES ? forms : dotted;
}
function dotForms(value) {
  if (!DOT_GLOB.test(value)) return null;
  let forms = [""];
  for (const part of value.split(/([\\/])/)) {
    const piece2 = part.startsWith(".") && GLOB_PIECE.test(part) ? pieceOf(part) : part;
    const alts = piece2 instanceof RegExp ? [part, ...["..", "."].filter((d) => piece2.test(d))] : [part];
    forms = forms.flatMap((f) => alts.map((a) => f + a));
    if (forms.length > MAX_BRACES) return null;
  }
  return forms;
}
function plainPaths(value, base, homes) {
  const home = HOME_PREFIX.exec(value);
  if (home !== null) return homes.map((h) => `${h}/${value.slice(home[0].length)}`);
  const rsct = RSCT_PREFIX.exec(value);
  if (rsct !== null) return homes.map((h) => `${h}/.rsct/${value.slice(rsct[0].length)}`);
  if (/^[$%`]/.test(value)) return [];
  const drive = base === void 0 ? null : /^[a-zA-Z]:/.exec(base);
  if (drive !== null && /^[\\/](?![\\/])/.test(value) && !/^[\\/](?:mnt[\\/])?[a-zA-Z](?=$|[\\/])/.test(value)) return [`${drive[0]}${value}`];
  if (/^(?:[\\/]|[a-zA-Z]:[\\/])/.test(value)) return [value];
  return base === void 0 ? [] : [joinPath(base, value)];
}
function braceForms(value) {
  let forms = [value];
  for (let grew = false; ; grew = true) {
    const next = [];
    for (const form of forms) {
      next.push(...leadingBraces(form) ?? [form]);
      if (next.length > MAX_BRACES) return null;
    }
    if (next.length === forms.length) return grew ? forms : null;
    forms = next;
  }
}
function leadingBraces(value) {
  if (!value.startsWith("{")) return null;
  let depth = 0;
  const cuts = [];
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === "{") depth++;
    else if (c === "," && depth === 1) cuts.push(i);
    else if (c === "}" && --depth === 0) {
      if (cuts.length === 0 || cuts.length >= MAX_BRACES) return null;
      const rest = value.slice(i + 1);
      return [1, ...cuts.map((k) => k + 1)].map((from, n) => value.slice(from, n < cuts.length ? cuts[n] : i) + rest);
    }
  }
  return null;
}
function joinPath(base, rest) {
  return /[\\/]$/.test(base) ? `${base}${rest}` : `${base}/${rest}`;
}
function splitPath(path, windows) {
  if (path.length > MAX_PATH_CHARS) return null;
  let p = path.replace(/\\/g, "/");
  if (windows) p = p.replace(/^\/mnt\/([a-zA-Z])(?=\/|$)/, "$1:").replace(/^\/([a-zA-Z])(?=\/|$)/, "$1:");
  let root;
  let rest;
  const drive = /^([a-zA-Z]):(?=\/|$)/.exec(p);
  if (drive !== null) {
    root = `${drive[1].toLowerCase()}:`;
    rest = p.slice(2);
  } else if (windows && p.startsWith("//")) {
    root = "//";
    rest = p.slice(2);
  } else if (p.startsWith("/")) {
    root = windows ? "?:" : "";
    rest = p.slice(1);
  } else return null;
  const out = [root];
  for (const c of rest.split("/")) {
    if (c === "" || c === ".") continue;
    if (c === "..") {
      if (out.length > 1) out.pop();
      continue;
    }
    const t = c.replace(/[. ]+$/, "");
    out.push((t.length > 0 ? t : c).toLowerCase());
    if (out.length > MAX_PIECES) return null;
  }
  return out;
}
function pieceOf(c) {
  if (c === "**") return "**";
  const s = (DYNAMIC_PIECE.test(c) ? fixedPart(c) : c).replace(/\{\}/g, "*");
  if (!GLOB_PIECE.test(s)) return s;
  try {
    return new RegExp(`^${globSource(s)}$`, "is");
  } catch {
    return /^.*$/s;
  }
}
function fixedPart(c) {
  const s = c.replace(DYNAMIC_SPAN, "*");
  return /[$`]/.test(s) ? "*" : s;
}
function globSource(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "*") out += ".*";
    else if (ch === "?") out += ".";
    else if (ch === "[") {
      const end = s.indexOf("]", i + 2);
      if (end === -1) {
        out += "\\[";
        continue;
      }
      let body = s.slice(i + 1, end);
      if (body.startsWith("!")) body = `^${body.slice(1)}`;
      out += `[${body.replace(/\\/g, "\\\\")}]`;
      i = end;
    } else if (ch === "{") {
      const end = closingBrace(s, i);
      if (end === -1) {
        out += "\\{";
        continue;
      }
      out += `(?:${splitTop(s.slice(i + 1, end)).map(globSource).join("|")})`;
      i = end;
    } else out += ch.replace(/[.+^$()|\\\]}]/g, "\\$&");
  }
  return out;
}
function closingBrace(s, at) {
  let depth = 0;
  for (let i = at; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return i;
  }
  return -1;
}
function splitTop(s) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}") depth--;
    else if (s[i] === "," && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}
function pieceMatches(p, name) {
  if (p === "**") return true;
  return typeof p === "string" ? p === name : p.test(name);
}
function within(p, t, at, pi = 0, ti = 0) {
  if (ti === t.length) return true;
  if (pi === p.length) return false;
  const piece2 = at(p[pi]);
  if (piece2 === "**") return within(p, t, at, pi + 1, ti) || within(p, t, at, pi, ti + 1);
  return pieceMatches(piece2, t[ti]) && within(p, t, at, pi + 1, ti + 1);
}
function upTo(p, t, pieceAt) {
  const failed = /* @__PURE__ */ new Set();
  const go = (pi, ti) => {
    if (pi === p.length) return true;
    const at = pi * (t.length + 1) + ti;
    if (failed.has(at)) return false;
    const piece2 = pieceAt(p[pi]);
    const ok = piece2 === "**" ? go(pi + 1, ti) || ti < t.length && go(pi, ti + 1) : ti < t.length && pieceMatches(piece2, t[ti]) && go(pi + 1, ti + 1);
    if (!ok) failed.add(at);
    return ok;
  };
  return go(0, 0);
}

// src/lib/dialog-text.ts
var SPEC_LABEL_LIMIT = 200;
var DIALOG_UNCUT = Number.POSITIVE_INFINITY;
var LINE_BREAK_CODES = [10, 11, 12, 13, 133, 8232, 8233];
var BREAK_RUNS = new RegExp(`[${String.fromCharCode(9, ...LINE_BREAK_CODES)}]+`, "g");
var FORMAT = new RegExp("\\p{Cf}", "gu");
var CONTROL = new RegExp("\\p{Cc}", "gu");
var MARK_PILE = new RegExp("(\\p{M}{4})\\p{M}+", "gu");
function specLabel(text, limit = SPEC_LABEL_LIMIT) {
  const flat2 = text.replace(FORMAT, "").replace(BREAK_RUNS, " ").replace(CONTROL, "").replace(MARK_PILE, "$1");
  const points = Array.from(flat2);
  return points.length > limit ? `${points.slice(0, limit - 1).join("")}\u2026` : flat2;
}

// src/lib/secrets.ts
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
function closingQuote(line, quote2, from) {
  for (let j = from; j < line.length; j++) {
    if (line[j] === "\\") {
      j++;
      continue;
    }
    if (line[j] !== quote2) continue;
    if (line[j + 1] === quote2) {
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
    const quote2 = line[open] ?? "";
    if (QUOTES.has(quote2)) {
      const closing = closingQuote(line, quote2, open + 1);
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
  let quote2 = "";
  for (let i = 0; i < line.length; i++) {
    inside[i] = quote2 === "" ? 0 : 1;
    const c = line[i];
    if (c === "\\") {
      if (i + 1 < line.length) inside[i + 1] = quote2 === "" ? 0 : 1;
      i++;
      continue;
    }
    if (quote2 === "" && QUOTES.has(c)) quote2 = c;
    else if (c === quote2) quote2 = "";
  }
  inside[line.length] = quote2 === "" ? 0 : 1;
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
var ANSWERS_WITHOUT_THE_DEVELOPER = /* @__PURE__ */ new Set(["dontAsk", "auto"]);
var CLAUDE_FOLDER = /(?:\.claude|claude_config_dir)[}/]*projects|(?:claude_config_dir|(?:~|(?<![\w-])(?:home(?:dir)?|userprofile|xdg_config_home))(?:[\s/+%(){}\]]|-childpath|\.joinpath)+\.claude)\}*\/?(?![\w./}-])/;
var PROJECTS_FOLDER = /(?<![\w.-])projects(?![\w.-])/;
var MEMORY_FOLDER = /(?<![\w.-])memory(?:\.md)?(?![\w.-])/;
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
function flat(text) {
  return text.replace(/["']/g, "").replace(/[\\/]+/g, "/").replace(/, ?| \/ /g, "/").toLowerCase().replace(/\b([a-z]):\//g, "/$1/");
}
function withOwnFolder(text, transcript) {
  const own = typeof transcript === "string" ? flat(transcript) : "";
  const at = own.lastIndexOf("/projects/");
  if (at < 1) return text;
  const config = own.slice(0, at);
  const [above, name] = config.split("/").slice(-2);
  const known = text.replaceAll(config, "~/.claude");
  return name === ".claude" ? known : known.replaceAll(`/${above}/${name}`, "/~/.claude").replaceAll(`/${name}`, "/.claude");
}
function fromClaudeFolder(text) {
  const at = text.search(CLAUDE_FOLDER);
  return at === -1 ? "" : text.slice(at);
}
function namesClaudeMemory(command, cwd, transcript) {
  const text = `${fromClaudeFolder(withOwnFolder(flat(cwd), transcript))}
${withOwnFolder(flat(command), transcript)}`;
  return MEMORY_FOLDER.test(text) && PROJECTS_FOLDER.test(fromClaudeFolder(text));
}
function askBeforeMemoryCommand(command, session, call) {
  const project = projectWithMemory(session);
  if (project === null) return null;
  if (project.holdsSecret(command)) {
    return { exitCode: 2, message: "[rsct] Terminal command blocked: it names Claude Code's memory and looks like it holds a credential, and the project memory never keeps one. Write it without the value; if it is not a credential, the developer runs it in their own terminal." };
  }
  if (typeof call.mode === "string" && ANSWERS_WITHOUT_THE_DEVELOPER.has(call.mode)) {
    const way = call.mode === "auto" ? "To write, use the Write or Edit tool, which asks the developer; to read, use the Read tool. Or the developer changes the mode for this step." : "The developer changes the mode for this step, or runs it in their own terminal.";
    return { exitCode: 2, message: `[rsct] Terminal command blocked: it names Claude Code's project folders and a memory, and a change to that memory needs the developer's answer while the project memory is on, and this session's permission mode (${call.mode}) can answer without them. ${way} If the memory it names is something else, run that part as a command of its own.` };
  }
  return { exitCode: 0, message: null, ask: "[rsct] Project memory: this command names Claude Code's project folders and a memory, and later sessions read that memory as true. Approve it only if you want what it does there to stay." };
}

// src/lib/cmd-strict.ts
var VALUE = "$RSCT_CMD_VALUE";
var FOLDER_UNKNOWN = `cd -- ${VALUE}`;
var PUSHD_UNKNOWN = `pushd -- ${VALUE}`;
var MAX_BUILTIN_WORDS = 64;
var STRICT_PREFIX = "cmd would read this text by rules the guard does not model";
var INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0085\u00a0\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\ufeff\ue000]/;
var RUNNERS = /* @__PURE__ */ new Set(["if", "else", "call", "start", "do"]);
var GLUED = /^(for|if|else|call|start|do)[/+[\]().:\\"]/i;
var FOLDER_NAMES = /^(cd|chdir|pushd|popd)$/i;
var FOLDER_GLUED = /^(cd|chdir|pushd|popd)[^a-z0-9]/i;
function deny(what) {
  return { deny: `${STRICT_PREFIX} (${what}), so the command was refused \u2014 write the command plainly, without it` };
}
function strictConstruct(text) {
  if (INVISIBLE.test(text)) return "an invisible or control character";
  if (text.includes("^")) return "a caret `^`";
  if ((text.match(/%/g) ?? []).length >= 2) return "two or more `%`: a cmd variable, which cmd replaces before it splits the line";
  if ((text.match(/!/g) ?? []).length >= 2) return "two or more `!`: a variable that delayed expansion replaces";
  if (text.includes('\\"')) return "a backslash before a quote";
  return null;
}
function quoteConstruct(text) {
  if ((text.match(/"/g) ?? []).length % 2 === 1) return "an unpaired quote";
  const blanked = text.replace(/(^|[\s&|<>()])""(?=[\s&|<>()]|$)/g, "$1  ");
  if (blanked.includes('""')) return "two quotes inside a word";
  return null;
}
function tokenize(text, loose, split) {
  const toks = [];
  let cur = null;
  let inQuote = false;
  let depth = 0;
  let atCommand = true;
  const flush = () => {
    if (cur !== null) toks.push({ t: "w", w: cur });
    cur = null;
  };
  const add = (ch) => {
    cur ??= { raw: "", v: "", q: false };
    cur.raw += ch;
    cur.v += ch;
    atCommand = false;
  };
  const op = (v) => {
    flush();
    toks.push({ t: "op", v });
    if (loose) inQuote = false;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const active = loose || !inQuote;
    if (c === '"') {
      cur ??= { raw: "", v: "", q: false };
      if (!loose) {
        cur.q = true;
        cur.raw += '"';
      }
      inQuote = !inQuote;
      atCommand = false;
      i++;
      continue;
    }
    if (active && (c === "&" || c === "|")) {
      if (text[i + 1] === c) {
        op(c + c);
        i += 2;
      } else {
        op(c);
        i++;
      }
      atCommand = true;
      continue;
    }
    if (active && c === "\n") {
      op("\n");
      atCommand = true;
      i++;
      continue;
    }
    if (active && c === "(" && !loose && (split || atCommand && cur === null)) {
      op("(");
      depth++;
      atCommand = true;
      i++;
      continue;
    }
    if (active && c === ")" && !loose && (split || depth > 0)) {
      op(")");
      depth = Math.max(0, depth - 1);
      atCommand = false;
      i++;
      continue;
    }
    if (active && (c === "<" || c === ">")) {
      const fd = cur;
      if (fd !== null && !fd.q && /^\d$/.test(fd.v) && text[i - 1] === fd.v) cur = null;
      else flush();
      let o = c;
      i++;
      if (c === ">" && text[i] === ">") {
        o = ">>";
        i++;
      }
      if (text[i] === "&") {
        i++;
        while (i < text.length && /\d/.test(text[i])) i++;
        toks.push({ t: "redir", v: o + "&", target: false });
        continue;
      }
      toks.push({ t: "redir", v: o, target: true });
      continue;
    }
    if (active && (c === " " || c === "	" || c === "\r")) {
      flush();
      i++;
      continue;
    }
    add(c);
    i++;
  }
  flush();
  return toks;
}
function commandsOf(toks) {
  const out = [];
  let cur = { words: [], redirs: [], piped: false };
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === "w") {
      cur.words.push(t.w);
      continue;
    }
    if (t.t === "redir") {
      const next = toks[k + 1];
      if (t.target && next !== void 0 && next.t === "w") {
        cur.redirs.push({ op: t.v, target: next.w });
        k++;
      } else if (!t.target) cur.redirs.push({ op: t.v, target: null });
      continue;
    }
    out.push(cur);
    cur = { words: [], redirs: [], piped: t.v === "|" };
  }
  out.push(cur);
  return out;
}
function q(s) {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}
function splitDelims(w) {
  const parts = [];
  let raw = "";
  let inQ = false;
  const push = () => {
    if (raw.length > 0) parts.push({ raw, v: raw.replace(/"/g, ""), q: raw.includes('"') });
    raw = "";
  };
  for (const ch of w.raw) {
    if (ch === '"') inQ = !inQ;
    if (!inQ && (ch === "," || ch === ";" || ch === "=")) {
      push();
      continue;
    }
    raw += ch;
  }
  push();
  return parts;
}
function normalizeHead(words) {
  let k = 0;
  while (k < words.length) {
    const stripped = words[k].raw.replace(/^[@,;=]+/, "");
    if (stripped.length > 0) return [...splitDelims({ ...words[k], raw: stripped }), ...words.slice(k + 1)];
    k++;
  }
  return [];
}
function redirText(c) {
  return c.redirs.filter((r) => r.target !== null).map((r) => ` ${r.op} ${q(r.target.v)}`).join("");
}
function folderLine(name, args, rooted) {
  if (name === "popd") return ["popd"];
  if (name === "pushd") {
    if (args.length === 0) return [];
    const host2 = hostFolder(args[0].v);
    if (args.length > 1 || /^[a-z]:(?![\\/])/i.test(args[0].v) || /^(\\\\|\/\/)/.test(args[0].v) || host2 === null) return [FOLDER_UNKNOWN];
    return [rootedLine(`pushd -- ${q(host2)}`, PUSHD_UNKNOWN, args[0].v, rooted)];
  }
  const targets = args.filter((w) => !/^\/d$/i.test(w.v));
  const withD = targets.length !== args.length;
  if (targets.length === 0) return [];
  if (targets.length > 1) return [FOLDER_UNKNOWN];
  const t = targets[0].v;
  if (/^(\\\\|\/\/|\/d)/i.test(t)) return [FOLDER_UNKNOWN];
  if (!withD && /^[a-z]:[\\/]/i.test(t)) return [`${FOLDER_UNKNOWN} ${q(t)}`];
  if (/^[a-z]:/i.test(t) && (!withD || !/^[a-z]:[\\/]/i.test(t))) return [FOLDER_UNKNOWN];
  const host = hostFolder(t);
  return host === null ? [FOLDER_UNKNOWN] : [rootedLine(`cd -- ${q(host)}`, FOLDER_UNKNOWN, t, rooted)];
}
function rootedLine(line, unknownLine, target, rooted, platform = process.platform) {
  if (platform === "win32" || !target.startsWith("/")) return line;
  rooted.seen = true;
  return rooted.unknown ? unknownLine : line;
}
function hostFolder(target, platform = process.platform) {
  if (platform === "win32") return target;
  if (/^[a-z]:/i.test(target) || target.startsWith("\\")) return null;
  return target.replace(/\\/g, "/");
}
function spendLines(lines, spend) {
  let bytes = 0;
  for (const l of lines) bytes += Buffer.byteLength(l, "utf8");
  return bytes === 0 ? null : spend(bytes, "read");
}
function slashCut(program2, rest, redir) {
  const slash = program2.indexOf("/");
  if (slash <= 0) return [];
  const before = program2.slice(0, slash);
  if (/[\\:]/.test(before) || /^\.\.?$/.test(before)) return [];
  return [[q(before), ...rest].join(" ") + redir, [q(before), q(program2.slice(slash)), ...rest].join(" ") + redir];
}
function plainLines(words, redir, folderKnown, rooted) {
  if (words.length === 0) return [];
  const head = words[0];
  if (FOLDER_NAMES.test(head.v)) return head.q || !folderKnown ? [FOLDER_UNKNOWN] : folderLine(head.v.toLowerCase(), words.slice(1), rooted);
  const glued = folderKnown && words.length === 1 ? /^(?:cd|chdir)(\.\.|\\)$/i.exec(head.raw) : null;
  if (glued !== null) return [`${FOLDER_UNKNOWN} ${q(glued[1])}`];
  if (FOLDER_GLUED.test(head.raw) || /^[a-z]:$/i.test(head.v)) return [FOLDER_UNKNOWN];
  const rest = words.slice(1).map((w) => q(w.v));
  return [[q(head.v), ...rest].join(" ") + redir, ...head.q ? [] : slashCut(head.v, rest, redir)];
}
function commandLines(c, rooted, spend) {
  const words = normalizeHead(c.words);
  const redir = redirText(c);
  if (words.length === 0) return c.redirs.some((r) => r.target !== null) ? [`':'${redir}`] : [];
  const head = words[0];
  if (GLUED.test(head.raw)) return "a cmd builtin glued to a symbol";
  const name = head.q ? null : head.v.toLowerCase();
  if (name === "for") return "`for`";
  if (name === null || !RUNNERS.has(name)) {
    const plain = plainLines(words, redir, true, rooted);
    const over = spendLines(plain, spend);
    return over === null ? plain : { deny: over };
  }
  const rest = words.slice(1).flatMap(splitDelims);
  if (rest.length > MAX_BUILTIN_WORDS) return `an \`if\`, \`else\`, \`call\`, \`start\` or \`do\` line longer than ${MAX_BUILTIN_WORDS} words`;
  if (rest.some((w) => !w.q && /^for$/i.test(w.v))) return "`for`";
  const conditional = name === "if" || name === "else" || name === "start" || rest.some((w) => /^(if|else|start)$/i.test(w.v));
  const started = name === "start" || rest.some((w) => /^start$/i.test(w.v));
  const startFolder = started && rest.some((w) => /^\/d/i.test(w.v));
  const lines = /* @__PURE__ */ new Set();
  for (let k = 0; k < rest.length; k++) {
    const plain = plainLines(rest.slice(k), redir, !conditional && k === 0 && name === "call", rooted);
    const over = spendLines(plain, spend);
    if (over !== null) return { deny: over };
    for (const l of plain) lines.add(startFolder ? `( ${FOLDER_UNKNOWN} && ${l} )` : l);
  }
  return [...lines];
}
function translate(text, loose, split, rooted, spend) {
  const lines = [];
  for (const c of commandsOf(tokenize(text, loose, split))) {
    const r = commandLines(c, rooted, spend);
    if (typeof r === "string" || !Array.isArray(r)) return r;
    if (r.length === 0) continue;
    if (c.piped) {
      const [first, ...more] = r;
      if (lines.length > 0) lines[lines.length - 1] += ` | ${first}`;
      else lines.push(`':' | ${first}`);
      lines.push(...more);
    } else lines.push(...r);
  }
  return lines;
}
function quoteVariants(text, quote2) {
  const trimmed = text.replace(/^[ \t]+/, "");
  if (quote2 === "none" || !trimmed.startsWith('"')) return [trimmed];
  const last = trimmed.lastIndexOf('"');
  const stripped = last > 0 ? trimmed.slice(1, last) + trimmed.slice(last + 1) : trimmed.slice(1);
  const inner = last > 0 ? trimmed.slice(1, last) : "";
  const keeps = quote2 === "both" || last > 0 && !inner.includes('"') && !/[&<>()@^|]/.test(inner) && /\s/.test(inner);
  return keeps ? [trimmed, stripped] : [stripped];
}
function strictReadings(text, quote2, spend = () => null) {
  const construct = strictConstruct(text);
  if (construct !== null) return [deny(construct)];
  let variants = quoteVariants(text, quote2);
  if (text.includes("!")) variants = [...variants, ...variants.map((x) => x.replace("!", ""))];
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const v of variants) {
    const qc = quoteConstruct(v);
    if (qc !== null) return [deny(qc)];
    const modes = /[()]/.test(v) ? [[false, false], [true, false], [false, true]] : [[false, false], [true, false]];
    for (const [loose, split] of modes) {
      const over = spend(Buffer.byteLength(v, "utf8"), "read");
      if (over !== null) return [{ deny: over }];
      const rooted = { unknown: false, seen: false };
      const r = translate(v, loose, split, rooted, spend);
      if (typeof r === "string") {
        if (loose || split) continue;
        return [deny(r)];
      }
      if (!Array.isArray(r)) return [r];
      const results = rooted.seen ? [r, translate(v, loose, split, { unknown: true, seen: false }, spend)] : [r];
      for (const x of results) {
        if (typeof x === "string") continue;
        if (!Array.isArray(x)) return [x];
        const key = x.join("\n");
        if (x.length === 0 || seen.has(key)) continue;
        seen.add(key);
        out.push({ bash: key });
      }
    }
  }
  return out;
}

// src/lib/cmd-reading.ts
var SWITCH = /^\/(?:[^/]*\/)*?([ckr])(.*)$/is;
var UNREADABLE = "\uE000";
var VALUE2 = "$RSCT_CMD_VALUE";
var PERCENT_SPAN = /%[^%\r\n]+%/g;
var BANG_SPAN = /![^!\r\n]+!/g;
var FOLDER_UNKNOWN2 = `cd -- ${VALUE2}`;
var FOLDER_NAMES2 = /^(cd|chdir|pushd|popd)$/i;
var FOLDER_GLUED2 = /^(cd|chdir|pushd|popd)[^a-z0-9]/i;
var RUNNERS2 = /* @__PURE__ */ new Set(["if", "else", "call", "start", "do", "for"]);
var BLOCK_OPENERS = /* @__PURE__ */ new Set(["if", "else", "do"]);
var GLUED2 = /^(for|if|else|call|start|do)(?=[/+[\]().:\\"])/i;
var FOR_START = /(?:^|[\s&|()@])for\s/gi;
var FOR_IN = /%%?(\S)\s+in\s*\(/iy;
var MAX_VARIANTS = 128;
var IF_OPERATORS = /* @__PURE__ */ new Set(["equ", "neq", "lss", "leq", "gtr", "geq"]);
var START_VALUE_SWITCHES = /* @__PURE__ */ new Set(["/d", "/node", "/affinity", "/machine"]);
var MAX_FOR_HEADERS = 4;
var MAX_FOR_ITEMS = 8;
var MAX_CARET_PASSES = 32;
var DENY_CMD_FOR_F = "`for /f` runs the command in its parentheses and reads its output; the guard does not read that command, so it was refused \u2014 run the command plainly";
var DENY_LONG = `${STRICT_PREFIX} (an \`if\`, \`else\`, \`call\`, \`start\`, \`do\` or \`for\` line longer than ${MAX_BUILTIN_WORDS} words), so the command was refused \u2014 write the command plainly, without it`;
var DENY_SLOW = "the guard could not finish judging this command in time, so it was refused. Split it into shorter commands";
var DENY_MANY = `${STRICT_PREFIX} (too many ways to read it), so the command was refused \u2014 write the command plainly`;
function cmdCommandText(args) {
  let switchAt = -1;
  let letter = "";
  let rest = "";
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (!a.startsWith("/")) continue;
    const m = SWITCH.exec(a);
    if (m) {
      switchAt = k;
      letter = m[1].toLowerCase();
      rest = m[2];
      break;
    }
  }
  const afterSwitch = switchAt === -1 ? null : [...rest.length > 0 ? [rest] : [], ...args.slice(switchAt + 1)];
  let innerSwitch = null;
  for (let k = 0; k < (switchAt === -1 ? args.length : switchAt); k++) {
    const a = args[k];
    const at = a.indexOf("/");
    const m = at > 0 ? SWITCH.exec(a.slice(at)) : null;
    if (m) {
      innerSwitch = [...m[2].length > 0 ? [m[2]] : [], ...args.slice(k + 1)];
      break;
    }
  }
  const firstPlain = args.findIndex((a) => !a.startsWith("/"));
  const plain = firstPlain !== -1 && (switchAt === -1 || firstPlain < switchAt) ? args.slice(firstPlain) : null;
  return { afterSwitch, innerSwitch, plain, bodiesAreCommands: switchAt === -1 || letter === "k" };
}
function cmdLines(words) {
  const plain = words.join(" ");
  const quoted = words.map((w) => w.length === 0 || /[\s"]/.test(w) ? `"${w}"` : w).join(" ");
  return plain === quoted ? [plain] : [plain, quoted];
}
function cmdReadings(text, source, expired = () => false, spend = () => null) {
  const out = readingsOf(text, source, expired, spend);
  if (!text.includes("\r") || out.some((r) => "deny" in r)) return out;
  return [...out, ...readingsOf(text.replace(/\r/g, ""), source, expired, spend)];
}
function readingsOf(text, source, expired, spend) {
  if (source === "switch") return strictReadings(text, "switch", spend);
  if (source === "stdin") return strictReadings(text, "none", spend);
  if (source === "script") return strictReadings(text, "both", spend);
  return imitationReadings(text, expired, spend);
}
function imitationReadings(text, expired, spend) {
  const variants = textVariants(text, spend);
  if (variants === null) return [{ deny: DENY_MANY }];
  if ("deny" in variants) return [variants];
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const v of variants) {
    const modes = /[()]/.test(v) ? [[false, true], [true, true], [false, false]] : [[false, true], [true, true]];
    for (const [loose, split] of modes) {
      if (expired()) return [{ deny: DENY_SLOW }];
      const over = spend(Buffer.byteLength(v, "utf8"), "read");
      if (over !== null) return [{ deny: over }];
      const commands = commandsOf2(tokenize2(v, loose, split));
      const real = !loose && (!split || modes.length === 2);
      const rooted = { unknown: false, seen: false };
      const first = translate2(commands, real, rooted, spend);
      for (const r of rooted.seen ? [first, translate2(commands, real, { unknown: true, seen: false }, spend)] : [first]) {
        const key = "deny" in r ? `deny:${r.deny}` : r.lines.join("\n");
        if (seen.has(key)) continue;
        seen.add(key);
        if ("deny" in r) out.push({ deny: r.deny });
        else if (r.lines.length > 0) out.push({ bash: key });
      }
    }
  }
  return out;
}
function textVariants(text, spend) {
  let set = new Set(quoteVariants(text, "both"));
  const steps = [(t) => forVariants(t, spend), caretVariants, percentVariants, (t) => [t, t.replace(BANG_SPAN, UNREADABLE)]];
  for (const step of steps) {
    const next = /* @__PURE__ */ new Set();
    for (const t of set) {
      const xs = step(t);
      if (xs === null || !Array.isArray(xs)) return xs;
      for (const x of xs) next.add(x);
    }
    if (next.size > MAX_VARIANTS) return null;
    set = next;
  }
  return [...set];
}
function forHeaders(text) {
  const sets = [];
  let close = -1;
  for (let p = text.indexOf("%"); p !== -1; p = text.indexOf("%", p + 1)) {
    FOR_IN.lastIndex = p;
    const m = FOR_IN.exec(text);
    if (m === null) continue;
    const open = p + m[0].length;
    if (close < open) close = text.indexOf(")", open);
    if (close === -1) break;
    sets.push({ at: p, name: m[1], open, close });
  }
  const out = [];
  let k = 0;
  let newline = -2;
  FOR_START.lastIndex = 0;
  while (out.length <= MAX_FOR_HEADERS) {
    const start = FOR_START.exec(text);
    if (start === null) break;
    const from = start.index + start[0].length;
    while (k < sets.length && sets[k].at < from) k++;
    if (newline !== -1 && newline < from) newline = text.indexOf("\n", from);
    const set = sets[k];
    if (set !== void 0 && (newline === -1 || newline >= set.at)) {
      out.push({ end: set.close + 1, name: set.name, set: text.slice(set.open, set.close) });
      FOR_START.lastIndex = set.close + 1;
    } else FOR_START.lastIndex = start.index + 1;
  }
  return out;
}
function forVariants(text, spend) {
  const found = forHeaders(text);
  if (found.length > MAX_FOR_HEADERS) return null;
  const headers = found.map((h) => {
    const name = h.name;
    const letter = /[a-z]/i.test(name) ? `[${name.toLowerCase()}${name.toUpperCase()}]` : name.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
    return { end: h.end, ref: new RegExp(`%%?(?:~[a-zA-Z]*(?:\\$[^:%\\s]*:)?)?${letter}`, "g"), items: forItems(h.set).slice(0, MAX_FOR_ITEMS) };
  });
  if (headers.length === 0) return [text];
  const sizes = /* @__PURE__ */ new Map();
  const bytesOf = (s) => {
    let b = sizes.get(s);
    if (b === void 0) sizes.set(s, b = Buffer.byteLength(s, "utf8"));
    return b;
  };
  const state = { over: null };
  const apply = (pick) => {
    state.over = null;
    let t = text;
    for (let n = headers.length - 1; n >= 0 && state.over === null; n--) {
      const h = headers[n];
      t = t.slice(0, h.end) + t.slice(h.end).replace(h.ref, (m) => {
        if (state.over !== null) return m;
        const s = pick(n);
        const grows = bytesOf(s) - Buffer.byteLength(m, "utf8");
        if (grows > 0) state.over = spend(grows, "fill");
        return s;
      });
    }
    return state.over === null ? t : null;
  };
  const out = [text];
  const picks = [() => UNREADABLE];
  headers.forEach((h, n) => {
    for (const item of h.items) picks.push((k) => k === n ? item : UNREADABLE);
  });
  for (const pick of picks) {
    const t = apply(pick);
    if (t === null) return { deny: state.over };
    out.push(t);
  }
  return out;
}
function forItems(set) {
  const items = [];
  let cur = "";
  let inQ = false;
  for (const ch of set + " ") {
    if (ch === '"') inQ = !inQ;
    if (!inQ && /[\s,;=]/.test(ch)) {
      if (cur.length > 0) items.push(cur.replace(/"/g, ""));
      cur = "";
      continue;
    }
    cur += ch;
  }
  return items;
}
function caretVariants(text) {
  if (!text.includes("^")) return [text];
  const passes = (text.match(/\|/g) ?? []).length + (text.includes("!") ? 1 : 0);
  const out = [text];
  let t = text;
  for (let n = 0; n < passes; n++) {
    const next = caretPass(t);
    if (next === t) break;
    if (n === MAX_CARET_PASSES) return null;
    t = next;
    out.push(t);
  }
  return out;
}
function caretPass(text) {
  let out = "";
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') inQ = !inQ;
    if (c === "^" && !inQ) {
      if (i + 1 < text.length) out += text[++i];
      continue;
    }
    out += c;
  }
  return out;
}
function percentVariants(text) {
  const first = text.indexOf("%");
  if (first === -1) return [text];
  const shifted = text.slice(first + 1).replace(PERCENT_SPAN, (span) => /[&|<>()]/.test(span) ? span : UNREADABLE);
  return [text, text.replace(PERCENT_SPAN, UNREADABLE), text.slice(0, first + 1) + shifted];
}
function isSpace(c, loose) {
  return c === " " || c === "	" || c === "\r" || c === "\v" || c === "\f" || loose && c === "\xA0";
}
function tokenize2(text, loose, split) {
  const toks = [];
  let cur = null;
  let inQuote = false;
  let depth = 0;
  let atCommand = true;
  const word = () => cur ??= { v: "", raw: "", dyn: false, q: false };
  const flush = () => {
    if (cur !== null) toks.push({ t: "w", ...cur });
    cur = null;
  };
  const add = (ch) => {
    const w = word();
    if (ch === UNREADABLE) w.dyn = true;
    w.v += ch;
    w.raw += ch;
    atCommand = false;
  };
  const operator = (v) => {
    flush();
    toks.push({ t: "op", v });
    if (loose) inQuote = false;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const active = loose || !inQuote;
    if (c === '"') {
      const w = word();
      w.q = true;
      w.raw += '"';
      inQuote = !inQuote;
      atCommand = false;
      i++;
      continue;
    }
    if (c === "^" && active) {
      const next = text[i + 1];
      if (next === void 0) i++;
      else if (loose && isSpace(next, loose)) i++;
      else if (next === "\n") i += 2;
      else if (next === "\r" && text[i + 2] === "\n") i += 3;
      else {
        add(next);
        i += 2;
      }
      continue;
    }
    if (active && (c === "&" || c === "|")) {
      if (text[i + 1] === c) {
        operator(c + c);
        i += 2;
      } else {
        operator(c);
        i++;
      }
      atCommand = true;
      continue;
    }
    if (active && c === "\n") {
      operator(c);
      atCommand = true;
      i++;
      continue;
    }
    if (active && c === "(" && (split || atCommand && cur === null)) {
      operator(c);
      depth++;
      atCommand = true;
      i++;
      continue;
    }
    if (active && c === ")" && (split || depth > 0)) {
      operator(c);
      depth = Math.max(0, depth - 1);
      atCommand = false;
      i++;
      continue;
    }
    if (active && (c === "<" || c === ">")) {
      const fd = cur;
      if (fd !== null && !fd.q && !fd.dyn && /^\d$/.test(fd.v) && text[i - 1] === fd.v) cur = null;
      else flush();
      let op = c;
      i++;
      if (c === ">" && text[i] === ">") {
        op = ">>";
        i++;
      }
      if (text[i] === "&") {
        i++;
        while (i < text.length && /\d/.test(text[i])) i++;
        toks.push({ t: "redir", v: op + "&", target: false });
        continue;
      }
      toks.push({ t: "redir", v: op, target: true });
      continue;
    }
    if (!inQuote && isSpace(c, loose)) {
      flush();
      i++;
      continue;
    }
    add(c);
    i++;
  }
  flush();
  return toks;
}
function commandsOf2(toks) {
  const commands = [];
  let current = { words: [], redirs: [], piped: false, openedBy: null };
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === "w") {
      current.words.push({ v: t.v, raw: t.raw, dyn: t.dyn, q: t.q });
      continue;
    }
    if (t.t === "redir") {
      const next = toks[k + 1];
      if (t.target && next !== void 0 && next.t === "w") {
        current.redirs.push({ op: t.v, target: { v: next.v, raw: next.raw, dyn: next.dyn, q: next.q } });
        k++;
      } else if (!t.target) current.redirs.push({ op: t.v, target: null });
      continue;
    }
    commands.push(current);
    current = { words: [], redirs: [], piped: t.v === "|", openedBy: t.v };
  }
  commands.push(current);
  return commands;
}
function q2(s) {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}
function quote(w) {
  return w.dyn ? VALUE2 : q2(w.v);
}
function program(w, real) {
  return w.dyn && !real ? `"${VALUE2}"` : quote(w);
}
function piece(w, from, to) {
  const raw = w.raw.slice(from, to);
  return { v: w.v.slice(from, to), raw, dyn: raw.includes(UNREADABLE), q: raw.includes('"') };
}
function normalizeHead2(words) {
  let first = 0;
  while (first < words.length && /^[@,;=]*$/.test(words[first].raw)) first++;
  const out = words.slice(first);
  if (out.length === 0) return out;
  const head = out[0];
  const lead = /^[@,;=]+/.exec(head.raw)?.[0].length ?? 0;
  const w = lead > 0 ? piece(head, lead) : head;
  const quoteAt = w.raw.indexOf('"');
  const prefix = quoteAt === -1 ? w.raw : w.raw.slice(0, quoteAt);
  const cuts = [prefix.search(/[,;=]/), GLUED2.exec(w.raw)?.[1].length ?? -1].filter((n) => n > 0);
  const at = cuts.length === 0 ? -1 : Math.min(...cuts);
  if (at === -1) out[0] = w;
  else {
    const rest = piece(w, at).raw.replace(/^[,;=+[\]]+/, "");
    const tail = rest.length > 0 ? [piece(w, w.raw.length - rest.length)] : [];
    out.splice(0, 1, piece(w, 0, at), ...tail);
  }
  return out;
}
function splitDelims2(w) {
  const parts = [];
  let start = 0;
  let inQ = false;
  for (let i = 0; i <= w.raw.length; i++) {
    const ch = w.raw[i];
    if (ch === '"') inQ = !inQ;
    if (i === w.raw.length || !inQ && (ch === "," || ch === ";" || ch === "=")) {
      if (i > start) parts.push(start === 0 && i === w.raw.length ? w : { v: w.raw.slice(start, i).replace(/"/g, ""), raw: w.raw.slice(start, i), dyn: w.raw.slice(start, i).includes(UNREADABLE), q: w.raw.slice(start, i).includes('"') });
      start = i + 1;
    }
  }
  return parts;
}
function lower(w) {
  return w === void 0 || w.dyn ? null : w.v.toLowerCase();
}
function redirText2(redirs) {
  return redirs.filter((r) => r.target !== null).map((r) => ` ${r.op} ${quote(r.target)}`).join("");
}
function folderLine2(name, args, rooted) {
  if (name === "popd") return ["popd"];
  if (name === "pushd") {
    if (args.length === 0) return [];
    if (args.length > 1 || args[0].dyn) return [FOLDER_UNKNOWN2];
    const t2 = args[0].v;
    const host2 = hostFolder(t2);
    if (/^[a-z]:(?![\\/])/i.test(t2) || /^(\\\\|\/\/)/.test(t2) || host2 === null) return [FOLDER_UNKNOWN2];
    return [rootedLine(`pushd -- ${q2(host2)}`, PUSHD_UNKNOWN, t2, rooted)];
  }
  const targets = args.filter((w) => w.dyn || !/^\/d$/i.test(w.v));
  const withD = targets.length !== args.length;
  if (targets.length === 0) return [];
  if (targets.length > 1 || targets[0].dyn) return [FOLDER_UNKNOWN2];
  const t = targets[0].v;
  if (/^(\\\\|\/\/|\/d)/i.test(t)) return [FOLDER_UNKNOWN2];
  if (!withD && /^[a-z]:[\\/]/i.test(t)) return [`${FOLDER_UNKNOWN2} ${q2(t)}`];
  if (/^[a-z]:/i.test(t) && (!withD || !/^[a-z]:[\\/]/i.test(t))) return [FOLDER_UNKNOWN2];
  const host = hostFolder(t);
  return host === null ? [FOLDER_UNKNOWN2] : [rootedLine(`cd -- ${q2(host)}`, FOLDER_UNKNOWN2, t, rooted)];
}
function changesFolder(name) {
  return FOLDER_NAMES2.test(name) || FOLDER_GLUED2.test(name) || /^[a-z]:$/i.test(name);
}
function runtimeLine(words, redir, real) {
  if (!words.some((w) => w.raw.includes('"'))) return null;
  const head = words[0];
  const name = head.v.replace(/"/g, "");
  if (!head.dyn && changesFolder(name)) return FOLDER_UNKNOWN2;
  const args = splitWindowsCommandLine(words.slice(1).map((w) => w.raw).join(" "));
  return [head.dyn ? program(head, real) : q2(name), ...args.map((a) => a.includes(UNREADABLE) ? VALUE2 : q2(a))].join(" ") + redir;
}
function plainLines2(words, redir, folderKnown, real, rooted) {
  if (words.length === 0) return [];
  const head = words[0];
  if (!head.dyn && FOLDER_NAMES2.test(head.v)) return head.q || !folderKnown ? [FOLDER_UNKNOWN2] : folderLine2(head.v.toLowerCase(), words.slice(1), rooted);
  const glued = folderKnown && words.length === 1 ? /^(?:cd|chdir)(\.\.|\\)$/i.exec(head.raw) : null;
  if (glued !== null) return [`${FOLDER_UNKNOWN2} ${q2(glued[1])}`];
  if (!head.dyn && (FOLDER_GLUED2.test(head.raw) || /^[a-z]:$/i.test(head.v))) return [FOLDER_UNKNOWN2];
  const rest = words.slice(1).map(quote);
  const lines = [[program(head, real), ...rest].join(" ") + redir];
  if (!head.dyn && !head.q) lines.push(...slashCut(head.v, rest, redir));
  const runtime = runtimeLine(words, redir, real);
  if (runtime !== null) lines.push(runtime);
  return lines;
}
function isForF(w) {
  return /^\/f/.test(lower(w) ?? "");
}
function commandLines2(words, redirs, real, rooted, spend) {
  const w = normalizeHead2(words);
  const redir = redirText2(redirs);
  if (w.length === 0) return { lines: redirs.some((r) => r.target !== null) ? [`':'${redir}`] : [] };
  const name = lower(w[0]);
  if (name === null || !RUNNERS2.has(name)) {
    const plain = plainLines2(w, redir, true, real, rooted);
    const over = spendLines(plain, spend);
    return over === null ? { lines: plain } : { deny: over };
  }
  const rest = w.slice(1).flatMap(splitDelims2);
  if (rest.length > MAX_BUILTIN_WORDS) return { deny: DENY_LONG };
  const conditional = name !== "call" && name !== "do" ? true : rest.some((x) => /^(if|else|start|for)$/.test(lower(x) ?? ""));
  const startFolder = (name === "start" || rest.some((x) => lower(x) === "start")) && rest.some((x) => /^\/d/.test(lower(x) ?? ""));
  if (name === "for" && !rest.some((x) => lower(x) === "do")) return { lines: [] };
  const starts = valueStarts(name, rest);
  const lines = /* @__PURE__ */ new Set();
  for (let k = 0; k < rest.length; k++) {
    if (rest[k].dyn && !starts.has(k)) continue;
    const plain = plainLines2(rest.slice(k), redir, !conditional && k === 0 && name === "call", real, rooted);
    const over = spendLines(plain, spend);
    if (over !== null) return { deny: over };
    for (const l of plain) lines.add(startFolder ? `( ${FOLDER_UNKNOWN2} && ${l} )` : l);
  }
  return { lines: [...lines] };
}
function valueStarts(name, rest) {
  const out = new Set(firstCommand(name, rest));
  rest.forEach((w, j) => {
    const inner = lower(w);
    if (inner !== null && RUNNERS2.has(inner)) for (const p of firstCommand(inner, rest.slice(j + 1))) out.add(j + 1 + p);
  });
  return out;
}
function firstCommand(name, rest) {
  if (name === "for") {
    const at = rest.findIndex((x) => lower(x) === "do");
    return at === -1 ? [] : [at + 1];
  }
  if (name === "if") {
    let i = 0;
    if (lower(rest[i]) === "/i") i++;
    if (lower(rest[i]) === "not") i++;
    return [IF_OPERATORS.has(lower(rest[i + 1]) ?? "") ? i + 3 : i + 2];
  }
  if (name !== "start") return [0];
  const out = [];
  let k = 0;
  while (k < rest.length && out.length < 2) {
    const sw = lower(rest[k]);
    if (sw !== null && !rest[k].q && sw.startsWith("/")) {
      k += START_VALUE_SWITCHES.has(sw) ? 2 : 1;
      continue;
    }
    out.push(k);
    if (!rest[k].q) break;
    k++;
  }
  return out;
}
function forReadsCommand(commands, k) {
  const head = normalizeHead2(commands[k].words).flatMap(splitDelims2);
  const name = lower(head[0]);
  if (name === null || !RUNNERS2.has(name) || !head.some((x) => lower(x) === "for") || !head.some(isForF)) return false;
  const set = commands[k + 1];
  if (set === void 0 || set.openedBy !== "(") return false;
  const first = set.words.flatMap(splitDelims2)[0];
  return first !== void 0 && !first.dyn && /^['`]/.test(first.v);
}
function opensBlock(before, closedBlock) {
  let n = before.words.length;
  while (n > 0 && /^[@,;=]+$/.test(before.words[n - 1].raw)) n--;
  return opensAfter(before.words, before.openedBy, closedBlock) || n < before.words.length && opensAfter(before.words.slice(0, n), before.openedBy, closedBlock);
}
function opensAfter(words, openedBy, closedBlock) {
  if (words.length === 0) return openedBy !== ")" || closedBlock;
  const head = normalizeHead2(words);
  const name = lower(head[0]);
  if (name === null || !BLOCK_OPENERS.has(name) || name !== "if" && openedBy !== ")") return false;
  const rest = head.slice(1).flatMap(splitDelims2);
  return valueStarts(name, rest).has(rest.length);
}
function translate2(commands, real, rooted, spend) {
  const lines = [];
  const blocks = [];
  let open = 0;
  let before = 0;
  let closedBlock = true;
  let opens = null;
  for (let k = 0; k < commands.length; k++) {
    const c = commands[k];
    if (forReadsCommand(commands, k)) return { deny: DENY_CMD_FOR_F };
    let block = false;
    let closed = true;
    if (c.openedBy === "(") {
      if (opens === null) opens = opensBlock(commands[before], closedBlock);
      block = opens;
      if (block) open++;
      blocks.push(block);
    } else if (c.openedBy === ")") {
      const popped = blocks.pop() ?? false;
      if (popped) open--;
      closed = popped || open > 0;
    }
    const r = commandLines2(c.words, c.redirs, real || block, rooted, spend);
    if (c.words.length > 0 || c.openedBy !== "(") {
      before = k;
      closedBlock = closed;
      opens = null;
    }
    if ("deny" in r) return r;
    if (r.lines.length === 0) continue;
    if (c.piped) {
      const [first, ...more] = r.lines;
      if (lines.length > 0) lines[lines.length - 1] += ` | ${first}`;
      else lines.push(`':' | ${first}`);
      lines.push(...more);
    } else lines.push(...r.lines);
  }
  return { lines };
}
function splitWindowsCommandLine(text) {
  const out = [];
  let cur = "";
  let inWord = false;
  let inQuote = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") {
      let n = 0;
      while (text[i] === "\\") {
        n++;
        i++;
      }
      if (text[i] === '"') {
        cur += "\\".repeat(Math.floor(n / 2));
        inWord = true;
        if (n % 2 === 1) {
          cur += '"';
          i++;
        }
      } else {
        cur += "\\".repeat(n);
        inWord = true;
      }
      continue;
    }
    if (c === '"') {
      inQuote = !inQuote;
      inWord = true;
      i++;
      continue;
    }
    if (!inQuote && (c === " " || c === "	" || c === "\n" || c === "\r")) {
      if (inWord) out.push(cur);
      cur = "";
      inWord = false;
      i++;
      continue;
    }
    cur += c;
    inWord = true;
    i++;
  }
  if (inWord) out.push(cur);
  return out;
}
var GIT_CHILD_CONFIG = ["-c", "core.fsmonitor="];
function gitChildArgs(args) {
  return [...GIT_CHILD_CONFIG, ...args];
}
function gitChildEnv(env = process.env) {
  return { ...env, GIT_NO_REPLACE_OBJECTS: "1" };
}
function spawnGitSync(args, options) {
  return spawnSync("git", gitChildArgs(args), { ...options, env: gitChildEnv(options.env) });
}

// src/lib/git-url.ts
var NATIVE_SCHEMES = /* @__PURE__ */ new Set(["ssh", "git", "http", "https", "ftp", "ftps", "file", "git+ssh", "ssh+git"]);
function helperUrl(value) {
  if (value.includes("::")) return true;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(value);
  return scheme !== null && !NATIVE_SCHEMES.has(scheme[1].toLowerCase());
}

// src/lib/database-guard.ts
var OK = { ok: true };
function refuse(reason) {
  return { ok: false, reason };
}
var READINGS = [true, false].flatMap(
  (backslashEscapes) => [true, false].flatMap((hashComments) => [false, true].map((dashNeedsSpace) => ({ backslashEscapes, hashComments, dashNeedsSpace })))
);
function stripSql(sql, reading = READINGS[0]) {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (two === "--" && (!reading.dashNeedsSpace || /^\s?$/.test(sql[i + 2] ?? ""))) {
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? sql.length : nl;
      continue;
    }
    if (c === "#" && reading.hashComments) {
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? sql.length : nl;
      continue;
    }
    if (two === "/*") {
      const bang = /^\/\*!(?:\d+)?/.exec(sql.slice(i));
      if (bang) {
        out += " ";
        i += bang[0].length;
        continue;
      }
      const end = sql.indexOf("*/", i + 2);
      out += " ";
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    if (c === "*" && sql[i + 1] === "/") {
      i += 2;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "\\" && reading.backslashEscapes) {
          j += 2;
          continue;
        }
        if (sql[j] === c && sql[j + 1] === c) {
          j += 2;
          continue;
        }
        if (sql[j] === c) break;
        j++;
      }
      out += " ";
      i = j + 1;
      continue;
    }
    const dollar = /^\$([A-Za-z_]\w*)?\$/.exec(sql.slice(i));
    if (dollar) {
      const tag = dollar[0];
      const end = sql.indexOf(tag, i + tag.length);
      out += " ";
      i = end === -1 ? sql.length : end + tag.length;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}
var WRITE_ANYWHERE = /\b(insert|update|delete|merge|upsert|drop|truncate|alter|create|rename|grant|revoke|call|do|exec|execute|copy|import|vacuum|reindex|analyze|analyse|checkpoint|discard|lock|unlock|flush|reset|purge|kill|shutdown|restore|backup|attach|detach|reassign|setval|nextval|lo_import|lo_export|dblink|dbms_\w*|utl_\w*|xp_cmdshell|sp_executesql|bulk|outfile|dumpfile|load_file|pg_read_\w*|pg_ls_\w*|pg_write_\w*|writefile)\b/i;
var READ_LEADERS = /^\s*(select|show|explain|describe|desc|with|values|table|pragma|use|begin|start|commit|rollback|end|savepoint|release|set|reset)\b/i;
var PSQL_READ_META = /^(d\w*|l|z|sf|sv|conninfo|encoding|echo|echon|qecho|x|timing|pset|a|t|h|copyright|errverbose|watch|list|q|c|connect|\?)$/;
var MYSQL_LINE_COMMAND = /^(system|source|tee|pager|edit|delimiter)\b/i;
var PRAGMA_READ = /^pragma\s+(?:\w+\.)?(table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|foreign_key_check|integrity_check|quick_check|compile_options|database_list|collation_list|function_list|module_list|pragma_list)\s*\(/i;
var SET_SAFE = /^\s*set\s+(session\s+|local\s+|global\s+|@|@@session|@@global)?\s*(search_path|time\s*zone|timezone|statement_timeout|lock_timeout|idle_in_transaction_session_timeout|client_encoding|datestyle|names|autocommit|sql_safe_updates|role|session\s+authorization|application_name|work_mem|enable_\w+|transaction|standard_conforming_strings|bytea_output|foreign_key_checks|unique_checks)\b/i;
function lineCommandVerdict(line) {
  if (line.startsWith(".")) {
    const dot = line.split(/\s+/)[0].toLowerCase();
    return SQLITE_READ_DOT.has(dot) ? OK : refuse(`the client command ${dot} is not a known read-only command`);
  }
  if (line.startsWith(":")) return refuse("an sqlcmd command (:r, :!!, :setvar \u2026) reads a file or runs a shell");
  if (MYSQL_LINE_COMMAND.test(line)) return refuse(`the client command ${line.split(/\s+/)[0]} runs a shell, reads a file or changes how statements are read`);
  return null;
}
function splitStatements(text) {
  const parts = [];
  let current = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === ";") {
      parts.push(current);
      current = "";
      i++;
      continue;
    }
    if (c !== "\\") {
      current += c === "\n" ? " " : c;
      i++;
      continue;
    }
    const meta = /^\\([A-Za-z]+|[!?\\.])/.exec(text.slice(i));
    if (!meta) {
      current += c;
      i++;
      continue;
    }
    const name = meta[1];
    parts.push(current);
    current = "";
    i += meta[0].length;
    if (name === "\\" || name === "g" || name === "G" || name === "gx") continue;
    if (!PSQL_READ_META.test(name)) return refuse(`the client meta-command \\${name} runs a shell, reads or writes a file, or is not a known read-only command`);
    while (i < text.length && text[i] !== "\n" && !(text[i] === "\\" && text[i + 1] === "\\")) i++;
  }
  parts.push(current);
  return parts;
}
function statementVerdict(sql) {
  for (const reading of READINGS) {
    const lines = [];
    for (const raw of stripSql(sql, reading).split("\n")) {
      const line = raw.trim();
      if (/^go(?:\s+\d+)?$/i.test(line)) {
        lines.push(";");
        continue;
      }
      const command = lineCommandVerdict(line);
      if (command === null) lines.push(line);
      else if (!command.ok) return command;
    }
    const parts = splitStatements(lines.join("\n"));
    if (!Array.isArray(parts)) return parts;
    for (const p of parts.map((x) => x.replace(/\s+/g, " ").trim()).filter((x) => x !== "")) {
      const v = oneStatement(p);
      if (!v.ok) return v;
    }
  }
  return OK;
}
function oneStatement(s) {
  if (/^set\b/i.test(s)) return SET_SAFE.test(s) ? OK : refuse("it changes a server or session setting");
  if (/^show\s+create\b/i.test(s)) return WRITE_ANYWHERE.test(s.replace(/^show\s+create\b/i, "")) ? refuse("it contains a data- or schema-changing keyword") : OK;
  if (/^pragma\b/i.test(s) && (/=/.test(s) || /\(/.test(s) && !PRAGMA_READ.test(s))) return refuse("the PRAGMA changes a database setting");
  if (/^(select|with)\b[\s\S]*\binto\s+(?!@|:|strict\b|temp\w*\b)[`"\w]/i.test(s)) return refuse("SELECT \u2026 INTO creates a table or writes a file");
  if (/\bfor\s+(update|no\s+key\s+update|share|key\s+share)\b/i.test(s)) return refuse("it locks rows (FOR UPDATE/SHARE)");
  if (/^explain\b/i.test(s)) {
    const inner = s.replace(/^explain\s*(\([^)]*\)\s*)?/i, "");
    return WRITE_ANYWHERE.test(inner) ? refuse("EXPLAIN of a data-changing statement") : OK;
  }
  if (!READ_LEADERS.test(s)) return refuse("the guard cannot confirm the statement only reads");
  if (WRITE_ANYWHERE.test(s)) return refuse("it contains a data- or schema-changing keyword");
  return OK;
}
var REDIS_WRITE = /* @__PURE__ */ new Set([
  "set",
  "setex",
  "setnx",
  "psetex",
  "getset",
  "getdel",
  "append",
  "setrange",
  "incr",
  "incrby",
  "incrbyfloat",
  "decr",
  "decrby",
  "del",
  "unlink",
  "expire",
  "pexpire",
  "expireat",
  "pexpireat",
  "persist",
  "rename",
  "renamenx",
  "move",
  "copy",
  "restore",
  "migrate",
  "flushall",
  "flushdb",
  "swapdb",
  "hset",
  "hsetnx",
  "hmset",
  "hincrby",
  "hincrbyfloat",
  "hdel",
  "lpush",
  "rpush",
  "lpushx",
  "rpushx",
  "lpop",
  "rpop",
  "lset",
  "linsert",
  "lrem",
  "ltrim",
  "rpoplpush",
  "lmove",
  "blpop",
  "brpop",
  "sadd",
  "srem",
  "spop",
  "smove",
  "sinterstore",
  "sunionstore",
  "sdiffstore",
  "zadd",
  "zincrby",
  "zrem",
  "zremrangebyscore",
  "zremrangebyrank",
  "zremrangebylex",
  "zpopmin",
  "zpopmax",
  "xadd",
  "xdel",
  "xtrim",
  "xsetid",
  "xgroup",
  "geoadd",
  "pfadd",
  "pfmerge",
  "setbit",
  "bitop",
  "bitfield",
  "eval",
  "evalsha",
  "eval_ro",
  "fcall",
  "function",
  "script",
  "config",
  "shutdown",
  "bgrewriteaof",
  "bgsave",
  "save",
  "debug",
  "cluster",
  "failover",
  "reset",
  "flushslots",
  "slaveof",
  "replicaof",
  "acl"
]);
var REDIS_STORE_VERBS = /* @__PURE__ */ new Set(["sort", "georadius", "georadiusbymember"]);
var REDIS_READ_SUBVERBS = /* @__PURE__ */ new Map([
  ["config", /* @__PURE__ */ new Set(["get", "help"])],
  ["cluster", /* @__PURE__ */ new Set(["info", "nodes", "slots", "shards", "myid", "myshardid", "links", "countkeysinslot", "getkeysinslot", "keyslot", "help"])],
  ["acl", /* @__PURE__ */ new Set(["whoami", "list", "users", "getuser", "cat", "log", "help"])],
  ["function", /* @__PURE__ */ new Set(["list", "dump", "stats", "help"])],
  ["script", /* @__PURE__ */ new Set(["exists", "help"])]
]);
function redisVerdict(args, piped) {
  const words = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === "--eval") return refuse("redis-cli --eval runs an arbitrary Lua script");
    if (a === "-x" || a === "--pipe") return refuse("redis-cli reads the command from stdin, which the guard cannot read");
    if (a.startsWith("-")) {
      if (/^-(n|u|a|h|p|s|t|r|i|D|-user|-pass|-cacert|-cert|-key|-sni|-cacertdir|-cluster-\w+)$/.test(a)) k++;
      continue;
    }
    words.push(a);
  }
  const verb = (words[0] ?? "").toLowerCase();
  if (verb === "") return piped ? refuse("redis-cli reads its commands from a pipe or file, which the guard cannot read") : OK;
  const sub = (words[1] ?? "").toLowerCase();
  const rest = words.slice(1).map((w) => w.toLowerCase());
  if (REDIS_READ_SUBVERBS.get(verb)?.has(sub)) return OK;
  if (REDIS_WRITE.has(verb)) return refuse(`redis '${verb}' changes data`);
  if (REDIS_STORE_VERBS.has(verb) && rest.some((w) => w === "store" || w === "storedist")) return refuse(`redis '${verb} \u2026 STORE' writes a key`);
  if (verb === "getex" && rest.some((w) => /^(ex|px|exat|pxat|persist)$/.test(w))) return refuse("redis 'getex' with an expiry option changes a key");
  return OK;
}
var MONGO_WRITE = /\.(insert\w*|update\w*|delete\w*|remove|replaceone|save|bulkwrite|findoneand(update|delete|replace)|findandmodify|drop\w*|create(collection|index\w*|view)|renamecollection|reindex|dropdatabase|deletemany|deleteone|updatemany|updateone|insertmany|insertone|mapreduce)\s*\(/i;
var MONGO_AGG_WRITE = /\$(out|merge)\b/i;
var MONGO_COMMAND = /\.(runcommand|admincommand)\s*\(/i;
var MONGO_COMPUTED_WRITE = /\[\s*['"`](insert|update|delete|remove|replace|save|bulkwrite|findoneand|drop|create|rename|reindex|mapreduce)\w*['"`]\s*\]/i;
function mongoVerdict(js) {
  if (MONGO_WRITE.test(js) || MONGO_AGG_WRITE.test(js) || MONGO_COMPUTED_WRITE.test(js)) return refuse("the mongosh script changes data");
  if (MONGO_COMMAND.test(js)) return refuse("the mongosh script sends a database command, which can change data");
  if (/\b(?:require|eval)\s*\(|\bchild_process\b|\bprocess\.|\bFunction\s*\(/.test(js)) return refuse("the mongosh script runs code the guard cannot read");
  return OK;
}
var SQLITE_READ_DOT = /* @__PURE__ */ new Set([
  ".schema",
  ".tables",
  ".databases",
  ".indexes",
  ".indices",
  ".fullschema",
  ".show",
  ".dump",
  ".mode",
  ".headers",
  ".nullvalue",
  ".width",
  ".help",
  ".version",
  ".print",
  ".echo",
  ".timer",
  ".explain",
  ".stats",
  ".separator",
  ".quit",
  ".exit",
  ".expert",
  ".changes",
  ".eqp",
  ".lint"
]);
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
var WRANGLER_D1 = { mode: "sql", sqlFlags: /^--command$/, attachedSql: /^--command=([\s\S]+)$/, unreadable: /^--file(=.*)?$/ };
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
var PG_RESTORE_TO_DATABASE = /^(--dbname(=|$)|-[acCelOsvx1]*d)/;
var ARTISAN_REFUSE = /* @__PURE__ */ new Set([
  "migrate",
  "migrate:fresh",
  "migrate:refresh",
  "migrate:reset",
  "migrate:rollback",
  "migrate:install",
  "db:wipe",
  "db:seed"
]);
var ARTISAN_GLOBAL_VALUES = /* @__PURE__ */ new Set(["--env"]);
var ARTISAN_TESTS = /* @__PURE__ */ new Set(["test", "dusk"]);
var DJANGO_REFUSE = /* @__PURE__ */ new Set(["migrate", "flush", "loaddata", "reset_db", "createcachetable"]);
var DJANGO_READ_FLAGS = /^--(plan|check)$/;
var LARAVEL_TEST = /* @__PURE__ */ new Set(["phpunit", "pest", "paratest"]);
var REPL_COMMANDS = /* @__PURE__ */ new Map([
  ["artisan", /* @__PURE__ */ new Set(["tinker", "db"])],
  ["rails", /* @__PURE__ */ new Set(["console", "c", "dbconsole", "db"])],
  ["manage.py", /* @__PURE__ */ new Set(["shell", "dbshell", "shell_plus"])],
  ["flask", /* @__PURE__ */ new Set(["shell"])]
]);
var RAILS_DB_WRITE = ["db:migrate", "db:rollback", "db:drop", "db:create", "db:reset", "db:setup", "db:prepare", "db:schema:load", "db:structure:load", "db:seed", "db:purge", "db:truncate_all", "db:fixtures:load"];
function railsTaskChangesDatabase(task) {
  const t = task.toLowerCase();
  if (/:status(:|$)/.test(t)) return false;
  return RAILS_DB_WRITE.some((p) => t === p || t.startsWith(p + ":"));
}
function toolSubVerdict(spec, args, label) {
  const positional = args.filter((a) => !a.startsWith("-")).map((p) => p.toLowerCase());
  if (positional.length === 0) return OK;
  if (spec.readOnlyFlags && args.some((a) => spec.readOnlyFlags.has(a))) return OK;
  if (spec.refuse) {
    const hit = positional.find((p) => spec.refuse.has(p));
    if (hit !== void 0) return refuse(`\`${label} ${hit}\` changes the database`);
  }
  for (const p of spec.refusePrefix ?? []) {
    const [head, ...tail] = p.split(" ");
    if (positional[0] !== head) continue;
    let at = 1;
    const inOrder = tail.every((word) => {
      const found = positional.indexOf(word, at);
      if (found === -1) return false;
      at = found + 1;
      return true;
    });
    if (inOrder) return refuse(`\`${label} ${p}\` changes the database`);
  }
  return OK;
}
function skipOptions(values, from, valueOptions) {
  let k = from;
  while (k < values.length && values[k].startsWith("-") && values[k] !== "--" && values[k] !== "-") k += valueOptions.has(values[k]) ? 2 : 1;
  return k;
}
var CONTAINER_GLOBAL_VALUES = /* @__PURE__ */ new Set(["-c", "--context", "-H", "--host", "--config", "-l", "--log-level", "--tlscacert", "--tlscert", "--tlskey", "--connection", "--url", "--identity", "--root", "--runroot", "--storage-driver", "--tmpdir"]);
var COMPOSE_GLOBAL_VALUES = /* @__PURE__ */ new Set(["-f", "--file", "-p", "--project-name", "--env-file", "--profile", "--project-directory", "--ansi", "--progress", "--parallel"]);
var COMPOSE_EXEC_VALUES = /* @__PURE__ */ new Set(["-e", "--env", "-u", "--user", "-w", "--workdir", "--index", "--entrypoint", "--name", "-v", "--volume", "-p", "--publish", "-l", "--label", "--env-from-file", "--pull", "--cap-add", "--cap-drop"]);
var CONTAINER_EXEC_VALUES = /* @__PURE__ */ new Set([
  "-e",
  "--env",
  "--env-file",
  "-u",
  "--user",
  "-w",
  "--workdir",
  "--detach-keys",
  "-v",
  "--volume",
  "-p",
  "--publish",
  "--name",
  "--network",
  "--net",
  "--entrypoint",
  "-l",
  "--label",
  "--label-file",
  "--mount",
  "--platform",
  "--pull",
  "-h",
  "--hostname",
  "-m",
  "--memory",
  "--cpus",
  "--restart",
  "--link",
  "--add-host",
  "--dns",
  "--ip",
  "--volumes-from",
  "--device",
  "--gpus",
  "--log-driver",
  "--log-opt",
  "--cap-add",
  "--cap-drop",
  "--pod"
]);
var COMPOSE_PROGRAMS = /* @__PURE__ */ new Set(["docker-compose", "podman-compose"]);
function containerSubAt(name, values) {
  if (name !== "docker" && name !== "podman") return null;
  return skipOptions(values, 0, CONTAINER_GLOBAL_VALUES);
}
function composeSubAt(name, values) {
  if (COMPOSE_PROGRAMS.has(name)) return skipOptions(values, 0, COMPOSE_GLOBAL_VALUES);
  const at = containerSubAt(name, values);
  if (at === null || values[at] !== "compose") return null;
  return skipOptions(values, at + 1, COMPOSE_GLOBAL_VALUES);
}
function containerCommandAt(name, values) {
  let target;
  const compose = composeSubAt(name, values);
  if (compose !== null) {
    if (values[compose] !== "exec" && values[compose] !== "run") return null;
    target = skipOptions(values, compose + 1, COMPOSE_EXEC_VALUES) + 1;
  } else {
    const at = containerSubAt(name, values);
    if (at === null) return null;
    const sub = values[at] === "container" ? values[at + 1] : values[at];
    if (sub !== "exec" && sub !== "run") return null;
    target = skipOptions(values, values[at] === "container" ? at + 2 : at + 1, CONTAINER_EXEC_VALUES) + 1;
  }
  return target < values.length ? target : null;
}
var volumeFlag = (args) => args.some((a) => a === "--volumes" || /^--volumes=(?!false$)/.test(a) || /^-[a-z]*v[a-z]*(=(?!false$).*)?$/.test(a));
function containerDataLoss(name, args) {
  const low = args.map((a2) => a2.toLowerCase());
  const compose = composeSubAt(name, low);
  if (compose !== null) {
    const sub = low[compose];
    if ((sub === "down" || sub === "rm") && volumeFlag(low.slice(compose + 1))) return refuse("it removes the compose volumes, where a database keeps its data");
    return OK;
  }
  const at = containerSubAt(name, low);
  if (at === null) return OK;
  const [a, b] = [low[at], low[at + 1]];
  const rest = low.slice(at + 1);
  if (a === "volume" && (b === "rm" || b === "remove" || b === "prune")) return refuse("it removes container volumes, where a database keeps its data");
  if (a === "system" && b === "prune" && volumeFlag(rest)) return refuse("it prunes volumes, where a database keeps its data");
  if (a === "system" && b === "reset") return refuse("it removes every container and volume, where a database keeps its data");
  if ((a === "rm" || a === "container" && (b === "rm" || b === "remove")) && volumeFlag(rest)) return refuse("it removes a container's volumes");
  return OK;
}

// src/lib/terminal-guard.ts
var BLOCKED_GIT_VERBS = /* @__PURE__ */ new Map([
  ["commit", "rsct_request_commit"],
  ["push", "rsct_request_push"],
  ["merge", "rsct_request_merge"],
  ["rebase", "rsct_request_rebase"],
  ["cherry-pick", "rsct_request_commit"],
  ["revert", "rsct_request_commit"],
  ["am", "rsct_request_commit"],
  ["commit-tree", "rsct_request_commit"],
  ["filter-branch", "rsct_request_commit"],
  ["fast-import", "rsct_request_commit"],
  ["quiltimport", "rsct_request_commit"],
  ["replay", "rsct_request_rebase"],
  ["pull", "rsct_request_merge"]
]);
var RECOVERY_VERBS = /* @__PURE__ */ new Set(["merge", "rebase", "cherry-pick", "revert", "am"]);
var RECOVERY_FLAGS = /* @__PURE__ */ new Set(["--abort", "--quit", "--continue", "--skip"]);
var GIT_VALUE_OPTIONS = /* @__PURE__ */ new Set(["-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--list-cmds", "--attr-source"]);
var GIT_GLOBAL_FLAGS = /* @__PURE__ */ new Set([
  "-p",
  "-P",
  "--paginate",
  "--no-pager",
  "--bare",
  "--no-replace-objects",
  "--no-lazy-fetch",
  "--no-optional-locks",
  "--no-advice",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--exec-path",
  "--html-path",
  "--man-path",
  "--info-path",
  "-v",
  "--version",
  "-h",
  "--help"
]);
var START_PROCESS = /* @__PURE__ */ new Set(["start-process", "saps", "start"]);
var START_PROCESS_PARAMS = /* @__PURE__ */ new Map([
  ["filepath", "program"],
  ["pspath", "program"],
  ["path", "program"],
  ["argumentlist", "arguments"],
  ["args", "arguments"],
  ["workingdirectory", "value"],
  ["windowstyle", "value"],
  ["verb", "value"],
  ["credential", "value"],
  ["environment", "value"],
  ["redirectstandardinput", "value"],
  ["redirectstandardoutput", "value"],
  ["redirectstandarderror", "value"],
  ["erroraction", "value"],
  ["warningaction", "value"],
  ["informationaction", "value"],
  ["progressaction", "value"],
  ["errorvariable", "value"],
  ["warningvariable", "value"],
  ["informationvariable", "value"],
  ["outvariable", "value"],
  ["outbuffer", "value"],
  ["pipelinevariable", "value"],
  ["loaduserprofile", "switch"],
  ["lup", "switch"],
  ["nonewwindow", "switch"],
  ["nnw", "switch"],
  ["passthru", "switch"],
  ["wait", "switch"],
  ["usenewenvironment", "switch"],
  ["verbose", "switch"],
  ["debug", "switch"],
  ["whatif", "switch"],
  ["confirm", "switch"]
]);
var WRAPPERS = /* @__PURE__ */ new Set(["sudo", "doas", "env", "command", "exec", "nohup", "time", "nice", "xargs", "builtin"]);
var RUNNERS3 = /* @__PURE__ */ new Set([...WRAPPERS, "timeout", "busybox", "stdbuf", "ionice", "chrt", "taskset"]);
var POWERSHELL_INVOKE = /* @__PURE__ */ new Set(["&", "."]);
function isRunnerName(name, dialect) {
  return RUNNERS3.has(name) || dialect === "powershell" && POWERSHELL_INVOKE.has(name);
}
var RUNNER_VALUE_OPTIONS = /* @__PURE__ */ new Map([
  ["sudo", /* @__PURE__ */ new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-T", "--user", "--group", "--chdir", "--host", "--prompt", "--role", "--type", "--other-user", "--close-from", "--command-timeout"])],
  ["doas", /* @__PURE__ */ new Set(["-u", "-C"])],
  ["nice", /* @__PURE__ */ new Set(["-n", "--adjustment"])],
  ["xargs", /* @__PURE__ */ new Set(["-I", "-n", "-L", "-P", "-s", "-d", "-E", "-a", "--max-args", "--max-lines", "--max-procs", "--max-chars", "--delimiter", "--eof", "--arg-file", "--process-slot-var"])],
  ["time", /* @__PURE__ */ new Set(["-o", "-f", "--output", "--format"])],
  ["timeout", /* @__PURE__ */ new Set(["-s", "-k", "--signal", "--kill-after"])],
  ["env", /* @__PURE__ */ new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"])],
  ["ionice", /* @__PURE__ */ new Set(["-c", "-n", "-p", "-P", "-u", "--class", "--classdata"])],
  ["stdbuf", /* @__PURE__ */ new Set(["-i", "-o", "-e"])]
]);
var RUNNER_POSITIONALS = /* @__PURE__ */ new Map([["timeout", 1], ["taskset", 1], ["chrt", 1]]);
var SHELL_KEYWORDS = /* @__PURE__ */ new Set(["if", "then", "elif", "else", "do", "while", "until", "!"]);
var POWERSHELL_VALUE_OPTIONS = [
  "executionpolicy",
  "windowstyle",
  "inputformat",
  "outputformat",
  "version",
  "psconsolefile",
  "configurationname",
  "workingdirectory",
  "custompipename",
  "settingsfile"
];
var POWERSHELL_VALUE_ALIASES = /* @__PURE__ */ new Set(["ep", "ex", "w", "wd", "v"]);
var INTERPRETER_VALUE_OPTIONS = /* @__PURE__ */ new Set(["-X", "-W", "-r", "--require", "--import", "--loader", "--experimental-loader", "--input-type", "-C", "--conditions", "--title", "--disable-warning"]);
var GH_VALUE_OPTIONS = /* @__PURE__ */ new Set(["-R", "--repo", "--hostname"]);
var GIT_BUILTINS = new Set(
  "add am annotate apply archive backfill bisect blame branch bugreport bundle cat-file check-attr check-ignore check-mailmap check-ref-format checkout checkout-index cherry cherry-pick citool clean clone column commit commit-graph commit-tree config count-objects credential credential-cache credential-store describe diagnose diff diff-files diff-index diff-pairs diff-tree difftool fast-export fast-import fetch fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck fsck-objects gc get-tar-commit-id grep gui hash-object help hook http-backend http-fetch http-push imap-send index-pack init init-db instaweb interpret-trailers last-modified log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-one-file merge-tree mergetool mktag mktree multi-pack-index mv name-rev notes pack-objects pack-redundant pack-refs patch-id prune prune-packed pull push quiltimport range-diff read-tree rebase receive-pack reflog refs remote repack replace replay repo request-pull rerere reset restore rev-list rev-parse revert rm scalar send-email send-pack sh-i18n sh-setup shortlog show show-branch show-index show-ref sparse-checkout stage stash status stripspace submodule switch symbolic-ref tag unpack-file unpack-objects update-index update-ref update-server-info upload-archive upload-pack var verify-commit verify-pack verify-tag version whatchanged worktree write-tree".split(" ")
);
var POSIX_SHELLS = /* @__PURE__ */ new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "fish", "csh", "tcsh", "yash", "posh"]);
var POWERSHELLS = /* @__PURE__ */ new Set(["powershell", "pwsh", "powershell_ise"]);
var DISTRO_LAUNCHERS = /^(ubuntu[\d.]*|debian|kali|kali-linux|opensuse[\w.-]*|sles[\w.-]*|fedora[\w.-]*|alpine|oraclelinux[\w.-]*|almalinux[\w.-]*)$/;
var WSL_VALUE_OPTIONS = /* @__PURE__ */ new Set(["-d", "--distribution", "-u", "--user", "--cd", "--shell-type", "--distribution-id"]);
var WSL_LATER_VALUE_OPTIONS = /* @__PURE__ */ new Set([...WSL_VALUE_OPTIONS, "--parent-console"]);
var WSL_GUID = /^\{?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}?$/;
var SSH_VALUE_OPTIONS = /* @__PURE__ */ new Set(["-b", "-c", "-D", "-E", "-e", "-F", "-I", "-i", "-J", "-L", "-l", "-m", "-O", "-o", "-p", "-Q", "-R", "-S", "-W", "-w", "-B"]);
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
var PHP_LONG_VALUES = /^--(?:define|php-ini|zend-extension)$/;
var PHP_ALL_SWITCHES = { separate: /^-r$/, switches: /^-[aChHielmnqsvw]+$/ };
var SU_COMMAND_FLAG = {
  separate: /^(-[a-zA-Z]*c|--command|--session-command)$/,
  attached: /^(?:-[a-zA-Z]*?c|--command=|--session-command=)(.+)$/s
};
var ENV_SPLIT_FLAG = { separate: /^(-[a-zA-Z0]*S|--split-string)$/, attached: /^(?:-[a-zA-Z0]*?S|--split-string=)(.+)$/s };
var STDIN_SCRIPTS = /* @__PURE__ */ new Set(["-", "/dev/stdin", "/dev/fd/0", "/proc/self/fd/0"]);
var BASH_QUOTED_ESCAPES = /* @__PURE__ */ new Set(["$", "`", '"', "\\"]);
var BASH_FOLDER_CHANGES = /* @__PURE__ */ new Set(["cd", "pushd", "popd", "chdir"]);
var POWERSHELL_FOLDER_CHANGES = /* @__PURE__ */ new Set(["cd", "chdir", "sl", "set-location", "pushd", "push-location", "popd", "pop-location"]);
var READ_ONLY_PROGRAMS = /* @__PURE__ */ new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "grep",
  "egrep",
  "fgrep",
  "zgrep",
  "rg",
  "ag",
  "ack",
  "jq",
  "wc",
  "diff",
  "cmp",
  "ls",
  "dir",
  "stat",
  "file",
  "sha256sum",
  "sha1sum",
  "sha512sum",
  "md5sum",
  "shasum",
  "cksum",
  "echo",
  "printf",
  "test",
  "[",
  "[[",
  "type",
  "realpath",
  "readlink",
  "basename",
  "dirname",
  "get-content",
  "gc",
  "select-string",
  "sls",
  "test-path",
  "get-item",
  "gi",
  "get-childitem",
  "gci",
  "get-filehash",
  "write-output",
  "write-host",
  "convertfrom-json"
]);
var GIT_READ_VERBS = /* @__PURE__ */ new Set(["add", "diff", "show", "log", "status", "blame", "annotate", "ls-files", "ls-tree", "grep", "check-ignore", "check-attr", "cat-file", "rev-parse", "shortlog", "whatchanged"]);
var COPY_PROGRAMS = /* @__PURE__ */ new Set(["cp", "copy", "copy-item", "cpi", "rsync", "install", "ln", "mv", "move", "move-item", "mi", "scp"]);
var VERBS_PATTERN = "commit-tree|commit|push|merge|rebase|cherry-pick|revert|am|pull|filter-branch|fast-import|quiltimport|replay";
var VALUE_OPTIONS_PATTERN = ["-C", ...GIT_VALUE_OPTIONS].join("|");
var FLAG_TOKEN = String.raw`-[\w.=:/-]+`;
var VALUE_TOKEN = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'])+`;
var QUOTE = String.raw`["'\x60]`;
var NOT_QUOTE = String.raw`[^"'\x60]`;
var CODE_GIT_TEXT = new RegExp(
  String.raw`\bgit(?:\.exe)?\s+(?:${FLAG_TOKEN}\s+|(?<=(?:^|\s)(?:${VALUE_OPTIONS_PATTERN})\s+)(?!${FLAG_TOKEN}\s)${VALUE_TOKEN}\s+)*(${VERBS_PATTERN})(?![\w-])`,
  "i"
);
var CODE_GIT_ARGV = new RegExp(
  String.raw`${QUOTE}git(?:\.exe)?${QUOTE}\s*,\s*(?:\{[^}]*?\bargs\s*:\s*)?(?:\[\s*)?` + String.raw`(?:${QUOTE}-${NOT_QUOTE}*${QUOTE}\s*,\s*|(?<=${QUOTE}(?:${VALUE_OPTIONS_PATTERN})${QUOTE}\s*,\s*)(?!${QUOTE}-)(?:${QUOTE}${NOT_QUOTE}*${QUOTE}|[\w.$]+)\s*,\s*)*` + String.raw`${QUOTE}(${VERBS_PATTERN})${QUOTE}`,
  "i"
);
var CODE_GH_MERGE = /\bgh(?:\.exe)?\s+(?:-\S+\s+|(?<=(?:^|\s)-\S+\s+)(?!-)\S+\s+)*pr\s+merge\b/i;
var CODE_GH_ARGV = new RegExp(
  `["'\`]gh(?:\\.exe)?["'\`]\\s*,\\s*(?:\\[\\s*)?(?:["'\`][^"'\`]*["'\`]\\s*,\\s*)*?["'\`]pr["'\`]\\s*,\\s*(?:["'\`]-[^"'\`]*["'\`]\\s*,\\s*)*["'\`]merge["'\`]`,
  "i"
);
var HOOKS_OFF_KEY = /disableallhooks/i;
var DATABASE_SWITCH_KEY = /database_(?:test_)?guard/i;
var MAX_DEPTH = 8;
var MAX_ALIAS_DEPTH = 5;
var DEFAULT_ALIAS_BUDGET_MS = 3e3;
var WORK_BUDGET_MS = 5e3;
var MAX_COMMAND_BYTES = 64 * 1024;
var MAX_CMD_READING_BYTES = 16 * 1024 * 1024;
var MAX_LINE_ENV_VALUES = 64;
var MAX_KEY_ITEMS = 64;
var MAX_POWERSHELL_ASSIGNS = 64;
var MAX_KEY_CHARS = 4096;
var MAX_COMMAND_WORDS = 2048;
var MAX_FOLDER_LENGTH = 4096;
function inForeign(ctx, kind) {
  if (ctx.foreign === "ssh" || ctx.foreign === kind) return ctx;
  return { ...ctx, foreign: kind, foreignAt: { folder: kind === "ssh" ? void 0 : ctx.folder.current, units: ctx.units.length } };
}
function enterableFolder(path) {
  try {
    if (!statSync(path).isDirectory()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function movedUnderMarker(ctx) {
  return ctx.units.slice(ctx.foreignAt?.units ?? 0).some((u) => u.words.split(/\s+/).some((w) => POWERSHELL_FOLDER_CHANGES.has(w.toLowerCase())));
}
var WSL_BASH_PATH = /(?:^|\/)(?:system32|sysnative)\/bash(?:\.exe)?$/i;
function isWslBash(word, name, dialect, ctx) {
  if (name !== "bash") return false;
  if (WSL_BASH_PATH.test(posix.normalize(word.replace(/\\/g, "/")))) return true;
  return ctx.platform === "win32" && ctx.hostDialect === "powershell" && !/[\\/]/.test(word);
}
var ALLOW = { verdict: "allow" };
function deny2(reason) {
  return { verdict: "deny", reason };
}
function isDeny(v) {
  return v.verdict === "deny";
}
function decodeUnicodeEscapes(text) {
  return text.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}
function programName(word) {
  const last = word.split(/[\\/]/).pop() ?? word;
  return last.toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, "");
}
function readHeredocStart(text, from) {
  let j = from;
  const strip = text[j] === "-";
  if (strip) j++;
  while (text[j] === " " || text[j] === "	") j++;
  const m = /^(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|<>()]+))/.exec(text.slice(j));
  if (!m) return { heredoc: null, end: j };
  return { heredoc: { delim: (m[1] ?? m[2] ?? m[3] ?? "").replace(/["'\\]/g, ""), strip, quoted: /['"\\]/.test(m[0]) }, end: j + m[0].length };
}
function readHeredocBody(text, from, h) {
  const lines = [];
  let i = from;
  while (i < text.length) {
    const nl = text.indexOf("\n", i);
    const raw = nl === -1 ? text.slice(i) : text.slice(i, nl);
    i = nl === -1 ? text.length : nl + 1;
    const line = raw.replace(/\r$/, "");
    if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim) break;
    lines.push(line);
  }
  return { body: lines.join("\n"), end: i };
}
function readBalanced(text, start, open, close) {
  let depth = 1;
  let i = start;
  const pending = [];
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "<" && text[i + 1] === "<") {
      const heredoc = readHeredocStart(text, i + 2);
      if (heredoc.heredoc) pending.push(heredoc.heredoc);
      i = heredoc.end;
      continue;
    }
    if (c === "(" && text[i + 1] === "(") {
      const arithmetic = readBalanced(text, i + 2, "(", ")");
      i = text[arithmetic.end] === ")" ? arithmetic.end + 1 : arithmetic.end;
      continue;
    }
    if (c === "\n" && pending.length > 0) {
      i++;
      while (pending.length > 0) i = readHeredocBody(text, i, pending.shift()).end;
      continue;
    }
    if (c === "'") {
      const j = text.indexOf("'", i + 1);
      i = j === -1 ? text.length : j + 1;
      continue;
    }
    if (c === '"') {
      i = skipDoubleQuoted(text, i + 1);
      continue;
    }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return { inner: text.slice(start, i), end: i + 1 };
    }
    i++;
  }
  return { inner: text.slice(start), end: text.length };
}
function skipDoubleQuoted(text, from) {
  let i = from;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\" || c === "`") {
      i += 2;
      continue;
    }
    if (c === "$" && text[i + 1] === "(") {
      i = readBalanced(text, i + 2, "(", ")").end;
      continue;
    }
    if (c === '"') return i + 1;
    i++;
  }
  return text.length;
}
function readBacktick(text, start) {
  let i = start;
  let inner = "";
  while (i < text.length) {
    const c = text[i];
    if (c === "\\" && i + 1 < text.length) {
      inner += text[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") return { inner, end: i + 1 };
    inner += c;
    i++;
  }
  return { inner, end: text.length };
}
var ANSI_SIMPLE = { n: "\n", t: "	", r: "\r", a: "\x07", b: "\b", e: "\x1B", E: "\x1B", f: "\f", v: "\v" };
function ansiEscape(text, at) {
  const e = text[at];
  if (e in ANSI_SIMPLE) return { value: ANSI_SIMPLE[e], end: at + 1 };
  const rest = text.slice(at);
  const hex = /^x([0-9a-fA-F]{1,2})/.exec(rest) ?? /^u([0-9a-fA-F]{1,4})/.exec(rest) ?? /^U([0-9a-fA-F]{1,8})/.exec(rest);
  if (hex) return { value: String.fromCodePoint(Math.min(parseInt(hex[1], 16), 1114111)), end: at + hex[0].length };
  const oct = /^[0-7]{1,3}/.exec(rest);
  if (oct) return { value: String.fromCharCode(parseInt(oct[0], 8)), end: at + oct[0].length };
  const ctrl = /^c(.)/.exec(rest);
  if (ctrl) return { value: String.fromCharCode(ctrl[1].charCodeAt(0) & 31), end: at + 2 };
  return { value: e, end: at + 1 };
}
function chainsAmpersand(text, at) {
  let n = 0;
  while (text[at - 1 - n] === "&") n++;
  return n % 2 === 1;
}
function isArithmetic(text, at, dialect) {
  if (dialect === "powershell" || text[at + 2] !== "(") return false;
  const { end } = readBalanced(text, at + 3, "(", ")");
  return text[end] === ")" || end >= text.length;
}
function arithmeticReading(text, at, end, dialect) {
  return text[at + 2] === "(" ? substitutionsIn(text.slice(at + 1, end), dialect) : [];
}
function substitutionsIn(text, dialect) {
  const older = olderSubstitutionsIn(text, dialect);
  const seen = new Set(older);
  return [...older, ...addedSubstitutionsIn(text, dialect).filter((s) => !seen.has(s))];
}
function olderSubstitutionsIn(text, dialect) {
  const found = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "$" && text[i + 1] === "(" && text[i + 2] !== "(") {
      const { inner, end } = readBalanced(text, i + 2, "(", ")");
      found.push(inner);
      i = end;
      continue;
    }
    if (dialect === "bash" && c === "`") {
      const { inner, end } = readBacktick(text, i + 1);
      found.push(inner);
      i = end;
      continue;
    }
    i++;
  }
  return found;
}
function addedSubstitutionsIn(text, dialect) {
  const found = [];
  const open = [];
  let view = text;
  let i = 0;
  while (i < text.length) {
    while (open.length > 0 && open[open.length - 1] <= i) {
      open.pop();
      view = open.length > 0 ? text.slice(0, open[open.length - 1]) : text;
    }
    const c = view[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "$" && view[i + 1] === "(" && view[i + 2] === "(" && open.length >= MAX_DEPTH) {
      i++;
      continue;
    }
    if (c === "$" && view[i + 1] === "(" && !isArithmetic(view, i, dialect)) {
      const { inner, end } = readBalanced(view, i + 2, "(", ")");
      found.push(inner);
      if (view[i + 2] !== "(") {
        i = end;
        continue;
      }
      open.push(end);
      view = text.slice(0, end);
      i++;
      continue;
    }
    if (dialect === "bash" && c === "`") {
      const { inner, end } = readBacktick(view, i + 1);
      found.push(inner);
      i = end;
      continue;
    }
    i++;
  }
  return found;
}
var DYNAMIC_KEY = "$(_)";
function lex(text, dialect, chain = false, mainArithmetic = false) {
  const tokens = [];
  const nested = [];
  const pendingHeredocs = [];
  let seps = 0;
  const pushNested = (n) => {
    nested.push({ ...n, at: tokens.length });
  };
  let word = "";
  let keyWord = "";
  let inWord = false;
  let expansion = true;
  let quoted = false;
  let string = false;
  let redirectTarget = false;
  let afterComma = false;
  let bare = "";
  let spliced = false;
  let redirectIn = false;
  let redirectSide = false;
  let i = 0;
  let parenDepth = 0;
  let pendingPipes = [];
  const endWord = () => {
    if (inWord) {
      const pattern = shellPattern(bare, dialect);
      const token = { kind: "word", value: word, expansion: pattern !== null || expansion && word.length > 0 };
      if (pattern === "glob") token.glob = true;
      if (spliced) token.spliced = true;
      if (keyWord !== word) token.keyValue = keyWord;
      if (spliced && dialect === "powershell" && MEMBER_EXPANSION.test(word)) token.member = true;
      if (quoted) token.quoted = true;
      if (string) token.string = true;
      if (afterComma) token.listed = true;
      if (redirectTarget) token.redirect = true;
      if (redirectIn) token.stdin = true;
      if (redirectSide) token.side = true;
      tokens.push(token);
      redirectTarget = false;
      redirectIn = false;
      redirectSide = false;
      afterComma = false;
    }
    word = "";
    keyWord = "";
    bare = "";
    spliced = false;
    inWord = false;
    expansion = true;
    quoted = false;
    string = false;
  };
  const sep = () => {
    endWord();
    redirectTarget = false;
    afterComma = false;
    pendingPipes = [];
    if (tokens.length > 0 && tokens[tokens.length - 1].kind !== "sep") {
      tokens.push({ kind: "sep" });
      seps++;
    }
  };
  const pipeSep = () => {
    endWord();
    redirectTarget = false;
    afterComma = false;
    const last = tokens[tokens.length - 1];
    if (last === void 0) return;
    if (last.kind === "sep") {
      last.pipe = true;
      pendingPipes.push(last);
      return;
    }
    const token = { kind: "sep", pipe: true };
    tokens.push(token);
    seps++;
    pendingPipes.push(token);
  };
  const markScope = (side) => {
    if (dialect !== "bash") return;
    const last = tokens[tokens.length - 1];
    if (last?.kind === "sep") last[side] = (last[side] ?? 0) + 1;
    else tokens.push({ kind: "sep", [side]: 1 });
  };
  const closeParen = () => {
    const subshell = parenDepth > 0;
    if (subshell) parenDepth--;
    else for (const p of pendingPipes) delete p.pipe;
    sep();
    if (subshell) markScope("closes");
  };
  const literal = (s, key = s) => {
    word += s;
    keyWord += key;
    inWord = true;
    if (s.length > 0) expansion = false;
  };
  const bareChar = (c) => {
    literal(c);
    bare += c;
  };
  const splice = (s, key = s) => {
    word += s;
    keyWord += key;
    inWord = true;
    spliced = true;
  };
  const readHeredocBodies = () => {
    while (pendingHeredocs.length > 0) {
      const h = pendingHeredocs.shift();
      const read = readHeredocBody(text, i, h);
      const body = read.body;
      i = read.end;
      if (!h.quoted) for (const s of substitutionsIn(body, "bash")) nested.push({ text: s, dialect: "bash", at: h.at });
      h.token.text = body;
      if (seps !== h.seps) tokens.push({ kind: "body", text: body, via: "heredoc" });
    }
  };
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "\n") {
      endWord();
      i++;
      if (pendingHeredocs.length > 0) readHeredocBodies();
      sep();
      continue;
    }
    if (c === " " || c === "	" || c === "\r") {
      endWord();
      i++;
      continue;
    }
    if (dialect === "powershell" && c === "<" && next === "#") {
      const close = text.indexOf("#>", i + 2);
      i = close === -1 ? text.length : close + 2;
      continue;
    }
    if (c === "#" && !inWord) {
      const nl = text.indexOf("\n", i);
      i = nl === -1 ? text.length : nl;
      continue;
    }
    if (c === "'") {
      if (dialect === "powershell") {
        if (!inWord) string = true;
        let j2 = i + 1;
        let value = "";
        while (j2 < text.length) {
          if (text[j2] === "'" && text[j2 + 1] === "'") {
            value += "'";
            j2 += 2;
            continue;
          }
          if (text[j2] === "'") break;
          value += text[j2];
          j2++;
        }
        literal(value);
        i = j2 + 1;
        continue;
      }
      const j = text.indexOf("'", i + 1);
      literal(j === -1 ? text.slice(i + 1) : text.slice(i + 1, j));
      i = j === -1 ? text.length : j + 1;
      continue;
    }
    if (dialect === "bash" && c === "$" && next === "'") {
      let j = i + 2;
      let value = "";
      while (j < text.length && text[j] !== "'") {
        if (text[j] === "\\" && j + 1 < text.length) {
          const decoded = ansiEscape(text, j + 1);
          value += decoded.value;
          j = decoded.end;
          continue;
        }
        value += text[j];
        j++;
      }
      literal(value);
      i = j + 1;
      continue;
    }
    if (c === '"') {
      if (dialect === "powershell" && !inWord) string = true;
      let j = i + 1;
      let value = "";
      let keyValue = "";
      const escape = dialect === "powershell" ? "`" : "\\";
      const startJ = j;
      let substitutions = 0;
      let literalChars = false;
      let expands = false;
      while (j < text.length) {
        const d = text[j];
        if (d === escape && j + 1 < text.length) {
          const e = text[j + 1];
          if (dialect === "bash" && e === "\n") {
            j += 2;
            continue;
          }
          if (dialect === "bash" && !BASH_QUOTED_ESCAPES.has(e)) {
            value += d;
            keyValue += d;
            literalChars = true;
            j++;
            continue;
          }
          value += e;
          keyValue += e;
          literalChars = true;
          j += 2;
          continue;
        }
        if (dialect === "powershell" && d === '"' && text[j + 1] === '"') {
          value += '"';
          keyValue += '"';
          literalChars = true;
          j += 2;
          continue;
        }
        if (d === '"') break;
        if (d === "$" && text[j + 1] === "(" && !(mainArithmetic ? text[j + 2] === "(" : isArithmetic(text, j, dialect))) {
          const { inner, end } = readBalanced(text, j + 2, "(", ")");
          pushNested({ text: inner, dialect });
          for (const s of arithmeticReading(text, j, end, dialect)) pushNested({ text: s, dialect });
          value += inner;
          keyValue += DYNAMIC_KEY;
          substitutions++;
          j = end;
          continue;
        }
        if (dialect === "bash" && d === "`") {
          const { inner, end } = readBacktick(text, j + 1);
          pushNested({ text: inner, dialect });
          value += inner;
          keyValue += DYNAMIC_KEY;
          substitutions++;
          j = end;
          continue;
        }
        if (d === "$" && /^\$[\w{(@*#?!$-]/.test(text.slice(j, j + 2))) expands = true;
        value += d;
        keyValue += d;
        literalChars = true;
        j++;
      }
      const rawInner = text.slice(startJ, Math.min(j, text.length));
      const variable = /^\$(\{[^}]*\}|[A-Za-z_]\w*(?::\w+)?|[@*#?$!0-9-])$/.test(rawInner);
      if (!inWord && (variable || substitutions === 1 && !literalChars)) {
        word = variable ? rawInner : value;
        keyWord = variable ? rawInner : keyValue;
        inWord = true;
        if (!/^\$(@|\{[^}]*\[@\]\})$/.test(rawInner)) quoted = true;
      } else {
        literal(value, keyValue);
        if (substitutions > 0 || expands) spliced = true;
      }
      i = j + 1;
      continue;
    }
    if (c === "\\" && dialect === "bash") {
      if (next === "\n") {
        i += 2;
        continue;
      }
      if (next !== void 0) literal(next);
      i += 2;
      continue;
    }
    if (c === "`") {
      if (dialect === "powershell") {
        if (next === "\n") {
          i += 2;
          continue;
        }
        if (next !== void 0) literal(next);
        i += 2;
        continue;
      }
      const { inner, end } = readBacktick(text, i + 1);
      pushNested({ text: inner, dialect });
      splice(inner, DYNAMIC_KEY);
      i = end;
      continue;
    }
    if (c === "$") {
      if (next === "(") {
        if (mainArithmetic ? text[i + 2] === "(" : isArithmetic(text, i, dialect)) {
          const { inner: inner2, end: end2 } = readBalanced(text, i + 3, "(", ")");
          for (const s of substitutionsIn(inner2, dialect)) pushNested({ text: s, dialect });
          i = text[end2] === ")" ? end2 + 1 : end2;
          literal("0");
          continue;
        }
        const { inner, end } = readBalanced(text, i + 2, "(", ")");
        pushNested({ text: inner, dialect });
        for (const s of arithmeticReading(text, i, end, dialect)) pushNested({ text: s, dialect });
        splice(inner, DYNAMIC_KEY);
        i = end;
        continue;
      }
      if (next === "{") {
        const close = text.indexOf("}", i + 2);
        const end = close === -1 ? text.length : close + 1;
        for (const s of substitutionsIn(text.slice(i + 2, end), dialect)) pushNested({ text: s, dialect });
        splice(text.slice(i, end));
        i = end;
        continue;
      }
      const m = /^\$(?:[A-Za-z_]\w*(?::\w+)?|[@*#?$!0-9-])/.exec(text.slice(i));
      if (m) {
        splice(m[0]);
        i += m[0].length;
        continue;
      }
      literal("$");
      i++;
      continue;
    }
    if (dialect === "bash" && (c === "<" || c === ">") && next === "(") {
      const { inner, end } = readBalanced(text, i + 2, "(", ")");
      pushNested({ text: inner, dialect, ...c === ">" && { piped: true } });
      endWord();
      if (c === "<") tokens.push({ kind: "word", value: "/dev/fd/63", expansion: true, procsub: true });
      i = end;
      continue;
    }
    if (dialect === "powershell" && c === "@" && (next === "'" || next === '"') && /^\r?\n/.test(text.slice(i + 2))) {
      const closer = `
${next}@`;
      const close = text.indexOf(closer, i + 2);
      const body = (close === -1 ? text.slice(i + 2) : text.slice(i + 2, close)).replace(/^\r?\n/, "").replace(/\r$/, "");
      if (next === '"') for (const s of substitutionsIn(body, "powershell")) pushNested({ text: s, dialect });
      literal(body);
      i = close === -1 ? text.length : close + closer.length;
      continue;
    }
    if (dialect === "bash" && c === "<" && next === "<") {
      endWord();
      if (text[i + 2] === "<") {
        i += 3;
        while (text[i] === " " || text[i] === "	") i++;
        const m = /^("((?:\\.|[^"\\])*)"|'([^']*)'|([^\s;&|<>()]*))/.exec(text.slice(i)) ?? [""];
        const raw = m[0] ?? "";
        const value = m[2] ?? m[3] ?? m[4] ?? "";
        if (!raw.startsWith("'")) for (const s of substitutionsIn(raw, "bash")) pushNested({ text: s, dialect: "bash" });
        tokens.push({ kind: "body", text: value, via: "herestring" });
        i += raw.length;
        continue;
      }
      const heredoc = readHeredocStart(text, i + 2);
      if (heredoc.heredoc) {
        const token = { kind: "body", text: "", via: "heredoc" };
        pendingHeredocs.push({ ...heredoc.heredoc, at: tokens.length, seps, token });
        tokens.push(token);
      }
      i = heredoc.end;
      continue;
    }
    if (c === "&" && next === ">") {
      endWord();
      i += 2;
      if (text[i] === ">") i++;
      redirectTarget = true;
      continue;
    }
    if (c === "<" || c === ">") {
      const input = c === "<" && text[i + 1] !== ">";
      let fd;
      if (inWord && (/^\d+$/.test(word) || dialect === "powershell" && word === "*")) {
        fd = word;
        word = "";
        keyWord = "";
        bare = "";
        spliced = false;
        inWord = false;
        expansion = true;
      } else {
        endWord();
      }
      i++;
      if (text[i] === ">" || text[i] === "|" || text[i] === "<") i++;
      if (text[i] === "&" && /[0-9-]/.test(text[i + 1] ?? "")) {
        i++;
        while (/[0-9-]/.test(text[i] ?? "")) i++;
      } else {
        if (text[i] === "&") i++;
        redirectTarget = true;
        if (input) redirectIn = true;
        else if (fd !== void 0 && fd !== "1" && fd !== "*") redirectSide = true;
      }
      continue;
    }
    if (dialect === "powershell" && c === ",") {
      endWord();
      afterComma = true;
      i++;
      continue;
    }
    if (dialect === "bash" && c === "(" && inWord && /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=$/.test(word)) {
      const { inner, end } = readBalanced(text, i + 1, "(", ")");
      for (const s of substitutionsIn(inner, "bash")) pushNested({ text: s, dialect: "bash" });
      literal(`(${inner})`);
      i = end;
      continue;
    }
    if (dialect === "bash" && c === "(" && next === "(" && !inWord) {
      const { inner, end } = readBalanced(text, i + 2, "(", ")");
      if (/\b(git|gh)\b/i.test(inner)) pushNested({ text: inner, dialect: "bash" });
      for (const s of substitutionsIn(inner, "bash")) pushNested({ text: s, dialect: "bash" });
      i = text[end] === ")" ? end + 1 : end;
      literal("0");
      continue;
    }
    if (c === "{" && next === "}" && !inWord && (text[i + 2] === void 0 || /[\s;|&)]/.test(text[i + 2]))) {
      literal("{}");
      i += 2;
      continue;
    }
    if (dialect === "powershell" && c === "&" && next !== "&" && !(chain && text[i - 1] === "&") && !inWord && (tokens.length === 0 || tokens[tokens.length - 1].kind === "sep")) {
      literal("&");
      endWord();
      if (chainsAmpersand(text, i)) tokens[tokens.length - 1].chained = true;
      i++;
      continue;
    }
    if (dialect === "powershell" && (c === "(" || c === "@" && next === "(")) {
      endWord();
      if (tokens[tokens.length - 1]?.kind === "word") {
        const { inner, end } = readBalanced(text, c === "@" ? i + 2 : i + 1, "(", ")");
        pushNested({ text: inner, dialect });
        tokens.push({ kind: "word", value: inner, expansion: true });
        i = end;
        continue;
      }
    }
    if (dialect === "bash" && (c === "{" || c === "}") && (inWord || next !== void 0 && !(c === "{" ? /\s/ : /[\s;|&)<>]/).test(next))) {
      bareChar(c);
      i++;
      continue;
    }
    if (c === "|" && next === "|") {
      sep();
      i += 2;
      continue;
    }
    if (c === "|") {
      pipeSep();
      i += next === "&" ? 2 : 1;
      continue;
    }
    if (c === ")") {
      closeParen();
      i++;
      continue;
    }
    if (c === "(") {
      parenDepth++;
      sep();
      markScope("opens");
      i++;
      continue;
    }
    if (c === ";" || c === "&" || c === "{" || c === "}") {
      sep();
      if (dialect === "powershell" && (c === "{" || c === "}")) {
        const side = c === "{" ? "blocks" : "unblocks";
        const mark = tokens[tokens.length - 1];
        if (mark?.kind === "sep") mark[side] = (mark[side] ?? 0) + 1;
      }
      const last = tokens[tokens.length - 1];
      if (dialect === "powershell" && c === "&" && next !== "&" && !(chain && text[i - 1] === "&") && last?.kind === "sep") last.call = true;
      i++;
      continue;
    }
    if (dialect === "powershell" && c === "@" && next === "(") {
      sep();
      i += 2;
      continue;
    }
    if (dialect === "powershell" && c === "@" && !inWord && /[A-Za-z_]/.test(next ?? "")) {
      const m = /^@\w+/.exec(text.slice(i));
      word += m[0];
      keyWord += m[0];
      inWord = true;
      i += m[0].length;
      continue;
    }
    bareChar(c);
    i++;
  }
  endWord();
  readHeredocBodies();
  return { tokens, nested };
}
function shellPattern(bare, dialect) {
  if (dialect === "bash" && /\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(bare)) return "brace";
  return /[*?]/.test(bare) || /\[[^\]]+\]/.test(bare) ? "glob" : null;
}
function splitCommands(tokens, firstPiped = false) {
  const commands = [{ tokens: [], piped: firstPiped, opens: 0, closes: 0, from: 0 }];
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.kind === "sep") {
      let current = commands[commands.length - 1];
      if (current.tokens.length > 0) {
        current.closes += t.closes ?? 0;
        if (t.unblocks !== void 0) current.unblocks = (current.unblocks ?? 0) + t.unblocks;
        current = { tokens: [], piped: t.pipe === true, opens: 0, closes: 0, from: k + 1, ...t.call === true ? { called: true } : {} };
        commands.push(current);
      } else {
        if (t.pipe === true) current.piped = true;
        const previous = commands[commands.length - 2];
        if (previous !== void 0) previous.closes += t.closes ?? 0;
      }
      current.opens += t.opens ?? 0;
      if (t.blocks !== void 0) current.blocks = (current.blocks ?? 0) + t.blocks;
      continue;
    }
    commands[commands.length - 1].tokens.push(t);
  }
  return commands.filter((c) => c.tokens.length > 0);
}
function assignsAfterBackground(tokens) {
  const op = wordsOf(tokens)[1];
  return op !== void 0 && POWERSHELL_ASSIGN.test(op.value);
}
function redirectOnly(c) {
  if (c === void 0) return null;
  let file = false;
  const bodies = [];
  for (const t of c.tokens) {
    if (t.kind === "body") bodies.push(t.text);
    else if (t.kind === "word" && t.stdin === true) file = true;
    else if (t.kind !== "word" || t.redirect !== true) return null;
  }
  return file || bodies.length > 0 ? { pipe: false, file, bodies } : null;
}
function feedGroups(commands) {
  const stack = [];
  const starts = [];
  let any = false;
  for (let k = 0; k < commands.length; k++) {
    const c = commands[k];
    for (let n = 0; n < c.opens; n++) {
      stack.push(c.piped || stack[stack.length - 1] === true);
      starts.push(k);
    }
    if (stack[stack.length - 1] === true) {
      c.fed = true;
      any = true;
    }
    for (let n = 0; n < c.closes && stack.length > 0; n++) {
      stack.pop();
      const first = starts.pop();
      const feed = redirectOnly(commands[k + 1]);
      if (feed === null) continue;
      for (let j = first; j <= k; j++) commands[j].feed ??= feed;
      any = true;
    }
  }
  return any;
}
var UNSURE_VALUE_OPTIONS = /* @__PURE__ */ new Map([["xargs", /* @__PURE__ */ new Set(["--max-lines", "--eof"])]]);
var MAYBE_VALUE_OPTIONS = /* @__PURE__ */ new Map([["xargs", /* @__PURE__ */ new Set(["-J", "-R", "-S"])], ["stdbuf", /* @__PURE__ */ new Set(["--input", "--output", "--error"])], ["sudo", /* @__PURE__ */ new Set(["-R", "--chroot"])]]);
function mayTakeNext(x, name, valueOptions) {
  const sure = [...valueOptions ?? []];
  const takes = [...sure, ...MAYBE_VALUE_OPTIONS.get(name) ?? []];
  if (takes.includes(x)) return true;
  if (/^--[A-Za-z][\w-]*$/.test(x)) return takes.some((o) => o.startsWith(x));
  if (!/^-[A-Za-z0-9]{2,}$/.test(x)) return false;
  return [sure, takes].some((set) => [...x.slice(1)].findIndex((c) => set.includes(`-${c}`)) === x.length - 2);
}
var MAX_RUNNER_READINGS = 64;
function denyReadings() {
  return deny2(`a command whose wrapper options can be read in more than ${MAX_RUNNER_READINGS} ways is refused: the guard cannot judge it in time. Write each option apart with its value (-t -I {} instead of -tI {})`);
}
function programEnds(values, program2) {
  return programPositions(values, program2, "bash", false, void 0, true).at.flatMap((on, p) => on && !isRunnerName(programName(values[p]), "bash") ? [p] : []);
}
function programPositions(values, program2, dialect, launchers = false, walked, every = false) {
  const at = [];
  const xargs = [];
  if (program2 === -1) return { at, xargs };
  const todo = [{ k: program2, name: null, viaXargs: false, positionals: 0 }];
  const seen = /* @__PURE__ */ new Set();
  while (todo.length > 0) {
    let { k, name, viaXargs, positionals } = todo.pop();
    while (k < values.length) {
      if (every) {
        const key = `${k} ${name} ${viaXargs} ${positionals}`;
        if (seen.has(key)) break;
        seen.add(key);
      }
      if (name === null) {
        if (walked !== void 0) {
          if (walked.has(k)) break;
          walked.add(k);
        }
        const here = programName(values[k]);
        at[k] = true;
        xargs[k] = xargs[k] === true || viaXargs;
        if (!(isRunnerName(here, dialect) || launchers && here === "winpty") || here === "command" && /^-[a-zA-Z]*[vV]/.test(values[k + 1] ?? "")) break;
        if (here === "xargs") viaXargs = true;
        name = here;
        positionals = RUNNER_POSITIONALS.get(here) ?? 0;
        k++;
        continue;
      }
      const x = values[k];
      if (x.startsWith("-") && x !== "-") {
        if (launchers && name === "env" && ENV_SPLIT_FLAG.separate.test(x) && k + 1 < values.length) at[k + 1] = true;
        const valueOptions = RUNNER_VALUE_OPTIONS.get(name);
        const takes = valueOptions?.has(x) === true;
        if (every && (takes ? UNSURE_VALUE_OPTIONS.get(name)?.has(x) === true : mayTakeNext(x, name, valueOptions))) todo.push({ k: k + (takes ? 1 : 2), name, viaXargs, positionals });
        k += takes ? 2 : 1;
        continue;
      }
      if (name === "env" && /^[A-Za-z_][A-Za-z0-9_]*=/.test(x)) {
        k++;
        continue;
      }
      if (every && (name === "sudo" || name === "time") && /^[A-Za-z_][A-Za-z0-9_]*=/.test(x)) todo.push({ k: k + 1, name, viaXargs, positionals });
      if (positionals > 0) {
        positionals--;
        k++;
        continue;
      }
      name = null;
    }
  }
  return { at, xargs };
}
var TEXT_ONLY_PROGRAMS = /* @__PURE__ */ new Set([
  "echo",
  "printf",
  "cat",
  "tee",
  "grep",
  "egrep",
  "fgrep",
  "zgrep",
  "rg",
  "ag",
  "ack",
  "curl",
  "jq",
  "yq",
  "write-output",
  "write-host",
  "select-string",
  "set-content",
  "add-content",
  "out-file",
  "invoke-webrequest",
  "invoke-restmethod",
  "iwr",
  "irm",
  "gh",
  "glab"
]);
var SELF_JUDGED_PROGRAMS = /* @__PURE__ */ new Set([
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
var SHELL_BUILTINS = /* @__PURE__ */ new Set(["[", "[[", "test", "export", "declare", "local", "readonly", "typeset", "set", "unset", "alias"]);
var FIND_EXEC2 = /* @__PURE__ */ new Set(["-exec", "-execdir", "-ok", "-okdir"]);
function denyDb(reason) {
  return deny2(`${reason}, so it is refused from the terminal: the developer runs it in their own terminal where a database change is their decision`);
}
var SAIL_CLIENTS = /* @__PURE__ */ new Map([["redis", "redis-cli"], ["mongodb", "mongosh"]]);
var SAIL_ARTISAN = /* @__PURE__ */ new Set(["test", "dusk", "tinker"]);
var PHP_NAME = /^php[\d.]*$/;
var PYTHON_NAME = /^(python|python2|python3|py|pythonw)(\d[\d.]*)?$/;
var PYTHON_MODULES = /^(alembic|flask|django)$/;
var DJANGO_NAMES = /* @__PURE__ */ new Set(["manage.py", "django-admin", "django"]);
var BUNDLE_VALUES = /* @__PURE__ */ new Set(["--gemfile"]);
var DOTENV_VALUES = /* @__PURE__ */ new Set(["-e", "-v"]);
var FLASK_VALUES = /* @__PURE__ */ new Set(["--app", "-A", "-e", "--env-file"]);
var TURSO_VALUES = /* @__PURE__ */ new Set(["--instance", "--location", "--proxy"]);
var RUN_WRAPPERS = /* @__PURE__ */ new Set(["uv", "poetry", "pipenv", "pdm", "rye", "hatch", "dotenvx", "doppler"]);
var RUN_VALUE_OPTIONS = /* @__PURE__ */ new Set(["--with", "--python", "-p", "--project", "-C", "--directory", "--env", "-e", "--config", "-c", "-f", "--env-file"]);
var ENV_CMD_VALUES = /* @__PURE__ */ new Set(["-f", "--file", "-e", "--environments", "--rc-file"]);
var MAX_UNWRAP_DEPTH = 8;
var MAX_UNWRAP_ENTRIES = 256;
function scriptPathOf(word) {
  return /[\\/]/.test(word) || programName(word) === "artisan" ? word : null;
}
function minimistCommandAt(values) {
  let k = 0;
  while (k < values.length && values[k].startsWith("-") && values[k] !== "--") {
    const next = values[k + 1];
    k += !values[k].includes("=") && next !== void 0 && !next.startsWith("-") ? 2 : 1;
  }
  return k;
}
function dbUnwrap(name, args, scriptPath, depth = 0, entered = /* @__PURE__ */ new Set(), unwraps = { left: MAX_UNWRAP_ENTRIES }) {
  const here = { name, args, scriptPath };
  if (depth >= MAX_UNWRAP_DEPTH) return [{ ...here, tooDeep: true }];
  const values = args.map((w) => w.value);
  const enter = (at2, once = true) => {
    if (at2 < 0 || at2 >= values.length) return [here];
    if (isDynamicProgramWord(args[at2])) return [{ name: values[at2], args: args.slice(at2 + 1), scriptPath, dynamic: args[at2] }];
    const path = scriptPathOf(values[at2]) ?? scriptPath;
    const key = `${args.length - at2} ${depth} ${path}`;
    if (once && entered.has(key)) return [];
    if (unwraps.left <= 0) return [{ ...here, tooMany: true }];
    unwraps.left--;
    entered.add(key);
    return dbUnwrap(programName(values[at2]), args.slice(at2 + 1), path, depth + 1, entered, unwraps);
  };
  const inner = execInnerCommand(name, args);
  if (inner !== null && inner.length > 0) return enter(args.length - inner.length);
  if (RUNNERS3.has(name)) {
    const all = [name, ...values];
    const idx = programPositions(all, 0, "bash").at.lastIndexOf(true);
    const ends = [.../* @__PURE__ */ new Set([idx, ...programEnds(all, 0)])].filter((p) => p > 0);
    if (ends.length > MAX_RUNNER_READINGS + 1) return [{ ...here, tooMany: true }];
    return ends.length > 0 ? ends.flatMap((p) => p === idx ? enter(p - 1) : enter(p - 1).map((u) => ({ ...u, other: true }))) : [here];
  }
  if (RUN_WRAPPERS.has(name)) {
    const r = values.indexOf("run");
    if (r !== -1) {
      let k = skipOptions(values, r + 1, RUN_VALUE_OPTIONS);
      if (values[k] === "--") k++;
      return enter(k);
    }
  }
  if (name === "env-cmd") return enter(skipOptions(values, 0, ENV_CMD_VALUES));
  if (PHP_NAME.test(name)) {
    const f = values.indexOf("-f");
    const php = INTERPRETER_FLAGS.get("php");
    const ats = f !== -1 ? [f + 1] : [.../* @__PURE__ */ new Set([scriptIndex(values, php), scriptIndex(values, PHP_ALL_SWITCHES, PHP_LONG_VALUES)])];
    const laravel = ats.filter((at2) => {
      const script2 = programName(values[at2] ?? "");
      return script2 === "artisan" || LARAVEL_TEST.has(script2);
    });
    if (laravel.length > 0) return laravel.flatMap((at2) => enter(at2, false).map((u) => ({ ...u, php: [...args.slice(0, at2), ...u.php ?? []] })));
  }
  const flag = INTERPRETER_FLAGS.get(PYTHON_NAME.test(name) ? "python" : name);
  const at = PHP_NAME.test(name) ? -1 : flag !== void 0 ? scriptIndex(values, flag) : -1;
  const script = programName(values[at] ?? "");
  if (PYTHON_NAME.test(name) && (script === "manage.py" || values[at - 1] === "-m" && PYTHON_MODULES.test(values[at] ?? ""))) return enter(at);
  if (name === "ruby" && (script === "rails" || script === "rake")) return enter(at);
  if (name === "bundle") {
    const e = skipOptions(values, 0, BUNDLE_VALUES);
    if (values[e] === "exec") return enter(skipOptions(values, e + 1, BUNDLE_VALUES));
  }
  if (name === "herd" || name === "winpty") return enter(0);
  if (name === "cross-env") return enter(values.findIndex((v) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(v)));
  if (name === "dotenv") {
    const dash = values.indexOf("--");
    if (dash !== -1) return enter(dash + 1);
    return [.../* @__PURE__ */ new Set([skipOptions(values, 0, DOTENV_VALUES), minimistCommandAt(values)])].flatMap((at2) => enter(at2));
  }
  if (name === "sail" && values.length > 0) {
    const sub = values[0].toLowerCase();
    if (SAIL_ARTISAN.has(sub)) return [{ name: "artisan", args, scriptPath }];
    if (sub === "bin") return enter(1);
    const client = SAIL_CLIENTS.get(sub);
    if (client !== void 0) return [{ name: client, args: args.slice(1), scriptPath }];
    return enter(0);
  }
  return [here];
}
function fromDbVerdict(v) {
  return v.ok ? ALLOW : denyDb(v.reason);
}
function databaseVerdict(rawName, rawArgs, bodies, piped, ctx, programWord, unwraps) {
  for (const u of dbUnwrap(rawName, rawArgs, scriptPathOf(programWord), 0, /* @__PURE__ */ new Set(), unwraps)) {
    const here = u.other === true ? folderApart(ctx) : ctx;
    const v = unwrappedVerdict(u, bodies, piped, here);
    if (isDeny(v)) return v;
    if (u.name !== rawName && u.tooDeep !== true) {
      const call = managerCall(u.name, u.args);
      if (call !== null) {
        const mv = judgeManager(call, here, piped);
        if (isDeny(mv)) return mv;
      }
    }
  }
  return ALLOW;
}
function folderApart(ctx) {
  return { ...ctx, folder: { ...ctx.folder, stack: [...ctx.folder.stack] } };
}
function replFromPipe(name, sub, piped) {
  if (!piped || REPL_COMMANDS.get(name)?.has(sub) !== true) return ALLOW;
  return denyDb(`\`${name} ${sub}\` reads code or statements from a pipe or file, which the guard cannot read`);
}
var CONTAINER_TOOLS = /* @__PURE__ */ new Set(["docker", "podman", "docker-compose", "podman-compose"]);
var CONTAINER_GROUPS = /* @__PURE__ */ new Set(["compose", "volume", "system", "container"]);
function verbWords(args, max) {
  const out = [];
  for (let k = 0; k < args.length && out.length < max; k++) {
    const w = args[k];
    if (w.value === "--" && !isDynamicWord(w)) break;
    if (!w.expansion && w.value.startsWith("-")) continue;
    const prev = args[k - 1];
    if (prev !== void 0 && !isDynamicWord(prev) && prev.value.startsWith("-") && !prev.value.includes("=")) continue;
    out.push(w);
  }
  return out;
}
function migrationVerbs(tool, args) {
  const prefixes = (tool.refusePrefix ?? []).map((p) => p.split(" "));
  const out = [];
  const read = [];
  for (const w of verbWords(args, Number.POSITIVE_INFINITY)) {
    out.push(w);
    read.push(w.value.toLowerCase());
    if (!prefixes.some((p) => p.length > read.length && read.every((r, k) => p[k] === r))) break;
  }
  return out;
}
function dynamicVerbVerdict(name, args, ctx) {
  const dialect = ctx.units[ctx.units.length - 1]?.dialect ?? "bash";
  const dbTool = DB_CLIENTS.has(name) || MIGRATION_TOOLS.has(name) || name === "artisan" || DJANGO_NAMES.has(name) || name === "rails" || name === "rake" || name === "flask" || LARAVEL_TEST.has(name);
  if (!dbTool && !CONTAINER_TOOLS.has(name)) return ALLOW;
  const several = dbTool ? args.find((w, k) => mayHoldSeveralWords(w, dialect) || dialect === "powershell" && w.expansion && w.quoted !== true && args[k + 1]?.listed === true) : void 0;
  if (several !== void 0) return denyDb(`\`${name}\` is given '${several.value}', which can expand to several arguments the guard cannot read`);
  let verbs = [];
  if (name === "artisan") verbs = args.slice(skipOptions(args.map((w) => w.value), 0, ARTISAN_GLOBAL_VALUES)).slice(0, 1);
  else if (name === "flask") verbs = args.slice(skipOptions(args.map((w) => w.value), 0, FLASK_VALUES)).slice(0, 2);
  else if (DB_CLIENTS.get(name)?.mode === "redis" || DJANGO_NAMES.has(name) || name === "rails") verbs = verbWords(args, 1);
  else if (name === "rake") verbs = verbWords(args, Number.POSITIVE_INFINITY).filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w.value));
  else if (MIGRATION_TOOLS.has(name)) verbs = migrationVerbs(MIGRATION_TOOLS.get(name), args);
  else if (CONTAINER_TOOLS.has(name)) {
    const two = verbWords(args, 2);
    const grouped = !name.endsWith("-compose") && two[0] !== void 0 && !isDynamicWord(two[0]) && CONTAINER_GROUPS.has(two[0].value.toLowerCase());
    verbs = grouped ? two : two.slice(0, 1);
  }
  const dynamicVerb = verbs.find((w) => isDynamicWord(w) && w.value !== "$RSCT_CMD_VALUE");
  if (dynamicVerb === void 0) return ALLOW;
  return denyDb(`the \`${name}\` command or task '${dynamicVerb.value}' comes from a variable or a substitution, so the guard cannot read whether it changes a database (write it out)`);
}
function unwrappedVerdict(u, bodies, piped, ctx) {
  if (u.tooDeep) return denyDb(`the command runs through more than ${MAX_UNWRAP_DEPTH} wrappers, too many to read`);
  if (u.tooMany) return denyReadings();
  const v = u.dynamic !== void 0 ? ALLOW : knownToolVerdict(u, bodies, piped, ctx);
  if (isDeny(v)) return v;
  const late = u.dynamic !== void 0 ? dynamicProgramVerdict(u.dynamic, u.args, piped) : dynamicVerbVerdict(u.name, u.args, ctx);
  if (isDeny(late)) ctx.late.verdict ??= late;
  return ALLOW;
}
function knownToolVerdict({ name, args, scriptPath, php }, bodies, piped, ctx) {
  const values = args.map((w) => w.value);
  const positional = values.filter((v) => !v.startsWith("-")).map((v) => v.toLowerCase());
  const container = containerDataLoss(name, values);
  if (!container.ok) return denyDb(container.reason);
  if (WRITE_PROGRAMS.has(name)) return denyDb(`\`${name}\` loads or restores data into a database`);
  if (name === "pg_restore" && values.some((v) => PG_RESTORE_TO_DATABASE.test(v))) return denyDb("`pg_restore -d` restores data into a database");
  const spec = DB_CLIENTS.get(name);
  if (spec) return clientVerdict(spec, name, args, bodies, piped);
  if (name === "wrangler" && positional[0] === "d1" && positional[1] === "execute") return clientVerdict(WRANGLER_D1, "wrangler d1 execute", args, bodies, piped);
  if (name === "turso" && positional[0] === "db" && positional[1] === "shell") return tursoShellVerdict(args, bodies, piped);
  if ((name === "pscale" || name === "planetscale") && positional[0] === "shell") {
    if (values.some((v) => /^(-e|--execute)(=|$)/.test(v))) return denyDb(`\`${name} shell\` runs a statement the guard does not read`);
    if (bodies.length > 0) return bodies.map(statementVerdict).map(fromDbVerdict).find(isDeny) ?? ALLOW;
    return piped ? denyDb(`\`${name} shell\` reads its statements from a pipe or file, which the guard cannot read`) : ALLOW;
  }
  const tool = MIGRATION_TOOLS.get(name);
  if (tool) return fromDbVerdict(toolSubVerdict(tool, values, name));
  if (name === "artisan") {
    const k = skipOptions(values, 0, ARTISAN_GLOBAL_VALUES);
    const sub = (values[k] ?? "").toLowerCase();
    const rest = args.slice(k + 1);
    if (ARTISAN_REFUSE.has(sub)) return denyDb(`\`artisan ${sub}\` changes the database`);
    if (sub === "tinker" && allFlagValues(rest, /^(--execute|--command)$/, /^--(?:execute|command)=([\s\S]+)$/).length > 0) {
      return denyDb("`artisan tinker --execute` runs arbitrary code against the database");
    }
    if (ARTISAN_TESTS.has(sub)) return laravelTestVerdict(ctx, scriptPath, rest, sub, args.slice(0, k), php ?? []);
    return replFromPipe("artisan", sub, piped);
  }
  if (DJANGO_NAMES.has(name)) {
    const sub = (values[0] ?? "").toLowerCase();
    if (sub === "migrate" && values.some((v) => DJANGO_READ_FLAGS.test(v))) return ALLOW;
    if (DJANGO_REFUSE.has(sub)) return denyDb(`\`manage.py ${sub}\` changes the database`);
    if (sub === "shell" && values.some((v) => /^(-c|--command)(=|$)/.test(v))) return denyDb("`manage.py shell -c` runs arbitrary code against the database");
    if (sub === "dbshell" && values.includes("--")) return denyDb("`manage.py dbshell --` hands arguments the guard does not read to the database client");
    return replFromPipe("manage.py", sub, piped);
  }
  if (name === "rails" || name === "rake") {
    const sub = positional[0] ?? "";
    if (name === "rails" && (sub === "runner" || sub === "r")) return denyDb("`rails runner` runs arbitrary code against the database");
    const task = positional.find(railsTaskChangesDatabase);
    if (task !== void 0) return denyDb(`\`${name} ${task}\` changes the database`);
    return replFromPipe(name, sub, piped);
  }
  if (name === "flask") {
    const k = skipOptions(values, 0, FLASK_VALUES);
    const sub = (values[k] ?? "").toLowerCase();
    const rest = values.slice(k + 1);
    const action = (rest[0] ?? "").toLowerCase();
    if (sub === "db" && /^(upgrade|downgrade|stamp)$/.test(action) && !rest.includes("--sql")) return denyDb(`\`flask db ${action}\` changes the database`);
    return replFromPipe("flask", sub, piped);
  }
  if (LARAVEL_TEST.has(name)) return laravelTestVerdict(ctx, scriptPath, args, null, [], php ?? []);
  return ALLOW;
}
function tursoShellVerdict(args, bodies, piped) {
  const positional = [];
  for (let k = 0; k < args.length; k++) {
    const v = args[k].value;
    if (v.startsWith("-")) {
      if (TURSO_VALUES.has(v)) k++;
      continue;
    }
    positional.push(args[k]);
  }
  const statements = positional.slice(3);
  if (statements.length > 0) return statements.map((s) => sqliteVerdict("turso db shell", s)).find(isDeny) ?? ALLOW;
  if (bodies.length > 0) return bodies.map(statementVerdict).map(fromDbVerdict).find(isDeny) ?? ALLOW;
  return piped ? denyDb("`turso db shell` reads its statements from a pipe or file, which the guard cannot read") : ALLOW;
}
var DB_ENV_KEYS = /* @__PURE__ */ new Set(["DB_CONNECTION", "DB_DATABASE", "DB_URL", "DATABASE_URL"]);
var DB_URL_KEYS = ["DB_URL", "DATABASE_URL"];
var TEST_DB_NAME = /(^|[^a-z])test(s|ing)?([^a-z]|$)/i;
var PHPUNIT_FILES = ["phpunit.xml", "phpunit.dist.xml", "phpunit.xml.dist"];
var NO_TEST_RUN = /^(--version|--help|-h|--list-tests|--list-tests-xml|--list-suites|--list-groups|--list-test-files|--check-version|--generate-configuration|--migrate-configuration|--atleast-version)(=|$)/;
function phpunitEnv(xml) {
  const forced = /* @__PURE__ */ new Map();
  const unforced = [];
  for (const element of xml.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<(?:server|env)\s([^>]*)>/g)) {
    const attrs = /* @__PURE__ */ new Map();
    for (const a of element[1].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs.set(a[1], a[2] ?? a[3] ?? "");
    const key = attrs.get("name");
    if (key === void 0 || !DB_ENV_KEYS.has(key)) continue;
    if ((attrs.get("force") ?? "").toLowerCase() === "true") forced.set(key, attrs.get("value") ?? "");
    else unforced.push(key);
  }
  return { forced, unforced };
}
function isDisposableDb(env) {
  if (DB_URL_KEYS.some((k) => (env.forced.get(k) ?? "") !== "")) return false;
  const database = env.forced.get("DB_DATABASE");
  if (database === void 0) return false;
  if (database === ":memory:") return (env.forced.get("DB_CONNECTION") ?? "").toLowerCase() === "sqlite";
  return TEST_DB_NAME.test(database.split(/[\\/]/).pop() ?? "");
}
function readTextAt(ctx, path) {
  const read = ctx.pkg.read(path);
  return read.kind === "text" ? read.text.replace(/^\uFEFF/, "") : null;
}
function laravelProject(ctx, here, scriptPath) {
  const script = scriptPath === null ? void 0 : resolveFolder(here, scriptPath);
  for (const start of [script === void 0 ? void 0 : dirname(script), here]) {
    if (start === void 0) continue;
    const found = findUp(start, "composer.json", ctx.pkg.read);
    if (found === null) continue;
    const dir = dirname(found.path);
    const laravel = found.read.kind === "unreadable" || /laravel\/framework/.test(found.read.text);
    if (laravel && ctx.pkg.read(join(dir, "artisan")).kind !== "missing") return dir;
  }
  return null;
}
function configOption(args) {
  for (let k = 0; k < args.length; k++) {
    const v = args[k].value;
    if (v === "--no-configuration") return "none";
    if (v === "-c" || v === "--configuration") {
      const next = args[k + 1];
      return next === void 0 ? { path: null, dynamic: false } : { path: next.value, dynamic: isDynamicWord(next) };
    }
    const m = /^(?:--configuration=|-c)(.+)$/.exec(v);
    if (m) return { path: m[1], dynamic: isDynamicWord(args[k]) };
  }
  return null;
}
function laravelTestVerdict(ctx, scriptPath, args, artisanSub, artisanGlobals, php) {
  if (!ctx.databaseTestGuard) return ALLOW;
  if (args.some((w) => NO_TEST_RUN.test(w.value))) return ALLOW;
  if (ctx.foreign !== void 0) return denyForeignTest(ctx.foreign);
  const here = ctx.folder.current;
  if (here === void 0) {
    if (ctx.cwd === void 0) return ALLOW;
    return deny2(
      "this test run is refused: the guard lost track of the folder it runs in (a `cd` through a variable, or `cd -`), so it cannot confirm the tests use a throwaway database \u2014 write the folder out, run it from the project, or the developer runs it themselves. Turn this check off with database_test_guard=false in .rsct.json if it does not fit this project."
    );
  }
  const v = laravelProjectVerdict(ctx, here, scriptPath, args, artisanSub, artisanGlobals, php);
  if (isDeny(v) || ctx.late.verdict !== null) return v;
  if (ctx.reading === void 0 && here !== ctx.cwd && !enterableFolder(here)) {
    return deny2(
      `this test run is refused: it runs after a change into ${here}, which the guard cannot find as a folder it can enter here; if that change fails, the tests run in the folder before it, and the guard cannot confirm that folder uses a throwaway database. Run the tests as a separate command once the folder exists (on Git Bash, a drive folder written as /c/\u2026), or the developer runs it themselves. Turn this check off with database_test_guard=false in .rsct.json if it does not fit this project.`
    );
  }
  return v;
}
function laravelProjectVerdict(ctx, here, scriptPath, args, artisanSub, artisanGlobals, php) {
  const project = laravelProject(ctx, here, scriptPath);
  if (project === null) return ALLOW;
  if (artisanSub === "dusk") return refuseLaravelTest(project, null, ["Dusk swaps in its own environment file, which the guard does not read"]);
  const option = configOption(args);
  if (option === "none") return refuseLaravelTest(project, null, ["--no-configuration runs the tests without phpunit.xml"]);
  if (option !== null && (option.dynamic || option.path === null)) return refuseLaravelTest(project, null, ["the phpunit configuration file comes from a variable the guard cannot read"]);
  const configDir = artisanSub === null ? here : project;
  const named = option === null ? void 0 : resolveFolder(configDir, option.path);
  const candidates = option === null ? PHPUNIT_FILES.map((f) => join(configDir, f)) : named === void 0 ? [] : [...PHPUNIT_FILES.map((f) => join(named, f)), named];
  let file;
  let xml = null;
  for (const c of candidates) {
    const read = ctx.pkg.read(c);
    if (read.kind === "missing") continue;
    file = c;
    xml = read.kind === "text" ? read.text : null;
    break;
  }
  if (file === void 0) {
    return deny2(
      `this Laravel test run is refused: no phpunit configuration file was found in ${option === null ? configDir : named} (${project} is a Laravel project), so the guard cannot confirm a throwaway test database. Run it from the project root, pass -c <file>, or the developer runs it themselves. Turn this check off with database_test_guard=false in .rsct.json.`
    );
  }
  if (xml === null) return refuseLaravelTest(project, file, [`${basename(file)} could not be read`]);
  const env = phpunitEnv(xml);
  const reasons = [];
  const loose = [...new Set(env.unforced.filter((k) => !env.forced.has(k)))];
  if (loose.length > 0) reasons.push(`${basename(file)} sets ${loose.join(", ")} without force="true", so a value from the environment or .env wins`);
  const envFiles = [".env", ".env.testing"].map((f) => readTextAt(ctx, join(project, f)) ?? "");
  const urlSet = DB_URL_KEYS.some((k) => !env.forced.has(k) && envFiles.some((t) => new RegExp(`^[ \\t]*(?:export[ \\t]+)?${k}[ \\t]*=[ \\t]*["']?[^\\s"'#]`, "m").test(t)));
  if (urlSet) reasons.push("DB_URL or DATABASE_URL is set in .env or .env.testing and overrides the database phpunit.xml names");
  if (urlSet || !isDisposableDb(env)) return refuseLaravelTest(project, file, reasons);
  const added = laravelEnvReason(ctx, { project, file, xml, env, configDir, args, artisanSub, artisanGlobals, php });
  if (added !== null) ctx.late.verdict ??= refuseLaravelTest(project, file, [added]);
  return ALLOW;
}
function denyForeignTest(kind) {
  const where = kind === "ssh" ? "it runs on another machine through ssh, whose files the guard cannot read" : "it runs inside WSL (wsl, wslg, a distro launcher or WSL's bash), whose files the guard does not read from here";
  return deny2(
    `this test run is refused: ${where}, so it cannot confirm the tests use a throwaway database. ` + (kind === "ssh" ? "The developer runs the suite on that machine themselves. " : "The developer runs the suite in the distro's own terminal, or opens Claude Code inside WSL (install RSCT there with --wsl), where the guard reads the project it runs in. ") + "Turn this check off with database_test_guard=false in .rsct.json if it does not fit this project."
  );
}
function refuseLaravelTest(dir, file, reasons) {
  return deny2(
    `this Laravel test run is refused: the guard cannot confirm it uses a throwaway test database, and a suite with RefreshDatabase recreates whatever database it connects to${dir === null ? "" : ` (${dir})`}. ` + (reasons.length > 0 ? `${reasons.join("; ")}. ` : "") + `Point the tests at a disposable database \u2014 add \`<env name="DB_CONNECTION" value="sqlite" force="true"/>\` and \`<env name="DB_DATABASE" value=":memory:" force="true"/>\` to ${file === null ? "phpunit.xml" : basename(file)} \u2014 or the developer runs the tests themselves. Turn this check off with database_test_guard=false in .rsct.json if it does not fit this project.`
  );
}
var LINE_ENV_KEYS = /* @__PURE__ */ new Set([...DB_ENV_KEYS, "APP_ENV", "APP_CONFIG_CACHE", "PHPRC", "PHP_INI_SCAN_DIR"]);
var PHP_CONFIG_KEYS = ["APP_CONFIG_CACHE", "PHPRC", "PHP_INI_SCAN_DIR"];
var PHP_SAFE_SETTINGS = /^(?!opcache\.preload)(?:memory_limit|max_execution_time|display_errors|error_reporting|zend\.assertions|(?:xdebug|pcov|opcache)\.[\w.]+)$/i;
var ENV_EXPORTERS = /* @__PURE__ */ new Set(["export", "declare", "typeset", "local", "readonly"]);
var ENV_SETTERS = /* @__PURE__ */ new Set(["env", "cross-env", "cross-env-shell"]);
var LINE_ENV_PREFIXES = /* @__PURE__ */ new Set(["time", "builtin", "command"]);
var ENV_LOADERS = /* @__PURE__ */ new Set(["dotenv", "dotenvx", "env-cmd"]);
var ENV_ITEM_WRITERS = /* @__PURE__ */ new Set(["set-item", "si", "new-item", "ni", "set-content", "sc", "add-content", "ac"]);
var ENV_PATH = /^(?:microsoft\.powershell\.core\\)?env::?\\?/i;
var ENV_VARIABLE = /^\$\{?env:([A-Za-z_][A-Za-z0-9_]*)\}?(?:(\+?=)([\s\S]*))?$/i;
var SETTING_NAME = /^([A-Za-z_][A-Za-z0-9_]*)(\+?=)([\s\S]*)$/;
var lineEnvMemo = /* @__PURE__ */ new WeakMap();
var lineEnvKeys = /* @__PURE__ */ new WeakMap();
function lineEnvKey(units) {
  return lineEnvEntry(units).key;
}
function lineEnv(units) {
  return lineEnvEntry(units).env;
}
function lineEnvEntry(units) {
  const cached = lineEnvKeys.get(units);
  if (cached !== void 0) return cached;
  const env = mergeLineEnv(units);
  const empty = env.writes.size === 0 && env.opaque === null && !env.cachesConfig;
  const entry = { env, key: empty ? "" : textKey(JSON.stringify([[...env.writes], env.opaque, env.cachesConfig])) };
  lineEnvKeys.set(units, entry);
  return entry;
}
function mergeLineEnv(units) {
  const out = { writes: /* @__PURE__ */ new Map(), opaque: null, cachesConfig: false };
  for (const unit of units) {
    let known = lineEnvMemo.get(unit);
    if (known === void 0) {
      known = unitLineEnv(unit);
      lineEnvMemo.set(unit, known);
    }
    if (known.writes.size === 0 && known.opaque === null && !known.cachesConfig) continue;
    out.opaque ??= known.opaque;
    out.cachesConfig ||= known.cachesConfig;
    for (const [key, values] of known.writes) {
      const list = out.writes.get(key);
      if (list === void 0) out.writes.set(key, [...values]);
      else if (list.length + values.length <= MAX_LINE_ENV_VALUES) list.push(...values);
      else out.opaque ??= tooManyWrites(key);
    }
  }
  return out;
}
function tooManyWrites(key) {
  return `the command sets ${key} more than ${MAX_LINE_ENV_VALUES} times, more ways than the guard reads`;
}
function unitLineEnv(unit) {
  const env = { writes: /* @__PURE__ */ new Map(), opaque: null, cachesConfig: false };
  const write = (key, value) => {
    if (!LINE_ENV_KEYS.has(key)) return;
    const list = env.writes.get(key);
    if (list === void 0) env.writes.set(key, [value]);
    else if (list.length < MAX_LINE_ENV_VALUES) list.push(value);
    else env.opaque ??= tooManyWrites(key);
  };
  const setting = (w, unknown = false) => {
    const m = SETTING_NAME.exec(w.value);
    if (m === null) return false;
    write(m[1], unknown || isDynamicWord(w) || m[2] === "+=" ? null : m[3]);
    return true;
  };
  const opaque = (why) => {
    env.opaque ??= why;
  };
  const powershell = unit.dialect === "powershell";
  if (powershell && /setenvironmentvariable/i.test(unit.text)) opaque("[Environment]::SetEnvironmentVariable sets an environment variable the guard does not read");
  let reads = false;
  let exports = false;
  for (const command of splitCommands(lex(unit.text, unit.dialect, unit.chain === true, unit.arithmetic === true).tokens)) {
    const words = wordsOf(command.tokens);
    const values = words.map((w) => w.value);
    const names = values.map(programName);
    const artisan = names.indexOf("artisan");
    if (artisan !== -1 && values.slice(artisan + 1).some((x) => /^(?:config:cache|optimize)$/i.test(x))) env.cachesConfig = true;
    const loader = names.find((v) => ENV_LOADERS.has(v));
    if (loader !== void 0) opaque(`\`${loader}\` loads environment variables from a file the guard does not read`);
    for (const [j, v] of names.entries()) {
      if (j > 0 && (v === "cross-env" || v === "cross-env-shell")) {
        for (const w of words.slice(j + 1)) if (!setting(w)) break;
      }
      if (j > 0 && v === "env" || v === "sudo") {
        for (const w of words.slice(j + 1)) if (!w.value.startsWith("-")) setting(w);
      }
    }
    if (powershell) {
      const m = ENV_VARIABLE.exec(values[0] ?? "");
      if (m !== null && m[2] !== void 0) write(m[1], m[2] === "+=" || m[3].includes("$") ? null : m[3]);
      else if (m !== null && POWERSHELL_ASSIGN.test(values[1] ?? "")) write(m[1], values[1] === "=" && words.length === 3 && !isDynamicWord(words[2]) ? values[2] : null);
    }
    let k = 0;
    while (!powershell && k < words.length && (setting(words[k]) || SHELL_KEYWORDS.has(values[k]) || LINE_ENV_PREFIXES.has(names[k]))) k++;
    if (k >= words.length) continue;
    const name = names[k];
    const args = words.slice(k + 1);
    if (name === "source" || name === ".") opaque(`\`${values[k]}\` runs a file that can set environment variables the guard does not read`);
    else if (name === "eval" || name === "iex" || name === "invoke-expression") opaque(`\`${values[k]}\` runs text that can set environment variables the guard does not read`);
    else if (name === "direnv" && values[k + 1] === "exec") opaque("`direnv exec` loads environment variables from a file the guard does not read");
    else if (name === "read" || name === "readarray" || name === "mapfile" || name === "printf" && args.some((w) => /^-[A-Za-z]*v/.test(w.value))) reads = true;
    if (powershell) {
      if (POWERSHELL_FOLDER_CHANGES.has(name) && args.some((w) => ENV_PATH.test(w.value))) opaque("a change into the env: drive lets later commands set environment variables by a bare name");
      if (!ENV_ITEM_WRITERS.has(name)) continue;
      const path = args.findIndex((w) => ENV_PATH.test(w.value));
      if (path === -1) continue;
      const at = (flag) => {
        const i = args.findIndex((w) => flag.test(w.value));
        return i === -1 ? void 0 : args[i + 1];
      };
      const nameWord = args[path].value.replace(ENV_PATH, "") === "" ? at(/^-name$/i) : args[path];
      const key = nameWord === void 0 ? "" : nameWord.value.replace(ENV_PATH, "");
      if (nameWord === void 0 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        opaque("an environment variable is written through the env: drive under a name the guard cannot read");
        continue;
      }
      const value = at(/^-value$/i) ?? args.slice(path + 1).find((w) => !w.value.startsWith("-"));
      write(key, value === void 0 || isDynamicWord(value) ? null : value.value);
      continue;
    }
    if (ENV_EXPORTERS.has(name)) {
      const exported = name === "export" || args.some((w) => /^-[A-Za-z]*x/.test(w.value));
      if (exported) exports = true;
      for (const a of args) {
        if (!isDynamicWord(a) && a.value.startsWith("-")) continue;
        if (setting(a)) continue;
        if (exported && (isDynamicWord(a) || /[$`]/.test(a.value))) opaque("an exported environment variable is named by a variable or a substitution");
      }
    } else if (ENV_SETTERS.has(name)) {
      for (let j = 0; j < args.length; j++) {
        const v = args[j].value;
        if (/^(?:-[A-Za-z]*S|--split-string)/.test(v)) opaque(`\`${name} -S\` splits a string into environment variables the guard does not read`);
        else if (v === "-u" || v === "--unset" || v === "-C" || v === "--chdir") j++;
        else if (!v.startsWith("-") && !setting(args[j])) break;
      }
    } else if (name === "shopt" && args.some((w) => w.value === "allexport") && args.some((w) => /^-[A-Za-z]*s/.test(w.value))) {
      opaque("`shopt -o -s allexport` exports every variable the command sets, which the guard does not read");
    } else if (name === "set") {
      const prompt = args.some((w) => /^\/[ap]$/i.test(w.value));
      for (let j = 0; j < args.length && args[j].value !== "--"; j++) {
        const v = args[j].value;
        if (/^-[A-Za-z]*a/.test(v) || v === "-o" && args[j + 1]?.value === "allexport") opaque("`set -a` exports every variable the command sets, which the guard does not read");
        else setting(args[j], prompt);
      }
    }
  }
  if (reads && exports) opaque("a variable read from input or `printf -v` and then exported cannot be read");
  return env;
}
function envFileValues(text, key) {
  const out = [];
  for (const m of text.replace(/^\uFEFF/, "").matchAll(new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=[ \\t]*(.*)$`, "gm"))) {
    const raw = m[1].replace(/\r$/, "").trim();
    const quoted = /^(["'])([\s\S]*)\1/.exec(raw);
    const value = quoted !== null ? quoted[2] : raw.replace(/(?:^|[ \t]+)#.*$/, "");
    out.push(value.includes("${") || quoted?.[1] !== "'" && value.includes("$") ? null : value);
  }
  return out;
}
function phpOptionReason(php) {
  for (let k = 0; k < php.length; k++) {
    const v = php[k].value;
    if (/^(?:-[cz]|--php-ini|--zend-extension)(?:=|$)/.test(v) || /^-[cz]./.test(v)) return `\`php ${v}\` loads a PHP configuration or extension the guard does not read`;
    let setting;
    if (v === "-d" || v === "--define") setting = php[++k];
    else if (/^-d./.test(v)) setting = { ...php[k], value: v.slice(2) };
    else if (v.startsWith("--define=")) setting = { ...php[k], value: v.slice(9) };
    else continue;
    const key = setting?.value.split("=")[0] ?? "";
    if (setting === void 0 || !PHP_SAFE_SETTINGS.test(key)) return `\`php -d ${key}\` changes a PHP setting that can load other code or configuration before the tests`;
  }
  return null;
}
function laravelEnvReason(ctx, run) {
  const php = phpOptionReason(run.php);
  if (php !== null) return php;
  const line = lineEnv(ctx.units);
  if (line.opaque !== null) return line.opaque;
  const config = PHP_CONFIG_KEYS.find((k) => line.writes.has(k));
  if (config !== void 0) return `the command sets ${config}, which changes the configuration PHP or Laravel loads`;
  const own = /<phpunit\b[^>]*\sbootstrap\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(run.xml);
  const ownPath = own === null ? void 0 : resolveFolder(dirname(run.file), own[1] ?? own[2] ?? "");
  for (const b of allFlagValues(run.args, /^--bootstrap$/, /^--bootstrap=([\s\S]*)$/)) {
    const path = resolveFolder(run.configDir, b.text);
    if (path === void 0 || path !== ownPath && path !== join(run.project, "vendor", "autoload.php")) return "--bootstrap runs a file other than the one the phpunit configuration names, before the tests";
  }
  if (line.cachesConfig) return "the command caches the Laravel configuration (`config:cache` or `optimize`), and a cached configuration ignores the environment phpunit.xml sets";
  if (ctx.pkg.read(join(run.project, "bootstrap", "cache", "config.php")).kind !== "missing") {
    return "bootstrap/cache/config.php is present, so Laravel loads the cached configuration and ignores the environment phpunit.xml sets \u2014 run `php artisan config:clear` first, as its own command";
  }
  const overrides = /* @__PURE__ */ new Map();
  for (const key of DB_ENV_KEYS) if (line.writes.has(key)) overrides.set(key, [...line.writes.get(key)]);
  const files = [];
  const named = run.artisanSub === null ? [] : allFlagValues([...run.artisanGlobals, ...run.args], /^--env$/, /^--env=([\s\S]*)$/);
  for (const n of named) {
    if (n.dynamic || !/^[\w.-]+$/.test(n.text)) return "--env does not name an environment file the guard can read";
    const read = ctx.pkg.read(join(run.project, `.env.${n.text}`));
    if (read.kind === "missing") return `--env=${n.text} names .env.${n.text}, which does not exist, so Laravel falls back to .env and hands its values to the tests`;
    if (read.kind !== "text") return `.env.${n.text} could not be read`;
    for (const key of DB_ENV_KEYS) {
      const values = envFileValues(read.text, key);
      if (values.length > 0) overrides.set(key, [...overrides.get(key) ?? [], ...values]);
    }
  }
  const appEnvs = [...line.writes.get("APP_ENV") ?? []];
  for (const m of run.xml.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<(?:server|env)\s[^>]*\bname\s*=\s*["']APP_ENV["'][^>]*>/g)) {
    appEnvs.push(/\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(m[0])?.slice(1).find((x) => x !== void 0) ?? "");
  }
  for (const a of appEnvs) {
    if (a === null || a !== "" && !/^[\w.-]+$/.test(a)) return "APP_ENV comes from a value the guard cannot read, so it cannot tell which .env file Laravel loads";
    if (a !== "") files.push(`.env.${a}`);
  }
  const texts = [".env", ".env.testing", ...files, ...named.map((n) => `.env.${n.text}`)].map((f) => readTextAt(ctx, join(run.project, f)) ?? "");
  if (texts.some((t) => envFileValues(t, "APP_CONFIG_CACHE").some((v) => v !== ""))) return "APP_CONFIG_CACHE is set in an environment file, which moves the configuration cache Laravel loads";
  const urlSet = DB_URL_KEYS.find((k) => !run.env.forced.has(k) && texts.some((t) => envFileValues(t, k).some((v) => v !== "")));
  if (urlSet !== void 0) return `${urlSet} is set in an environment file Laravel loads for this run and overrides the database phpunit.xml names`;
  if (overrides.size === 0) return null;
  const keys = [...DB_ENV_KEYS];
  const choices = keys.map((k) => overrides.get(k) ?? [run.env.forced.get(k)]);
  if (choices.some((c) => c.includes(null))) return `the command sets ${keys.filter((k) => overrides.get(k)?.includes(null)).join(", ")} from a value the guard cannot read, and Laravel reads the process environment before phpunit.xml's forced values`;
  if (choices.reduce((n, c) => n * c.length, 1) > 64) return "the command sets the database variables too many ways to check";
  let combos = [[]];
  for (const c of choices) combos = combos.flatMap((prefix) => c.map((v) => [...prefix, v ?? void 0]));
  for (const combo of combos) {
    const forced = /* @__PURE__ */ new Map();
    combo.forEach((v, j) => {
      if (v !== void 0) forced.set(keys[j], v);
    });
    if (!isDisposableDb({ forced})) {
      return `the command sets ${[...overrides.keys()].join(", ")}, and Laravel reads the process environment before phpunit.xml's forced values, so the run would not use a throwaway database`;
    }
  }
  return null;
}
function allFlagValues(args, flag, attached) {
  const found = [];
  for (let k = 0; k < args.length; k++) {
    const v = args[k].value;
    if (flag.test(v)) {
      const next = args[k + 1];
      found.push(next === void 0 ? { text: "", dynamic: false } : { text: next.value, dynamic: isDynamicWord(next) });
      k++;
      continue;
    }
    const m = attached.exec(v);
    if (m) found.push({ text: m[1], dynamic: isDynamicWord(args[k]) });
  }
  return found;
}
var SQLITE_VALUE_OPTIONS = /* @__PURE__ */ new Set(["-separator", "-newline", "-nullvalue", "-vfs", "-lookaside", "-maxsize", "-mmap", "-pagecache", "-heap", "-escape"]);
function sqliteStatements(args) {
  const positionals = [];
  for (let k = 0; k < args.length; k++) {
    const v = args[k].value;
    if (v.startsWith("-")) {
      if (SQLITE_VALUE_OPTIONS.has(v)) k++;
      continue;
    }
    positionals.push(args[k]);
  }
  return positionals.slice(1);
}
function sqliteVerdict(name, statement) {
  if (isDynamicWord(statement)) return denyDb(`\`${name}\` runs a statement built from a variable the guard cannot read`);
  const dot = statement.value.trim().split(/\s+/)[0].toLowerCase();
  if (dot.startsWith(".")) return SQLITE_READ_DOT.has(dot) ? ALLOW : denyDb(`\`${name} ${dot}\` is not a read-only command`);
  return fromDbVerdict(statementVerdict(statement.value));
}
function clientVerdict(spec, name, args, bodies, piped) {
  for (const w of args) {
    if (spec.unreadable?.test(w.value) || w.value === "-") return denyDb(`\`${name}\` reads its statements from a file or stdin, which the guard cannot read`);
  }
  if (spec.mode === "redis") return fromDbVerdict(redisVerdict(args.map((w) => w.value), piped));
  if (spec.mode === "sqlite") {
    const statements2 = sqliteStatements(args);
    if (statements2.length > 0) return statements2.map((s) => sqliteVerdict(name, s)).find(isDeny) ?? ALLOW;
    if (bodies.length > 0) return bodies.map(statementVerdict).map(fromDbVerdict).find(isDeny) ?? ALLOW;
    if (piped) return denyDb(`\`${name}\` reads its statements from a pipe or file, which the guard cannot read`);
    return ALLOW;
  }
  const statements = spec.sqlFlags && spec.attachedSql ? allFlagValues(args, spec.sqlFlags, spec.attachedSql) : [];
  if (statements.some((s) => s.dynamic)) return denyDb(`\`${name}\` runs a statement built from a variable the guard cannot read`);
  if (statements.length > 0) {
    const judge = spec.mode === "mongo" ? mongoVerdict : statementVerdict;
    return statements.map((s) => fromDbVerdict(judge(s.text))).find(isDeny) ?? ALLOW;
  }
  if (bodies.length > 0 && spec.mode === "sql") return bodies.map(statementVerdict).map(fromDbVerdict).find(isDeny) ?? ALLOW;
  if (piped) return denyDb(`\`${name}\` reads its statements from a pipe, which the guard cannot read`);
  return ALLOW;
}
function literalGitVerdict(name, args, bodies, dialect) {
  if (TEXT_ONLY_PROGRAMS.has(name) || SELF_JUDGED_PROGRAMS.has(name) || SHELL_BUILTINS.has(name) || DISTRO_LAUNCHERS.test(name)) return ALLOW;
  if (dialect === "powershell" && (name.startsWith("$") || name.startsWith("-") || name.startsWith("'") || name.startsWith('"'))) return ALLOW;
  const values = args.map((a) => a.value);
  if (name === "git") {
    const configValues = [];
    for (let k = 0; k < values.length; k++) {
      if (values[k] === "-c" || values[k] === "--config-env") configValues.push(values[k + 1] ?? "");
      else if (/^-c./.test(values[k])) configValues.push(values[k].slice(2));
    }
    const at = gitGlobalEnd(values);
    if (values[at]?.toLowerCase() === "config") configValues.push(...values.slice(at + 1).filter((v) => !v.startsWith("-")));
    return configValues.map(judgeCode).find(isDeny) ?? ALLOW;
  }
  if (name === "find") {
    for (let k = 0; k < args.length; k++) {
      if (!FIND_EXEC2.has(values[k])) {
        const v = judgeCode(values[k]);
        if (isDeny(v)) return v;
        continue;
      }
      let end = k + 1;
      while (end < args.length && values[end] !== ";" && values[end] !== "+") end++;
      const span = args.slice(k + 1, end);
      if (span.length > 0) {
        const v = literalGitVerdict(programName(span[0].value), span.slice(1), [], dialect);
        if (isDeny(v)) return v;
      }
      k = end;
    }
    return bodies.map(judgeCode).find(isDeny) ?? ALLOW;
  }
  return [...values, ...bodies].map(judgeCode).find(isDeny) ?? ALLOW;
}
function denyReader(name) {
  return deny2(`'${name}' here would run commands it reads from a pipe or from another command's output; the guard cannot read them, so the command was refused \u2014 write the commands out`);
}
function shellScriptArg(args) {
  let code = false;
  let stdin = false;
  for (let k = 0; k < args.length; k++) {
    const x = args[k].value;
    if (x === "--") return { code, stdin, script: args[k + 1] };
    if (/^[-+]o$|^[-+]O$/.test(x)) {
      k++;
      continue;
    }
    if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(x)) code = true;
    if (/^-[a-zA-Z]*s[a-zA-Z]*$/.test(x)) stdin = true;
    if (x.startsWith("-") || x.startsWith("+")) {
      if (x === "-") return { code, stdin: true, script: void 0 };
      continue;
    }
    return { code, stdin, script: args[k] };
  }
  return { code, stdin, script: void 0 };
}
function execInnerCommand(name, args) {
  const sub = args[0]?.value;
  const at = containerCommandAt(name, args.map((a) => a.value));
  if (at !== null) return args.slice(at);
  if (name === "kubectl" && sub === "exec") {
    const dash = args.findIndex((a) => a.value === "--");
    return dash === -1 ? null : args.slice(dash + 1);
  }
  return null;
}
function readerVerdict(name, args, dialect, piped, viaXargs) {
  const values = args.map((a) => a.value);
  if (POSIX_SHELLS.has(name)) {
    if (piped && viaXargs) return denyReader(name);
    const s = shellScriptArg(name === "bash" && args[0]?.value === "~" ? args.slice(1) : args);
    if (s.script?.procsub === true) return denyReader(name);
    if (s.code) return ALLOW;
    if (piped && (s.stdin || s.script === void 0 || STDIN_SCRIPTS.has(s.script.value))) return denyReader(name);
    return ALLOW;
  }
  if (dialect === "bash" && (name === "source" || name === ".")) {
    const target = args[0];
    if (target !== void 0 && (target.procsub === true || STDIN_SCRIPTS.has(target.value))) return denyReader(name);
    return ALLOW;
  }
  if (POWERSHELLS.has(name)) {
    if (!piped) return ALLOW;
    const named = values.findIndex((v) => /^-(c|co|com|comm|comma|comman|command|f|fi|fil|file)$/i.test(v));
    if (named !== -1) return values[named + 1] === "-" ? denyReader(name) : ALLOW;
    return values.some((v) => !v.startsWith("-")) && !values.includes("-") ? ALLOW : denyReader(name);
  }
  if (name === "cmd") return piped && cmdReadsPipe(values) ? denyReader(name) : ALLOW;
  if (dialect === "powershell" && (name === "iex" || name === "invoke-expression")) return piped && values.length === 0 ? denyReader(name) : ALLOW;
  if (INTERPRETER_FLAGS.has(name)) {
    const flag = INTERPRETER_FLAGS.get(name);
    if (flagValues(values, flag).length > 0) return ALLOW;
    const at = scriptIndex(values, flag);
    const script = args[at];
    if (script?.procsub === true) return denyReader(name);
    if (piped && (script === void 0 || STDIN_SCRIPTS.has(script.value))) return denyReader(name);
    return ALLOW;
  }
  if (name === "at" || name === "batch") return piped ? denyReader(name) : ALLOW;
  if (name === "su") return piped && !values.some((v) => /^(-[a-zA-Z]*c|--command|--session-command)(=|$)/.test(v)) ? denyReader(name) : ALLOW;
  if (name === "ssh") {
    let k = 0;
    while (k < values.length && values[k].startsWith("-")) k += SSH_VALUE_OPTIONS.has(values[k]) ? 2 : 1;
    return piped && k + 1 >= values.length ? denyReader(name) : ALLOW;
  }
  if (name === "git" && viaXargs && piped) {
    const at = gitGlobalEnd(values);
    const verb = values[at];
    return verb === void 0 || verb.includes("{}") ? denyReader("xargs git") : ALLOW;
  }
  const inner = execInnerCommand(name, args);
  if (inner !== null && inner.length > 0) return readerVerdict(programName(inner[0].value), inner.slice(1), "bash", piped, false);
  return ALLOW;
}
function isVariable(w) {
  return w.expansion && w.value.startsWith("$");
}
function isDynamicWord(w) {
  return w.expansion || w.spliced === true;
}
var SINGLE_EXPANSION = /^\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]|\{[^}]*\}|\([\s\S]*\))$/;
var BASH_MULTI_WORD = /\$(?:@|\{@[^}]*\}|\{!?[A-Za-z_][A-Za-z0-9_]*\[@\][^}]*\}|\{![A-Za-z_][A-Za-z0-9_]*@\})/;
var BASH_MULTI_WORD_WHOLE = new RegExp(`^(?:${BASH_MULTI_WORD.source})$`);
var MEMBER_EXPANSION = /^\$(?:(?:[A-Za-z]+:)?[A-Za-z_]\w*|\{[^}]*\})(?:\.[A-Za-z_]\w*|\[[^\]]*\])+$/;
function isWholeExpansion(w) {
  return w.expansion || w.spliced === true && (SINGLE_EXPANSION.test(w.value) || w.member === true);
}
function isDynamicProgramWord(w) {
  return isWholeExpansion(w) && w.value !== "$RSCT_CMD_VALUE";
}
var PLAIN_VARIABLE = /^\$(?:(?:[A-Za-z]+:)?[A-Za-z_][A-Za-z0-9_]*|[0-9]|\{[^}\s'"$`*@]*\})$/;
function mayHoldSeveralWords(w, dialect) {
  if (dialect === "bash" && w.spliced === true && !w.expansion) return BASH_MULTI_WORD.test(w.value);
  if (!w.expansion || w.glob === true || w.value === "$RSCT_CMD_VALUE") return false;
  if (dialect === "powershell") return w.quoted !== true && (w.listed === true || !PLAIN_VARIABLE.test(w.value));
  return BASH_MULTI_WORD_WHOLE.test(w.value) || w.quoted !== true && !PLAIN_VARIABLE.test(w.value);
}
function onlyVersionOrHelp(after) {
  return after.length === 1 && !isDynamicWord(after[0]) && /^--(?:version|help)$/.test(after[0].value);
}
function dynamicProgramVerdict(w, after, fed) {
  if (onlyVersionOrHelp(after) && !fed) return ALLOW;
  return denyDb(`the program name '${w.value}' comes from a variable, a substitution or an expression, so the guard cannot read which program runs or whether it writes to a database (write the program name out; only \`--version\` or \`--help\` alone passes)`);
}
function wordsOf(command) {
  return command.filter((t) => t.kind === "word" && t.redirect !== true);
}
function splitJoined(words) {
  return words.flatMap((w) => !w.expansion && /\s/.test(w.value) ? wordsOf(lex(w.value, "bash").tokens) : [w]);
}
function gitGlobalEnd(args) {
  let j = 0;
  while (j < args.length) {
    const a = args[j];
    if (a === "-C" || GIT_VALUE_OPTIONS.has(a)) {
      j += 2;
      continue;
    }
    if (GIT_GLOBAL_FLAGS.has(a) || /^--[\w-]+=/.test(a)) {
      j++;
      continue;
    }
    break;
  }
  return j;
}
function mayNameGatedVerb(next) {
  const lower2 = next.toLowerCase();
  return next.startsWith("-") || BLOCKED_GIT_VERBS.has(lower2) || lower2 === "pr";
}
function judgeDynamicProgram(after) {
  const args = after.map((w) => w.value);
  const at = gitGlobalEnd(args);
  const verb = args[at]?.toLowerCase();
  const alias = verb === void 0 ? void 0 : scanGitOptions(args).aliases[verb]?.replace(/^\s*!/, "");
  const viaAlias = alias !== void 0 && (BLOCKED_GIT_VERBS.has(alias.trim().split(/\s+/)[0].toLowerCase()) || CODE_GIT_TEXT.test(alias));
  const gitVerb2 = viaAlias || verb !== void 0 && BLOCKED_GIT_VERBS.has(verb) && !isAllowedForm(verb, args.slice(0, at), args.slice(at + 1), after.slice(at + 1).map(isDynamicWord));
  const ghFirst = args.find((a, k) => !a.startsWith("-") && !GH_VALUE_OPTIONS.has(args[k - 1] ?? ""));
  const ghMerge = ghFirst?.toLowerCase() === "pr" && isDeny(judgeGh(args, after.map(isDynamicWord)));
  if (!gitVerb2 && !ghMerge) return ALLOW;
  return deny2(`a command name built from a variable, a substitution or a brace or glob pattern is followed by '${gitVerb2 ? args[at] : "pr merge"}'; the guard cannot read which program that is, so the command was refused \u2014 write the program name out`);
}
function startProcessParam(word) {
  const m = /^-([A-Za-z]+)(?::(.*))?$/s.exec(word);
  if (!m) return null;
  const name = m[1].toLowerCase();
  const exact = START_PROCESS_PARAMS.get(name);
  const kinds = exact !== void 0 ? [exact] : [...START_PROCESS_PARAMS].filter(([p]) => p.startsWith(name)).map(([, k]) => k);
  return kinds.length === 1 ? { kind: kinds[0], attached: m[2] ?? null } : null;
}
function judgeStartProcess(after, ctx) {
  if (ctx.depth > MAX_DEPTH) return deny2("the command nests shells or substitutions too deeply to be read; write it out plainly");
  let program2 = null;
  const args = [];
  let inArguments = false;
  for (let k = 0; k < after.length; k++) {
    const w = after[k];
    if (inArguments && w.listed) {
      args.push(w);
      continue;
    }
    const p = w.expansion ? null : startProcessParam(w.value);
    if (p) {
      inArguments = false;
      if (p.kind === "switch") continue;
      const value = p.attached !== null ? { value: p.attached, expansion: false } : after[++k];
      if (value === void 0) continue;
      if (p.kind === "program") program2 = value;
      else if (p.kind === "arguments") {
        args.push(value);
        inArguments = true;
      }
      continue;
    }
    inArguments = false;
    if (program2 !== null) args.push(w);
    else program2 = w;
  }
  if (program2 === null) return ALLOW;
  const toToken = (x) => ({ kind: "word", value: x.value, ...x.keyValue !== void 0 ? { keyValue: x.keyValue } : {}, expansion: x.expansion, ...x.spliced ? { spliced: true } : {}, ...x.member ? { member: true } : {}, ...x.listed ? { listed: true } : {} });
  const v = judgeCommandWords([program2, ...splitJoined(args)].map(toToken), "powershell", ctx, false, true);
  if (isDeny(v)) return v;
  const windows = args.flatMap((w) => !w.expansion && /\s/.test(w.value) ? splitWindowsCommandLine(w.value).map((value) => ({ value, expansion: false })) : [w]);
  return judgeCommandWords([program2, ...windows].map(toToken), "powershell", ctx, false, true);
}
function bodiesOf(command) {
  return command.filter((t) => t.kind === "body").map((t) => t.text);
}
function switchKeyVerdict(text) {
  const decoded = decodeUnicodeEscapes(text);
  if (HOOKS_OFF_KEY.test(text) || HOOKS_OFF_KEY.test(decoded)) return denyHooksOff();
  const hex = decoded.replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  if (namesKeyFolder(text) || decoded !== text && namesKeyFolder(decoded) || hex !== decoded && namesKeyFolder(hex)) return denyKeyFolder();
  if (DATABASE_SWITCH_KEY.test(text) || DATABASE_SWITCH_KEY.test(decoded)) {
    return deny2("a command that mentions database_guard or database_test_guard is refused: switching the database guard off is the developer's own edit of .rsct.json");
  }
  return ALLOW;
}
function judgeText(text, dialect, ctx, firstPiped = false) {
  if (ctx.depth > MAX_DEPTH) return deny2("the command nests shells or substitutions too deeply to be read; write it out plainly");
  const keys = switchKeyVerdict(text);
  if (isDeny(keys)) return keys;
  const here = ctx.folder.current;
  const start = here ?? ctx.folder.start;
  const lexed = lex(text, dialect);
  const commands = splitCommands(lexed.tokens, firstPiped);
  const words = commands.map((c) => wordsOf(c.tokens).map((w) => w.value).join(" ")).join("\n");
  const inner = { ...ctx, depth: ctx.depth + 1, folder: folderAt(start, here, ctx.folder.keyBases), units: [...ctx.units, { text, dialect, words }] };
  const nestedAt = commands.map(() => []);
  for (const n of lexed.nested) {
    const v2 = judgeText(n.text, n.dialect, { ...inner, captured: true }, n.piped === true);
    if (isDeny(v2)) return v2;
    const k = commandAt(commands, n.at);
    if (k !== -1) nestedAt[k].push(n);
  }
  const fed = feedGroups(commands) || dialect === "bash" && commands.some((c, k) => c.piped && nestedAt[k].length > 0);
  const arithmetic = text.includes("$((");
  const unitBefore = dialect === "powershell" || fed || arithmetic ? { wrote: new Set(inner.unit.wrote), wroteUnknown: inner.unit.wroteUnknown } : inner.unit;
  const v = judgeCommandList(commands, dialect, inner, nestedAt, here);
  if (!isDeny(v) && arithmetic) mainArithmeticReading(text, dialect, ctx, lexed, firstPiped, start, here, unitBefore);
  if (!isDeny(v) && fed) {
    const late = judgeCommandList(commands, dialect, { ...inner, folder: folderAt(start, here, ctx.folder.keyBases), unit: unitBefore }, nestedAt, here, true);
    if (isDeny(late)) ctx.late.verdict ??= late;
  }
  if (isDeny(v) || dialect !== "powershell") return v;
  const launched = launchCallsVerdict(text, inner);
  if (isDeny(launched)) ctx.late.verdict ??= launched;
  const fresh = () => ({ ...inner, folder: folderAt(start, here, ctx.folder.keyBases), unit: { wrote: new Set(unitBefore.wrote), wroteUnknown: unitBefore.wroteUnknown } });
  powerShellPasses(commands, nestedAt, false, fresh, here, ctx);
  const relexed = text.includes("&&") ? lex(text, dialect, true) : lexed;
  if (!sameTokens(relexed.tokens, lexed.tokens)) {
    const chained = splitCommands(relexed.tokens, firstPiped);
    const chainedAt = chained.map(() => []);
    for (const n of relexed.nested) {
      const k = commandAt(chained, n.at);
      if (k !== -1) chainedAt[k].push(n);
    }
    const chainedWords = chained.map((c) => wordsOf(c.tokens).map((w) => w.value).join(" ")).join("\n");
    const units = [...ctx.units, { text, dialect, words: chainedWords, chain: true }];
    powerShellPasses(chained, chainedAt, true, () => ({ ...fresh(), units }), here, ctx);
  }
  return ALLOW;
}
function mainArithmeticReading(text, dialect, ctx, lexed, firstPiped, start, here, unitBefore) {
  const relexed = lex(text, dialect, false, true);
  if (sameTokens(relexed.tokens, lexed.tokens)) return;
  const commands = splitCommands(relexed.tokens, firstPiped);
  const words = commands.map((c) => wordsOf(c.tokens).map((w) => w.value).join(" ")).join("\n");
  const inner = {
    ...ctx,
    depth: ctx.depth + 1,
    folder: folderAt(start, here, ctx.folder.keyBases),
    unit: { wrote: new Set(unitBefore.wrote), wroteUnknown: unitBefore.wroteUnknown },
    units: [...ctx.units, { text, dialect, words, arithmetic: true }]
  };
  const nestedAt = commands.map(() => []);
  let v = ALLOW;
  for (const n of relexed.nested) {
    v = judgeText(n.text, n.dialect, inner, n.piped === true);
    if (isDeny(v)) break;
    const k = commandAt(commands, n.at);
    if (k !== -1) nestedAt[k].push(n);
  }
  if (!isDeny(v)) v = judgeCommandList(commands, dialect, inner, nestedAt, here);
  if (isDeny(v)) ctx.late.verdict ??= v;
  for (const file of inner.unit.wrote) ctx.unit.wrote.add(file);
  if (inner.unit.wroteUnknown) ctx.unit.wroteUnknown = true;
}
function sameTokens(a, b) {
  return a === b || a.length === b.length && a.every((t, k) => t.kind === b[k].kind && (t.kind !== "word" || t.value === b[k].value));
}
function powerShellPasses(commands, nestedAt, whole, fresh, here, ctx) {
  if (whole) {
    const v = judgeCommandList(commands, "powershell", fresh(), nestedAt, here);
    if (isDeny(v)) ctx.late.verdict ??= v;
  }
  let long = false;
  const stripped = commands.map((c) => {
    const tokens = withoutPowerShellPrefix(c.tokens);
    if (tokens === "long") long = true;
    return tokens === null || tokens === "long" ? c : { ...c, tokens, assigned: true };
  });
  if (long) {
    ctx.late.verdict ??= deny2(`a PowerShell statement assigns more than ${MAX_POWERSHELL_ASSIGNS} times in a row before its command, more than the guard reads; write it plainly`);
    return;
  }
  if (stripped.every((c, k) => c === commands[k])) return;
  const late = judgeCommandList(stripped, "powershell", fresh(), nestedAt, here);
  if (isDeny(late)) ctx.late.verdict ??= late;
}
var LAUNCH_METHOD = /(\.|::)\s*(start|run|exec|shellexecute|invokescript|newscriptblock|addscript|addcommand|addargument|addparameter|create|expandstring)\s*\(/gi;
var LAUNCHER_TYPE = /^\[\s*(?:system\.)?(?:diagnostics\.process(?:startinfo)?|(?:management\.automation\.)?(?:powershell|scriptblock|runspaces\.runspace(?:factory)?)|runspacefactory|wmiclass|management\.managementclass)\s*\]$/i;
var LAUNCHER_MAKER = /new-object\s+(?:-c(?:o(?:m(?:o(?:b(?:j(?:e(?:c(?:t)?)?)?)?)?)?)?)?\s+|-t(?:y(?:p(?:e(?:n(?:a(?:m(?:e)?)?)?)?)?)?)?\s+)?['"]?(?:wscript\.shell|shell\.application|(?:system\.)?diagnostics\.process(?:startinfo)?)\b|\[\s*(?:system\.)?diagnostics\.process(?:startinfo)?\s*\]::new|\[\s*(?:system\.management\.automation\.)?powershell\s*\]::create|\[\s*wmiclass\s*\]\s*['"]?\s*win32_process|get-(?:wmiobject|ciminstance|cimclass)\b[^;|\n]*win32_process|\[\s*(?:system\.management\.automation\.)?scriptblock\s*\]::create|runspacefactory\s*\]::createrunspace/i;
var SCRIPT_METHODS = /* @__PURE__ */ new Set(["addscript", "invokescript", "newscriptblock"]);
var COMMAND_METHODS = /* @__PURE__ */ new Set(["addcommand", "addargument", "addparameter"]);
function denyLaunchArgument() {
  return deny2("a .NET, COM or WMI launcher here is given a command the guard cannot tie to text written in this command, so it was refused \u2014 write the command out");
}
function matchBack(text, close, open, shut) {
  let depth = 0;
  for (let j = close; j >= 0; j--) {
    if (text[j] === shut) depth++;
    else if (text[j] === open && --depth === 0) return j;
  }
  return -1;
}
function matchForward(text, open) {
  let depth = 0;
  let quote2 = null;
  for (let j = open; j < text.length; j++) {
    const ch = text[j];
    if (quote2 !== null) {
      if (ch === "`" && quote2 === '"') j++;
      else if (ch === quote2) quote2 = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote2 = ch;
    else if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return j;
  }
  return -1;
}
function parenPairs(text) {
  const pairs = /* @__PURE__ */ new Map();
  const stack = [];
  let quote2 = null;
  for (let j = 0; j < text.length; j++) {
    const ch = text[j];
    if (quote2 !== null) {
      if (ch === "`" && quote2 === '"') j++;
      else if (ch === quote2) quote2 = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote2 = ch;
    else if (ch === "(") {
      stack.push(j);
      pairs.set(j, -1);
    } else if (ch === ")") {
      const open = stack.pop();
      if (open !== void 0) pairs.set(open, j);
    }
  }
  return pairs;
}
function splitLaunchArgs(s) {
  const out = [];
  let quote2 = null;
  let start = 0;
  for (let j = 0; j < s.length; j++) {
    const ch = s[j];
    if (quote2 !== null) {
      if (ch === "`" && quote2 === '"') j++;
      else if (ch === quote2) quote2 = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote2 = ch;
    else if (ch === ",") {
      out.push(s.slice(start, j).trim());
      start = j + 1;
    }
  }
  const last = s.slice(start).trim();
  if (last !== "" || out.length > 0) out.push(last);
  return out;
}
function launchLiteral(arg) {
  const single = /^'((?:[^']|'')*)'$/.exec(arg);
  if (single) return { text: single[1].replace(/''/g, "'") };
  const double = /^"((?:[^"`$]|`.)*)"$/.exec(arg);
  if (double) return { text: double[1].replace(/`(.)/g, "$1") };
  if (/^(?:-?\d+|\$true|\$false|\$null)$/i.test(arg)) return "other";
  return null;
}
function denyLaunchLarge() {
  return deny2(`the commands a .NET launcher builds here from a ProcessStartInfo are over ${MAX_COMMAND_BYTES / 1024} KiB together with the command, too long to judge in time; the developer runs it`);
}
function startInfoParts(text, name) {
  const parts = [];
  let unread = false;
  const v = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const ctor = new RegExp(`\\$${v}\\s*=\\s*(?:new-object\\s+(?:-typename\\s+)?['"]?(?:system\\.)?diagnostics\\.processstartinfo['"]?|\\[\\s*(?:system\\.)?diagnostics\\.processstartinfo\\s*\\]::new)\\s*\\(`, "gi");
  for (const m of text.matchAll(ctor)) {
    const close = matchForward(text, m.index + m[0].length - 1);
    if (close === -1) return { parts, unread: true };
    for (const a of splitLaunchArgs(text.slice(m.index + m[0].length, close))) {
      const lit = launchLiteral(a);
      if (lit === null) unread = true;
      else if (lit !== "other") parts.push(lit.text);
    }
  }
  const set = new RegExp(`\\$${v}(?:\\.startinfo)?\\.(?:filename|arguments)\\s*=\\s*('(?:[^']|'')*'|"(?:[^"\`]|\`.)*"|[^;\\n|]+)`, "gi");
  for (const m of text.matchAll(set)) {
    const lit = launchLiteral(m[1].trim());
    if (lit === null || lit === "other") unread = true;
    else parts.push(lit.text);
  }
  const add = new RegExp(`\\$${v}(?:\\.startinfo)?\\.argumentlist\\.add\\s*\\(`, "gi");
  for (const m of text.matchAll(add)) {
    const close = matchForward(text, m.index + m[0].length - 1);
    const lit = close === -1 ? null : launchLiteral(text.slice(m.index + m[0].length, close).trim());
    if (lit === null || lit === "other") unread = true;
    else parts.push(lit.text);
  }
  if (new RegExp(`\\$${v}(?:\\.startinfo)?\\s*=\\s*\\$`, "i").test(text)) unread = true;
  if (!new RegExp(`\\$${v}\\b(?:\\.startinfo)?\\s*=|\\$${v}(?:\\.startinfo)?\\.(?:filename|arguments|argumentlist)\\b`, "i").test(text)) unread = true;
  return { parts, unread };
}
var LAUNCHER_HINT = /\[\s*(?:system\.)?(?:diagnostics\.process|(?:management\.automation\.)?(?:powershell|scriptblock|runspaces\.runspace)|runspacefactory|wmiclass|management\.managementclass)|\$executioncontext/i;
function launchCalls(text, ctx) {
  const renamed = /using\s+namespace|typeaccelerators/i.test(text);
  if (!renamed && !LAUNCHER_HINT.test(text) && !LAUNCHER_MAKER.test(text)) return [];
  const vars = /* @__PURE__ */ new Set();
  for (const m of text.matchAll(/\$(\w+)\s*=\s*([^;\n|]*)/g)) if (LAUNCHER_MAKER.test(m[2])) vars.add(m[1].toLowerCase());
  const calls = [];
  const pairs = parenPairs(text);
  const byClose = /* @__PURE__ */ new Map();
  for (const m of text.matchAll(LAUNCH_METHOD)) {
    if (ctx.now() > ctx.workDeadline) return null;
    const open = m.index + m[0].length - 1;
    const close = pairs.get(open) ?? matchForward(text, open);
    if (close === -1) continue;
    let j = m.index - 1;
    while (j >= 0 && /\s/.test(text[j])) j--;
    let receiver = "";
    let launcher = false;
    let chain = -1;
    if (text[j] === "]") {
      const start = matchBack(text, j, "[", "]");
      receiver = start === -1 ? "" : text.slice(start, j + 1);
      launcher = LAUNCHER_TYPE.test(receiver) || renamed && receiver !== "";
    } else if (text[j] === ")") {
      const start = matchBack(text, j, "(", ")");
      const previous = byClose.get(j);
      if (previous !== void 0) {
        receiver = previous.receiver;
        launcher = previous.launcher;
        chain = previous.chain === -1 ? calls.indexOf(previous) : previous.chain;
      } else if (start !== -1) {
        receiver = text.slice(start, j + 1);
        launcher = LAUNCHER_MAKER.test(receiver);
      }
    } else {
      let start = j;
      while (start >= 0 && /[\w.$:{}]/.test(text[start])) start--;
      receiver = text.slice(start + 1, j + 1);
      const lower2 = receiver.toLowerCase();
      launcher = lower2.startsWith("$executioncontext") || vars.has(lower2.replace(/^\$\{?/, "").split(/[.}]/)[0]);
    }
    const call = { method: m[2].toLowerCase(), receiver, launcher, args: text.slice(open + 1, close), close, chain };
    calls.push(call);
    if (!byClose.has(close)) byClose.set(close, call);
  }
  return calls;
}
function launchCallsVerdict(text, ctx) {
  if (!/\(/.test(text) && !/win32_process/i.test(text)) return ALLOW;
  const lines = [];
  const chains = /* @__PURE__ */ new Map();
  const calls = launchCalls(text, ctx);
  if (calls === null) return denySlow();
  const infos = /* @__PURE__ */ new Map();
  const infoOf = (name) => {
    let info = infos.get(name);
    if (info === void 0) {
      const found = startInfoParts(text, name);
      infos.set(name, info = { ...found, bytes: found.parts.reduce((n, p) => n + Buffer.byteLength(p, "utf8") + 1, 0) });
    }
    return info;
  };
  const spend = (bytes) => {
    ctx.pkg.bytes += bytes;
    return ctx.pkg.bytes > MAX_COMMAND_BYTES;
  };
  for (const [k, c] of calls.entries()) {
    if (!c.launcher) continue;
    const args = c.args.trim() === "" ? [] : splitLaunchArgs(c.args);
    const strings = [];
    for (const a of args) {
      const lit = launchLiteral(a);
      if (lit === "other") continue;
      if (lit !== null) {
        strings.push(lit.text);
        continue;
      }
      const variable = /^\$(\w+)$/.exec(a);
      if (variable === null || c.method !== "start") return denyLaunchArgument();
      const info = infoOf(variable[1]);
      if (info.unread) return denyLaunchArgument();
      if (spend(info.bytes)) return denyLaunchLarge();
      for (const p of info.parts) strings.push(p);
    }
    if (args.length === 0 && (c.method === "start" || c.method === "run" || c.method === "exec")) {
      const base = /^\$\{?(\w+)/.exec(c.receiver);
      if (base !== null) {
        const info = infoOf(base[1]);
        if (info.unread) return denyLaunchArgument();
        if (spend(info.bytes)) return denyLaunchLarge();
        for (const p of info.parts) strings.push(p);
      }
    }
    if (strings.length === 0) continue;
    if (COMMAND_METHODS.has(c.method)) {
      const id = c.chain === -1 ? k : c.chain;
      chains.set(id, [...chains.get(id) ?? [], ...strings]);
    } else if (SCRIPT_METHODS.has(c.method) || c.method === "create" && /scriptblock/i.test(c.receiver)) lines.push({ text: strings.join("\n"), dialect: "powershell" });
    else if (c.method === "expandstring") lines.push({ text: `"${strings.join("")}"`, dialect: "powershell" });
    else lines.push({ text: strings.join(" "), dialect: "line" });
  }
  for (const words of chains.values()) lines.push({ text: words.join(" "), dialect: "line" });
  if (/invoke-(?:wmi|cim)method\b[^;\n|]*win32_process|win32_process[^;\n|]*invoke-(?:wmi|cim)method/i.test(text)) {
    for (const m of text.matchAll(/commandline\s*=\s*('(?:[^']|'')*'|"(?:[^"`]|`.)*"|[^;}\n]+)/gi)) {
      const lit = launchLiteral(m[1].trim());
      if (lit === null || lit === "other") return denyLaunchArgument();
      lines.push({ text: lit.text, dialect: "line" });
    }
    for (const m of text.matchAll(/-argumentlist\s+(\S+)/gi)) {
      const lit = launchLiteral(m[1].trim());
      if (lit === null && !/^['"]/.test(m[1])) return denyLaunchArgument();
    }
  }
  for (const l of lines) {
    if (ctx.now() > ctx.workDeadline) return denySlow();
    const v = l.dialect === "powershell" ? judgeText(l.text, "powershell", ctx) : [() => judgeText(l.text, "bash", ctx), () => judgeCmdTexts([{ text: l.text, source: "uncertain" }], ctx), () => judgeText(l.text, "powershell", ctx)].reduce((found, read) => isDeny(found) ? found : read(), ALLOW);
    if (isDeny(v)) return v;
  }
  return ALLOW;
}
function commandAt(commands, at) {
  let lo = 0;
  let hi = commands.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    if (commands[mid].from <= at) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}
function judgeCommandList(commands, dialect, inner, nestedAt, here, groups = false) {
  const saved = [];
  const keysHere = inner.folder.keyBases;
  let items = null;
  const held = [];
  for (let k = 0; k < commands.length; k++) {
    const command = commands[k];
    for (let n = 0; n < (command.blocks ?? 0); n++) held.push(items);
    for (let n = 0; n < command.opens; n++) saved.push({ current: inner.folder.current, keyBases: inner.folder.keyBases });
    const before = inner.folder.current;
    const keysBefore = inner.folder.keyBases;
    const piped = groups && (command.piped || command.fed === true);
    const feed = groups ? command.feed : void 0;
    const given = piped ? { pipe: true, file: false, bodies: [] } : feed;
    if (groups ? given !== void 0 : before !== here || inner.folder.keyBases !== keysHere) {
      for (const n of nestedAt[k]) {
        const v2 = judgeText(n.text, n.dialect, { ...inner, captured: true, folder: folderAt(before ?? inner.folder.start, before, inner.folder.keyBases), ...given !== void 0 ? { input: given } : {} }, n.piped === true);
        if (isDeny(v2)) {
          inner.late.verdict ??= v2;
          break;
        }
      }
    }
    const fedIn = feed !== void 0 ? { ...inner, input: feed } : inner;
    const marked = command.assigned === true ? { ...fedIn, captured: true } : fedIn;
    const fedItems = command.piped && items !== null ? { ...marked, pipeRoots: items } : marked;
    const block = held[held.length - 1];
    const own = block !== void 0 && block !== null ? { ...fedItems, blockItems: block } : fedItems;
    items = dialect === "powershell" ? pathMember(command.tokens) ? items : itemRootsOf(command.tokens, command.piped ? items : null) : null;
    const v = judgeCommandWords(command.tokens, dialect, commands[k + 1]?.piped === true ? { ...own, feeds: true } : own, command.piped || piped, command.called === true && !assignsAfterBackground(command.tokens));
    if (isDeny(v)) return v;
    for (let n = 0; n < (command.unblocks ?? 0) && held.length > 0; n++) {
      const outer = held.pop();
      items = outer === null ? items : items === null ? outer : [...outer, ...items];
    }
    if (dialect === "bash" && (command.piped && !(groups && command.opens > 0) || commands[k + 1]?.piped === true)) {
      inner.folder.current = before;
      setKeyBases(inner.folder, keysBefore);
    }
    for (let n = 0; n < command.closes && saved.length > 0; n++) {
      const back = saved.pop();
      inner.folder.current = back.current;
      setKeyBases(inner.folder, back.keyBases);
    }
  }
  return ALLOW;
}
var POWERSHELL_ASSIGN = /^(?:[-+*/%]|\?\?)?=$/;
var POWERSHELL_GLUED_ASSIGN = /^(\$[^=]*|\[[^=]*|[A-Za-z_][A-Za-z0-9_]*)(=)([\s\S]*)$/;
var POWERSHELL_LEADING_ASSIGN = /^((?:[-+*/%]|\?\?)?=)([\s\S]+)$/;
var POWERSHELL_EXIT_WORDS = /* @__PURE__ */ new Set(["return", "throw", "exit"]);
function plainWord(value) {
  return { kind: "word", value, expansion: false };
}
function isPlainWordToken(t) {
  return t !== void 0 && t.kind === "word" && t.redirect !== true;
}
function isAssignTarget(t) {
  return t.value.startsWith("$") || t.value.startsWith("[");
}
function isBareKey(t) {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(t.value);
}
function startsCommandMode(t, next) {
  if (!isPlainWordToken(t) || t.string === true || isPlainWordToken(next) && next.listed === true) return false;
  return /^[A-Za-z_.\\/~]/.test(t.value);
}
function splitGluedAssign(tokens, at) {
  const t = tokens[at];
  if (!isPlainWordToken(t) || t.quoted === true) return tokens;
  const m = POWERSHELL_GLUED_ASSIGN.exec(t.value);
  if (m === null) return tokens;
  const pieces = [{ ...t, value: m[1] }, plainWord(m[2])];
  if (m[3] !== "") pieces.push(plainWord(m[3]));
  return [...tokens.slice(0, at), ...pieces, ...tokens.slice(at + 1)];
}
function splitLeadingAssign(tokens, at) {
  const t = tokens[at];
  if (!isPlainWordToken(t) || t.quoted === true) return tokens;
  const m = POWERSHELL_LEADING_ASSIGN.exec(t.value);
  if (m === null) return tokens;
  return [...tokens.slice(0, at), plainWord(m[1]), plainWord(m[2]), ...tokens.slice(at + 1)];
}
function withoutPowerShellPrefix(command) {
  let tokens = command;
  let k = 0;
  let changed = false;
  for (let steps = 0; ; steps++) {
    if (steps > MAX_POWERSHELL_ASSIGNS) return "long";
    tokens = splitGluedAssign(tokens, k);
    let j = k;
    while (isPlainWordToken(tokens[j]) && isAssignTarget(tokens[j])) j++;
    if (j === k && isPlainWordToken(tokens[k]) && isBareKey(tokens[k])) j = k + 1;
    if (j === k) break;
    tokens = splitLeadingAssign(tokens, j);
    const op = tokens[j];
    if (isPlainWordToken(op) && POWERSHELL_ASSIGN.test(op.value)) {
      k = j + 1;
      changed = true;
      continue;
    }
    if (isPlainWordToken(op) && op.value.toLowerCase() === "in" && !op.expansion && j === k + 1 && tokens[k].value.startsWith("$")) {
      k = j + 1;
      changed = true;
      continue;
    }
    break;
  }
  const exitWord = tokens[k];
  if (isPlainWordToken(exitWord) && !exitWord.expansion && POWERSHELL_EXIT_WORDS.has(exitWord.value.toLowerCase())) {
    k++;
    changed = true;
  }
  if (!changed || !startsCommandMode(tokens[k], tokens[k + 1])) return null;
  return tokens.slice(k);
}
function judgeCommandWords(command, dialect, outer, ownPiped = false, called = false) {
  const words = wordsOf(command);
  if (words.length > MAX_COMMAND_WORDS) {
    return deny2(`a single command with more than ${MAX_COMMAND_WORDS} words is refused: the guard cannot judge it in time. Split it into shorter commands, or write long input to a file with the Write tool`);
  }
  const ownBodies = bodiesOf(command);
  const ownStdin = ownPiped || ownBodies.length > 0 || command.some((t) => t.kind === "word" && t.stdin === true);
  const given = ownStdin ? void 0 : outer.input;
  const piped = ownPiped || given?.pipe === true;
  const stdinFile = given?.file === true || command.some((t) => t.kind === "word" && (t.stdin === true || t.procsub === true));
  const bodies = given === void 0 || given.bodies.length === 0 ? ownBodies : [...ownBodies, ...given.bodies];
  const ctx = piped || stdinFile || bodies.length > 0 ? { ...outer, input: { pipe: piped, file: stdinFile, bodies, ...given?.script === true ? { script: true } : {} } } : outer;
  const values = words.map((x) => x.value);
  const dynamic = words.map(isDynamicWord);
  const program2 = words.findIndex((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x.value) && !SHELL_KEYWORDS.has(x.value));
  const runsHere = [];
  let chain = program2 !== -1;
  for (let k = 0; k < words.length; k++) {
    runsHere.push(chain && k >= program2);
    if (k < program2) continue;
    const x = values[k];
    if (programName(x) === "command" && /^-[a-zA-Z]*[vV]/.test(values[k + 1] ?? "")) chain = false;
    else if (!WRAPPERS.has(programName(x)) && !(k > program2 && x.startsWith("-"))) chain = false;
  }
  const sure = programPositions(values, program2, dialect);
  const runner = sure.at.some((on, p) => on && isRunnerName(programName(values[p]), dialect)) ? programPositions(values, program2, dialect, false, void 0, true) : sure;
  if (runner.at.filter((on, p) => on && sure.at[p] !== true).length > MAX_RUNNER_READINGS) return denyReadings();
  const main = sure.at.lastIndexOf(true);
  const priorUnit = main !== -1 && programName(values[main]) === "find" ? { wrote: new Set(ctx.unit.wrote), wroteUnknown: ctx.unit.wroteUnknown } : ctx.unit;
  recordPackageWrites(command, values, bodies, sure.at, ctx);
  const keyWords = keyWordsVerdict(command, values, dialect, ctx);
  if (isDeny(keyWords)) return keyWords;
  let pending = null;
  const unwraps = { left: MAX_UNWRAP_ENTRIES };
  const timeStarts = words.slice(0, Math.max(program2, 0)).every((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x.value));
  for (let i = 0; i < words.length; i++) {
    if (ctx.now() > ctx.workDeadline) return denySlow();
    const w = words[i];
    const name = programName(w.value);
    const runs = runsHere[i] === true || runner.at[i] === true;
    let restCache = null;
    const rest = () => restCache ??= values.slice(i + 1);
    const restDynamic = () => dynamic.slice(i + 1);
    if (runs && (name === "sudo" || name === "doas")) loginShellReading(name, rest(), bodies, piped, ctx);
    if (dialect === "bash" && w.expansion && !w.quoted && w.glob !== true && (runsHere[i] || runner.at[i] === true)) {
      return deny2(`a command run from an unquoted variable, substitution or brace or glob pattern ('${w.value}') cannot be read: the shell splits it into a whole command line, so the command was refused \u2014 write the program name out (or quote the variable when it holds only a program path)`);
    }
    const statementStart = dialect === "powershell" && i === program2 && !called;
    const casePattern = w.glob === true && words.length === 1;
    if (ctx.database && runner.at[i] === true && !statementStart && words[i - 1]?.chained !== true && !casePattern && isDynamicProgramWord(w) && !isComSpecWord(w)) {
      const fed = piped || bodies.length > 0 || stdinFile;
      const v2 = dynamicProgramVerdict(w, words.slice(i + 1), fed);
      if (isDeny(v2)) pending ??= v2;
    }
    if (runner.at[i] === true && !isRunnerName(name, dialect)) {
      const after = words.slice(i + 1);
      const reader = readerVerdict(name, after, dialect, piped, runner.xargs[i] === true);
      if (isDeny(reader)) return reader;
      const literal = literalGitVerdict(name, after, given?.script === true ? ownBodies : bodies, dialect);
      if (isDeny(literal)) return literal;
      const here = sure.at[i] === true ? ctx : folderApart(ctx);
      if (ctx.database) {
        const db = databaseVerdict(name, after, bodies, piped || stdinFile || bodies.length > 0, here, w.value, unwraps);
        if (isDeny(db)) return db;
      }
      const call = managerCall(name, after);
      if (call !== null) {
        const v2 = judgeManager(call, here, piped);
        if (isDeny(v2)) return v2;
      }
      const glued = dialect === "powershell" && !isDynamicWord(w) ? /^cd(\.\.|\\)$/i.exec(w.value) : null;
      const keyRun = glued !== null ? keyFolderChange("cd", [{ value: glued[1], expansion: false }], dialect, keyBases(here.folder), here) : keyRunVerdict(name, after, dialect, command, here, values.slice(program2, i).some((v2, p) => sure.at[program2 + p] === true && !(RUNS_IN_THIS_SHELL.has(v2) && (v2 !== "time" || p === 0 && timeStarts))));
      if (isDeny(keyRun)) return keyRun;
      if (sure.at[i] === true && (dialect === "bash" ? BASH_FOLDER_CHANGES : POWERSHELL_FOLDER_CHANGES).has(name)) changeFolder(name, after, dialect, ctx.folder);
    }
    if (isWholeExpansion(w) && i + 1 < words.length && mayNameGatedVerb(values[i + 1])) {
      const v2 = judgeDynamicProgram(words.slice(i + 1));
      if (isDeny(v2)) return v2;
    }
    let v = ALLOW;
    const dashed = w.value.includes("://") ? void 0 : /^git-(.+)$/.exec(name)?.[1];
    if (name === "git") v = judgeGit(rest(), ctx, {}, restDynamic());
    else if (dashed !== void 0 && BLOCKED_GIT_VERBS.has(dashed)) v = isAllowedForm(dashed, [], rest(), restDynamic()) ? ALLOW : denyGit(dashed);
    else if (dashed === "init" || dashed === "init-db" || dashed === "clone") v = judgeGitPlanting(dashed, [], rest(), restDynamic(), ctx.units);
    else if (name === "gh") {
      v = judgeGh(rest(), restDynamic());
      if (!isDeny(v) && rest().includes("repo") && (rest().includes("clone") || rest().includes("--clone"))) {
        const passed = rest().indexOf("--");
        const planted = passed === -1 ? null : plantingOption(rest().slice(passed + 1));
        v = planted !== null ? deny2(`\`gh repo\` passes '${planted}' to git clone, which can plant hooks or configuration that git then runs inside RSCT's approved git calls; that is the developer's own command, in their own terminal`) : judgePlantingNames("clone", ctx.units);
      }
    } else if (name === "scalar" && rest().includes("clone")) v = judgePlantingNames("clone", ctx.units);
    else if (POSIX_SHELLS.has(name)) {
      v = judgeShellRunner(rest(), bodies, isWslBash(w.value, name, dialect, ctx) ? inForeign(ctx, "wsl") : ctx);
      if (!isDeny(v) && name === "bash" && values[i + 1] === "~" && (dialect === "powershell" || isWslBash(w.value, name, dialect, ctx))) v = judgeShellRunner(rest().slice(1), bodies, inForeign(remoteCtx(ctx), "wsl"));
    } else if (POWERSHELLS.has(name)) v = judgePowerShellRunner(rest(), words.slice(i + 1).map(isVariable), bodies, ctx, name !== "pwsh");
    else if (dialect === "powershell" && START_PROCESS.has(name)) v = judgeStartProcess(words.slice(i + 1), { ...ctx, depth: ctx.depth + 1 });
    else if (name === "cmd" || isComSpecWord(w)) {
      const source = runs ? "switch" : cmdWordSource(w, values, program2, i, dialect);
      v = judgeCmdRunner(rest(), bodies, ctx, source);
      if (!isDeny(v) && piped && (runs || followsCmdLauncher(values, program2, i, dialect)) && cmdReadsPipe(rest())) v = denyReader("cmd");
    } else if (name === "wsl" || name === "wslg") v = judgeWslRunner(name, rest(), inForeign(ctx, "wsl"), runs ? bodies : null);
    else if (DISTRO_LAUNCHERS.test(name) && values[i + 1]?.toLowerCase() === "run") v = joinedVerdict(rest().slice(1), (t) => judgeText(t, "bash", inForeign(ctx, "wsl")));
    else if (runs && DISTRO_LAUNCHERS.test(name) && values[i + 1] === "-c") v = scriptBodies([rest().slice(1).join(" "), joinWords(rest().slice(1))], (b) => judgeText(b, "bash", inForeign(ctx, "wsl")), ctx);
    else if (runs && DISTRO_LAUNCHERS.test(name) && rest().length === 0) {
      if (piped) ctx.late.verdict ??= denyReader(name);
      v = scriptBodies(bodies, (b) => judgeText(b, "bash", asScript(inForeign(ctx, "wsl"))), ctx);
    } else if (name === "ssh") v = judgeSshRunner(rest(), ctx, runs ? bodies : null);
    else if (name === "su" || name === "script") {
      const texts = flagValues(rest(), SU_COMMAND_FLAG);
      const command2 = runs && name === "script" ? scriptCommand(rest()) : null;
      if (command2 !== null) {
        const late2 = judgeText(joinWords(command2), "bash", ctx);
        if (isDeny(late2)) ctx.late.verdict ??= late2;
      } else if (runs && name === "script" && texts.length === 0 && piped) ctx.late.verdict ??= denyReader(name);
      v = texts.length > 0 ? texts.map((c) => judgeText(c.text, "bash", ctx)).find(isDeny) ?? ALLOW : runs ? scriptBodies(bodies, (b) => judgeText(b, "bash", asScript(ctx)), ctx) : ALLOW;
    } else if (name === "eval" && dialect === "bash" && runsHere[i]) v = judgeText(rest().join(" "), "bash", ctx);
    else if ((name === "invoke-expression" || name === "iex") && dialect === "powershell" && (i === 0 || ["=", "&", "."].includes(values[i - 1]))) {
      v = words.slice(i + 1).some(isVariable) ? deny2("Invoke-Expression with code built from a variable cannot be read, so the command was refused \u2014 write the command out") : judgeText(rest().join(" "), "powershell", ctx);
    } else if (name === "env") v = envSplitStrings(rest()).map((t) => judgeText(t, "bash", ctx)).find(isDeny) ?? ALLOW;
    else if (name === "deno" && values[i + 1] === "eval") {
      v = words.slice(i + 2).some((x) => x.expansion) ? deny2("code passed to deno from a variable or a substitution cannot be read, so the command was refused \u2014 write the code out") : judgeCode(rest().slice(1).join(" "));
    } else if (INTERPRETER_FLAGS.has(name)) {
      const flag = INTERPRETER_FLAGS.get(name);
      const scriptAt = scriptIndex(rest(), flag);
      const codes = flagValues(rest(), flag, words.slice(i + 1).map((x) => x.expansion));
      if (codes.some((c) => c.dynamic && c.at < scriptAt)) {
        v = deny2(`code passed to ${name} from a variable or a substitution cannot be read, so the command was refused \u2014 write the code out`);
      } else if (codes.length > 0) v = codes.map((c) => judgeCode(c.text)).find(isDeny) ?? ALLOW;
      else {
        const script = rest()[scriptAt];
        if (script === void 0 || STDIN_SCRIPTS.has(script)) v = bodies.map(judgeCode).find(isDeny) ?? ALLOW;
      }
    }
    if (isDeny(v)) return v;
    if (name !== "cmd" && !isComSpecWord(w) && reachesCmd(w, rest(), runs)) {
      const cmd = judgeCmdRunner(rest(), bodies, ctx, "uncertain");
      if (isDeny(cmd)) return cmd;
    }
  }
  if (pending !== null) ctx.late.verdict ??= pending;
  const late = definitionVerdict(words, main, dialect);
  const others = runner.at.flatMap((on, p) => on && p !== main && !isRunnerName(programName(values[p]), dialect) ? [p] : []);
  const judged = others.length > 0 ? freshJudged() : void 0;
  const habit = isDeny(late) ? late : [main, ...others].reduce((v, p) => isDeny(v) ? v : habitVerdict(words, p, dialect, ctx, p === main ? priorUnit : ctx.unit, judged), ALLOW);
  const raw = isDeny(habit) || dialect !== "powershell" ? habit : stopParsingVerdict(words, ctx);
  if (isDeny(raw)) ctx.late.verdict ??= raw;
  return ALLOW;
}
var ALIAS_SETTERS = /* @__PURE__ */ new Set(["set-alias", "new-alias", "sal", "nal", "import-alias", "ipal"]);
var ITEM_WRITERS = /* @__PURE__ */ new Set(["set-item", "new-item", "set-content", "add-content", "copy-item", "move-item", "rename-item", "si", "ni", "sc", "ac", "cpi", "copy", "cp", "mi", "move", "mv", "rni", "ren"]);
var ITEM_CREATORS = /* @__PURE__ */ new Set(["set-item", "new-item", "si", "ni"]);
var DRIVE_MOUNTERS = /* @__PURE__ */ new Set(["new-psdrive", "ndr", "mount"]);
var DECLARE_NAMES = /* @__PURE__ */ new Set(["declare", "typeset", "local", "export", "readonly"]);
var ALIAS_DRIVE = /^(?:(?:microsoft\.powershell\.core\\)?alias::|alias:)/i;
var FUNCTION_DRIVE = /^(?:(?:microsoft\.powershell\.core\\)?function::|function:)/i;
var DRIVE_VARIABLE = /^\$\{?(alias|function):/i;
var GUARDED_NAMES = /* @__PURE__ */ new Set([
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
function mentionsGuarded(text) {
  return text.split(/[\s{}()[\];|&'"`,=@]+/).some((t) => t !== "" && GUARDED_NAMES.has(programName(t)));
}
function denyAlias() {
  return deny2("defining an alias is refused from the terminal: the guard reads each command by the name written in it, and an alias makes a later name run another program \u2014 write the command out");
}
function denyRebind(what) {
  return deny2(`${what} binds a name to another program, so a later command would run something other than its name; the guard reads commands by their written names, so it was refused \u2014 write the program out`);
}
function denyFunctionDrive() {
  return deny2("a PowerShell function defined through the function drive with git, a package manager or a database tool in it is refused: the guard reads commands by their written names \u2014 write the command out");
}
function denyDynamicName() {
  return deny2("a variable named by a variable or a substitution cannot be read (it can rewrite the alias or command table), so the command was refused \u2014 write the name out");
}
function definitionVerdict(words, main, dialect) {
  const values = words.map((w) => w.value);
  const name = main === -1 ? "" : programName(values[main]);
  const args = main === -1 ? [] : words.slice(main + 1);
  if (dialect === "bash") {
    const printsOnly = TEXT_ONLY_PROGRAMS.has(name) && !(name === "printf" && args.some((w) => /^-[A-Za-z]*v/.test(w.value)));
    if (!printsOnly && values.some((v) => /BASH_ALIASES/.test(v))) return denyAlias();
    if (!printsOnly && values.some((v) => /BASH_CMDS/.test(v))) return denyRebind("`BASH_CMDS`");
    if (values.some((v, k) => (main === -1 || k <= main) && /^aliases(?:\[[^\]]*\])?\+?=/.test(v))) return denyAlias();
    if (name === "alias" && args.some((w) => w.value.includes("="))) return denyAlias();
    if (name === "hash" && args.some((w) => /^-[A-Za-z]*p/.test(w.value))) return denyRebind("`hash -p`");
    if (DECLARE_NAMES.has(name) && args.some((w) => isDynamicWord(w) && w.value.includes("=") && w.value.split("=")[0].includes("$"))) return denyDynamicName();
    if (name === "printf") {
      const at = args.findIndex((w) => w.value === "-v");
      if (at !== -1 && args[at + 1] !== void 0 && isDynamicWord(args[at + 1])) return denyDynamicName();
    }
    return ALLOW;
  }
  if (ALIAS_SETTERS.has(name)) return denyAlias();
  const rest = args.map((w) => w.value).join(" ");
  if (ITEM_WRITERS.has(name)) {
    if (args.some((w) => ALIAS_DRIVE.test(w.value))) return denyAlias();
    if (args.some((w) => FUNCTION_DRIVE.test(w.value)) && mentionsGuarded(rest)) return denyFunctionDrive();
    const literal = args.filter((w) => !isDynamicWord(w)).map((w) => w.value).join(" ");
    if (ITEM_CREATORS.has(name) && args.some((w) => isDynamicWord(w)) && mentionsGuarded(literal)) return denyAlias();
  }
  if (POWERSHELL_FOLDER_CHANGES.has(name) && args.some((w) => ALIAS_DRIVE.test(w.value) || FUNCTION_DRIVE.test(w.value))) return denyAlias();
  if (DRIVE_MOUNTERS.has(name) && args.some((w) => /^(?:alias|function)$/i.test(w.value))) return denyAlias();
  const target = words.findIndex((w) => DRIVE_VARIABLE.test(w.value));
  if (target !== -1) {
    const word = values[target];
    const glued = word.indexOf("=");
    if (glued !== -1 || POWERSHELL_ASSIGN.test(values[target + 1] ?? "")) {
      if (DRIVE_VARIABLE.exec(word)[1].toLowerCase() === "alias") return denyAlias();
      const value = glued !== -1 ? [word.slice(glued + 1), ...values.slice(target + 1)] : values.slice(target + 2);
      if (mentionsGuarded(value.join(" "))) return denyFunctionDrive();
    }
  }
  return ALLOW;
}
function stopParsingVerdict(words, ctx) {
  const at = words.findIndex((w) => w.value === "--%");
  if (at === -1 || ctx.depth >= MAX_DEPTH) return ALLOW;
  const raw = [...words.slice(0, at), ...words.slice(at + 1).map((w) => /%[A-Za-z_][A-Za-z0-9_]*%/.test(w.value) ? { value: w.value, expansion: true } : w)];
  if (raw.length === 0) return ALLOW;
  return judgeCommandWords(raw.map(wordToken), "powershell", { ...ctx, depth: ctx.depth + 1 });
}
var EVERY_WORD_SKIP = /* @__PURE__ */ new Set([
  "which",
  "whereis",
  "type",
  "man",
  "tldr",
  "info",
  "whatis",
  "apropos",
  "help",
  "read",
  "read-host",
  "command",
  "find",
  "~",
  "sed",
  "gsed",
  "awk",
  "gawk",
  "mawk",
  "nawk",
  "findstr",
  "sls",
  "ugrep",
  "ast-grep",
  "ls",
  "stat",
  "tail",
  "less",
  "more",
  "diff",
  "cmp",
  "realpath",
  "readlink",
  "file",
  "wc",
  "du",
  "mkdir",
  "rmdir",
  "rm",
  "touch",
  "chmod",
  "chown",
  "code",
  "pgrep",
  "pkill",
  "killall",
  "head",
  "cp",
  "mv",
  "basename",
  "dirname",
  "nl",
  "od",
  "xxd",
  "sha256sum",
  "shasum",
  "md5sum",
  "base64",
  "dir",
  "get-command",
  "gcm",
  "stop-process",
  "spps",
  "get-process",
  "gps",
  "test-path",
  "get-content",
  "gc",
  "get-childitem",
  "gci",
  "get-item",
  "gi",
  "remove-item",
  "ri",
  "del",
  "copy-item",
  "cpi",
  "move-item",
  "mi",
  "get-help"
]);
var INSTALLERS = /* @__PURE__ */ new Set(["brew", "apt", "apt-get", "aptitude", "choco", "scoop", "winget", "pacman", "dnf", "yum", "apk", "port", "snap", "zypper"]);
var INSTALLER_VERBS = /* @__PURE__ */ new Set(["install", "uninstall", "reinstall", "remove", "purge", "upgrade", "update", "info", "show", "search", "list", "add", "del"]);
function installerQuery(name, after) {
  if (!INSTALLERS.has(name)) return false;
  const verb = after.find((w) => isDynamicWord(w) || !w.value.startsWith("-") || name === "pacman");
  if (verb === void 0) return false;
  return INSTALLER_VERBS.has(verb.value) || name === "pacman" && /^-[SRQ][a-z]*$/.test(verb.value);
}
var ARGUMENT_DB_SKIP = /* @__PURE__ */ new Set(["migrate"]);
var MYSQL_CLIENTS = /* @__PURE__ */ new Set(["mysql", "mariadb", "mysqlsh"]);
var RUN_ALL_PROGRAMS = /* @__PURE__ */ new Set(["npm-run-all", "npm-run-all2", "run-s", "run-p"]);
var CONCURRENT_SCRIPT = /^(npm|yarn|pnpm|bun):([\s\S]+)$/;
var LAUNCHERS = /* @__PURE__ */ new Map([
  ["setsid", {}],
  ["flock", { values: /* @__PURE__ */ new Set(["-w", "--timeout", "-E", "--conflict-exit-code"]), text: /* @__PURE__ */ new Set(["-c", "--command"]), positionals: 1 }],
  ["unbuffer", {}],
  ["caffeinate", { values: /* @__PURE__ */ new Set(["-t", "-w"]) }],
  ["chronic", {}],
  ["pkexec", { values: /* @__PURE__ */ new Set(["--user"]) }],
  ["runuser", { values: /* @__PURE__ */ new Set(["-u", "--user", "-g", "--group", "-G", "--supp-group", "-s", "--shell", "-w", "--whitelist-environment"]), text: /* @__PURE__ */ new Set(["-c", "--command", "--session-command"]), user: true }],
  ["firejail", {}],
  ["faketime", { values: /* @__PURE__ */ new Set(["--date-prog", "-p"]), positionals: 1 }],
  ["nvm", { sub: /* @__PURE__ */ new Set(["exec"]), candidates: 2 }],
  ["mise", { sub: /* @__PURE__ */ new Set(["exec", "x"]), values: /* @__PURE__ */ new Set(["-j", "--jobs", "-C", "--cd", "-E", "--env"]), text: /* @__PURE__ */ new Set(["-c", "--command"]), afterDash: true }],
  ["op", { sub: /* @__PURE__ */ new Set(["run"]), values: /* @__PURE__ */ new Set(["--env-file", "--account", "--config", "--encoding", "--session"]) }],
  ["direnv", { sub: /* @__PURE__ */ new Set(["exec"]), positionals: 1, dir: true }],
  ["aws-vault", { sub: /* @__PURE__ */ new Set(["exec"]), values: /* @__PURE__ */ new Set(["-d", "--duration", "-t", "--mfa-token", "-r", "--region", "--prompt", "--backend"]), positionals: 1 }]
]);
var WATCH_VALUES = /* @__PURE__ */ new Set(["-n", "--interval", "-q", "--equexit"]);
var PARALLEL_VALUES = /* @__PURE__ */ new Set([
  "-j",
  "--jobs",
  "-P",
  "-S",
  "--sshlogin",
  "--sshloginfile",
  "--slf",
  "-a",
  "--arg-file",
  "--colsep",
  "-C",
  "-d",
  "--delimiter",
  "-E",
  "-I",
  "--joblog",
  "--results",
  "--res",
  "--tmpdir",
  "--tempdir",
  "-n",
  "--max-args",
  "-N",
  "-L",
  "--max-lines",
  "-l",
  "--timeout",
  "--delay",
  "--retries",
  "--memfree",
  "--load",
  "--halt",
  "--halt-on-error",
  "--env",
  "--workdir",
  "--wd",
  "--basefile",
  "--bf",
  "--return",
  "--transferfile",
  "--tf",
  "--tagstring",
  "--tag-string",
  "--rpl",
  "--block",
  "--block-size",
  "--nice",
  "--profile",
  "-J",
  "--header",
  "--limit",
  "--ssh"
]);
var PARALLEL_SOURCES = /* @__PURE__ */ new Set([":::", "::::", ":::+", "::::+"]);
function freshJudged() {
  return { states: /* @__PURE__ */ new Map(), plain: /* @__PURE__ */ new Set(), database: /* @__PURE__ */ new Set(), lines: /* @__PURE__ */ new Set() };
}
function habitVerdict(words, main, dialect, ctx, priorUnit, judged) {
  if (main === -1) return ALLOW;
  if (isDynamicWord(words[main])) return ALLOW;
  const plain = wordCtx(ctx);
  const name = programName(words[main].value);
  const after = words.slice(main + 1);
  const launched = launcherVerdict(name, after, dialect, ctx);
  if (isDeny(launched)) return launched;
  if (name === "find") return findVerdict(after, dialect, { ...ctx, unit: priorUnit });
  const reader = scriptReaderVerdict(name, after, ctx);
  if (isDeny(reader)) return reader;
  if (TEXT_ONLY_PROGRAMS.has(name) || SELF_JUDGED_PROGRAMS.has(name) || SHELL_BUILTINS.has(name) || DISTRO_LAUNCHERS.test(name) || EVERY_WORD_SKIP.has(name)) return ALLOW;
  if (managerCall(name, after) !== null || installerQuery(name, after)) return ALLOW;
  if (dialect === "powershell" && name.startsWith("write-")) return ALLOW;
  if (dialect === "powershell" && (POWERSHELL_EXIT_WORDS.has(name) || after[0] !== void 0 && !isDynamicWord(after[0]) && after[0].value === "=")) return ALLOW;
  if (name === "git") return gitConfigCommands(after).map((c) => judgeText(c, "bash", plain)).find(isDeny) ?? ALLOW;
  return everyWordVerdict(words, main, plain, judged);
}
function wordCtx(ctx) {
  const plain = {
    ...ctx,
    folder: { ...ctx.folder, stack: [...ctx.folder.stack] },
    unit: { wrote: new Set(ctx.unit.wrote), wroteUnknown: ctx.unit.wroteUnknown }
  };
  delete plain.input;
  return plain;
}
var ARGUMENT_WINDOW = 64;
var MAX_WINDOW_UNWRAPS = 64;
function everyWordVerdict(words, main, ctx, judged) {
  let mark = null;
  let id = 0;
  const once = (kind, k, judge) => {
    if (judged === void 0) return judge();
    const seen = judged[kind];
    const before = stateMark(ctx);
    if (mark === null || !sameMark(before, mark)) {
      mark = before;
      const state = JSON.stringify([wordState(ctx), ctx.folder.keyStack ?? null]);
      id = judged.states.get(state) ?? judged.states.size;
      judged.states.set(state, id);
    }
    const key = `${id}:${k}`;
    if (seen.has(key)) return ALLOW;
    const v = judge();
    if (!isDeny(v) && sameMark(stateMark(ctx), before)) seen.add(key);
    return v;
  };
  for (let k = main + 1; k < words.length; k++) {
    if (ctx.now() > ctx.workDeadline) return denySlow();
    const w = words[k];
    if (isDynamicWord(w)) continue;
    const name = programName(w.value);
    const after = words.slice(k + 1, k + 1 + ARGUMENT_WINDOW);
    const plain = once("plain", k, () => {
      const reader = scriptReaderVerdict(name, after, ctx);
      if (isDeny(reader)) return reader;
      const call = managerCall(name, after);
      return call === null ? ALLOW : wordManagerVerdict(call, ctx);
    });
    if (isDeny(plain)) return plain;
    if (ctx.database && !isOptionValue(words, k, main) && !ARGUMENT_DB_SKIP.has(name) && !(DB_CLIENTS.get(name)?.mode === "sqlite" && !after.some(mayBeSqliteInput))) {
      const v = once("database", k, () => wordDatabaseVerdict(name, MYSQL_CLIENTS.has(name) ? after.filter(isMysqlStatementWord) : after, ctx, w.value, { left: MAX_WINDOW_UNWRAPS }));
      if (isDeny(v)) return v;
    }
    if (/\s/.test(w.value)) {
      const v = once("lines", k, () => argumentLineVerdict(w.value, ctx));
      if (isDeny(v)) return v;
    }
  }
  return ALLOW;
}
function stateMark(ctx) {
  const f = ctx.folder;
  return [ctx.unit.wrote.size, ctx.unit.wroteUnknown, f.current, f.start, f.stack, f.keyBases, f.keyStack];
}
function sameMark(a, b) {
  return a.every((x, i) => x === b[i]);
}
function internedId(pkg, of, full, content) {
  const known = pkg.idsOf.get(of) ?? {};
  const kind = full ? "full" : "script";
  let id = known[kind];
  if (id === void 0) {
    const key = content();
    id = pkg.ids.get(key);
    if (id === void 0) pkg.ids.set(key, id = pkg.ids.size + 1);
    known[kind] = id;
    pkg.idsOf.set(of, known);
  }
  return id;
}
function textKey(text) {
  return text.length < 4096 ? `t${text}` : `h${text.length}:${createHash("sha256").update(text).digest("base64")}`;
}
function unitId(unit, full, pkg) {
  return internedId(pkg, unit, full, () => `${full ? `u${unit.dialect}${unit.chain === true ? "c" : ""}` : "s"}${unit.arithmetic === true ? "a" : ""}${textKey(unit.text)}`);
}
function unitsId(units, full, pkg) {
  return internedId(pkg, units, full, () => `${full ? "L" : "S"}${units.map((u) => unitId(u, full, pkg)).join(",")}`);
}
var objectIds = /* @__PURE__ */ new WeakMap();
var lastObjectId = 0;
function objectId(o) {
  let id = objectIds.get(o);
  if (id === void 0) objectIds.set(o, id = ++lastObjectId);
  return id;
}
function fitsKey(values, count) {
  if (count > MAX_KEY_ITEMS) return false;
  let n = 0;
  for (const v of values) if ((n += (v?.length ?? 0) + 1) > MAX_KEY_CHARS) return false;
  return true;
}
function wroteKey(unit) {
  const unknown = unit.wroteUnknown ? "?" : "";
  return fitsKey(unit.wrote, unit.wrote.size) ? `c${JSON.stringify([...unit.wrote].sort())}${unknown}` : `o${objectId(unit.wrote)}:${unit.wrote.size}${unknown}`;
}
function stackKey(stack) {
  return fitsKey(stack, stack.length) ? `c${JSON.stringify(stack)}` : `o${objectId(stack)}`;
}
function folderKey(folder) {
  return folder === void 0 ? null : textKey(folder);
}
function wordState(ctx) {
  return JSON.stringify([folderKey(ctx.folder.current), folderKey(ctx.folder.start), stackKey(ctx.folder.stack), wroteKey(ctx.unit), ctx.foreign ?? null, folderKey(ctx.foreignAt?.folder), ctx.foreignAt?.units ?? null, ctx.reading ?? null, keyState(ctx)]);
}
function keyState(ctx) {
  return JSON.stringify([ctx.feeds === true, ctx.captured === true, ctx.pipeRoots ?? null, ctx.blockItems ?? null, ctx.folder.keyBases ?? null]);
}
function wordManagerVerdict(call, ctx) {
  const before = wordState(ctx);
  const key = textKey(JSON.stringify(["words", call, ctx.pkg.running, ctx.depth, ctx.aliasDepth, unitsId(ctx.units, true, ctx.pkg), before]));
  const known = ctx.pkg.memo.get(key);
  if (known !== void 0 && known !== null) return known;
  const v = judgeManager(call, ctx, false);
  if (wordState(ctx) === before) ctx.pkg.memo.set(key, v);
  return v;
}
function argumentLineVerdict(text, ctx) {
  for (const c of splitCommands(lex(text, "bash").tokens)) {
    const words = wordsOf(c.tokens);
    const program2 = words.findIndex((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x.value) && !SHELL_KEYWORDS.has(x.value));
    if (program2 === -1) continue;
    const values = words.map((w) => w.value);
    const main = programPositions(values, program2, "bash").at.lastIndexOf(true);
    const ends = /* @__PURE__ */ new Set([main, ...programEnds(values, program2)]);
    if (ends.size > MAX_RUNNER_READINGS + 1) return denyReadings();
    const last = Math.max(...ends);
    const unwraps = { left: MAX_UNWRAP_ENTRIES };
    for (let k = Math.min(...ends); k < words.length; k++) {
      if (ctx.now() > ctx.workDeadline) return denySlow();
      const w = words[k];
      if (isDynamicWord(w)) continue;
      const name = programName(w.value);
      const window = words.slice(k + 1, k + 1 + ARGUMENT_WINDOW);
      const whole = ends.has(k);
      const tail = whole ? words.slice(k + 1) : window;
      const cut = whole && k !== main && window.length < tail.length;
      const views = cut ? [[tail, false], [window, k > main]] : [[tail, k >= main]];
      for (const [after, asBefore] of views) {
        const here = asBefore ? ctx : folderApart(ctx);
        const reader = scriptReaderVerdict(name, after, here);
        if (isDeny(reader)) return reader;
        const call = managerCall(name, after);
        if (call !== null) {
          const v = wordManagerVerdict(call, here);
          if (isDeny(v)) return v;
        }
      }
      if (!ctx.database) continue;
      const statements = MYSQL_CLIENTS.has(name) ? window.filter(isMysqlStatementWord) : null;
      if (whole) {
        const v = wordDatabaseVerdict(name, tail, ctx, w.value, unwraps);
        if (isDeny(v)) return v;
      }
      if ((!whole || k !== main && (cut || statements !== null)) && !isOptionValue(words, k, last) && !ARGUMENT_DB_SKIP.has(name)) {
        const v = wordDatabaseVerdict(name, statements ?? window, ctx, w.value, { left: MAX_WINDOW_UNWRAPS });
        if (isDeny(v)) return v;
      }
    }
  }
  return ALLOW;
}
function isOptionValue(words, k, main) {
  const prev = words[k - 1];
  return k - 1 > main && prev !== void 0 && !isDynamicWord(prev) && /^-./.test(prev.value) && prev.value !== "--" && !prev.value.includes("=");
}
function mayBeSqliteInput(w) {
  if (isDynamicWord(w)) return true;
  if (w.value.startsWith("-")) return /^--?(?:init|cmd)(?:=|$)/.test(w.value);
  return !/^[\w.\/~][\w.\/+@:,=~-]*$/.test(w.value);
}
function isMysqlStatementWord(w) {
  return isDynamicWord(w) || !w.value.startsWith("--") || /^--(?:execute|init-command)(?:=|$)/.test(w.value);
}
function wordDatabaseVerdict(name, args, ctx, programWord, unwraps) {
  for (const u of dbUnwrap(name, args, scriptPathOf(programWord), 0, /* @__PURE__ */ new Set(), unwraps)) {
    if (u.tooMany === true) return denyReadings();
    if (u.tooDeep === true || u.dynamic !== void 0) continue;
    const v = knownToolVerdict(u, [], false, ctx);
    if (isDeny(v)) return v;
  }
  return ALLOW;
}
function gitConfigCommands(args) {
  const values = args.map((w) => w.value);
  const out = [];
  for (let k = 0; k < args.length; k++) {
    if (isDynamicWord(args[k])) continue;
    if (values[k] === "-c" && args[k + 1] !== void 0 && !isDynamicWord(args[k + 1])) out.push(values[k + 1].replace(/^[^=]*=/, ""));
    else if (/^-c./.test(values[k])) out.push(values[k].slice(2).replace(/^[^=]*=/, ""));
  }
  const at = gitGlobalEnd(values);
  if (values[at]?.toLowerCase() === "config") out.push(...args.slice(at + 1).filter((w) => !isDynamicWord(w) && !w.value.startsWith("-")).map((w) => w.value));
  return out.map((v) => v.replace(/^!/, ""));
}
function scriptReaderVerdict(name, args, ctx) {
  const named = [];
  if (RUN_ALL_PROGRAMS.has(name)) {
    for (const w of args) {
      if (!isDynamicWord(w)) {
        if (w.value === "--") break;
        if (w.value.startsWith("-")) continue;
      }
      named.push({ manager: "npm", word: w, script: w.value });
    }
  } else if (name === "concurrently") {
    for (const w of args) {
      const m = CONCURRENT_SCRIPT.exec(w.value);
      if (m !== null) named.push({ manager: m[1], word: w, script: m[2] });
    }
  }
  for (const n of named) {
    if (isDynamicWord(n.word) && !isLiteralGlob(n.word)) return deny2("a package script named by a variable or a substitution cannot be read, so the command was refused \u2014 write the script name out");
    const script = n.script.trim().split(/\s+/)[0] ?? "";
    if (script === "") continue;
    const call = { manager: n.manager, args: [{ value: "run", expansion: false }, { value: script, expansion: false }], exec: false, globs: true };
    const v = judgeManager(call, ctx, false);
    if (isDeny(v)) return v;
  }
  return ALLOW;
}
function isLiteralGlob(w) {
  return (w.glob === true || w.value.includes("{")) && w.spliced !== true && !/[$`]/.test(w.value);
}
function launcherVerdict(name, args, dialect, ctx) {
  let launch;
  if (name === "watch") launch = watchLaunch(args);
  else if (name === "parallel") {
    const p = parallelLaunch(args, ctx.pkg);
    if (p === "large") return deny2(`the commands \`parallel\` builds here are over ${MAX_COMMAND_BYTES / 1024} KiB together with the command, too long to judge in time; the developer runs it`);
    if (p === "file") return deny2("`parallel` here runs commands it reads from a file; the guard cannot read them, so the command was refused \u2014 write the commands out");
    if (p === "reads") {
      if (ctx.input?.pipe === true || ctx.input?.file === true) return denyReader("parallel");
      const plain = wordCtx(ctx);
      return (ctx.input?.bodies ?? []).map((body) => judgeText(body, "bash", plain)).find(isDeny) ?? ALLOW;
    }
    launch = p;
  } else if (name === "wmic") launch = wmicLaunch(args);
  else launch = specLaunch(name, args);
  if (launch === null || launch.at.length === 0 && launch.texts.length === 0) return ALLOW;
  if (ctx.depth >= MAX_DEPTH) return deny2("the command nests shells or substitutions too deeply to be read; write it out plainly");
  const base = ctx.folder.current ?? ctx.folder.start;
  const folder = launch.dir === void 0 ? { ...ctx.folder, stack: [...ctx.folder.stack] } : { start: ctx.folder.start, current: isDynamicWord(launch.dir) ? void 0 : resolveFolder(base, launch.dir.value), stack: [] };
  const inner = { ...ctx, depth: ctx.depth + 1, folder };
  for (const t of launch.texts) {
    if (isDynamicWord(t)) return deny2(`a command passed to ${name} from a variable or a substitution cannot be read, so the command was refused \u2014 write the command out`);
    const v = judgeText(t.value, "bash", inner);
    if (isDeny(v)) return v;
  }
  for (const p of launch.at) {
    if (p >= args.length) continue;
    const v = judgeCommandWords(args.slice(p).map(wordToken), dialect, inner);
    if (isDeny(v)) return v;
  }
  return ALLOW;
}
function specLaunch(name, args) {
  const spec = LAUNCHERS.get(name);
  if (spec === void 0) return null;
  let k = 0;
  if (spec.sub !== void 0) {
    while (k < args.length && !isDynamicWord(args[k]) && args[k].value.startsWith("-")) k++;
    if (k >= args.length || isDynamicWord(args[k]) || !spec.sub.has(args[k].value)) return null;
    k++;
  }
  const launch = { at: [], texts: [] };
  for (let j = k; j < args.length && spec.text !== void 0; j++) {
    const w = args[j];
    if (isDynamicWord(w) && !w.value.startsWith("-")) continue;
    const eq = w.value.indexOf("=");
    if (eq > 0 && spec.text.has(w.value.slice(0, eq))) launch.texts.push({ value: w.value.slice(eq + 1), expansion: w.expansion });
    else if (spec.text.has(w.value) && args[j + 1] !== void 0) launch.texts.push(args[++j]);
  }
  let positionals = (spec.positionals ?? 0) + (spec.user === true && !args.some((w) => !isDynamicWord(w) && /^(?:-u|--user)(?:=|$)/.test(w.value)) ? 1 : 0);
  let dashed = false;
  for (; k < args.length; k++) {
    const w = args[k];
    if (!isDynamicWord(w)) {
      if (w.value === "--") {
        dashed = true;
        k++;
        break;
      }
      if (w.value.startsWith("-") && w.value !== "-") {
        if (!w.value.includes("=") && (spec.values?.has(w.value) === true || spec.text?.has(w.value) === true)) k++;
        continue;
      }
    }
    if (spec.afterDash === true) continue;
    if (positionals > 0) {
      if (spec.dir === true && launch.dir === void 0) launch.dir = w;
      positionals--;
      continue;
    }
    break;
  }
  if (k < args.length) {
    const version = spec.candidates === 2 && !dashed && k + 1 < args.length;
    if (!version || !isDynamicWord(args[k])) launch.at.push(k);
    if (version) launch.at.push(k + 1);
  }
  return launch;
}
function wmicLaunch(args) {
  const lower2 = args.map((w) => w.value.toLowerCase());
  const call = lower2.indexOf("call");
  if (call === -1 || lower2[call + 1] !== "create" || args[call + 2] === void 0) return null;
  return { at: [], texts: [args[call + 2]] };
}
function watchLaunch(args) {
  let k = 0;
  for (; k < args.length; k++) {
    const w = args[k];
    if (isDynamicWord(w) || !w.value.startsWith("-") || w.value === "-") break;
    if (w.value === "--") {
      k++;
      break;
    }
    if (WATCH_VALUES.has(w.value)) k++;
  }
  if (k >= args.length) return { at: [], texts: [] };
  return { at: [k], texts: [{ value: args.slice(k).map((w) => w.value).join(" "), expansion: false }] };
}
function parallelLaunch(args, pkg) {
  let k = 0;
  let argFile = false;
  for (; k < args.length; k++) {
    const w = args[k];
    if (isDynamicWord(w) || !w.value.startsWith("-") || w.value === "-") break;
    if (w.value === "--") {
      k++;
      break;
    }
    if (/^(?:-a.|--arg-file=)/.test(w.value)) argFile = true;
    if (PARALLEL_VALUES.has(w.value)) {
      if (w.value === "-a" || w.value === "--arg-file") argFile = true;
      k++;
    }
  }
  const isSource = (w) => !isDynamicWord(w) && PARALLEL_SOURCES.has(w.value);
  let end = k;
  while (end < args.length && !isSource(args[end])) end++;
  const command = args.slice(k, end).map((w) => w.value).join(" ");
  const sources2 = [];
  let fromFile = false;
  for (let j = end; j < args.length; j++) {
    const w = args[j];
    if (isSource(w)) {
      fromFile = w.value.startsWith("::::");
      continue;
    }
    if (!fromFile) sources2.push(w);
  }
  if (command === "") {
    if (argFile) return "file";
    if (end >= args.length) return "reads";
    if (args.slice(end).some((w) => isSource(w) && w.value.startsWith("::::"))) return "file";
    return { at: [], texts: sources2 };
  }
  const texts = [{ value: command, expansion: false }];
  const commandBytes = Buffer.byteLength(command, "utf8");
  const holes = command.split("{}").length - 1;
  for (const s of sources2) {
    const valueBytes = Buffer.byteLength(s.value, "utf8");
    pkg.bytes += holes > 0 ? commandBytes + holes * (valueBytes - 2) : commandBytes + 1 + valueBytes;
    if (pkg.bytes > MAX_COMMAND_BYTES) return "large";
    const filled = holes > 0 ? command.split("{}").join(s.value) : `${command} ${s.value}`;
    texts.push({ value: filled, expansion: false });
  }
  return { at: [], texts };
}
function findVerdict(args, dialect, ctx) {
  if (ctx.depth >= MAX_DEPTH) return deny2("the command nests shells or substitutions too deeply to be read; write it out plainly");
  const values = args.map((a) => a.value);
  let k = 0;
  while (k < args.length && !isDynamicWord(args[k]) && /^-(?:[HLP]+|D|O\d*)$/.test(values[k])) k += values[k] === "-D" ? 2 : 1;
  const roots = [];
  while (k < args.length && (isDynamicWord(args[k]) || !/^[-(!),]/.test(values[k]))) roots.push(args[k++]);
  if (roots.length === 0) roots.push({ value: ".", expansion: false });
  const base = ctx.folder.current ?? ctx.folder.start;
  for (; k < args.length; k++) {
    if (isDynamicWord(args[k]) || !FIND_EXEC2.has(values[k])) continue;
    let end = k + 1;
    while (end < args.length && (isDynamicWord(args[end]) || values[end] !== ";" && values[end] !== "+")) end++;
    const span = args.slice(k + 1, end).map(wordToken);
    if (span.length > 0) {
      const folders = values[k].endsWith("dir") ? roots.map((r) => ({ start: isDynamicWord(r) ? ctx.folder.start : resolveFolder(base, r.value), current: void 0, stack: [] })) : [{ ...ctx.folder, stack: [...ctx.folder.stack] }];
      for (const folder of folders) {
        const v = judgeCommandWords(span, dialect, { ...ctx, depth: ctx.depth + 1, folder });
        if (isDeny(v)) return v;
      }
    }
    k = end;
  }
  return ALLOW;
}
function changeFolder(name, args, dialect, folder) {
  if (name === "popd" || name === "pop-location") {
    if (folder.stack.length > 0) {
      folder.current = folder.stack[folder.stack.length - 1];
      folder.stack = folder.stack.slice(0, -1);
    }
    return;
  }
  const target = folderTarget(args, dialect);
  if (name === "pushd" || name === "push-location") folder.stack = [...folder.stack, folder.current];
  if (target === void 0) {
    if (name === "pushd") folder.current = void 0;
    else if (name !== "push-location") folder.current = homedir();
  } else if (target.value === "-" || isDynamicWord(target)) folder.current = void 0;
  else {
    const next = resolveFolder(folder.current, target.value);
    folder.current = next !== void 0 && next.length <= MAX_FOLDER_LENGTH ? next : void 0;
  }
}
function folderTarget(args, dialect) {
  for (let k = 0; k < args.length; k++) {
    const a = args[k].value;
    if (a === "--") return args[k + 1];
    if (a.startsWith("-") && a !== "-") {
      const joined = dialect === "powershell" ? /^-([A-Za-z]+):([\s\S]+)$/.exec(a) : null;
      if (joined !== null && isFolderParam(joined[1].toLowerCase())) return { ...args[k], value: joined[2], keyValue: keyText(args[k]).slice(joined[1].length + 2) };
      if (dialect === "powershell" && /^-stackname$/i.test(a)) k++;
      continue;
    }
    return args[k];
  }
  return void 0;
}
function keyText(w) {
  return w.keyValue ?? w.value;
}
var PIPE_ITEM = /^\$(?:_|PSItem)(?:\.(?:FullName|PSPath|Path|ProviderPath))?$/i;
var PATH_MEMBER = /^\.(?:FullName|PSPath|Path|ProviderPath)$/i;
function isPipeItem(w) {
  const raw = keyText(w);
  return PIPE_ITEM.test(raw) || raw === DYNAMIC_KEY && PIPE_ITEM.test(w.value);
}
function keyArgs(words, blockItems, merge = true, item) {
  const out = [];
  for (const w of words) {
    const raw = keyText(w);
    const value = blockItems !== void 0 && isPipeItem(w) ? item ?? blockItems.join(",") : raw;
    if (merge && w.listed === true && out.length > 0) out[out.length - 1] += `,${value}`;
    else out.push(value);
  }
  return out;
}
function isFolderParam(name) {
  return name.length >= 3 && "path".startsWith(name) || "literalpath".startsWith(name) || name.length >= 2 && "pspath".startsWith(name) || name === "lp";
}
function copyDestination(args) {
  const flag = args.findIndex((a) => /^-(destination|t)$/i.test(a) || a === "--target-directory");
  if (flag !== -1) return args[flag + 1] ?? "";
  const attached = args.find((a) => a.startsWith("--target-directory="));
  if (attached !== void 0) return attached.slice("--target-directory=".length);
  const positional = args.filter((a) => !a.startsWith("-"));
  return positional[positional.length - 1] ?? "";
}
function recordWrite(ctx, rel) {
  const folder = rel === void 0 ? ctx.folder.current : resolveFolder(ctx.folder.current, rel);
  if (folder === void 0) ctx.unit.wroteUnknown = true;
  else ctx.unit.wrote.add(folder);
}
function recordPackageWrites(command, values, bodies, at, ctx) {
  for (const t of command) {
    if (t.kind === "word" && t.redirect === true && PACKAGE_FILE_NAME.test(t.value)) recordWrite(ctx, dirname(t.value));
  }
  const main = at.lastIndexOf(true);
  if (main === -1) return;
  const args = values.slice(main + 1);
  const inBodies = bodies.some((b) => PACKAGE_FILE_NAME.test(b));
  const named = args.find((a) => PACKAGE_FILE_NAME.test(a));
  if (!inBodies && named === void 0) return;
  const name = programName(values[main]);
  if (READ_ONLY_PROGRAMS.has(name) || MANAGERS.has(name) || EXEC_RUNNERS.has(name)) return;
  if (name === "git" && GIT_READ_VERBS.has(args[gitGlobalEnd(args)]?.toLowerCase() ?? "")) return;
  if (COPY_PROGRAMS.has(name)) {
    if (inBodies) return;
    const dest = copyDestination(args);
    recordWrite(ctx, PACKAGE_FILE_NAME.test(basename(dest)) ? dirname(dest) : dest);
    return;
  }
  recordWrite(ctx, inBodies || named === void 0 ? void 0 : dirname(named));
}
function wroteInto(ctx, folder) {
  return ctx.unit.wroteUnknown || ctx.unit.wrote.has(folder);
}
function managerCall(name, after) {
  const manager = MANAGERS.get(name);
  if (manager !== void 0) return { manager, args: after, exec: false };
  if (EXEC_RUNNERS.has(name)) return { manager: "npm", args: after, exec: true };
  if (name === "corepack" && after[0] !== void 0) {
    const inner = MANAGERS.get(programName(after[0].value).replace(/@.*$/, ""));
    if (inner !== void 0) return { manager: inner, args: after.slice(1), exec: false };
  }
  if (name === "php") {
    const at = scriptIndex(after.map((w) => w.value), INTERPRETER_FLAGS.get("php"));
    const script = after[at];
    if (script !== void 0 && MANAGERS.get(programName(script.value)) === "composer") return { manager: "composer", args: after.slice(at + 1), exec: false };
  }
  return null;
}
function wordToken(w) {
  return {
    kind: "word",
    value: w.value,
    ...w.keyValue !== void 0 ? { keyValue: w.keyValue } : {},
    expansion: w.expansion,
    ...w.spliced ? { spliced: true } : {},
    ...w.member ? { member: true } : {},
    ...w.listed ? { listed: true } : {},
    ...w.quoted ? { quoted: true } : {},
    ...w.glob ? { glob: true } : {}
  };
}
function judgeManager(call, ctx, piped) {
  const values = call.args.map((w) => w.value);
  const planned = call.exec ? null : planManager(call.manager, values);
  const plan = planned !== null && call.globs === true ? { ...planned, globs: true } : planned;
  const exec = plan ?? planExecRunner(values);
  for (const code of exec.execCode) {
    if (isDynamicWord(call.args[code.at])) return deny2("code passed to a package manager from a variable or a substitution cannot be read, so the command was refused \u2014 write the code out");
    const v = judgeText(code.value, "bash", ctx);
    if (isDeny(v)) return v;
    const cmd = judgeCmdTexts([{ text: code.value, source: "script" }], ctx);
    if (isDeny(cmd)) return cmd;
  }
  if (exec.execAt !== null && ctx.database && isDynamicProgramWord(call.args[exec.execAt])) {
    const v = dynamicProgramVerdict(call.args[exec.execAt], call.args.slice(exec.execAt + 1), piped);
    if (isDeny(v)) ctx.late.verdict ??= v;
  }
  if (exec.execAt !== null && !isDynamicWord(call.args[exec.execAt])) {
    const v = judgeCommandWords(call.args.slice(exec.execAt).map(wordToken), "bash", { ...ctx, depth: ctx.depth + 1 }, piped);
    if (isDeny(v)) return v;
  }
  if (plan === null) return ALLOW;
  if (plan.versionCommit) return denyVersion(call.manager);
  const base = ctx.folder.current ?? ctx.folder.start;
  if (plan.writesPackage) {
    recordWrite(ctx, base === void 0 ? void 0 : ".");
    return ALLOW;
  }
  if (plan.global) return ALLOW;
  if (plan.nameAt.some((at) => isDynamicWord(call.args[at]))) {
    return deny2("a package script named by a variable or a substitution cannot be read, so the command was refused \u2014 write the script name out");
  }
  if (plan.names.length === 0) return ALLOW;
  const options = plan.folders.filter((f) => !isDynamicWord(call.args[f.at]));
  const dirs = options.length === 0 ? [base] : options.map((f) => resolveFolder(base, f.value));
  if (ctx.foreign !== void 0 && call.manager === "composer" && plan.named) {
    const entry = ctx.foreign === "wsl" ? ctx.foreignAt?.folder : void 0;
    const unread = entry === void 0 || !enterableFolder(entry) || plan.folders.length > 0 || call.args.some((a) => /^(?:-d.|--working-dir)/.test(a.value)) || movedUnderMarker(ctx) || dirs.some((d) => d !== entry || findUp(d, plan.file, ctx.pkg.read) === null);
    if (unread) return denyForeignScript(ctx.foreign);
  }
  for (const dir of new Set(dirs)) {
    if (dir === void 0) continue;
    const v = judgePackageScripts(call.manager, plan, dir, ctx);
    if (isDeny(v)) return v;
  }
  if (ctx.folder.current === void 0 && ctx.folder.start !== void 0) {
    const v = judgePackagesUnder(call.manager, plan, ctx.folder.start, ctx);
    if (isDeny(v)) ctx.late.verdict ??= v;
  }
  return ALLOW;
}
function judgePackagesUnder(manager, plan, root, ctx) {
  const key = `${root}\0${plan.file}`;
  let listing = ctx.pkg.lists.get(key);
  if (listing === void 0) {
    listing = ctx.pkg.list(root, plan.file);
    ctx.pkg.lists.set(key, listing);
  }
  if (!listing.complete) {
    return deny2(`this command runs a package script in a folder the guard cannot tell, and ${root} holds more package files than the guard reads, so it was refused \u2014 change into the package folder by name, or the developer runs it`);
  }
  const flat2 = { ...plan, workspaces: false };
  for (const path of listing.files) {
    if (ctx.now() > ctx.workDeadline) return denySlow();
    const v = judgePackageScripts(manager, flat2, dirname(path), ctx);
    if (isDeny(v)) return v;
  }
  return ALLOW;
}
function scriptsLike(json, pattern) {
  const scripts = json.scripts;
  if (scripts === null || typeof scripts !== "object") return [];
  const names = Object.keys(scripts);
  const globs = pattern.length > MAX_SCRIPT_PATTERN ? null : expandBraces(pattern);
  if (globs === null) return names;
  return names.filter((k) => globs.some((g) => globMatches(g, k)));
}
var MAX_BRACE_GLOBS = 256;
var MAX_SCRIPT_PATTERN = 512;
function expandBraces(pattern) {
  let at = 0;
  const group = (inner) => {
    const alts = [];
    let seq = [""];
    while (at < pattern.length) {
      const ch = pattern[at++];
      if (ch === "{") {
        const sub = group(true);
        if (sub === null || seq.length * sub.length > MAX_BRACE_GLOBS) return null;
        seq = seq.flatMap((a) => sub.map((b) => a + b));
      } else if (ch === "}") {
        if (!inner) return null;
        return [...alts, ...seq];
      } else if (ch === ",") {
        if (!inner) return null;
        alts.push(...seq);
        seq = [""];
      } else seq = seq.map((a) => a + ch);
    }
    return inner ? null : [...alts, ...seq];
  };
  const out = group(false);
  return out === null || out.length > MAX_BRACE_GLOBS ? null : out;
}
function globMatches(glob, name) {
  let g = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (g < glob.length && (glob[g] === "?" || glob[g] === name[n])) {
      g++;
      n++;
    } else if (g < glob.length && glob[g] === "*") {
      star = g++;
      mark = n;
    } else if (star !== -1) {
      g = star + 1;
      n = ++mark;
    } else return false;
  }
  while (g < glob.length && glob[g] === "*") g++;
  return g === glob.length;
}
function judgePackageScripts(manager, plan, dir, ctx) {
  if (ctx.now() > ctx.workDeadline) return denySlow();
  if (wroteInto(ctx, resolve(dir))) return denyWriteThenRun();
  const found = findUp(dir, plan.file, ctx.pkg.read);
  if (found === null) return ALLOW;
  if (wroteInto(ctx, dirname(found.path))) return denyWriteThenRun();
  const first = parsePackage(found.path, found.read);
  if (!first.ok) return denyPackage(first.reason);
  const files = [{ path: found.path, json: first.json }];
  if (plan.workspaces) {
    const root = repoRoot(dirname(found.path), ctx.pkg.read) ?? dirname(found.path);
    const listing = ctx.pkg.list(root, plan.file);
    if (!listing.complete) {
      return deny2(`this command runs a package script in every workspace, and ${root} holds more package files than the guard reads, so it was refused \u2014 run the script in one package, or the developer runs it`);
    }
    for (const path of listing.files) {
      if (resolve(path) === resolve(found.path)) continue;
      if (ctx.now() > ctx.workDeadline) return denySlow();
      const read = ctx.pkg.read(path);
      if (read.kind === "missing") continue;
      const parsed = parsePackage(path, read);
      if (!parsed.ok) return denyPackage(parsed.reason);
      files.push({ path, json: parsed.json });
    }
  }
  for (const f of files) {
    for (const name of plan.names) {
      for (const each of plan.globs === true && /[*?{]/.test(name) ? scriptsLike(f.json, name) : [name]) {
        const v = judgeScriptName(manager, f.path, f.json, each, ctx);
        if (isDeny(v)) return v;
      }
    }
  }
  return ALLOW;
}
function judgeScriptName(manager, path, json, name, ctx) {
  const running = `${path}\0${name}`;
  const key = `${running}\0${unitsId(ctx.units, false, ctx.pkg)}\0${inputKey(ctx)}\0${ctx.foreign ?? ""}\0${folderKey(ctx.foreignAt?.folder) ?? ""}\0${ctx.foreignAt?.units ?? ""}\0${keyState(ctx)}`;
  if (ctx.pkg.memo.has(key)) return ctx.pkg.memo.get(key) ?? ALLOW;
  const texts = scriptTexts(manager, json, name);
  if (ctx.pkg.memo.has(running)) return texts.some((t) => /\b(?:init|init-db|clone)\b/.test(t)) ? judgePlantingNames("init or clone", ctx.units) : ALLOW;
  if (texts.length === 0) return ALLOW;
  ctx.pkg.memo.set(running, null);
  ctx.pkg.running.push(running);
  const lateBefore = ctx.late.verdict;
  const v = judgeScriptTexts(texts, dirname(path), ctx);
  const late = ctx.late.verdict;
  if (lateBefore === null && late !== null && isDeny(late)) ctx.late.verdict = deny2(`the ${basename(path)} script '${name}' that this command runs is refused (${path}): ${late.reason}`);
  ctx.pkg.memo.delete(running);
  ctx.pkg.running.pop();
  const verdict = isDeny(v) ? deny2(`the ${basename(path)} script '${name}' that this command runs is refused (${path}): ${v.reason}`) : ALLOW;
  ctx.pkg.memo.set(key, verdict);
  return verdict;
}
function judgeScriptTexts(texts, dir, ctx) {
  for (const text of texts) {
    ctx.pkg.bytes += Buffer.byteLength(text, "utf8");
    if (ctx.pkg.bytes > MAX_COMMAND_BYTES) {
      return deny2(`the command and the package scripts it runs are over ${MAX_COMMAND_BYTES / 1024} KiB together, too long to judge in time; the developer runs it`);
    }
    const unit = { wrote: /* @__PURE__ */ new Set(), wroteUnknown: false };
    const scriptCtx = { ...ctx, unit, folder: { start: dir, current: dir, stack: [] }, reading: "guessed" };
    for (const variant of text.includes("^") ? [text, text.replace(/\^(.)/gs, "$1")] : [text]) {
      const v = judgeText(variant, "bash", scriptCtx);
      if (isDeny(v)) return v;
    }
    const cmd = judgeCmdTexts([{ text, source: "script" }], scriptCtx);
    if (isDeny(cmd)) return cmd;
    const ps = judgeText(text, "powershell", scriptCtx);
    if (isDeny(ps)) return ps;
  }
  return ALLOW;
}
function denyForeignScript(kind) {
  return deny2(
    `this composer script is refused: it runs ${kind === "ssh" ? "on another machine through ssh" : "inside WSL"}, where the guard cannot read the composer.json it runs from, so it cannot tell whether the script runs the test suite or another refused command. The developer runs it themselves.`
  );
}
function denyVersion(manager) {
  return deny2(`\`${manager} version\` with a new version commits and tags with git, so it is refused from the terminal: add --no-git-tag-version and commit with rsct_request_commit, or the developer runs it in their own terminal`);
}
function denyPackage(reason) {
  return deny2(`the package file this command runs scripts from could not be read (${reason}), so the command was refused \u2014 fix the file, or the developer runs the command`);
}
function denyWriteThenRun() {
  return deny2("this command changes a package file and runs package scripts in the same go; the guard reads the scripts before anything runs, so it cannot judge the changed ones \u2014 make the change and run the scripts in separate commands");
}
function joinWords(words, dialect) {
  return words.map((w) => {
    if (w.length > 0 && !/[\s'"\\$`;&|<>(){}#]/.test(w)) return w;
    return "'" + w.replace(/'/g, "'\\''") + "'";
  }).join(" ");
}
function flagValues(rest, flag, dynamic = []) {
  const found = [];
  for (let k = 0; k < rest.length; k++) {
    const x = rest[k];
    if (flag.separate.test(x)) found.push({ text: rest[k + 1] ?? "", dynamic: dynamic[k + 1] === true, at: k });
    else {
      const m = flag.attached.exec(x);
      if (m) found.push({ text: m[1], dynamic: /^\$(\{[^}]*\}|[A-Za-z_]\w*|[@*#?$!0-9-])$/.test(m[1]), at: k });
    }
  }
  return found;
}
function scriptIndex(rest, flag, valueOptions) {
  for (let k = 0; k < rest.length; k++) {
    const x = rest[k];
    if (x === "-m") return k + 1;
    if (flag.separate.test(x) || INTERPRETER_VALUE_OPTIONS.has(x) || valueOptions?.test(x) === true) {
      k++;
      continue;
    }
    if (x.startsWith("-")) {
      if (flag.switches && x.length === 2 && !flag.switches.test(x)) k++;
      continue;
    }
    return k;
  }
  return rest.length;
}
function envSplitStrings(rest) {
  const found = [];
  for (let k = 0; k < rest.length; k++) {
    const x = rest[k];
    if (ENV_SPLIT_FLAG.separate.test(x)) {
      found.push(rest[k + 1] ?? "");
      k++;
      continue;
    }
    const m = ENV_SPLIT_FLAG.attached.exec(x);
    if (m) found.push(m[1]);
    else if (/^(-[a-zA-Z0]*[uC]|--unset|--chdir)$/.test(x)) k++;
    else if (!x.startsWith("-") && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x)) break;
  }
  return found;
}
function judgeCode(code) {
  const m = CODE_GIT_TEXT.exec(code) ?? CODE_GIT_ARGV.exec(code);
  if (m) return denyGit(m[1].toLowerCase());
  if (CODE_GH_MERGE.test(code) || CODE_GH_ARGV.test(code)) return denyGhMerge();
  return ALLOW;
}
function denyGit(verb) {
  if (verb === "pull") {
    return deny2("`git pull` from the terminal is refused unless it is fast-forward only: a pull that merges or rebases creates commits only the developer approves. Run `git pull --ff-only` or `git fetch`; if the branches diverged, ask the developer");
  }
  const tool = BLOCKED_GIT_VERBS.get(verb) ?? "the RSCT tools";
  const how = tool === "rsct_request_commit" && verb !== "commit" ? `make the change by editing the files and commit it with ${tool}` : `call ${tool} instead \u2014 it shows the developer the approval dialog`;
  return deny2(`\`git ${verb}\` from the terminal is refused: ${how}. If the developer wants to run it by hand, they run it in their own terminal`);
}
function denyGhMerge() {
  return deny2("`gh pr merge` from the terminal is refused: the developer merges the pull request on GitHub or in their own terminal");
}
function isAllowedForm(verb, globals, rest, restDynamic = []) {
  if (verb === "pull") return isSafePull(globals, rest, restDynamic);
  return RECOVERY_VERBS.has(verb) && rest.length > 0 && rest.every((r) => RECOVERY_FLAGS.has(r));
}
var PULL_SAFE_FLAGS = /* @__PURE__ */ new Set(["--ff-only", "-q", "--quiet", "-v", "--verbose", "--prune", "-p", "--no-rebase", "--rebase=false", "--tags", "--no-tags", "--stat", "--no-stat", "-n"]);
var PULL_CONFIG = /^(?:pull|branch|rebase)\./i;
function isSafePull(globals, rest, restDynamic) {
  for (let k = 0; k < globals.length; k++) {
    const g = globals[k];
    if (g === "-c" && PULL_CONFIG.test(globals[k + 1] ?? "")) return false;
    if (g.startsWith("-c") && g.length > 2 && PULL_CONFIG.test(g.slice(2))) return false;
  }
  if (restDynamic.some(Boolean) || !rest.includes("--ff-only")) return false;
  let positional = 0;
  for (const r of rest) {
    if (r.startsWith("-")) {
      if (!PULL_SAFE_FLAGS.has(r)) return false;
      continue;
    }
    positional += 1;
    if (positional === 1 && isLocalRepository(r)) return false;
  }
  return true;
}
function isLocalRepository(r) {
  return r === "." || r === ".." || /^\.{1,2}[\\/]/.test(r) || /^[\\/]/.test(r) || /^[A-Za-z]:/.test(r) || /^file:/i.test(r);
}
function scanGitOptions(args) {
  const aliases = {};
  let gitDir = null;
  let j = 0;
  while (j < args.length) {
    const a = args[j];
    if (a === "-C") {
      gitDir = args[j + 1] ?? null;
      j += 2;
      continue;
    }
    if (GIT_VALUE_OPTIONS.has(a)) {
      if (a === "-c") {
        const kv = args[j + 1] ?? "";
        const m = /^alias\.([^=]+)=(.*)$/is.exec(kv);
        if (m) aliases[m[1].toLowerCase()] = m[2];
      }
      j += 2;
      continue;
    }
    if (a.startsWith("-")) {
      j++;
      continue;
    }
    break;
  }
  return { verbIndex: j, gitDir, aliases };
}
var PROGRAM_CONFIG_SECTIONS = /* @__PURE__ */ new Set([
  "core",
  "include",
  "includeif",
  "url",
  "init",
  "rebase",
  "filter",
  "merge",
  "diff",
  "gpg",
  "commit",
  "push",
  "credential",
  "remote",
  "protocol",
  "submodule",
  "gc",
  "receive",
  "uploadpack",
  "sequence",
  "hook"
]);
var CONFIG_LONG_OPTIONS = [
  "global",
  "system",
  "local",
  "worktree",
  "file",
  "blob",
  "get",
  "get-all",
  "get-regexp",
  "get-urlmatch",
  "replace-all",
  "add",
  "unset",
  "unset-all",
  "rename-section",
  "remove-section",
  "list",
  "fixed-value",
  "type",
  "no-type",
  "bool",
  "int",
  "bool-or-int",
  "path",
  "expiry-date",
  "null",
  "name-only",
  "includes",
  "no-includes",
  "show-origin",
  "show-scope",
  "get-color",
  "get-colorbool",
  "edit",
  "default",
  "comment",
  "value",
  "url",
  "all",
  "regexp"
];
var CONFIG_VALUE_LONG = /* @__PURE__ */ new Set(["file", "blob", "type", "default", "comment", "value", "url"]);
var CONFIG_WRITE_LONG = /* @__PURE__ */ new Set(["replace-all", "add", "unset", "unset-all", "rename-section", "remove-section"]);
var CONFIG_READ_LONG = /* @__PURE__ */ new Set(["get", "get-all", "get-regexp", "get-urlmatch", "get-color", "get-colorbool", "list"]);
var CONFIG_WRITE_SUBCOMMANDS = /* @__PURE__ */ new Set(["set", "unset", "rename-section", "remove-section"]);
var CONFIG_READ_SUBCOMMANDS = /* @__PURE__ */ new Set(["get", "list"]);
var PLANTING_OPTIONS = ["template", "separate-git-dir", "config", "config-env"];
var SHORT_VALUE_FLAGS = /* @__PURE__ */ new Set(["c", "o", "b", "u", "j"]);
var HOME_NAMES = "HOME|XDG_CONFIG_HOME|USERPROFILE|HOMEDRIVE|HOMEPATH";
var PLANTING_HOME = new RegExp(
  [
    `(?<![\\w$:])(${HOME_NAMES})\\s*\\+?=`,
    `\\$env:(${HOME_NAMES})\\s*\\+?=`,
    `\\bexport\\s+(?:-\\w+\\s+)*(${HOME_NAMES})\\b`,
    `(?<!\\$)\\benv:[\\\\/]?(${HOME_NAMES})\\b`,
    `SetEnvironmentVariable\\s*\\(\\s*\\(*\\s*['"](${HOME_NAMES})['"]`,
    `\\$\\{(${HOME_NAMES}):?=`
  ].join("|"),
  "i"
);
var PLANTING_VARIABLE = /\b(GIT_TEMPLATE_DIR|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY_\d+|GIT_CONFIG_VALUE_\d+|GIT_CONFIG_GLOBAL|GIT_CONFIG_SYSTEM)\b/i;
var HOME_READERS = /\b(?:read|mapfile|readarray|getopts|declare|typeset|local|readonly|for|select)\b/;
var HOME_READ_NAME = new RegExp(`(?<![\\w\\$\\{:/.\\\\-])(${HOME_NAMES})\\b`);
var PRINTF_TO = new RegExp(`-v\\s*['"]?(${HOME_NAMES})\\b`);
var POWERSHELL_JOIN = /(['"])\s*\+\s*(['"])/g;
var POWERSHELL_ITEM = /^\s*[(&.]*\s*(?:(?:new|set|rename|copy|move)-item(?:property)?|ni|si|cpi|mi|rni|sp|cpp|mp|rnp|copy|cp|move|mv|ren)\b/i;
var ENV_DRIVE = /(?<!\$)\benv:/i;
var HOME_WORD = new RegExp(`(?<![\\w$:\\\\/])(${HOME_NAMES})\\b`, "i");
var GLUED_PREFIX = /\b(?:GIT_|HO|XDG_|USERP)\w*[$`{?*[]/i;
var GLUED_SUFFIX = /[$`}\])?*]\w*?(?:TEMPLATE_DIR|_DIR|CONFIG_\w+|HOME|OME|PROFILE|DRIVE|PATH)['"]?\s*\+?=/i;
function homeRead(text) {
  for (const segment of text.split(/[;&|\n]/)) {
    const reader = HOME_READERS.exec(segment);
    const found = reader === null ? void 0 : HOME_READ_NAME.exec(segment.slice(reader.index))?.[1];
    if (found !== void 0) return found;
    const printf = /\bprintf\b/.exec(segment);
    const target = printf === null ? void 0 : PRINTF_TO.exec(segment.slice(printf.index))?.[1];
    if (target !== void 0) return target;
  }
  return void 0;
}
function powershellItemName(text) {
  for (const statement of text.split(/[;|\n]/)) {
    if (!POWERSHELL_ITEM.test(statement) || !ENV_DRIVE.test(statement)) continue;
    const found = HOME_WORD.exec(statement)?.[1];
    if (found !== void 0) return found;
  }
  return void 0;
}
function plantingName(unit) {
  const joined = unit.dialect === "powershell" ? [unit.text.replace(POWERSHELL_JOIN, "")] : [];
  for (const s of [unit.text, unit.words, ...joined]) {
    const found = PLANTING_VARIABLE.exec(s)?.[1] ?? PLANTING_HOME.exec(s)?.slice(1).find((n) => n !== void 0) ?? (unit.dialect === "bash" ? homeRead(s) : powershellItemName(s));
    if (found !== void 0) return found;
  }
  return void 0;
}
function gluedName(text) {
  return (GLUED_PREFIX.exec(text) ?? GLUED_SUFFIX.exec(text))?.[0];
}
var plantingMemo = /* @__PURE__ */ new WeakMap();
function plantingFact(units) {
  for (const unit of units) {
    const fact = unitPlantingFact(unit);
    if (fact !== null) return fact;
  }
  return null;
}
function unitPlantingFact(unit) {
  const known = plantingMemo.get(unit);
  if (known !== void 0) return known;
  const variable = plantingName(unit);
  const glued = variable === void 0 && unit.dialect === "bash" ? gluedName(unit.text) : void 0;
  const fact = variable !== void 0 ? { variable } : glued !== void 0 ? { glued } : null;
  plantingMemo.set(unit, fact);
  return fact;
}
function judgePlantingNames(verb, units) {
  const fact = plantingFact(units);
  if (fact === null) return ALLOW;
  if ("variable" in fact) return deny2(`\`git ${verb}\` in a command that sets ${fact.variable} can plant hooks or configuration that git then runs inside RSCT's approved git calls; that is the developer's own command, in their own terminal`);
  return deny2(`\`git ${verb}\` in a command that builds a git or home folder variable name around a variable, a substitution, or a brace or glob pattern ('${fact.glued}') cannot be read, and that variable could plant hooks or configuration; write the name out, or the developer runs it in their own terminal`);
}
function sectionOf(key) {
  return (key.split(".")[0] ?? "").toLowerCase();
}
function longOption(word, known) {
  const body = word.slice(2);
  const eq = body.indexOf("=");
  const typed = (eq === -1 ? body : body.slice(0, eq)).toLowerCase();
  const glued = eq !== -1;
  if (known.includes(typed)) return { name: typed, glued, matches: [typed] };
  const matches = known.filter((o) => o.startsWith(typed));
  return { name: matches.length === 1 ? matches[0] : null, glued, matches };
}
function denyConfigWrite(key) {
  return deny2(`\`git config\` would change '${key}', in a section whose keys can make git run programs (hooks, filters, ssh, credential helpers) inside RSCT's approved git calls; that is the developer's own edit, in their own terminal`);
}
var DENY_CONFIG_EDIT = "`git config --edit` opens the whole configuration, whose keys can make git run programs inside RSCT's approved git calls; that is the developer's own edit, in their own terminal";
function judgeConfigWrite(rest, dynamic) {
  let at = 0;
  let write = false;
  let read = false;
  let sections = false;
  const head = rest[0]?.toLowerCase();
  if (head === "edit") return deny2(DENY_CONFIG_EDIT);
  if (head !== void 0 && CONFIG_WRITE_SUBCOMMANDS.has(head)) {
    write = true;
    sections = head.endsWith("-section");
    at = 1;
  } else if (head !== void 0 && CONFIG_READ_SUBCOMMANDS.has(head)) {
    return ALLOW;
  }
  const positional = [];
  for (let k = at; k < rest.length; k++) {
    const a = rest[k];
    if (a === "--") {
      for (let m = k + 1; m < rest.length; m++) positional.push({ value: rest[m], dynamic: dynamic[m] === true });
      break;
    }
    if (a.startsWith("--")) {
      const { name, glued, matches } = longOption(a, CONFIG_LONG_OPTIONS);
      if (name === "edit") return deny2(DENY_CONFIG_EDIT);
      if (matches.length > 0 && matches.every((m) => CONFIG_WRITE_LONG.has(m))) write = true;
      if (matches.some((m) => m.endsWith("-section"))) sections = true;
      if (name !== null && CONFIG_READ_LONG.has(name)) read = true;
      if (name !== null && CONFIG_VALUE_LONG.has(name) && !glued) k++;
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      const cluster = a.slice(1);
      for (let c = 0; c < cluster.length; c++) {
        const flag = cluster[c];
        if (flag === "e") return deny2(DENY_CONFIG_EDIT);
        if (flag === "l") read = true;
        if (flag === "f" || flag === "t") {
          if (c === cluster.length - 1) k++;
          break;
        }
      }
      continue;
    }
    positional.push({ value: a, dynamic: dynamic[k] === true });
  }
  if (!write && (read || positional.length < 2)) return ALLOW;
  for (const p of positional.slice(0, sections ? 2 : 1)) {
    if (p.dynamic) return deny2(`\`git config\` writes a key built from a variable ('${p.value}'), which cannot be read, so the command was refused \u2014 write the key out`);
  }
  for (const p of positional) {
    if (p.dynamic || !sections && !p.value.includes(".")) continue;
    if (PROGRAM_CONFIG_SECTIONS.has(sectionOf(p.value))) return denyConfigWrite(p.value);
  }
  return ALLOW;
}
function plantingOption(values) {
  for (let k = 0; k < values.length; k++) {
    const a = values[k];
    if (a.startsWith("--")) {
      const typed = a.slice(2).split("=")[0].toLowerCase();
      if (typed.length > 0 && PLANTING_OPTIONS.some((o) => o.startsWith(typed))) {
        const item2 = a.includes("=") ? a.slice(a.indexOf("=") + 1) : values[k + 1] ?? "";
        if (!"config".startsWith(typed) && !"config-env".startsWith(typed)) return a;
        if (PROGRAM_CONFIG_SECTIONS.has(sectionOf(item2.split("=")[0] ?? ""))) return `${a} ${item2}`;
      }
      continue;
    }
    const item = shortConfigValue(a, values[k + 1]);
    if (item !== void 0 && PROGRAM_CONFIG_SECTIONS.has(sectionOf(item.split("=")[0] ?? ""))) return `-c ${item}`;
  }
  return null;
}
function shortConfigValue(word, next) {
  if (!word.startsWith("-") || word.length < 2) return void 0;
  for (let c = 1; c < word.length; c++) {
    const flag = word[c];
    if (!SHORT_VALUE_FLAGS.has(flag)) continue;
    if (flag !== "c") return void 0;
    return c === word.length - 1 ? next : word.slice(c + 1);
  }
  return void 0;
}
function judgeGitPlanting(verb, globals, rest, dynamic, units) {
  if (verb === "config") return judgeConfigWrite(rest, dynamic);
  if (verb === "init" || verb === "init-db" || verb === "clone") {
    const named = judgePlantingNames(verb, units);
    if (isDeny(named)) return named;
    const planted = plantingOption([...globals, ...rest]);
    if (planted !== null) return deny2(`\`git ${verb}\` with '${planted}' can plant hooks or configuration, or move the git folder, that git then runs inside RSCT's approved git calls; that is the developer's own command, in their own terminal`);
    return ALLOW;
  }
  if (verb === "remote" && (rest[0] === "add" || rest[0] === "set-url")) {
    const url = rest.slice(1).filter((a) => !a.startsWith("-")).find((a) => helperUrl(a));
    if (url !== void 0) {
      return deny2(`\`git remote ${rest[0]}\` with '${url}' names a transport helper, a program git runs on every fetch and push; that is the developer's own command, in their own terminal`);
    }
  }
  return ALLOW;
}
function judgeGit(args, ctx, inlineAliases, dynamic = []) {
  const flags = args.map((_, k) => dynamic[k] === true);
  const scan2 = scanGitOptions(args);
  const aliases = { ...inlineAliases, ...scan2.aliases };
  const gitDir = scan2.gitDir;
  const j = scan2.verbIndex;
  const verbWord = args[j];
  if (verbWord === void 0) return ALLOW;
  if (flags[j]) {
    return deny2(`a git subcommand built from a variable, a substitution or a brace or glob pattern ('${verbWord}') cannot be read, so the command was refused \u2014 write the subcommand out`);
  }
  const verb = verbWord.toLowerCase();
  const rest = args.slice(j + 1);
  if (BLOCKED_GIT_VERBS.has(verb)) {
    if (isAllowedForm(verb, args.slice(0, j), rest, flags.slice(j + 1))) return ALLOW;
    return denyGit(verb);
  }
  if (verb === "submodule" && rest[0] === "foreach") return judgeText(rest.slice(1).filter((r) => !r.startsWith("--")).join(" "), "bash", ctx);
  if (verb === "bisect" && rest[0] === "run") return judgeText(joinWords(rest.slice(1)), "bash", ctx);
  const planting = judgeGitPlanting(verb, args.slice(0, j), rest, flags.slice(j + 1), ctx.units);
  if (isDeny(planting)) return planting;
  if (GIT_BUILTINS.has(verb)) return ALLOW;
  if (ctx.aliasDepth >= MAX_ALIAS_DEPTH) return deny2(`the git alias '${verbWord}' expands through too many other aliases to be read; run the full git command`);
  const judgeAlias = (value) => {
    const deeper = { ...ctx, aliasDepth: ctx.aliasDepth + 1 };
    if (value.trimStart().startsWith("!")) return judgeText(value.trimStart().slice(1), "bash", deeper);
    const expanded = wordsOf(lex(value, "bash").tokens).map((w) => w.value);
    return judgeGit([...args.slice(0, j), ...expanded, ...rest], deeper, aliases, [...flags.slice(0, j), ...expanded.map(() => false), ...flags.slice(j + 1)]);
  };
  const inline = aliases[verb];
  if (inline !== void 0) return judgeAlias(inline);
  const left = ctx.deadline - ctx.now();
  if (left <= 0) return deny2(`the git alias '${verbWord}' could not be resolved in time; the command was refused \u2014 run the full git command`);
  const found = ctx.resolveAlias(verbWord, gitDir, ctx.cwd, left);
  if ("error" in found) return deny2(`the git alias '${verbWord}' could not be resolved (${found.error}); the command was refused \u2014 run the full git command`);
  const today = found.found ? judgeAlias(found.value) : ALLOW;
  if (isDeny(today)) return today;
  const here = ctx.folder.current;
  if (here !== void 0 && here !== ctx.cwd) {
    const late = reachedAliasVerdict(verbWord, gitDir, here, judgeAlias, ctx);
    if (isDeny(late)) ctx.late.verdict ??= late;
  }
  return ALLOW;
}
function reachedAliasVerdict(verbWord, gitDir, here, judgeAlias, ctx) {
  const left = ctx.deadline - ctx.now();
  if (left <= 0) return deny2(`the git alias '${verbWord}' could not be resolved in time in ${here}, the folder this command reaches; the command was refused \u2014 run the full git command`);
  const there = ctx.resolveAlias(verbWord, gitDir, here, left);
  if ("error" in there) {
    if (!existsSync(here)) return ALLOW;
    return deny2(`the git alias '${verbWord}' could not be resolved in ${here}, the folder this command reaches (${there.error}); the command was refused \u2014 run the full git command`);
  }
  return there.found ? judgeAlias(there.value) : ALLOW;
}
function judgeGh(args, dynamic = []) {
  const flags = args.map((_, k) => dynamic[k] === true);
  const positional = [];
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (GH_VALUE_OPTIONS.has(a)) {
      j++;
      continue;
    }
    if (a.startsWith("-")) continue;
    if (flags[j] && (positional.length === 0 || positional[0] === "pr")) {
      return deny2(`a gh subcommand built from a variable, a substitution or a brace or glob pattern ('${a}') cannot be read, so the command was refused \u2014 write the subcommand out`);
    }
    positional.push(a.toLowerCase());
    if (positional.length === 2) {
      if (positional[0] === "alias" && positional[1] === "set") {
        const definition = args.slice(j + 1).join(" ");
        if (/\bpr\s+merge\b/i.test(definition) || CODE_GIT_TEXT.test(definition)) {
          return deny2("a gh alias that runs `gh pr merge` or a refused git verb is refused: the developer merges the pull request on GitHub or in their own terminal");
        }
      }
      break;
    }
  }
  if (positional[0] === "pr" && positional[1] === "merge") return denyGhMerge();
  return ALLOW;
}
function judgeShellRunner(args, bodies, ctx) {
  let command = false;
  let stdin = false;
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (a.startsWith("--command=")) return judgeText(a.slice("--command=".length), "bash", ctx);
    if (a === "--command") {
      command = true;
      continue;
    }
    if (a === "--rcfile" || a === "--init-file") {
      j++;
      continue;
    }
    if (/^[-+][a-zA-Z]+$/.test(a)) {
      if (a.startsWith("-") && a.includes("c")) command = true;
      if (a.startsWith("-") && a.includes("s")) stdin = true;
      if (/[oO]/.test(a)) j++;
      continue;
    }
    if (a.startsWith("-")) continue;
    if (command) return judgeText(a, "bash", ctx);
    if (stdin || STDIN_SCRIPTS.has(a)) break;
    return ALLOW;
  }
  for (const b of bodies) {
    const v = judgeText(b, "bash", asScript(ctx));
    if (isDeny(v)) return v;
  }
  return ALLOW;
}
function takesPowerShellValue(arg) {
  if (!arg.startsWith("-")) return false;
  const name = arg.slice(1);
  if (POWERSHELL_VALUE_ALIASES.has(name)) return true;
  return name.length >= 3 && POWERSHELL_VALUE_OPTIONS.some((o) => o.startsWith(name));
}
function judgePowerShellRunner(args, dynamic, bodies, ctx, bareIsCommand) {
  const command = (from) => dynamic.slice(from).some(Boolean) ? deny2("a PowerShell command built from a variable cannot be read, so the command was refused \u2014 write the command out") : judgeText(args.slice(from).join(" "), "powershell", ctx);
  for (let j = 0; j < args.length; j++) {
    const a = args[j].toLowerCase();
    if (a.length >= 2 && "-command".startsWith(a)) return command(j + 1);
    if (a.length >= 2 && ("-encodedcommand".startsWith(a) || a === "-ec" || a === "-enc")) {
      let decoded = "";
      try {
        decoded = Buffer.from(args[j + 1] ?? "", "base64").toString("utf16le");
      } catch {
        return deny2("an encoded PowerShell command could not be decoded, so it was refused");
      }
      return judgeText(decoded, "powershell", ctx);
    }
    if (a === "-file" || a === "-f") break;
    if (takesPowerShellValue(a)) {
      j++;
      continue;
    }
    if (bareIsCommand && !a.startsWith("-")) return command(j);
  }
  for (const b of bodies) {
    const v = judgeText(b, "powershell", ctx);
    if (isDeny(v)) return v;
  }
  return ALLOW;
}
function judgeCmdRunner(args, bodies, ctx, source) {
  const at = args.findIndex((a) => /^\/\/?[ck]$/i.test(a));
  if (at !== -1) {
    const v = judgeText(args.slice(at + 1).join(" "), "bash", { ...ctx, reading: "guessed" });
    if (isDeny(v)) return v;
  }
  if (source === null) return ALLOW;
  const found = cmdCommandText(args);
  const texts = found.afterSwitch === null ? [] : cmdLines(found.afterSwitch).map((text) => ({ text, source }));
  if (found.innerSwitch !== null) texts.push(...cmdLines(found.innerSwitch).map((text) => ({ text, source })));
  if (found.plain !== null) texts.push(...cmdLines(found.plain).map((text) => ({ text, source: "uncertain" })));
  if (found.bodiesAreCommands) texts.push(...bodies.map((text) => ({ text, source: source === "switch" ? "stdin" : source })));
  return judgeCmdTexts(texts, ctx);
}
var CMD_VALUE = /\$RSCT_CMD_VALUE/g;
function judgeCmdTexts(texts, ctx) {
  if (ctx.depth > MAX_DEPTH) return deny2("the command nests shells or substitutions too deeply to be read; write it out plainly");
  for (const t of texts) {
    const key = cmdMemoKey(t, ctx);
    const known = ctx.pkg.memo.get(key);
    if (known !== void 0 && known !== null) {
      if (isDeny(known)) return known;
      continue;
    }
    const v = judgeCmdText(t, ctx);
    ctx.pkg.memo.set(key, v);
    if (isDeny(v)) return v;
  }
  return ALLOW;
}
function cmdMemoKey(t, ctx) {
  return textKey(JSON.stringify(["cmd", t.source, textKey(t.text), ctx.depth, ctx.aliasDepth, folderKey(ctx.folder.current), folderKey(ctx.folder.start), plantingFact(ctx.units), wroteKey(ctx.unit), inputKey(ctx), ctx.database && ctx.databaseTestGuard ? lineEnvKey(ctx.units) : null, ctx.foreign ?? null, folderKey(ctx.foreignAt?.folder), ctx.foreignAt?.units ?? null, ctx.reading ?? null, keyState(ctx)]));
}
var inputKeys = /* @__PURE__ */ new WeakMap();
function inputKey(ctx) {
  const input = ctx.input;
  if (input === void 0) return "";
  let key = inputKeys.get(input);
  if (key === void 0) inputKeys.set(input, key = textKey(JSON.stringify([input.pipe, input.file, input.bodies, input.script === true])));
  return key;
}
function judgeCmdText({ text, source }, ctx) {
  const seen = /* @__PURE__ */ new Set();
  const spend = (bytes, kind) => {
    if (kind === "read") {
      ctx.pkg.readBytes += bytes;
      return ctx.pkg.readBytes > MAX_CMD_READING_BYTES ? `the ways cmd may read the text in this command are over ${MAX_CMD_READING_BYTES / 1024 / 1024} MiB together, too long to judge in time; the developer runs it` : null;
    }
    ctx.pkg.bytes += bytes;
    return ctx.pkg.bytes > MAX_COMMAND_BYTES ? `the commands a cmd \`for\` line fills in here are over ${MAX_COMMAND_BYTES / 1024} KiB together with the command, too long to judge in time; the developer runs it` : null;
  };
  for (const r of cmdReadings(text, source, () => ctx.now() > ctx.workDeadline, spend)) {
    if ("deny" in r) return deny2(r.deny);
    if (seen.has(r.bash)) continue;
    seen.add(r.bash);
    const v = judgeText(r.bash, "bash", { ...ctx, reading: "guessed" });
    if (isDeny(v)) return deny2(v.reason.replace(CMD_VALUE, "a cmd variable (`%\u2026%` or `!\u2026!`)"));
  }
  return ALLOW;
}
function cmdReadsPipe(args) {
  return !args.some((v) => /^\/[ckCK]$/.test(v)) || cmdCommandText(args).bodiesAreCommands;
}
function cmdWordSource(w, values, program2, i, dialect) {
  let first = program2;
  if (dialect === "powershell") {
    while (first !== -1 && /^(?:\[[^\]]*\])*\$/.test(values[first] ?? "") && /^(?:\?\?|[-+*/%])?=$/.test(values[first + 1] ?? "")) first += 2;
  }
  while (first !== -1 && (programName(values[first] ?? "") === "command" || programName(values[first] ?? "") === "builtin")) first++;
  if (first !== -1 && i > first && TEXT_ONLY_PROGRAMS.has(programName(values[first] ?? ""))) return null;
  if (/[\\/]/.test(w.value) && /^[\w.-]/.test(w.value) && !/^[a-z]:/i.test(w.value) && !/(?:^|[\\/])(?:system32|syswow64|sysnative)[\\/]/i.test(w.value) && !followsCmdLauncher(values, program2, i, dialect) && !followsCmdLauncher(values, first, i, dialect)) return null;
  return "switch";
}
var launchedMemo = /* @__PURE__ */ new WeakMap();
function followsCmdLauncher(values, program2, i, dialect) {
  if (program2 === -1 || i <= program2) return false;
  return launchedPositions(values, program2, dialect).has(i);
}
function launchedPositions(values, program2, dialect) {
  let known = launchedMemo.get(values);
  if (known === void 0) launchedMemo.set(values, known = /* @__PURE__ */ new Map());
  const key = `${dialect}:${program2}`;
  const memo = known.get(key);
  if (memo !== void 0) return memo;
  const out = /* @__PURE__ */ new Set();
  const roots = [program2];
  const seen = new Set(roots);
  const walked = /* @__PURE__ */ new Set();
  for (let q3 = 0; q3 < roots.length; q3++) {
    programPositions(values, roots[q3], dialect, true, walked).at.forEach((at, k) => {
      if (!at) return;
      out.add(k);
      if (programName(values[k]) !== "start") return;
      let found = 0;
      for (let j = k + 1; j < values.length && found < 2; j++) {
        const x = values[j];
        if (x.startsWith("/") && !x.includes("/", 1)) {
          if (START_VALUE_SWITCHES.has(x.toLowerCase())) j++;
          continue;
        }
        if (!x.startsWith("/")) found++;
        if (!seen.has(j)) {
          seen.add(j);
          roots.push(j);
        }
      }
    });
  }
  known.set(key, out);
  return out;
}
function isComSpecWord(w) {
  return w.expansion && /^(?:\$\{?comspec\}?|\$\{env:comspec\}|\$env:comspec)$/i.test(w.value);
}
function reachesCmd(w, rest, runs) {
  return runs && w.expansion && rest[0]?.startsWith("/") === true && cmdCommandText(rest).afterSwitch !== null;
}
function asScript(ctx) {
  return ctx.input === void 0 || ctx.input.bodies.length === 0 ? ctx : { ...ctx, input: { ...ctx.input, script: true } };
}
function remoteCtx(ctx) {
  return { ...ctx, folder: { start: void 0, current: void 0, stack: [] }, ...ctx.foreignAt === void 0 ? {} : { foreignAt: { ...ctx.foreignAt, folder: void 0 } } };
}
function scriptBodies(bodies, judge, ctx) {
  const v = bodies.map(judge).find(isDeny);
  if (v !== void 0) ctx.late.verdict ??= v;
  return ALLOW;
}
function joinedVerdict(args, judge) {
  const plain = args.join(" ");
  const v = judge(plain);
  if (isDeny(v)) return v;
  const quoted = joinWords(args);
  return quoted === plain ? v : judge(quoted);
}
function judgeWslRunner(name, args, ctx, bodies) {
  const today = wslReading(name, args, ctx, false, WSL_VALUE_OPTIONS, bodies);
  if (isDeny(today)) return today;
  if (args.some((a) => a === "~" || WSL_GUID.test(a))) {
    const skipped = wslReading(name, args, ctx, true, WSL_VALUE_OPTIONS, bodies);
    if (isDeny(skipped)) return skipped;
  }
  if (!args.includes("--parent-console")) return today;
  return wslReading(name, args, ctx, true, WSL_LATER_VALUE_OPTIONS, bodies);
}
function wslReading(name, args, ctx, later, valueOptions, bodies) {
  let j = 0;
  let cwdChanged = false;
  while (j < args.length) {
    const a = args[j];
    if (later && (a === "~" || WSL_GUID.test(a))) {
      if (a === "~") cwdChanged = true;
      j++;
      continue;
    }
    const inner2 = cwdChanged ? remoteCtx(ctx) : ctx;
    if (a === "-e" || a === "--exec") return judgeText(joinWords(args.slice(j + 1)), "bash", inner2);
    if (a === "--") return joinedVerdict(args.slice(j + 1), (t) => judgeText(t, "bash", inner2));
    if (valueOptions.has(a)) {
      if (a === "--cd") cwdChanged = true;
      j += 2;
      continue;
    }
    if (a.startsWith("-")) {
      j++;
      continue;
    }
    return joinedVerdict(args.slice(j), (t) => judgeText(t, "bash", inner2));
  }
  if (bodies === null) return ALLOW;
  const inner = cwdChanged ? remoteCtx(ctx) : ctx;
  if (ctx.input?.pipe === true) ctx.late.verdict ??= denyReader(name);
  return scriptBodies(bodies, (b) => judgeText(b, "bash", asScript(inner)), ctx);
}
function sshTextVerdict(text, remote) {
  const v = judgeText(text, "bash", remote);
  if (isDeny(v)) return v;
  const cmd = judgeCmdTexts([{ text, source: "uncertain" }], remote);
  if (isDeny(cmd)) return cmd;
  return judgeText(text, "powershell", remote);
}
function judgeSshRunner(args, ctx, bodies) {
  let j = 0;
  while (j < args.length) {
    const a = args[j];
    if (SSH_VALUE_OPTIONS.has(a)) {
      j += 2;
      continue;
    }
    if (a.startsWith("-")) {
      j++;
      continue;
    }
    const remote = inForeign(remoteCtx(ctx), "ssh");
    if (bodies === null) return sshTextVerdict(args.slice(j + 1).join(" "), remote);
    const after = sshCommandStart(args, j + 1);
    if (after > j + 1) {
      const late = after >= args.length ? scriptBodies(bodies, (b) => sshTextVerdict(b, asScript(remote)), ctx) : sshTextVerdict(args.slice(after).join(" "), remote);
      if (isDeny(late)) ctx.late.verdict ??= late;
    }
    if (j + 1 >= args.length) return scriptBodies(bodies, (b) => sshTextVerdict(b, asScript(remote)), ctx);
    return sshTextVerdict(args.slice(j + 1).join(" "), remote);
  }
  return ALLOW;
}
function sshCommandStart(args, from) {
  let k = from;
  while (k < args.length && args[k].startsWith("-") && args[k] !== "--") k += SSH_VALUE_OPTIONS.has(args[k]) || args[k] === "-P" ? 2 : 1;
  return args[k] === "--" ? k + 1 : k;
}
var SCRIPT_VALUE_OPTIONS = /* @__PURE__ */ new Set(["-c", "--command", "-F", "-t", "-T", "-E", "-m", "-o", "-B", "-I", "-O"]);
function scriptCommand(args) {
  let k = 0;
  while (k < args.length && args[k].startsWith("-")) k += SCRIPT_VALUE_OPTIONS.has(args[k]) ? 2 : 1;
  return k + 1 < args.length ? args.slice(k + 1) : null;
}
function loginShellReading(name, args, bodies, piped, ctx) {
  const takes = RUNNER_VALUE_OPTIONS.get(name) ?? /* @__PURE__ */ new Set();
  let shell = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (!a.startsWith("-") || a === "--") return;
    if (a === "--login" || a === "--shell" || /^-[a-zA-Z]*[is]/.test(a)) shell = true;
    if (takes.has(a) || /^-[a-zA-Z]{2,}$/.test(a) && takes.has(`-${a.slice(-1)}`)) k++;
  }
  if (!shell) return;
  if (piped) ctx.late.verdict ??= denyReader(name);
  scriptBodies(bodies, (b) => judgeText(b, "bash", asScript(ctx)), ctx);
}
function denyKeyFolder() {
  return deny2("a command that names the folder where RSCT keeps keys (~/.rsct/keys) is refused: the agent must not read, copy or change those keys. Ask the developer; they run it in their own terminal");
}
var ITEM_PASSERS = /* @__PURE__ */ new Set(["where-object", "where", "?", "select-object", "select", "sort-object", "sort", "foreach-object", "foreach", "%", "tee-object", "tee"]);
function pathMember(tokens) {
  const own = wordsOf(tokens);
  return own.length === 1 && PATH_MEMBER.test(keyText(own[0]));
}
function itemRootsOf(tokens, fed) {
  const own = wordsOf(tokens);
  const words = keyArgs(own, void 0);
  if (words.length === 0) return null;
  const first = own[0];
  if (first.string === true || first.value.startsWith("$")) {
    const items = keyArgs(own, void 0, false);
    return items.some((v) => !isOpaque(v)) ? items : null;
  }
  const name = programName(words[0]);
  return fed !== null && ITEM_PASSERS.has(name) ? fed : pipedItemRoots(name, words.slice(1), fed);
}
function folderAt(start, current, keyBases2) {
  return keyBases2 === void 0 ? { start, current, stack: [] } : { start, current, stack: [], keyBases: keyBases2 };
}
function keyBases(folder) {
  const bases = [.../* @__PURE__ */ new Set([...folder.current !== void 0 ? [folder.current] : [], ...folder.keyBases ?? []])];
  return bases.length > 0 ? bases : [void 0];
}
function keyWordsVerdict(command, values, dialect, ctx) {
  if (splitsKeyFolder(values)) return denyKeyFolder();
  const bases = keyBases(ctx.folder);
  for (const t of command) {
    if (t.kind !== "word") continue;
    if (ctx.now() > ctx.workDeadline) return denySlow();
    const raw = keyText(t);
    const eq = raw.startsWith("-") ? raw.search(dialect === "powershell" ? /[=:]/ : /=/) : -1;
    const assigned = ASSIGNED.exec(raw);
    const values2 = assigned !== null ? assignedValues(assigned[1]) : [raw.startsWith("-") ? eq === -1 ? "" : raw.slice(eq + 1) : raw];
    for (const value of values2) {
      if (value.length > 0 && bases.some((base) => reachesKeyFolder(value, base, ctx.keyFolders))) return denyKeyFolder();
    }
  }
  return ALLOW;
}
var ASSIGNED = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=([\s\S]*)$/;
function assignedValues(value) {
  if (!value.startsWith("(") || !value.endsWith(")")) return [value];
  return value.slice(1, -1).split(/\s+/).map((e) => e.replace(/["']/g, "")).filter((e) => e.length > 0);
}
function keyRunVerdict(name, after, dialect, command, ctx, wrapped = false) {
  const bases = keyBases(ctx.folder);
  const args = keyArgs(after, ctx.blockItems);
  if ((dialect === "bash" ? BASH_FOLDER_CHANGES : POWERSHELL_FOLDER_CHANGES).has(name)) {
    const v = keyFolderChange(name, after, dialect, bases, ctx, wrapped);
    if (isDeny(v)) return v;
  }
  const each = ctx.blockItems !== void 0 && after.some(isPipeItem) ? ctx.blockItems : [];
  const grouped = dialect === "powershell" && args.some((a) => /^["']|,/.test(a)) ? [args.flatMap(listItems)] : [];
  const readings = [args, ...grouped, ...each.map((item) => keyArgs(after, ctx.blockItems, true, item))];
  if (!readings.some((a) => keyTraversalReaches(name, a, dialect, command, ctx, bases))) return ALLOW;
  return deny2(`'${name}' here would read, copy or pass on what is under a folder that holds RSCT's keys folder (~/.rsct/keys), which the agent must not read. Name a folder that does not contain ~/.rsct, or ask the developer to run it in their own terminal`);
}
function listItems(value) {
  return value.split(",").map((v) => v.trim().replace(/^(["'])([\s\S]*)\1$/, "$2")).filter((v) => v.length > 0);
}
function keyTraversalReaches(name, args, dialect, command, ctx, bases) {
  const t = traversalOf(name, args, dialect, ctx.pipeRoots);
  if (t === null) return false;
  if (t.lists && listsToScreen(args, dialect, command, ctx)) return false;
  return t.roots.some((r) => bases.some((base) => coversRsctFolder(r, base, ctx.keyFolders)));
}
function denyRsctFolderChange() {
  return deny2("a change of folder into ~/.rsct is refused: from there RSCT's keys folder (~/.rsct/keys) is one relative path away, and the agent must not read those keys. Name the file you need under ~/.rsct from where you are, or ask the developer");
}
function keyFolderChange(name, after, dialect, bases, ctx, wrapped = false) {
  const folder = ctx.folder;
  const kept = bases.filter((b) => b !== void 0);
  if (name === "popd" || name === "pop-location") {
    const stack = folder.keyStack ?? [];
    if (stack.length > 0) {
      const popped = stack[stack.length - 1];
      setKeyBases(folder, wrapped ? [.../* @__PURE__ */ new Set([...kept, ...popped ?? []])] : popped);
      if (!wrapped) folder.keyStack = stack.slice(0, -1);
    }
    return ALLOW;
  }
  const named = folderTarget(after, dialect);
  const marker = named?.value === "$RSCT_CMD_VALUE";
  const hint = marker ? after[after.indexOf(named) + 1] : void 0;
  if (hint !== void 0 && ctx.reading === "guessed") return keyFolderMaybe(hint.value, bases, ctx);
  const bare = marker && hint === void 0;
  const target = hint !== void 0 ? keyText(hint) : named === void 0 || bare ? void 0 : keyText(named);
  if (target !== void 0 && bases.some((base) => entersRsctFolder(target, base, ctx.keyFolders))) return denyRsctFolderChange();
  const pushes = name === "pushd" || name === "push-location";
  if (pushes && !wrapped) folder.keyStack = [...folder.keyStack ?? [], kept];
  if (target === void 0 && dialect === "powershell" && pushes) return ALLOW;
  const home = target === void 0 && !pushes && !(bare && ctx.reading === "guessed");
  const moved = home ? [...ctx.keyFolders.homes] : target === void 0 || target === "-" ? void 0 : nextKeyBases(target, bases, ctx.keyFolders) ?? void 0;
  const stays = wrapped || hint !== void 0 || bare || home && dialect === "powershell" || dialect === "bash" && named !== void 0 && after.indexOf(named) + 1 < after.length;
  setKeyBases(folder, stays ? [.../* @__PURE__ */ new Set([...kept, ...moved ?? []])] : moved);
  return ALLOW;
}
function keyFolderMaybe(place, bases, ctx) {
  if (bases.some((base) => entersRsctFolder(place, base, ctx.keyFolders))) return denyRsctFolderChange();
  const drive = /^[a-z]:/i.exec(place)?.[0].toLowerCase();
  const next = bases.flatMap((base) => {
    const moved = nextKeyBases(place, [base], ctx.keyFolders) ?? [];
    if (base === void 0 || drive === void 0) return moved;
    const here = /^[a-z]:/i.exec(base)?.[0].toLowerCase();
    return here === drive ? moved : here === void 0 ? [base, ...moved] : [base];
  });
  setKeyBases(ctx.folder, next.length > 0 ? [...new Set(next)] : void 0);
  return ALLOW;
}
var MAX_KEY_BASES = 64;
var RUNS_IN_THIS_SHELL = /* @__PURE__ */ new Set(["command", "builtin", "time", "&", "."]);
function setKeyBases(folder, bases) {
  if (bases === void 0 || bases.length > MAX_KEY_BASES) delete folder.keyBases;
  else folder.keyBases = bases;
}
function listsToScreen(args, dialect, command, ctx) {
  if (ctx.feeds === true || ctx.captured === true) return false;
  if (command.some((x) => x.kind === "word" && x.redirect === true && x.stdin !== true && x.side !== true && !isNullTarget(x.value))) return false;
  if (dialect !== "powershell") return true;
  return !(ctx.units[ctx.units.length - 1]?.words ?? "").includes("\n") && !args.some((a) => POWERSHELL_CAPTURE.test(a));
}
var POWERSHELL_CAPTURE = /^-(?:outv[a-z]*|ov|pi[a-z]*|pv)(?::|$)/i;
function denyHooksOff() {
  return deny2("a command that mentions disableAllHooks is refused: switching Claude Code hooks off is the developer's own edit");
}
function defaultAliasResolver(name, gitDir, cwd, timeoutMs) {
  const args = [...gitDir ? ["-C", gitDir] : [], "config", "--get", `alias.${name}`];
  const r = spawnGitSync(args, {
    cwd,
    encoding: "utf8",
    timeout: Math.max(1, Math.floor(timeoutMs)),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  if (r.error) return { error: r.error.message };
  if (r.status === 0) return { found: true, value: (r.stdout ?? "").trim() };
  if (r.status === 1) return { found: false };
  return { error: `git config exited ${r.status ?? r.signal}` };
}
function judgeCommand(text, options = {}) {
  if (Buffer.byteLength(text, "utf8") > MAX_COMMAND_BYTES) {
    return deny2(`a command over ${MAX_COMMAND_BYTES / 1024} KiB is refused: the guard cannot judge it in time. Write long text to a file with the Write tool and run a short command`);
  }
  const now = options.now ?? Date.now;
  const start = now();
  const ctx = {
    depth: 0,
    aliasDepth: 0,
    cwd: options.cwd,
    resolveAlias: options.resolveAlias ?? defaultAliasResolver,
    deadline: start + (options.aliasBudgetMs ?? DEFAULT_ALIAS_BUDGET_MS),
    workDeadline: start + (options.workBudgetMs ?? WORK_BUDGET_MS),
    now,
    folder: { start: options.cwd, current: options.cwd, stack: [] },
    unit: { wrote: /* @__PURE__ */ new Set(), wroteUnknown: false },
    pkg: {
      read: options.readPackage ?? defaultPackageReader,
      list: options.listPackages ?? defaultPackageLister,
      memo: /* @__PURE__ */ new Map(),
      lists: /* @__PURE__ */ new Map(),
      bytes: Buffer.byteLength(text, "utf8"),
      readBytes: 0,
      running: [],
      ids: /* @__PURE__ */ new Map(),
      idsOf: /* @__PURE__ */ new WeakMap()
    },
    database: options.database ?? false,
    databaseTestGuard: options.databaseTestGuard ?? true,
    units: [],
    late: { verdict: null },
    platform: options.platform ?? process.platform,
    hostDialect: options.dialect ?? "bash",
    keyFolders: keyFolders(options.homes ?? defaultKeyHomes(), options.platform ?? process.platform)
  };
  let v;
  try {
    v = judgeText(text, options.dialect ?? "bash", ctx);
  } catch (err) {
    if (err instanceof RangeError && /call stack/i.test(err.message)) return deny2("the command nests shells, substitutions or parentheses too deeply to be read; write it out plainly");
    throw err;
  }
  return isDeny(v) ? v : ctx.late.verdict ?? ALLOW;
}
var NO_PROGRAM = /* @__PURE__ */ new Set(["for", "done", "fi", "true", ":", "pwd", "exit"]);
function commandOnlyReads(text, dialect, depth = 0) {
  if (depth > MAX_DEPTH) return false;
  const lexed = lex(text, dialect);
  if (!lexed.nested.every((n) => commandOnlyReads(n.text, n.dialect, depth + 1))) return false;
  const moves = dialect === "powershell" ? POWERSHELL_FOLDER_CHANGES : BASH_FOLDER_CHANGES;
  return splitCommands(lexed.tokens).every((command) => {
    if (command.tokens.some((t) => t.kind === "word" && t.redirect === true && t.stdin !== true && !isNullTarget(t.value))) return false;
    const program2 = wordsOf(command.tokens).find((w) => !SHELL_KEYWORDS.has(w.value) && !(dialect === "bash" && ASSIGNED.test(w.value)));
    if (program2 === void 0) return true;
    const name = programName(program2.value);
    return READ_ONLY_PROGRAMS.has(name) || moves.has(name) || NO_PROGRAM.has(name);
  });
}
function denySlow() {
  return deny2(DENY_SLOW);
}

// src/lib/terminal-guard-hook.ts
var TERMINAL_TOOLS = /* @__PURE__ */ new Map([
  ["Bash", "bash"],
  ["Monitor", "bash"],
  ["PowerShell", "powershell"]
]);
var PREFIX = "[rsct] Terminal command blocked";
function refuse2(reason) {
  return { exitCode: 2, message: `${PREFIX}: ${reason}.` };
}
function decideTerminal(rawStdin, env, cwd, judge = {}) {
  try {
    let payload;
    try {
      payload = JSON.parse(rawStdin);
    } catch {
      return refuse2("the guard could not read the tool call it was given, so nothing ran");
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return refuse2("the guard could not read the tool call it was given, so nothing ran");
    }
    const p = payload;
    if (typeof p.tool_name !== "string") return refuse2("the tool call names no tool, so nothing ran");
    const dialect = TERMINAL_TOOLS.get(p.tool_name);
    if (dialect === void 0) return { exitCode: 0, message: null };
    const input = p.tool_input && typeof p.tool_input === "object" ? p.tool_input : {};
    const command = input.command;
    if (typeof command !== "string") {
      if (p.tool_name === "Monitor" && input.ws !== void 0) return { exitCode: 0, message: null };
      return refuse2(`the ${p.tool_name} call carries no command text the guard can read, so nothing ran`);
    }
    const callCwd = typeof p.cwd === "string" && p.cwd.length > 0 ? p.cwd : env.CLAUDE_PROJECT_DIR ?? cwd;
    const switches = readDatabaseSwitches(env.CLAUDE_PROJECT_DIR ?? callCwd);
    const verdict = judgeCommand(command, {
      ...judge,
      dialect,
      cwd: callCwd,
      database: switches.database,
      databaseTestGuard: switches.test,
      homes: defaultKeyHomes(env)
    });
    if (verdict.verdict === "deny") return refuse2(verdict.reason);
    if (!namesClaudeMemory(command, callCwd, p.transcript_path) || commandOnlyReads(command, dialect)) return { exitCode: 0, message: null };
    return askBeforeMemoryCommand(command, env.CLAUDE_PROJECT_DIR ?? callCwd, { mode: p.permission_mode, transcript: p.transcript_path }) ?? { exitCode: 0, message: null };
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return {
      exitCode: 2,
      message: `${PREFIX}: the terminal guard failed (${why}), so nothing ran. STOP and tell the developer: they can run the command in their own terminal. If every command is refused, they repair the guard: in their own editor, remove the entry that runs terminal-guard.js from .claude/settings.json or .claude/settings.local.json, then run /rsct-setup again.`
    };
  }
}

// src/scripts/terminal-guard.ts
function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}
var decision = decideTerminal(readStdin(), process.env, process.cwd());
if (decision.ask !== void 0) writeSync(1, `${askOutput(decision.ask)}
`);
if (decision.message) process.stderr.write(`${decision.message}
`);
process.exit(decision.exitCode);
//# sourceMappingURL=terminal-guard.js.map
//# sourceMappingURL=terminal-guard.js.map