import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, existsSync, writeFileSync, chmodSync, readFileSync, readdirSync, statSync, symlinkSync, lstatSync, copyFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, delimiter } from 'node:path'
import { bashAvailable, repoRoot } from './lib/bash-lint.js'
import { bashBin } from './lib/resolve-bash.js'
import { overlayEnv } from './lib/env.js'

const BASH = bashAvailable()

const THIS_IS_WSL = process.platform === 'linux' && (() => {
  try {
    return /microsoft|wsl/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8'))
  } catch {
    return false
  }
})()
const ROOT = repoRoot(__dirname)
const INSTALL = resolve(ROOT, 'scripts', 'install.sh')
const UNINSTALL = resolve(ROOT, 'scripts', 'uninstall-framework.sh')
const LIB = resolve(ROOT, 'scripts', 'rsct-lib.sh')

const RUNTIME_DIRS = ['prompts', 'rules', 'doc-templates', 'memory-templates', 'universe-templates']
const COMMANDS = ['rsct-setup', 'rsct-universe', 'rsct-uninstall', 'rsct-clean-code']
const LEGACY_COMMANDS = ['rsct-init-universe', 'rsct-canonical-source']

const sandboxes: string[] = []
function newSandbox(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rsct-install-'))
  sandboxes.push(dir)
  return dir
}
afterEach(() => {
  while (sandboxes.length) {
    const d = sandboxes.pop()!
    try { rmSync(d, { recursive: true, force: true }) } catch {}
  }
})

interface RunOpts {
  env?: Record<string, string | undefined>
  path?: string
  exactPath?: string
  args?: string[]
  cwd?: string
  input?: string
  timeoutMs?: number
}

const inheritedPath = () =>
  Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? ''

function runScript(script: string, home: string, opts: RunOpts = {}): { ok: boolean; out: string } {
  const sandbox = home.replace(/\\/g, '/')
  const env = overlayEnv(process.env, {
    HOME: sandbox,
    USERPROFILE: sandbox,
    CLAUDE_CONFIG_DIR: sandbox,
    npm_config_prefix: `${sandbox}/npm-global`,
    RSCT_ASSUME_YES: '1',
    RSCT_SKIP_MCP: '1',
    ...opts.env,
    ...(opts.path ? { PATH: `${opts.path}${delimiter}${inheritedPath()}` } : {}),
    ...(opts.exactPath ? { PATH: opts.exactPath } : {}),
  })
  if (!env.RSCT_SKIP_MCP) {
    if (!opts.path && !opts.exactPath) {
      throw new Error(
        'runScript: RSCT_SKIP_MCP was cleared without a stub bin dir — refusing to run. ' +
          'The MCP branch would reach the REAL `npm` and `claude`. Pass `path: newStubBin()`.',
      )
    }
    for (const key of ['USERPROFILE', 'CLAUDE_CONFIG_DIR', 'npm_config_prefix'] as const) {
      if (!env[key] || !env[key]!.includes('rsct-install-')) {
        throw new Error(
          `runScript: ${key} does not point into a test sandbox (${env[key]}) — refusing to run. ` +
            'A real `claude` or `npm` would reach the developer\'s own machine.',
        )
      }
    }
  }
  try {
    const out = execFileSync(bashBin(), [script, ...(opts.args ?? [])], {
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      env,
      encoding: 'utf8',
      stdio: opts.input === undefined ? ['ignore', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
      ...(opts.input === undefined ? {} : { input: opts.input }),
      timeout: opts.timeoutMs ?? 45_000,
      killSignal: 'SIGKILL',
    })
    return { ok: true, out }
  } catch (e: unknown) {
    const err = e as { stdout?: string; stderr?: string; message?: string }
    return { ok: false, out: `${err.stdout ?? ''}\n${err.stderr ?? ''}\n${err.message ?? ''}` }
  }
}

const STUB_CLAUDE = [
  '#!/bin/sh',
  'CFG_DIR="${CLAUDE_CONFIG_DIR:-$HOME}"',
  'CFG="$CFG_DIR/.claude.json"',
  'echo "STUB-CLAUDE $*" >> "$CFG_DIR/stub-claude.log"',
  'if [ -n "$STUB_CLAUDE_FAIL" ]; then exit 1; fi',
  'if [ -n "$STUB_CLAUDE_LIE" ]; then exit 0; fi',
  'if [ -n "$STUB_CLAUDE_CORRUPT" ]; then printf "not json" > "$CFG"; exit 0; fi',
  'cat >/dev/null 2>&1 || true',
  'case "$1 $2 $3" in',
  '  "mcp add rsct")',
  "    node -e 'var fs=require(\"fs\");var p=process.argv[1];var j={};try{j=JSON.parse(fs.readFileSync(p,\"utf8\"))}catch(e){j={}}j.mcpServers=j.mcpServers||{};j.mcpServers.rsct={command:\"rsct-mcp\",args:[]};fs.writeFileSync(p,JSON.stringify(j,null,2))' \"$CFG\"",
  '    rc=$?',
  '    if [ -n "$STUB_CLAUDE_ACT_THEN_FAIL" ]; then exit 7; fi',
  '    exit $rc ;;',
  '  "mcp remove rsct")',
  "    node -e 'var fs=require(\"fs\");var p=process.argv[1];var j;try{j=JSON.parse(fs.readFileSync(p,\"utf8\"))}catch(e){process.exit(1)}if(!j.mcpServers||!j.mcpServers.rsct){process.exit(1)}delete j.mcpServers.rsct;fs.writeFileSync(p,JSON.stringify(j,null,2))' \"$CFG\"",
  '    rc=$?',
  '    if [ -n "$STUB_CLAUDE_ACT_THEN_FAIL" ]; then exit 7; fi',
  '    exit $rc ;;',
  'esac',
  'exit 0',
  '',
].join('\n')

const STUB_NPM = [
  '#!/bin/sh',
  'echo "STUB-NPM $* (cwd=$PWD)"',
  'if [ -n "$STUB_NPM_FAIL" ]; then exit 1; fi',
  'exit 0',
  '',
].join('\n')

const STUB_RSCT_MCP = [
  '#!/bin/sh',
  'echo "STUB-RSCT-MCP stdin=$(cat | wc -c | tr -d " ")" >> "$(dirname "$0")/rsct-mcp.log"',
  'if [ -n "$STUB_RSCT_MCP_FAIL" ]; then exit 1; fi',
  'exit 0',
  '',
].join('\n')
const STARTED_ONCE_WITH_NO_INPUT = 'STUB-RSCT-MCP stdin=0'

const STUB_REASON: Record<string, string> = {
  npm: 'A real `npm install -g .` would repoint the machine-global rsct-mcp.',
  claude: 'A real `claude mcp remove rsct --scope user` would de-register rsct on this machine.',
  'rsct-mcp': 'The scripts would resolve, and could start, the rsct-mcp installed on this machine.',
}

function newStubBin(opts: { realNpm?: boolean; withoutCommand?: boolean; withoutClaude?: boolean } = {}): string {
  const dir = newSandbox()
  const stubs: Record<string, string> = opts.realNpm
    ? { claude: STUB_CLAUDE }
    : {
        npm: STUB_NPM,
        ...(opts.withoutClaude ? {} : { claude: STUB_CLAUDE }),
        ...(opts.withoutCommand ? {} : { 'rsct-mcp': STUB_RSCT_MCP }),
      }
  for (const [bin, body] of Object.entries(stubs)) {
    writeFileSync(join(dir, bin), body)
    chmodSync(join(dir, bin), 0o755)
  }

  for (const bin of Object.keys(stubs)) {
    const resolved = execFileSync(bashBin(), ['-c', `command -v ${bin}`], {
      env: overlayEnv(process.env, { PATH: `${dir}${delimiter}${inheritedPath()}` }),
      encoding: 'utf8',
    }).trim()
    if (!resolved.includes('rsct-install-')) {
      throw new Error(
        `stub ${bin} did not win PATH resolution (got "${resolved}") — refusing to run. ` +
          STUB_REASON[bin] +
          ' Most likely cause: TMPDIR mounted noexec.',
      )
    }
  }
  return dir
}

function nodeOnlyDir(): string {
  const dir = newSandbox()
  const node = process.execPath.replace(/\\/g, '/')
  writeFileSync(join(dir, 'node'), `#!/bin/sh\nexec "${node}" "$@"\n`)
  chmodSync(join(dir, 'node'), 0o755)
  return dir
}

function coreToolsDirs(): string[] {
  if (process.platform !== 'win32') return ['/usr/bin', '/bin']
  return [execFileSync(bashBin(), ['-c', 'cygpath -w /usr/bin'], { encoding: 'utf8' }).trim()]
}

function pathWithoutHostTools(stub: string, opts: { withoutNode?: boolean } = {}): string {
  const path = [stub, ...(opts.withoutNode ? [] : [nodeOnlyDir()]), ...coreToolsDirs()].join(delimiter)
  for (const bin of ['claude', 'rsct-mcp']) {
    const found = execFileSync(bashBin(), ['-c', `command -v ${bin} || true`], {
      env: overlayEnv(process.env, { PATH: path }),
      encoding: 'utf8',
    }).trim()
    if (found && !found.includes('rsct-install-')) {
      throw new Error(
        `a ${bin} outside the sandbox is reachable on the reduced PATH (${found}) — refusing to run. ` +
          STUB_REASON[bin],
      )
    }
  }
  return path
}

const stubMcpLog = (stub: string) => {
  const p = join(stub, 'rsct-mcp.log')
  return existsSync(p) ? readFileSync(p, 'utf8') : ''
}

function seedHostConfig(home: string, raw: string): void {
  writeFileSync(join(home, '.claude.json'), raw, 'utf8')
}
const hostConfigRaw = (home: string) => readFileSync(join(home, '.claude.json'), 'utf8')
const hostConfig = (home: string) => JSON.parse(hostConfigRaw(home)) as {
  mcpServers?: Record<string, unknown>
  projects?: Record<string, { enabledMcpjsonServers?: string[] }>
}
const USER_ENTRY = '{\n  "mcpServers": {\n    "rsct": {\n      "command": "rsct-mcp",\n      "args": []\n    }\n  }\n}\n'
function stubClaudeLog(home: string): string {
  const p = join(home, 'stub-claude.log')
  return existsSync(p) ? readFileSync(p, 'utf8') : ''
}

function expectMenuRan(out: string, expectedDefault: string): void {
  expect(out, out).toMatch(new RegExp(`Choice \\[1/2\\] \\(default: ${expectedDefault}\\)`))
  expect(out, out).not.toMatch(/\[3\] Skip/)
  expect(out, out).toMatch(/STUB-NPM install -g \./)
  expect(out).not.toMatch(/Skipping rsct-mcp companion/)
  expect(out).not.toMatch(/rsct-mcp install failed/)
}

function seedScope(home: string, raw: string): void {
  mkdirSync(rsctHome(home), { recursive: true })
  writeFileSync(join(rsctHome(home), 'mcp-scope'), raw)
}

const readScope = (home: string) =>
  readFileSync(join(rsctHome(home), 'mcp-scope'), 'utf8').replace(/\r/g, '').trim()

const rsctHome = (home: string) => join(home, '.rsct')
const commandsDir = (home: string) => join(home, '.claude', 'commands')

describe.skipIf(!BASH || THIS_IS_WSL)('scripts/install.sh + uninstall-framework.sh — sandbox smoke (T0.b)', () => {
  it('install populates ~/.rsct and registers the slash commands', () => {
    const home = newSandbox()
    const r = runScript(INSTALL, home)
    expect(r.ok, r.out).toBe(true)

    for (const d of RUNTIME_DIRS) {
      expect(existsSync(join(rsctHome(home), d)), `missing ~/.rsct/${d}`).toBe(true)
    }
    expect(existsSync(join(rsctHome(home), 'VERSION'))).toBe(true)
    expect(existsSync(join(rsctHome(home), 'VERSION-CODE'))).toBe(true)
    const installedVersion = readFileSync(join(rsctHome(home), 'VERSION'), 'utf8').replace(/\r/g, '').trim()
    const sourceVersion = readFileSync(join(ROOT, 'VERSION'), 'utf8').replace(/\r/g, '').trim()
    expect(installedVersion, 'installed ~/.rsct/VERSION should equal source /VERSION').toBe(sourceVersion)
    const installedCodeVersion = readFileSync(join(rsctHome(home), 'VERSION-CODE'), 'utf8')
      .replace(/\r/g, '')
      .trim()
    const pkgVersion = JSON.parse(
      readFileSync(join(ROOT, 'mcp-server', 'package.json'), 'utf8'),
    ).version as string
    expect(
      installedCodeVersion,
      'installed ~/.rsct/VERSION-CODE should be the rsct-mcp code version, not prose from version.ts',
    ).toBe(pkgVersion)
    expect(existsSync(join(rsctHome(home), 'prompts', '01-setup.md'))).toBe(true)
    for (const c of COMMANDS) {
      expect(existsSync(join(commandsDir(home), `${c}.md`)), `missing command ${c}.md`).toBe(true)
    }
    for (const c of LEGACY_COMMANDS) {
      expect(existsSync(join(commandsDir(home), `${c}.md`)), `legacy ${c}.md should be absent`).toBe(false)
    }
    expect(r.out).toMatch(/Skipping rsct-mcp companion/)
  }, 60_000)

  it('re-run is non-destructive (UPDATE path, no duplication/corruption)', () => {
    const home = newSandbox()
    expect(runScript(INSTALL, home).ok).toBe(true)
    const second = runScript(INSTALL, home)
    expect(second.ok, second.out).toBe(true)
    expect(second.out).toMatch(/Existing/)
    for (const c of COMMANDS) {
      expect(existsSync(join(commandsDir(home), `${c}.md`))).toBe(true)
    }
    expect(existsSync(join(rsctHome(home), 'prompts', '01-setup.md'))).toBe(true)
  }, 90_000)

  it('fresh install reports the code axis as none, not as a broken marker', () => {
    const home = newSandbox()
    const r = runScript(INSTALL, home)
    expect(r.ok, r.out).toBe(true)
    expect(r.out).toMatch(/Existing code\s*: none \(fresh install\)/)
    expect(r.out).not.toMatch(/unreadable/)
  }, 60_000)

  it('a real code-version bump is reported as drift, not as "same"', () => {
    const home = newSandbox()
    expect(runScript(INSTALL, home).ok).toBe(true)
    writeFileSync(join(rsctHome(home), 'VERSION-CODE'), '0.0.1\n', 'utf8')
    const r = runScript(INSTALL, home)
    expect(r.ok, r.out).toBe(true)
    const pkgVersion = JSON.parse(
      readFileSync(join(ROOT, 'mcp-server', 'package.json'), 'utf8'),
    ).version as string
    expect(r.out).toMatch(new RegExp(`Existing code\\s*: 0\\.0\\.1 → ${pkgVersion.replace(/\./g, '\\.')} \\(drift detected`))
  }, 90_000)

  it('a pre-#44 marker holding version.ts prose reports unreadable, not drift', () => {
    const home = newSandbox()
    expect(runScript(INSTALL, home).ok).toBe(true)
    writeFileSync(
      join(rsctHome(home), 'VERSION-CODE'),
      ' * The rsct-mcp server version (CODE axis) — the bundled `RSCT_MCP_VERSION` literal\n',
      'utf8',
    )
    const r = runScript(INSTALL, home)
    expect(r.ok, r.out).toBe(true)
    expect(r.out).toMatch(/Existing code\s*: unreadable/)
    expect(r.out).not.toMatch(/the bundled/)
    const healed = readFileSync(join(rsctHome(home), 'VERSION-CODE'), 'utf8').trim()
    expect(healed).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+$/)
  }, 90_000)

  it('a CRLF marker does not fabricate drift (only provable on Linux/macOS)', () => {
    const home = newSandbox()
    expect(runScript(INSTALL, home).ok).toBe(true)
    const current = readFileSync(join(rsctHome(home), 'VERSION-CODE'), 'utf8').trim()
    writeFileSync(join(rsctHome(home), 'VERSION-CODE'), `${current}\r\n`, 'utf8')
    const r = runScript(INSTALL, home)
    expect(r.ok, r.out).toBe(true)
    expect(r.out).toMatch(/Existing code\s*: .*\(same — refresh only\)/)
  }, 90_000)

  it('uninstall scrubs ~/.rsct and the slash commands', () => {
    const home = newSandbox()
    expect(runScript(INSTALL, home).ok).toBe(true)
    const u = runScript(UNINSTALL, home)
    expect(u.ok, u.out).toBe(true)
    expect(existsSync(rsctHome(home)), '~/.rsct should be gone').toBe(false)
    for (const c of COMMANDS) {
      expect(existsSync(join(commandsDir(home), `${c}.md`)), `${c}.md should be gone`).toBe(false)
    }
  }, 60_000)
})

const OSRELEASE_CHECK = /grep -qiE "([^"]+)" \/proc\/sys\/kernel\/osrelease/

describe.skipIf(!BASH)('install/uninstall WSL detection reads osrelease the same way (#110)', () => {
  for (const script of [INSTALL, UNINSTALL]) {
    const name = script.replace(/\\/g, '/').split('/').pop()!
    const pattern = readFileSync(script, 'utf8').match(OSRELEASE_CHECK)?.[1] ?? ''
    const matches = (osrelease: string): boolean => {
      try {
        execFileSync(bashBin(), ['-c', 'printf "%s\\n" "$2" | grep -qiE "$1"', '_', pattern, osrelease], { stdio: 'ignore' })
        return true
      } catch {
        return false
      }
    }
    it(`${name}: matches a WSL2 and a WSL1 osrelease, not a plain Linux one`, () => {
      expect(pattern, `${name} must read /proc/sys/kernel/osrelease with grep -qiE`).not.toBe('')
      expect(matches('5.15.0-microsoft-standard-WSL2')).toBe(true)
      expect(matches('4.4.0-19041-Microsoft')).toBe(true)
      expect(matches('6.5.0-generic')).toBe(false)
      expect(matches('5.10.0-21-amd64')).toBe(false)
    })
  }

  it.skipIf(THIS_IS_WSL)('--wsl outside WSL stops both scripts before anything is written or removed', () => {
    const home = newSandbox()
    const installed = runScript(INSTALL, home, { args: ['--wsl'] })
    expect(installed.ok, installed.out).toBe(false)
    expect(installed.out, installed.out).toMatch(/--wsl was given, but this is not WSL/)
    expect(present(rsctHome(home))).toBe(false)
    expect(present(commandsDir(home))).toBe(false)

    expect(runScript(INSTALL, home).ok).toBe(true)
    const removed = runScript(UNINSTALL, home, { args: ['--wsl'] })
    expect(removed.ok, removed.out).toBe(false)
    expect(removed.out, removed.out).toMatch(/--wsl was given, but this is not WSL/)
    expect(present(join(rsctHome(home), 'prompts', '01-setup.md'))).toBe(true)
  }, 90_000)

  it('the PATH rebuild comes before the first node, npm or claude call in both scripts', () => {
    const CALL = /(^|[;&|(`!{]|\$\(|\b(if|elif|then|else|do|while|until|exec|env|nohup|command)\s|\b\w+=\S*\s)\s*"?(node|npm|claude)"?(\s|\)|$)|rsct_host_config|command -v (node|npm|claude)\b/
    for (const script of [INSTALL, UNINSTALL]) {
      const lines = readFileSync(script, 'utf8').replace(/\r/g, '').split('\n')
      const rebuild = lines.findIndex((line) => /^\s*PATH=\$\(rsct_linux_path "\$PATH"\)$/.test(line))
      const firstCall = lines.findIndex(
        (line) => (!/^\s*echo /.test(line) || /\$\(\s*(node|npm|claude)\b/.test(line)) && CALL.test(line),
      )
      expect(rebuild, `${script}: no PATH rebuild`).toBeGreaterThan(-1)
      expect(firstCall, `${script}: no node/npm/claude call found — the check would pass vacuously`).toBeGreaterThan(-1)
      expect(rebuild, `${script}: line ${firstCall + 1} runs before the PATH rebuild`).toBeLessThan(firstCall)
    }
  })
})

describe.runIf(BASH && THIS_IS_WSL)('inside WSL both scripts refuse to run without --wsl (ADR-032); the sandbox tests that need them to run are skipped here and run on Linux, macOS and Windows', () => {
  const everything = (dir: string): string[] => (readdirSync(dir, { recursive: true }) as string[]).sort()

  it('the installer refuses without --wsl and writes nothing', () => {
    const home = newSandbox()
    const r = runScript(INSTALL, home)
    expect(r.ok, r.out).toBe(false)
    expect(r.out, r.out).toMatch(/This script is running under WSL/)
    expect(r.out, r.out).toMatch(/bash scripts\/install\.sh --wsl/)
    expect(everything(home)).toEqual([])
  }, 60_000)

  it('the uninstaller refuses without --wsl and removes nothing', () => {
    const home = newSandbox()
    seedFramework(home)
    const before = everything(home)
    const r = runScript(UNINSTALL, home)
    expect(r.ok, r.out).toBe(false)
    expect(r.out, r.out).toMatch(/This script is running under WSL/)
    expect(r.out, r.out).toMatch(/bash scripts\/uninstall-framework\.sh --wsl/)
    expect(everything(home)).toEqual(before)
  }, 60_000)
})

const WSL_SIM_REQUIRED = process.env.RSCT_REQUIRE_WSL_SIM === '1'
const WINDOWS_HOME = '/mnt/c/Users/u'
const WINDOWS_BIN = `${WINDOWS_HOME}/bin`

const FAKE_WSLPATH = String.raw`#!/bin/sh
[ "$1" = "-w" ] || { echo "wslpath stub: only -w" >&2; exit 2; }
case "$2" in
  /mnt/[a-z]/*|/mnt/[a-z])
    d=$(printf '%s' "$2" | cut -c6 | tr 'a-z' 'A-Z')
    rest=$(printf '%s' "$2" | cut -c7- | tr '/' '\\')
    [ -n "$rest" ] || rest='\'
    printf '%s:%s\n' "$d" "$rest" ;;
  /*) printf '\\\\wsl.localhost\\Ubuntu%s\n' "$(printf '%s' "$2" | tr '/' '\\')" ;;
  *) exit 1 ;;
esac
`

const WSL_NAMESPACE = String.raw`set -e
sim=$1 with_wslpath=$2 windows_tools=$3 uid=$4 gid=$5
shift 5
mount --bind "$sim/osrelease" /proc/sys/kernel/osrelease
if [ "$with_wslpath" = 1 ]; then mount -t overlay overlay -o "lowerdir=$sim/usr-bin:/usr/bin" /usr/bin; fi
mount -t tmpfs tmpfs /mnt
mkdir -p /mnt/c/Users/u/bin
for tool in $windows_tools; do
  printf '#!/bin/sh\nexit 0\n' > "/mnt/c/Users/u/bin/$tool"
  chmod 755 "/mnt/c/Users/u/bin/$tool"
done
set +e
unshare --map-user="$uid" --map-group="$gid" env -i "$@"
rc=$?
echo "@@windows-side $(find /mnt/c -mindepth 1 | grep -cvxE '/mnt/c/Users|/mnt/c/Users/u|/mnt/c/Users/u/bin(/.*)?')"
exit $rc
`

function simulatedWsl(): string {
  const sim = newSandbox()
  writeFileSync(join(sim, 'osrelease'), '6.6.87.2-microsoft-standard-WSL2\n')
  mkdirSync(join(sim, 'usr-bin'))
  writeFileSync(join(sim, 'usr-bin', 'wslpath'), FAKE_WSLPATH)
  chmodSync(join(sim, 'usr-bin', 'wslpath'), 0o755)
  return sim
}

function namespaceArgs(sim: string, withWslpath: boolean, windowsTools: string[]): string[] {
  return ['-r', '-m', '--propagation', 'private', 'bash', '-c', WSL_NAMESPACE, 'wsl-sim', sim, withWslpath ? '1' : '0', windowsTools.join(' '), String(process.getuid?.()), String(process.getgid?.())]
}

function wslSimulation(): { ok: boolean; why: string } {
  if (process.platform !== 'linux') return { ok: false, why: `the simulated WSL needs Linux, and this is ${process.platform}` }
  if (THIS_IS_WSL) return { ok: false, why: 'this is a real WSL, where the refusal tests above run instead' }
  for (const [what, path] of [['repository', ROOT], ['temporary folder', tmpdir()]] as const) {
    if (path === '/mnt' || path.startsWith('/mnt/')) return { ok: false, why: `the ${what} is under /mnt/, which the simulation covers with an empty tmpfs` }
  }
  const sim = simulatedWsl()
  try {
    const r = spawnSync('unshare', [...namespaceArgs(sim, true, []), 'PATH=/usr/bin:/bin', 'sh', '-c', 'test -x /usr/bin/wslpath && grep -qi microsoft /proc/sys/kernel/osrelease'], { encoding: 'utf8', timeout: 30_000 })
    if (r.status === 0) return { ok: true, why: '' }
    return { ok: false, why: `the namespace did not open (status ${r.status}${r.error ? `, ${r.error.message}` : ''}): ${r.stderr ?? ''}` }
  } finally {
    rmSync(sim, { recursive: true, force: true })
  }
}

const WSL_SIM = BASH ? wslSimulation() : { ok: false, why: 'no bash' }

function runInWsl(
  script: string,
  home: string,
  opts: { path: string; args?: string[]; wslpath?: boolean; windowsTools?: string[]; env?: Record<string, string> },
): { ok: boolean; out: string; windowsSide: string } {
  const vars: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: home,
    npm_config_prefix: `${home}/npm-global`,
    RSCT_ASSUME_YES: '1',
    RSCT_SKIP_MCP: '1',
    RSCT_UPDATE_CHECK: 'off',
    TERM: 'dumb',
    TMPDIR: tmpdir(),
    PATH: opts.path,
    ...opts.env,
  }
  const assignments = Object.entries(vars).filter(([, value]) => value !== '').map(([key, value]) => `${key}=${value}`)
  const r = spawnSync(
    'unshare',
    [...namespaceArgs(simulatedWsl(), opts.wslpath ?? true, opts.windowsTools ?? []), ...assignments, 'bash', script, '--wsl', ...(opts.args ?? [])],
    { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' },
  )
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}`
  return { ok: r.status === 0, out, windowsSide: /@@windows-side (\d+)/.exec(out)?.[1] ?? 'not reported' }
}

function stubDir(stubs: Record<string, string>): string {
  const dir = newSandbox()
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(dir, name), body)
    chmodSync(join(dir, name), 0o755)
  }
  return dir
}

const STUB_NPM_WITH_PREFIX = STUB_NPM.replace('#!/bin/sh\n', '#!/bin/sh\nif [ "$1 $2" = "prefix -g" ]; then printf "%s\\n" "$npm_config_prefix"; exit 0; fi\n')
const SOURCE_VERSION = readFileSync(join(ROOT, 'VERSION'), 'utf8').replace(/\r/g, '').trim()
const allUnder = (dir: string): string[] => (existsSync(dir) ? (readdirSync(dir, { recursive: true }) as string[]).sort() : [])

describe.runIf(BASH && (WSL_SIM.ok || WSL_SIM_REQUIRED))('--wsl inside a simulated WSL: a WSL osrelease, a wslpath stub and an empty C: drive in a Linux namespace (#145)', () => {
  it('opens the simulated WSL, and fails here instead of skipping when RSCT_REQUIRE_WSL_SIM=1', () => {
    expect(WSL_SIM.ok, `control: RSCT_REQUIRE_WSL_SIM=1, but ${WSL_SIM.why}`).toBe(true)
  })

  it.runIf(WSL_SIM.ok)('install --wsl fills ~/.rsct and the commands on the Linux side and names the --wsl uninstaller', () => {
    const home = newSandbox()
    const stub = stubDir({ claude: STUB_CLAUDE })
    const r = runInWsl(INSTALL, home, { path: pathWithoutHostTools(stub) })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toContain(`Install target   : ${home}/.rsct`)
    expect(r.out, r.out).toContain(`Installed RSCT v${SOURCE_VERSION}`)
    expect(r.out, `mutation: the closing uninstall line loses --wsl\n${r.out}`).toContain(`bash "${ROOT}/scripts/uninstall-framework.sh" --wsl`)
    for (const d of RUNTIME_DIRS) expect(existsSync(join(rsctHome(home), d)), `missing ~/.rsct/${d}`).toBe(true)
    for (const c of COMMANDS) expect(existsSync(join(commandsDir(home), `${c}.md`)), `missing command ${c}.md`).toBe(true)
    expect(r.windowsSide, 'mutation: an install --wsl that writes to the Windows side').toBe('0')
  }, 90_000)

  it.runIf(WSL_SIM.ok)('a second install --wsl updates in place and keeps the commands', () => {
    const home = newSandbox()
    const stub = stubDir({ claude: STUB_CLAUDE })
    expect(runInWsl(INSTALL, home, { path: pathWithoutHostTools(stub) }).ok).toBe(true)
    const second = runInWsl(INSTALL, home, { path: pathWithoutHostTools(stub) })
    expect(second.ok, second.out).toBe(true)
    expect(second.out, `mutation: the update read as a fresh install\n${second.out}`).toMatch(/Existing protocol: (?!none)/)
    for (const c of COMMANDS) expect(existsSync(join(commandsDir(home), `${c}.md`)), `missing command ${c}.md after the update`).toBe(true)
    expect(readFileSync(join(rsctHome(home), 'VERSION'), 'utf8').trim()).toBe(SOURCE_VERSION)
    expect(second.windowsSide, 'mutation: an update --wsl that writes to the Windows side').toBe('0')
  }, 120_000)

  it.runIf(WSL_SIM.ok)('uninstall --wsl removes ~/.rsct and the commands, and its hints name the Linux claude by path', () => {
    const home = newSandbox()
    const stub = stubDir({ claude: STUB_CLAUDE })
    expect(runInWsl(INSTALL, home, { path: pathWithoutHostTools(stub) }).ok).toBe(true)
    const u = runInWsl(UNINSTALL, home, { path: pathWithoutHostTools(stub) })
    expect(u.ok, u.out).toBe(true)
    expect(u.out, u.out).toContain('Done. RSCT framework removed from this machine.')
    expect(u.out, `mutation: the hint names a bare claude, which inside WSL may be the Windows one\n${u.out}`).toContain(`"${stub}/claude" mcp remove rsct --scope project`)
    expect(present(rsctHome(home)), '~/.rsct should be gone').toBe(false)
    for (const c of COMMANDS) expect(existsSync(join(commandsDir(home), `${c}.md`)), `${c}.md should be gone`).toBe(false)
    expect(u.windowsSide, 'mutation: an uninstall --wsl that writes to the Windows side').toBe('0')
  }, 120_000)

  const refusals: Array<{ name: string; run: () => { home: string; r: ReturnType<typeof runInWsl> }; says: string[]; mutation: string }> = [
    {
      name: 'without wslpath',
      run: () => {
        const home = newSandbox()
        return { home, r: runInWsl(INSTALL, home, { path: pathWithoutHostTools(stubDir({ claude: STUB_CLAUDE })), wslpath: false }) }
      },
      says: ['ERROR: --wsl needs /usr/bin/wslpath to tell Windows programs from Linux ones,', 'Nothing was written.'],
      mutation: 'the wslpath check removed',
    },
    {
      name: 'with claude only on the Windows side',
      run: () => {
        const home = newSandbox()
        return { home, r: runInWsl(INSTALL, home, { path: `${WINDOWS_BIN}:${pathWithoutHostTools(stubDir({}))}`, windowsTools: ['claude'] }) }
      },
      says: ["ERROR: --wsl: no Claude Code CLI ('claude') was found inside WSL.", `The 'claude' on PATH is the Windows one: ${WINDOWS_BIN}/claude`],
      mutation: 'the PATH rebuild keeps the /mnt/ folders',
    },
    {
      name: 'with a Windows program named claude on the Linux side',
      run: () => {
        const home = newSandbox()
        const stub = stubDir({ claude: 'MZ\u0090\u0000stub' })
        return { home, r: runInWsl(INSTALL, home, { path: pathWithoutHostTools(stub) }) }
      },
      says: ["is a Windows program, or could not be checked.", 'Nothing was written.'],
      mutation: 'the MZ check removed',
    },
    {
      name: 'with the home folder on the Windows side',
      run: () => ({ home: WINDOWS_HOME, r: runInWsl(INSTALL, WINDOWS_HOME, { path: pathWithoutHostTools(stubDir({ claude: STUB_CLAUDE })) }) }),
      says: [`ERROR: --wsl: ${WINDOWS_HOME}/.rsct is not on WSL's Linux side, or could not be checked.`, 'Nothing was written.'],
      mutation: 'the destination check removed',
    },
  ]

  for (const refusal of refusals) {
    it.runIf(WSL_SIM.ok)(`install --wsl refuses ${refusal.name} and writes nothing`, () => {
      const { home, r } = refusal.run()
      expect(r.ok, r.out).toBe(false)
      for (const line of refusal.says) expect(r.out, `mutation: ${refusal.mutation}\n${r.out}`).toContain(line)
      expect(r.windowsSide, `mutation: ${refusal.mutation}, so the Windows side is written\n${r.out}`).toBe('0')
      if (home !== WINDOWS_HOME) expect(allUnder(home), `mutation: ${refusal.mutation}, so the Linux home is written`).toEqual([])
    }, 90_000)
  }

  it.runIf(WSL_SIM.ok)('with the companion, install --wsl registers rsct through the Linux claude and uninstall --wsl removes it', () => {
    const home = newSandbox()
    const stub = stubDir({ claude: STUB_CLAUDE, npm: STUB_NPM_WITH_PREFIX, 'rsct-mcp': STUB_RSCT_MCP })
    const companion = { path: pathWithoutHostTools(stub), env: { RSCT_SKIP_MCP: '' } }
    const r = runInWsl(INSTALL, home, companion)
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '1')
    expect(stubClaudeLog(home), 'mutation: the companion branch skips the registration under --wsl').toMatch(/STUB-CLAUDE mcp add rsct/)
    expect(hostConfig(home).mcpServers?.rsct, 'mutation: the registration lands outside the WSL home').toBeDefined()
    expect(readScope(home)).toBe('user')
    expect(r.windowsSide, 'mutation: the companion writes to the Windows side').toBe('0')

    const u = runInWsl(UNINSTALL, home, companion)
    expect(u.ok, u.out).toBe(true)
    expect(u.out, `mutation: the user-scope removal skipped under --wsl\n${u.out}`).toContain('✓ Unregistered rsct from Claude Code (user scope).')
    expect(hostConfig(home).mcpServers?.rsct, 'mutation: the registration left in place').toBeUndefined()
    expect(u.windowsSide, 'mutation: the companion uninstall writes to the Windows side').toBe('0')
  }, 180_000)

  it.runIf(WSL_SIM.ok)('with a Windows rsct-mcp ahead on PATH, install --wsl warns, names the Linux folder to put first, and registers nothing', () => {
    const home = newSandbox()
    const stub = stubDir({ claude: STUB_CLAUDE, npm: STUB_NPM_WITH_PREFIX, 'rsct-mcp': STUB_RSCT_MCP })
    const r = runInWsl(INSTALL, home, { path: `${WINDOWS_BIN}:${pathWithoutHostTools(stub)}`, windowsTools: ['rsct-mcp'], env: { RSCT_SKIP_MCP: '' } })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, `mutation: the Windows rsct-mcp goes unnoticed\n${r.out}`).toContain(`this shell 'rsct-mcp' still resolves to the Windows one: ${WINDOWS_BIN}/rsct-mcp`)
    expect(r.out, r.out).toContain(`Put ${stub} ahead of the /mnt/ folders on PATH,`)
    expect(r.out, r.out).toContain('→ Nothing was registered and the recorded scope is unchanged.')
    expect(stubClaudeLog(home), 'mutation: registered although Claude Code would start the Windows rsct-mcp').not.toMatch(/mcp add/)
    expect(r.windowsSide, 'mutation: the warning path writes to the Windows side').toBe('0')
  }, 120_000)
})

describe.skipIf(!BASH || THIS_IS_WSL)('uninstall plan-line wording under --skip-mcp (A4)', () => {
  it('reports a detected global rsct-mcp as left untouched, not "will ask separately"', () => {
    const home = newSandbox()
    seedFramework(home)
    const binDir = newSandbox()
    const fake = join(binDir, 'rsct-mcp')
    writeFileSync(fake, '#!/bin/sh\nexit 0\n')
    chmodSync(fake, 0o755)

    const { out } = runScript(UNINSTALL, home, { path: binDir })

    expect(out, out).toMatch(/global rsct-mcp at .*\(left untouched; --skip-mcp set\)/)
    expect(out).not.toMatch(/will ask separately/)
    expect(out).not.toMatch(/Removed global rsct-mcp/)
  }, 60_000)
})

describe.skipIf(!BASH || THIS_IS_WSL)('install.sh reads ~/.rsct/mcp-scope as the menu default (#71)', () => {
  const mcpEnv = (_home: string) => ({ RSCT_SKIP_MCP: undefined as string | undefined })

  it('keeps a recorded "project" on an unattended re-run', () => {
    const home = newSandbox()
    seedScope(home, 'project\n')
    const r = runScript(INSTALL, home, { env: mcpEnv(home), path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '2')
    expect(readScope(home)).toBe('project')
    expect(r.out).toMatch(/\(current: project/)
    expect(r.out).toMatch(/Project scope kept/)
  }, 60_000)

  it('keeps a recorded "user" — the arm a project/skip-only suite cannot see', () => {
    const home = newSandbox()
    seedScope(home, 'user\n')
    const r = runScript(INSTALL, home, { env: mcpEnv(home), path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '1')
    expect(readScope(home)).toBe('user')
    expect(r.out).toMatch(/\(current: user/)
    expect(r.out).not.toMatch(/unrecognized/)
  }, 60_000)

  it('announces an UNRECOGNIZED marker instead of promising to keep it', () => {
    const home = newSandbox()
    seedScope(home, ' project\n')
    const r = runScript(INSTALL, home, { env: mcpEnv(home), path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '1')
    expect(r.out).toMatch(/recorded scope unrecognized/)
    expect(r.out).not.toMatch(/press Enter to keep it/)
    expect(r.out).not.toMatch(/kept unless overridden/)
    expect(readScope(home)).toBe('user')
  }, 60_000)

  it('reads a legacy "skip" as the documented default [1] without acting on it', () => {
    const home = newSandbox()
    seedScope(home, 'skip\n')
    const r = runScript(INSTALL, home, { env: mcpEnv(home), path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '1')
    expect(r.out, r.out).toMatch(/'skip' is legacy/)
    expect(r.out).not.toMatch(/unrecognized/)
    expect(r.out).not.toMatch(/press Enter to keep it/)
    expect(stubClaudeLog(home), 'the CLI must not be invoked at all').not.toMatch(/mcp add/)
    expect(r.out).toMatch(/registering nothing/)
    expect(readScope(home)).toBe('skip')
  }, 60_000)

  it('still defaults a FRESH install to user scope', () => {
    const home = newSandbox()
    const r = runScript(INSTALL, home, { env: mcpEnv(home), path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '1')
    expect(readScope(home)).toBe('user')
    expect(r.out).not.toMatch(/press Enter to keep it/)
  }, 60_000)

  it('reads a marker whose value carries a CR', () => {
    const home = newSandbox()
    seedScope(home, 'pro\rject\n')
    const r = runScript(INSTALL, home, { env: mcpEnv(home), path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '2')
    expect(readScope(home)).toBe('project')
  }, 60_000)

  it('announces the replacement when a typo overwrites a recorded scope', () => {
    const home = newSandbox()
    seedScope(home, 'project\n')
    const r = runScript(INSTALL, home, {
      env: { ...mcpEnv(home), RSCT_ASSUME_YES: undefined },
      path: newStubBin(),
      input: 'y\n\nx\n',
    })
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '2')
    expect(r.out).toMatch(/REPLACING the recorded 'project'/)
    expect(readScope(home)).toBe('user')
  }, 60_000)

  it('keeps a recorded "project" when the dev just presses Enter', () => {
    const home = newSandbox()
    seedScope(home, 'project\n')
    const r = runScript(INSTALL, home, {
      env: { ...mcpEnv(home), RSCT_ASSUME_YES: undefined },
      path: newStubBin(),
      input: 'y\n\n\n',
    })
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '2')
    expect(readScope(home)).toBe('project')
  }, 60_000)
})

describe.skipIf(!BASH || THIS_IS_WSL)('install.sh makes the MCP scope choice EFFECTIVE (#73)', () => {
  const mcp = { RSCT_SKIP_MCP: undefined as string | undefined, RSCT_ASSUME_YES: undefined as string | undefined }
  const mcpYes = { RSCT_SKIP_MCP: undefined as string | undefined }
  const keys = (...rest: string[]) => `y\n\n${rest.join('\n')}\n`

  it('AC 1 — the menu renders exactly two options, and no [3] anywhere', () => {
    const home = newSandbox()
    const r = runScript(INSTALL, home, { env: mcpYes, path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    const start = r.out.indexOf('Register rsct-mcp with Claude Code now?')
    const end = r.out.indexOf('Choice [1/2]')
    expect(start, r.out).toBeGreaterThan(-1)
    expect(end, r.out).toBeGreaterThan(start)
    const menu = r.out.slice(start, end)
    const options = (menu.match(/^\s*\[\d\]/gm) ?? []).map((s) => s.trim())
    expect(options, 'exactly two options, numbered 1 and 2').toEqual(['[1]', '[2]'])
    expect(menu, 'no [3] may survive anywhere in the rendered menu').not.toMatch(/\[3\]/)
    expect(r.out, r.out).toMatch(/Choice \[1\/2\] \(default: 1\)/)
  }, 60_000)

  it('[2] + consent removes the user-scope entry and records project', () => {
    const home = newSandbox()
    seedScope(home, 'user\n')
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(INSTALL, home, { env: mcp, path: newStubBin(), input: keys('2', 'y') })
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '1')
    expect(r.out, r.out).toMatch(/affects EVERY project on this machine/)
    expect(stubClaudeLog(home), 'the CLI must own the removal').toMatch(/mcp remove rsct --scope user/)
    expect(hostConfig(home).mcpServers?.rsct, 'user-scope entry should be gone').toBeUndefined()
    expect(readScope(home)).toBe('project')
    expect(r.out).toMatch(/project scope is now effective/)
  }, 60_000)

  it('[2] + decline records user, never project, and removes nothing', () => {
    const home = newSandbox()
    seedScope(home, 'user\n')
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(INSTALL, home, { env: mcp, path: newStubBin(), input: keys('2', 'n') })
    expect(r.ok, r.out).toBe(true)
    expect(readScope(home), 'declining must not record project').toBe('user')
    expect(stubClaudeLog(home)).not.toMatch(/mcp remove/)
    expect(hostConfig(home).mcpServers?.rsct, 'entry must survive a decline').toBeDefined()
    expect(r.out).toMatch(/Kept the user-scope entry/)
  }, 60_000)

  it('[2] + consent but a LYING CLI records user, not project', () => {
    const home = newSandbox()
    seedScope(home, 'user\n')
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(INSTALL, home, {
      env: { ...mcp, STUB_CLAUDE_LIE: '1' },
      path: newStubBin(),
      input: keys('2', 'y'),
    })
    expect(r.ok, r.out).toBe(true)
    expect(stubClaudeLog(home), 'the CLI WAS called').toMatch(/mcp remove rsct --scope user/)
    expect(hostConfig(home).mcpServers?.rsct, 'the lie: nothing was removed').toBeDefined()
    expect(readScope(home), 'must record what is TRUE, not what the CLI claimed').toBe('user')
    expect(r.out).toMatch(/could not be removed \(or is still present\)/)
  }, 60_000)

  it('RSCT_ASSUME_YES never removes, and leaves the marker alone', () => {
    const home = newSandbox()
    seedScope(home, 'project\n')
    seedHostConfig(home, USER_ENTRY)
    const before = hostConfigRaw(home)
    const r = runScript(INSTALL, home, { env: mcpYes, path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '2')
    expect(hostConfigRaw(home), 'unattended runs must not touch the host config').toBe(before)
    expect(stubClaudeLog(home)).not.toMatch(/mcp remove/)
    expect(readScope(home)).toBe('project')
    expect(r.out).toMatch(/nothing was removed and the/)
    expect(r.out, r.out).toMatch(/Recorded scope left unchanged \(project\)/)
    expect(r.out, 'unattended must not take the project arm').not.toMatch(/Project scope (kept|selected)/)
    expect(r.out, 'no arm may leave SCOPE_EFFECTIVE unset').not.toMatch(/INTERNAL: no scope decision/)
  }, 60_000)

  it('never writes the host config itself — formatting canaries survive', () => {
    const home = newSandbox()
    seedScope(home, 'project\n')
    const canary = '{\n    "numStartups":9,\n    "projects": {\n        "/tmp/p":{"enabledMcpjsonServers":[]}\n    }\n}\n'
    seedHostConfig(home, canary)
    const r = runScript(INSTALL, home, { env: mcp, path: newStubBin(), input: keys('2') })
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '2')
    expect(r.out, r.out).toMatch(/Project scope (kept|selected)/)
    expect(readScope(home)).toBe('project')
    expect(hostConfigRaw(home), 'install.sh must never rewrite the host config').toBe(canary)
  }, 60_000)

  it('a headless run (no stdin, no RSCT_ASSUME_YES) still CANCELS', () => {
    const home = newSandbox()
    seedScope(home, 'project\n')
    const r = runScript(INSTALL, home, {
      env: { ...mcp, RSCT_SKIP_MCP: '1' },
      input: '',
    })
    expect(r.ok, `must NOT complete a full install headlessly:\n${r.out}`).toBe(false)
    expect(r.out, r.out).toMatch(/stdin closed with no answer — cancelling/)
    expect(r.out, r.out).not.toMatch(/Choice \[1\/2\]/)
    expect(r.out, r.out).not.toMatch(/MANUAL STEPS STILL REQUIRED/)
    expect(readScope(home), 'a cancelled run must not touch the marker').toBe('project')
  }, 60_000)

  it('the consent prompt alone survives EOF, and defaults to keeping the entry', () => {
    const home = newSandbox()
    seedScope(home, 'user\n')
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(INSTALL, home, { env: mcp, path: newStubBin(), input: keys('2') })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/stdin closed — taking the default/)
    expect(readScope(home)).toBe('user')
    expect(hostConfig(home).mcpServers?.rsct).toBeDefined()
  }, 60_000)

  it('a CLI that acts and then exits non-zero is believed by the PROBE, not the exit code', () => {
    const home = newSandbox()
    seedScope(home, 'user\n')
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(INSTALL, home, {
      env: { ...mcp, STUB_CLAUDE_ACT_THEN_FAIL: '1' },
      path: newStubBin(),
      input: keys('2', 'y'),
    })
    expect(r.ok, r.out).toBe(true)
    expect(stubClaudeLog(home)).toMatch(/mcp remove rsct --scope user/)
    expect(hostConfig(home).mcpServers?.rsct, 'the CLI really did remove it').toBeUndefined()
    expect(readScope(home), 'the probe saw it gone, so project scope IS effective').toBe('project')
  }, 60_000)

  it('[1] with a CLI that adds and then exits non-zero still records user', () => {
    const home = newSandbox()
    seedScope(home, 'project\n')
    const r = runScript(INSTALL, home, {
      env: { ...mcp, STUB_CLAUDE_ACT_THEN_FAIL: '1' },
      path: newStubBin(),
      input: keys('1'),
    })
    expect(r.ok, r.out).toBe(true)
    expect(hostConfig(home).mcpServers?.rsct, 'the CLI really did add it').toBeDefined()
    expect(readScope(home)).toBe('user')
    expect(r.out).not.toMatch(/is NOT registered at user scope/)
  }, 60_000)

  it('[1] over a recorded project scope says the marker is being replaced', () => {
    const home = newSandbox()
    seedScope(home, 'project\n')
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(INSTALL, home, { env: mcp, path: newStubBin(), input: keys('1') })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/Recorded scope changes 'project' → 'user'/)
    expect(readScope(home)).toBe('user')
  }, 60_000)

  it('reports a project that is registered but not approved, not just a missing .mcp.json', () => {
    const home = newSandbox()
    const registeredNotApproved = join(home, 'p-reg').replace(/\\/g, '/')
    const noMcpJson = join(home, 'p-none').replace(/\\/g, '/')
    const notRsct = join(home, 'p-other').replace(/\\/g, '/')
    for (const p of [registeredNotApproved, noMcpJson, notRsct]) {
      mkdirSync(p, { recursive: true })
      writeFileSync(join(p, '.rsct.json'), '{}\n')
    }
    writeFileSync(join(registeredNotApproved, '.mcp.json'), '{"mcpServers":{"rsct":{"command":"rsct-mcp","args":[]}}}\n')
    const working = join(home, 'p-ok').replace(/\\/g, '/')
    mkdirSync(join(working, '.claude'), { recursive: true })
    writeFileSync(join(working, '.rsct.json'), '{}\n')
    writeFileSync(join(working, '.mcp.json'), '{"mcpServers":{"rsct":{"command":"rsct-mcp","args":[]}}}\n')
    writeFileSync(join(working, '.claude', 'settings.local.json'), '{"enabledMcpjsonServers":["rsct"]}\n')
    rmSync(join(notRsct, '.rsct.json'))

    seedScope(home, 'project\n')
    seedHostConfig(home, JSON.stringify({
      projects: Object.fromEntries([registeredNotApproved, noMcpJson, notRsct, working].map((p) => [p, {}])),
    }, null, 2))
    const r = runScript(INSTALL, home, { env: mcp, path: newStubBin(), input: keys('2') })
    expect(r.ok, r.out).toBe(true)
    expectMenuRan(r.out, '2')
    expect(r.out, r.out).toMatch(/p-reg\s+\(registered, not approved\)/)
    expect(r.out, r.out).toMatch(/p-none\s+\(no \.mcp\.json\)/)
    expect(r.out, r.out).not.toMatch(/p-ok/)
    expect(r.out, r.out).not.toMatch(/p-other/)
  }, 60_000)

  it('[1] does not record user when registration did not land', () => {
    const home = newSandbox()
    seedScope(home, 'project\n')
    const r = runScript(INSTALL, home, {
      env: { ...mcp, STUB_CLAUDE_FAIL: '1' },
      path: newStubBin(),
      input: keys('1'),
    })
    expect(r.ok, r.out).toBe(true)
    expect(readScope(home), 'a failed add must not be recorded as user scope').toBe('project')
    expect(r.out).toMatch(/is NOT registered at user scope/)
  }, 60_000)

  it('[1] records user once the entry is verified present', () => {
    const home = newSandbox()
    seedScope(home, 'project\n')
    const r = runScript(INSTALL, home, { env: mcp, path: newStubBin(), input: keys('1') })
    expect(r.ok, r.out).toBe(true)
    expect(stubClaudeLog(home)).toMatch(/mcp add rsct rsct-mcp --scope user/)
    expect(hostConfig(home).mcpServers?.rsct).toBeDefined()
    expect(readScope(home)).toBe('user')
  }, 60_000)

  it('a `3` keypress is announced on a FRESH machine, not silently taken as [1]', () => {
    const home = newSandbox()
    const r = runScript(INSTALL, home, { env: mcp, path: newStubBin(), input: keys('3') })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/\[3\] Skip no longer exists/)
    expect(readScope(home)).toBe('user')
  }, 60_000)

  it('survives stdin running out at the second prompt', () => {
    const home = newSandbox()
    seedScope(home, 'user\n')
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(INSTALL, home, { env: mcp, path: newStubBin(), input: keys('2') })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/MANUAL STEPS STILL REQUIRED/)
    expect(readScope(home)).toBe('user')
    expect(hostConfig(home).mcpServers?.rsct).toBeDefined()
  }, 60_000)

  it('honours CLAUDE_CONFIG_DIR when it points somewhere other than HOME', () => {
    const home = newSandbox()
    const cfgDir = newSandbox()
    seedScope(home, 'user\n')
    seedHostConfig(cfgDir, USER_ENTRY)
    const r = runScript(INSTALL, home, {
      env: { ...mcp, CLAUDE_CONFIG_DIR: cfgDir.replace(/\\/g, '/') },
      path: newStubBin(),
      input: keys('2', 'y'),
    })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/affects EVERY project on this machine/)
    expect(hostConfig(cfgDir).mcpServers?.rsct).toBeUndefined()
    expect(readScope(home)).toBe('project')
  }, 60_000)
})

const mcpHome = (home: string) => join(rsctHome(home), 'mcp-server')

function linkCommandToCopy(stub: string, home: string): void {
  mkdirSync(join(stub, 'node_modules'), { recursive: true })
  symlinkSync(mcpHome(home), join(stub, 'node_modules', 'rsct-mcp'), 'junction')
}

interface SourceTree {
  install: string
  pkg: string
  dist: string
}

function writeTreePackage(tree: SourceTree, files: string[]): void {
  writeFileSync(
    tree.pkg,
    JSON.stringify({ name: 'rsct-mcp', version: '9.9.9', bin: { 'rsct-mcp': './dist/index.js' }, files }, null, 2),
  )
}

function newSourceTree(files: string[], marker: string, opts: { withoutLib?: boolean } = {}): SourceTree {
  const root = newSandbox()
  mkdirSync(join(root, 'scripts'))
  copyFileSync(INSTALL, join(root, 'scripts', 'install.sh'))
  if (!opts.withoutLib) copyFileSync(LIB, join(root, 'scripts', 'rsct-lib.sh'))
  writeFileSync(join(root, 'VERSION'), '9.9.9\n')
  for (const d of RUNTIME_DIRS) {
    mkdirSync(join(root, d))
    writeFileSync(join(root, d, 'placeholder.md'), 'x\n')
  }
  writeFileSync(join(root, 'prompts', '01-setup.md'), 'x\n')
  mkdirSync(join(root, 'mcp-server', 'dist'), { recursive: true })
  const tree: SourceTree = {
    install: join(root, 'scripts', 'install.sh'),
    pkg: join(root, 'mcp-server', 'package.json'),
    dist: join(root, 'mcp-server', 'dist', 'index.js'),
  }
  writeFileSync(tree.dist, `${marker}\n`)
  writeTreePackage(tree, files)
  return tree
}

function seedCompanion(home: string): void {
  mkdirSync(join(mcpHome(home), 'dist'), { recursive: true })
  writeFileSync(join(mcpHome(home), 'dist', 'index.js'), 'SEEDED\n')
  writeFileSync(join(mcpHome(home), 'package.json'), '{}\n')
}

function seedFramework(home: string): void {
  mkdirSync(join(rsctHome(home), 'prompts'), { recursive: true })
  writeFileSync(join(rsctHome(home), 'prompts', '01-setup.md'), 'x\n')
  writeFileSync(join(rsctHome(home), 'VERSION'), '9.9.9\n')
  writeFileSync(join(rsctHome(home), '.hidden'), 'x\n')
  writeFileSync(join(rsctHome(home), '..odd'), 'x\n')
}

function present(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

const FOREIGN_COMMAND = BASH
  ? execFileSync(bashBin(), ['-c', 'command -v rsct-mcp || true'], { env: process.env, encoding: 'utf8' }).trim()
  : ''

describe.skipIf(!BASH || THIS_IS_WSL)('install.sh runs the companion from a copy it owns (#74)', () => {
  const mcpYes = { RSCT_SKIP_MCP: undefined as string | undefined }
  const copiedDist = (home: string) => readFileSync(join(mcpHome(home), 'dist', 'index.js'), 'utf8')

  it('copies package.json plus the files entries, and runs npm from that copy', () => {
    const home = newSandbox()
    mkdirSync(mcpHome(home), { recursive: true })
    writeFileSync(join(mcpHome(home), 'STALE.txt'), 'stale\n')
    mkdirSync(`${mcpHome(home)}.new`)
    writeFileSync(join(`${mcpHome(home)}.new`, 'STALE.txt'), 'left by an interrupted run\n')
    writeFileSync(`${mcpHome(home)}.old`, 'a leftover that is not a folder\n')
    const r = runScript(INSTALL, home, { env: mcpYes, path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/STUB-NPM install -g \. --install-links=false \(cwd=[^)]*\.rsct\/mcp-server\)/)
    expect(r.out, r.out).toMatch(/bash "[^"]*scripts\/uninstall-framework\.sh"/)
    const shipped = JSON.parse(readFileSync(join(ROOT, 'mcp-server', 'package.json'), 'utf8')).files as string[]
    expect(readdirSync(mcpHome(home)).sort()).toEqual(['package.json', ...shipped].sort())
    expect(readdirSync(rsctHome(home)).filter((entry) => entry.startsWith('mcp-server'))).toEqual(['mcp-server'])
  }, 60_000)

  it('reports the command as installed only after it proved to be the copy and started', () => {
    const home = newSandbox()
    const stub = newStubBin()
    linkCommandToCopy(stub, home)
    const tree = newSourceTree(['dist'], 'V1')
    const r = runScript(tree.install, home, { env: mcpYes, path: stub })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/✓ rsct-mcp installed\. The command runs from \S*\.rsct\/mcp-server/)
    expect(stubMcpLog(stub).trim(), 'the command must be started exactly once').toBe(STARTED_ONCE_WITH_NO_INPUT)
    expectMenuRan(r.out, '1')
  }, 60_000)

  it('starts the command without handing it the answers still waiting on stdin', () => {
    const home = newSandbox()
    const stub = newStubBin()
    linkCommandToCopy(stub, home)
    const tree = newSourceTree(['dist'], 'V1')
    const r = runScript(tree.install, home, {
      env: { ...mcpYes, RSCT_ASSUME_YES: undefined },
      path: stub,
      input: 'y\n\n2\n',
    })
    expect(r.ok, r.out).toBe(true)
    expect(stubMcpLog(stub).trim(), 'the menu answer must not reach the command').toBe(STARTED_ONCE_WITH_NO_INPUT)
    expect(r.out, r.out).toMatch(/Project scope selected/)
  }, 60_000)

  it('says the command did not start when it is the copy and exits non-zero', () => {
    const home = newSandbox()
    const stub = newStubBin()
    linkCommandToCopy(stub, home)
    const tree = newSourceTree(['dist'], 'V1')
    const r = runScript(tree.install, home, { env: { ...mcpYes, STUB_RSCT_MCP_FAIL: '1' }, path: stub })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/installed at \S*\.rsct\/mcp-server but did not start/)
    expect(r.out).not.toMatch(/✓ rsct-mcp installed/)
    expect(stubMcpLog(stub).trim()).toBe(STARTED_ONCE_WITH_NO_INPUT)
    expectMenuRan(r.out, '1')
  }, 60_000)

  it('names a command that is not the copy, and never starts it', () => {
    const home = newSandbox()
    const stub = newStubBin()
    const tree = newSourceTree(['dist'], 'V1')
    const r = runScript(tree.install, home, { env: mcpYes, path: stub })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/could not be confirmed to run from that copy:\s+\S*rsct-mcp/)
    expect(r.out).not.toMatch(/✓ rsct-mcp installed/)
    expect(stubMcpLog(stub), 'a command that is not the copy must not be started').toBe('')
    expectMenuRan(r.out, '1')
  }, 60_000)

  it.skipIf(FOREIGN_COMMAND !== '')('carries on, and says so, when no rsct-mcp is on PATH at all', () => {
    const tree = newSourceTree(['dist'], 'V1')
    const linked = runScript(tree.install, newSandbox(), { env: mcpYes, path: newStubBin({ withoutCommand: true }) })
    expect(linked.ok, linked.out).toBe(true)
    expect(linked.out, linked.out).toMatch(/could not be confirmed to run from that copy:\s+not found/)
    expectMenuRan(linked.out, '1')
    expect(linked.out, linked.out).toMatch(/MANUAL STEPS STILL REQUIRED/)

    const failed = runScript(tree.install, newSandbox(), {
      env: { ...mcpYes, STUB_NPM_FAIL: '1' },
      path: newStubBin({ withoutCommand: true }),
    })
    expect(failed.ok, failed.out).toBe(true)
    expect(failed.out, failed.out).toMatch(/could not be confirmed to run from it: not found/)
    expect(failed.out, failed.out).toMatch(/MANUAL STEPS STILL REQUIRED/)
  }, 90_000)

  it.skipIf(process.platform === 'win32')('recognises a command that is a symlink into the copy', () => {
    const home = newSandbox()
    const stub = newStubBin()
    rmSync(join(stub, 'rsct-mcp'))
    symlinkSync(join(mcpHome(home), 'dist', 'index.js'), join(stub, 'rsct-mcp'))
    const r = runScript(INSTALL, home, { env: mcpYes, path: stub })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/✓ rsct-mcp installed\. The command runs from/)
  }, 60_000)

  it('replaces a copy folder that is a link, and leaves the folder it pointed at alone', () => {
    const home = newSandbox()
    const other = newSandbox()
    writeFileSync(join(other, 'KEEP.txt'), 'keep\n')
    mkdirSync(rsctHome(home), { recursive: true })
    symlinkSync(other, mcpHome(home), 'junction')
    const tree = newSourceTree(['dist'], 'V1')
    const r = runScript(tree.install, home, { env: mcpYes, path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expect(existsSync(join(other, 'KEEP.txt')), 'the folder the link pointed at must keep its files').toBe(true)
    expect(lstatSync(mcpHome(home)).isSymbolicLink()).toBe(false)
    expect(copiedDist(home)).toBe('V1\n')
  }, 60_000)

  it('replaces a copy folder that is a link to nothing', () => {
    const home = newSandbox()
    mkdirSync(rsctHome(home), { recursive: true })
    symlinkSync(join(newSandbox(), 'gone'), mcpHome(home), 'junction')
    const tree = newSourceTree(['dist'], 'V1')
    const r = runScript(tree.install, home, { env: mcpYes, path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expect(r.out).not.toMatch(/rsct-mcp install failed/)
    expect(lstatSync(mcpHome(home)).isSymbolicLink()).toBe(false)
    expect(copiedDist(home)).toBe('V1\n')
  }, 60_000)

  it('keeps the previous copy when an update fails before the swap', () => {
    const home = newSandbox()
    const stub = newStubBin()
    linkCommandToCopy(stub, home)
    const tree = newSourceTree(['dist'], 'VERSION-ONE')
    const first = runScript(tree.install, home, { env: mcpYes, path: stub })
    expect(first.out, first.out).toMatch(/✓ rsct-mcp installed/)
    writeFileSync(tree.dist, 'VERSION-TWO\n')
    writeTreePackage(tree, ['no-such-entry', 'dist'])
    const second = runScript(tree.install, home, { env: mcpYes, path: stub })
    expect(second.ok, second.out).toBe(true)
    expect(second.out, second.out).toMatch(/rsct-mcp install failed/)
    expect(second.out, second.out).toMatch(/Nothing was replaced: the 'rsct-mcp' on your PATH still runs from the copy/)
    expect(copiedDist(home), 'the copy that was running must still be there').toBe('VERSION-ONE\n')
  }, 90_000)

  it('refuses a copy without dist/index.js before npm is reached', () => {
    const home = newSandbox()
    const tree = newSourceTree([], 'V1')
    const r = runScript(tree.install, home, { env: mcpYes, path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/rsct-mcp install failed/)
    expect(r.out, r.out).toMatch(/No copy of this version was put in \S*\.rsct\/mcp-server/)
    expect(r.out).not.toMatch(/Nothing was replaced/)
    expect(r.out).not.toMatch(/STUB-NPM install -g/)
    expect(present(mcpHome(home))).toBe(false)
  }, 60_000)

  it('tells a fresh machine the copy is in place and quotes the command that links it', () => {
    const home = newSandbox()
    const tree = newSourceTree(['dist'], 'V1')
    const r = runScript(tree.install, home, { env: { ...mcpYes, STUB_NPM_FAIL: '1' }, path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/rsct-mcp install failed/)
    expect(r.out, r.out).toMatch(/is this version, but the 'rsct-mcp'/)
    expect(r.out, r.out).toMatch(/could not be confirmed to run from it: \S*rsct-mcp/)
    expect(r.out).not.toMatch(/Common causes/)
    expect(r.out, r.out).toMatch(/cd "[^"]*\.rsct\/mcp-server" && sudo npm install -g \. --install-links=false/)
    expect(r.out).not.toMatch(/Choice \[1\/2\]/)
    expect(copiedDist(home)).toBe('V1\n')
  }, 60_000)

  it('tells an updated machine the command already runs from the new copy when npm fails', () => {
    const home = newSandbox()
    const stub = newStubBin()
    linkCommandToCopy(stub, home)
    const tree = newSourceTree(['dist'], 'V1')
    const r = runScript(tree.install, home, { env: { ...mcpYes, STUB_NPM_FAIL: '1' }, path: stub })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/rsct-mcp install failed/)
    expect(r.out, r.out).toMatch(/is this version, and the 'rsct-mcp'/)
    expect(r.out, r.out).toMatch(/so the companion is in place/)
    expect(r.out).not.toMatch(/sudo npm install/)
    expect(r.out).not.toMatch(/Common causes/)
    expect(stubMcpLog(stub), 'a failed install must not start the command').toBe('')
  }, 60_000)

  it('with a real npm: install, update and uninstall leave the machine as stated', () => {
    const home = newSandbox()
    const sandbox = home.replace(/\\/g, '/')
    const prefix = join(home, 'npm-global')
    const path = [newStubBin({ realNpm: true }), join(prefix, 'bin'), prefix].join(delimiter)
    const timeoutMs = 240_000
    const env = {
      RSCT_SKIP_MCP: undefined as string | undefined,
      npm_config_cache: `${sandbox}/npm-cache`,
      npm_config_userconfig: `${sandbox}/npmrc`,
      npm_config_globalconfig: `${sandbox}/npmrc-global`,
      npm_config_install_links: 'true',
      npm_config_offline: 'true',
      npm_config_update_notifier: 'false',
      npm_config_audit: 'false',
      npm_config_fund: 'false',
    }
    expect(existsSync(join(ROOT, 'mcp-server', 'dist', 'index.js')), 'no prebuilt dist: a real npm would build in the clone').toBe(true)
    const globalRoot = execFileSync(bashBin(), ['-c', 'npm root -g'], {
      env: overlayEnv(process.env, { ...env, npm_config_prefix: `${sandbox}/npm-global` }),
      encoding: 'utf8',
      timeout: timeoutMs,
    }).trim()
    expect(globalRoot, 'a real npm must be confined to the sandbox prefix').toContain('rsct-install-')
    const entry = join(globalRoot, 'rsct-mcp')
    const copy = () => realpathSync.native(mcpHome(home))

    const first = runScript(INSTALL, home, { env, path, timeoutMs })
    expect(first.ok, first.out).toBe(true)
    expect(first.out, first.out).toMatch(/✓ rsct-mcp installed\. The command runs from/)
    expect(lstatSync(entry).isSymbolicLink(), 'npm must link the global entry, not copy it').toBe(true)
    expect(realpathSync.native(entry)).toBe(copy())

    writeFileSync(join(mcpHome(home), 'STALE.txt'), 'stale\n')
    const second = runScript(INSTALL, home, { env, path, timeoutMs })
    expect(second.ok, second.out).toBe(true)
    expect(second.out, second.out).toMatch(/✓ rsct-mcp installed\. The command runs from/)
    expect(existsSync(join(mcpHome(home), 'STALE.txt'))).toBe(false)
    expect(realpathSync.native(entry)).toBe(copy())

    const removed = runScript(UNINSTALL, home, { env, path, timeoutMs })
    expect(removed.ok, removed.out).toBe(true)
    expect(present(rsctHome(home)), '~/.rsct should be gone').toBe(false)
    expect(present(entry), 'the global entry should be gone').toBe(false)
    for (const command of [join(prefix, 'rsct-mcp'), join(prefix, 'rsct-mcp.cmd'), join(prefix, 'bin', 'rsct-mcp')]) {
      expect(present(command), `${command} should be gone`).toBe(false)
    }
    expect(removed.out, removed.out).toMatch(
      FOREIGN_COMMAND ? /an rsct-mcp is still on PATH: / : /Removed global rsct-mcp\./,
    )
  }, 900_000)
})

describe.skipIf(!BASH || THIS_IS_WSL)('uninstall-framework.sh treats the copy as part of the companion (#74)', () => {
  const reach = { RSCT_SKIP_MCP: undefined as string | undefined }
  const asked = { ...reach, RSCT_ASSUME_YES: undefined as string | undefined }
  const copyIntact = (home: string) => existsSync(join(mcpHome(home), 'dist', 'index.js'))

  it('keeping the companion keeps its folder and removes every other entry', () => {
    const home = newSandbox()
    seedFramework(home)
    seedCompanion(home)
    const r = runScript(UNINSTALL, home, { env: asked, path: newStubBin(), input: 'y\nn\n' })
    expect(r.ok, r.out).toBe(true)
    expect(readdirSync(rsctHome(home))).toEqual(['mcp-server'])
    expect(copyIntact(home)).toBe(true)
    expect(r.out, r.out).toMatch(/except \S*\.rsct\/mcp-server — the rsct-mcp companion's files/)
    expect(r.out, r.out).toMatch(/Kept: \S*\.rsct\/mcp-server/)
    expect(r.out, r.out).toMatch(/To remove both later, run this uninstaller again/)
    expect(r.out).not.toMatch(/STUB-NPM uninstall/)
  }, 60_000)

  it('removes the framework files even when globbing is switched off in the environment', () => {
    const home = newSandbox()
    seedFramework(home)
    seedCompanion(home)
    const r = runScript(UNINSTALL, home, { env: { SHELLOPTS: 'noglob' }, path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expect(readdirSync(rsctHome(home))).toEqual(['mcp-server'])
  }, 60_000)

  it.skipIf(FOREIGN_COMMAND !== '')('asks about a copy that no command on PATH points at', () => {
    const home = newSandbox()
    seedFramework(home)
    seedCompanion(home)
    const r = runScript(UNINSTALL, home, { env: reach, path: newStubBin({ withoutCommand: true }) })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/rsct-mcp files at \S*\.rsct\/mcp-server \(no rsct-mcp command on PATH\)/)
    expect(r.out, r.out).toMatch(/STUB-NPM uninstall -g rsct-mcp/)
    expect(present(rsctHome(home)), '~/.rsct should be gone').toBe(false)
    expect(r.out, r.out).toMatch(/Removed global rsct-mcp\./)
  }, 60_000)

  it('removing the companion removes the copy and names a command that is still on PATH', () => {
    const home = newSandbox()
    seedFramework(home)
    seedCompanion(home)
    const stub = newStubBin()
    const r = runScript(UNINSTALL, home, { env: reach, path: stub })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/STUB-NPM uninstall -g rsct-mcp/)
    expect(present(rsctHome(home)), '~/.rsct should be gone').toBe(false)
    expect(r.out, r.out).toMatch(/Removed: \S*\.rsct\/mcp-server/)
    expect(r.out, r.out).toMatch(/an rsct-mcp is still on PATH: \S*rsct-mcp/)
    expect(r.out).not.toMatch(/Removed global rsct-mcp\./)
    expect(stubMcpLog(stub), 'the uninstaller must never start the command').toBe('')
  }, 60_000)

  it('--skip-mcp leaves the copy where it is', () => {
    const home = newSandbox()
    seedFramework(home)
    seedCompanion(home)
    const r = runScript(UNINSTALL, home, { path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expect(readdirSync(rsctHome(home))).toEqual(['mcp-server'])
    expect(copyIntact(home)).toBe(true)
    expect(r.out, r.out).toMatch(/mcp-server\/ left untouched; --skip-mcp set/)
    expect(r.out).not.toMatch(/STUB-NPM/)
  }, 60_000)

  it('a failing npm uninstall keeps the copy and says to run the uninstaller again', () => {
    const home = newSandbox()
    seedFramework(home)
    seedCompanion(home)
    const r = runScript(UNINSTALL, home, { env: { ...reach, STUB_NPM_FAIL: '1' }, path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expect(copyIntact(home)).toBe(true)
    expect(r.out, r.out).toMatch(/npm uninstall -g rsct-mcp failed/)
    expect(r.out, r.out).toMatch(/\.rsct\/mcp-server was left in place\. After the retry, run this uninstaller again/)
    expect(r.out).not.toMatch(/Removed: \S*\.rsct\/mcp-server/)
  }, 60_000)

  it('keeps the copy when the command on PATH still runs from it after npm reported success', () => {
    const home = newSandbox()
    seedFramework(home)
    seedCompanion(home)
    const stub = newStubBin()
    linkCommandToCopy(stub, home)
    const r = runScript(UNINSTALL, home, { env: reach, path: stub })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/STUB-NPM uninstall -g rsct-mcp/)
    expect(r.out, r.out).toMatch(/the rsct-mcp on PATH still runs from/)
    expect(copyIntact(home)).toBe(true)
    expect(r.out).not.toMatch(/Removed global rsct-mcp\./)
  }, 60_000)

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'a copy that cannot be removed is a warning, and the script still finishes',
    () => {
      const home = newSandbox()
      seedCompanion(home)
      chmodSync(rsctHome(home), 0o555)
      try {
        const r = runScript(UNINSTALL, home, { env: reach, path: newStubBin() })
        expect(r.ok, r.out).toBe(true)
        expect(r.out, r.out).toMatch(/Could not remove \S*\.rsct\/mcp-server/)
        expect(r.out, r.out).toMatch(/Run this uninstaller again once nothing is using it/)
        expect(r.out).not.toMatch(/Removed: \S*\.rsct\/mcp-server/)
        expect(r.out, r.out).toMatch(/Done\. RSCT framework removed/)
      } finally {
        if (existsSync(rsctHome(home))) chmodSync(rsctHome(home), 0o755)
      }
    },
    60_000,
  )
})

describe.skipIf(!BASH)('both scripts load scripts/rsct-lib.sh from beside them, or stop before writing (#110)', () => {
  it('the installer stops when the lib is missing', () => {
    const home = newSandbox()
    const tree = newSourceTree(['dist'], 'V1', { withoutLib: true })
    const r = runScript(tree.install, home)
    expect(r.ok, r.out).toBe(false)
    expect(r.out, r.out).toMatch(/rsct-lib\.sh/)
    expect(present(rsctHome(home))).toBe(false)
    expect(present(commandsDir(home))).toBe(false)
  }, 60_000)

  it.skipIf(THIS_IS_WSL)('an exported CDPATH does not break finding the lib when the scripts run by a relative path', () => {
    const tree = newSourceTree(['dist'], 'V1')
    const root = resolve(tree.install, '..', '..')
    copyFileSync(UNINSTALL, join(root, 'scripts', 'uninstall-framework.sh'))
    const home = newSandbox()
    const env = { CDPATH: '.:' }
    const installed = runScript('scripts/install.sh', home, { env, cwd: root })
    expect(installed.ok, installed.out).toBe(true)
    expect(present(join(rsctHome(home), 'prompts', '01-setup.md'))).toBe(true)
    const removed = runScript('scripts/uninstall-framework.sh', home, { env, cwd: root })
    expect(removed.ok, removed.out).toBe(true)
    expect(present(rsctHome(home))).toBe(false)
  }, 90_000)

  it('the uninstaller stops when the lib is missing', () => {
    const home = newSandbox()
    seedFramework(home)
    const scripts = join(newSandbox(), 'scripts')
    mkdirSync(scripts)
    copyFileSync(UNINSTALL, join(scripts, 'uninstall-framework.sh'))
    const r = runScript(join(scripts, 'uninstall-framework.sh'), home)
    expect(r.ok, r.out).toBe(false)
    expect(r.out, r.out).toMatch(/rsct-lib\.sh/)
    expect(present(join(rsctHome(home), 'prompts', '01-setup.md'))).toBe(true)
  }, 60_000)
})

describe.skipIf(!BASH || THIS_IS_WSL)('uninstall-framework.sh says the saved keys go too (#164)', () => {
  it('names the keys folder before it removes anything, then removes it with the rest', () => {
    const home = newSandbox()
    seedFramework(home)
    mkdirSync(join(rsctHome(home), 'keys', 'notion'), { recursive: true })
    writeFileSync(join(rsctHome(home), 'keys', 'notion', '0123456789abcdef0123456789abcdef'), 'not a key\n')
    const r = runScript(UNINSTALL, home, { path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/including \S*\.rsct\/keys — the access keys saved for RSCT\n.*Copy them elsewhere first if you still need them\./)
    expect(r.out.indexOf('the access keys saved for RSCT')).toBeLessThan(r.out.indexOf('Removed:'))
    expect(r.out.indexOf('the access keys saved for RSCT')).toBeGreaterThan(r.out.indexOf('Will remove:'))
    expect(present(rsctHome(home)), '~/.rsct should be gone').toBe(false)
  }, 60_000)

  it('names a keys link too, and says nothing about keys where there are none', () => {
    const linked = newSandbox()
    seedFramework(linked)
    symlinkSync(join(linked, 'nowhere'), join(rsctHome(linked), 'keys'), 'junction')
    expect(runScript(UNINSTALL, linked, { path: newStubBin() }).out).toMatch(/\.rsct\/keys — the access keys saved for RSCT/)
    const none = newSandbox()
    seedFramework(none)
    const r = runScript(UNINSTALL, none, { path: newStubBin() })
    expect(r.ok, r.out).toBe(true)
    expect(r.out).not.toMatch(/access keys/)
  }, 60_000)
})

describe.skipIf(!BASH || THIS_IS_WSL)('uninstall-framework.sh removes the user-scope registration where Claude Code keeps it (#82)', () => {
  const reach = { RSCT_SKIP_MCP: undefined as string | undefined }
  const asked = { ...reach, RSCT_ASSUME_YES: undefined as string | undefined }
  const noCommand = () => pathWithoutHostTools(newStubBin({ withoutCommand: true }))
  const QUALIFIED = /Done\. The user-scope registration named above is still in place\./
  const REMOVED = /Done\. RSCT framework removed from this machine\./
  const NO_ENTRY = '{\n  "mcpServers": {}\n}\n'

  it('reads and cleans the host config under CLAUDE_CONFIG_DIR, and leaves $HOME/.claude.json alone', () => {
    const home = newSandbox()
    const cfgDir = newSandbox()
    seedFramework(home)
    seedHostConfig(cfgDir, USER_ENTRY)
    seedHostConfig(home, NO_ENTRY)
    const cfgName = cfgDir.replace(/\\/g, '/').split('/').pop()!
    const r = runScript(UNINSTALL, home, {
      env: { ...reach, CLAUDE_CONFIG_DIR: cfgDir.replace(/\\/g, '/') },
      exactPath: noCommand(),
    })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toContain(`${cfgName}/.claude.json (top-level mcpServers.rsct)`)
    expect(stubClaudeLog(cfgDir)).toMatch(/mcp remove rsct --scope user/)
    expect(hostConfig(cfgDir).mcpServers?.rsct, 'the entry must be gone from the file Claude Code reads').toBeUndefined()
    expect(hostConfigRaw(home), '$HOME/.claude.json is not the host config here').toBe(NO_ENTRY)
    expect(r.out, r.out).toMatch(/✓ Unregistered rsct from Claude Code \(user scope\)\./)
    expect(r.out, r.out).toMatch(REMOVED)
  }, 60_000)

  it('names a registration it cannot remove without a claude CLI, and does not say "removed"', () => {
    const home = newSandbox()
    seedFramework(home)
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(UNINSTALL, home, {
      env: reach,
      exactPath: pathWithoutHostTools(newStubBin({ withoutCommand: true, withoutClaude: true })),
    })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/No 'claude' CLI on PATH to remove it with\. It stays in .*\.claude\.json\./)
    expect(r.out, r.out).toMatch(/Remove it with: claude mcp remove rsct --scope user/)
    expect(r.out, r.out).toMatch(QUALIFIED)
    expect(r.out).not.toMatch(REMOVED)
    expect(hostConfigRaw(home)).toBe(USER_ENTRY)
  }, 60_000)

  it('offers a registration that is the only thing left instead of "Nothing to remove"', () => {
    const home = newSandbox()
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(UNINSTALL, home, { env: reach, exactPath: noCommand() })
    expect(r.ok, r.out).toBe(true)
    expect(r.out).not.toMatch(/Nothing to remove/)
    expect(r.out, r.out).toMatch(/Detected:\s+rsct registered at user scope in .*\.claude\.json \(will ask separately\)/)
    expect(hostConfig(home).mcpServers?.rsct).toBeUndefined()
    expect(r.out, r.out).toMatch(REMOVED)
  }, 60_000)

  it('still says "Nothing to remove" when there is no framework and no registration', () => {
    const home = newSandbox()
    seedHostConfig(home, NO_ENTRY)
    const r = runScript(UNINSTALL, home, { env: reach, exactPath: noCommand() })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/Nothing to remove — RSCT framework is not installed on this machine\./)
    expect(r.out).not.toMatch(/Not checked/)
    expect(stubClaudeLog(home)).toBe('')
  }, 60_000)

  it('a registration that is the only thing left under --skip-mcp is named, not offered', () => {
    const home = newSandbox()
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(UNINSTALL, home, { exactPath: noCommand() })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/Nothing to remove except the user-scope registration in .*\.claude\.json, which --skip-mcp leaves in place\./)
    expect(r.out).not.toMatch(/Proceed with framework removal/)
    expect(hostConfigRaw(home)).toBe(USER_ENTRY)
  }, 60_000)

  it('without node it says the registration was not checked instead of "removed"', (ctx) => {
    const noNode = pathWithoutHostTools(newStubBin({ withoutCommand: true }), { withoutNode: true })
    const found = execFileSync(bashBin(), ['-c', 'command -v node || true'], {
      env: overlayEnv(process.env, { PATH: noNode }),
      encoding: 'utf8',
    }).trim()
    if (found) ctx.skip()

    const home = newSandbox()
    seedFramework(home)
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(UNINSTALL, home, { env: reach, exactPath: noNode })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/Done\. Not checked: whether rsct is still registered at user scope in .*\.claude\.json/)
    expect(r.out).not.toMatch(REMOVED)
    expect(hostConfigRaw(home)).toBe(USER_ENTRY)

    const empty = newSandbox()
    seedHostConfig(empty, USER_ENTRY)
    const e = runScript(UNINSTALL, empty, { env: reach, exactPath: noNode })
    expect(e.ok, e.out).toBe(true)
    expect(e.out, e.out).toMatch(/Nothing to remove — RSCT framework is not installed on this machine\./)
    expect(e.out, e.out).toMatch(/Not checked: whether rsct is registered at user scope in .*\.claude\.json \(node is not on PATH\)\./)
  }, 90_000)

  it('does not believe a CLI that exits 0 and leaves the entry', () => {
    const home = newSandbox()
    const cfgDir = newSandbox()
    seedFramework(home)
    seedHostConfig(home, NO_ENTRY)
    seedHostConfig(cfgDir, USER_ENTRY)
    const r = runScript(UNINSTALL, home, {
      env: { ...reach, STUB_CLAUDE_LIE: '1', CLAUDE_CONFIG_DIR: cfgDir.replace(/\\/g, '/') },
      exactPath: noCommand(),
    })
    expect(r.ok, r.out).toBe(true)
    expect(stubClaudeLog(cfgDir)).toMatch(/mcp remove rsct --scope user/)
    expect(r.out, r.out).toMatch(/rsct is still registered at user scope in .*\.claude\.json\./)
    expect(r.out).not.toMatch(/✓ Unregistered/)
    expect(r.out, r.out).toMatch(QUALIFIED)
    expect(hostConfig(cfgDir).mcpServers?.rsct).toBeDefined()
  }, 60_000)

  it('a host config the CLI left unreadable is not counted as removed', () => {
    const home = newSandbox()
    seedFramework(home)
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(UNINSTALL, home, { env: { ...reach, STUB_CLAUDE_CORRUPT: '1' }, exactPath: noCommand() })
    expect(r.ok, r.out).toBe(true)
    expect(r.out, r.out).toMatch(/\.claude\.json could not be read after the removal, so it is not confirmed\./)
    expect(r.out).not.toMatch(/✓ Unregistered/)
    expect(r.out, r.out).toMatch(/Done\. Not confirmed: whether the user-scope registration named above was removed\./)
    expect(r.out).not.toMatch(QUALIFIED)
    expect(r.out).not.toMatch(REMOVED)
  }, 60_000)

  it('believes the file, not the exit code, when the CLI removes the entry and exits non-zero', () => {
    const home = newSandbox()
    seedFramework(home)
    seedHostConfig(home, USER_ENTRY)
    const r = runScript(UNINSTALL, home, { env: { ...reach, STUB_CLAUDE_ACT_THEN_FAIL: '1' }, exactPath: noCommand() })
    expect(r.ok, r.out).toBe(true)
    expect(hostConfig(home).mcpServers?.rsct).toBeUndefined()
    expect(r.out, r.out).toMatch(/✓ Unregistered rsct from Claude Code \(user scope\)\./)
    expect(r.out, r.out).toMatch(REMOVED)
  }, 60_000)

  it('a kept registration (--skip-mcp, or the answer n) is named in the closing line', () => {
    const skipped = newSandbox()
    seedFramework(skipped)
    seedHostConfig(skipped, USER_ENTRY)
    const s = runScript(UNINSTALL, skipped, { exactPath: noCommand() })
    expect(s.ok, s.out).toBe(true)
    expect(s.out, s.out).toMatch(/rsct registered at user scope in .*\.claude\.json \(left untouched; --skip-mcp set\)/)
    expect(s.out, s.out).toMatch(QUALIFIED)
    expect(stubClaudeLog(skipped)).toBe('')
    expect(hostConfigRaw(skipped)).toBe(USER_ENTRY)

    const declined = newSandbox()
    seedFramework(declined)
    seedHostConfig(declined, USER_ENTRY)
    const d = runScript(UNINSTALL, declined, { env: asked, exactPath: noCommand(), input: 'y\nn\n' })
    expect(d.ok, d.out).toBe(true)
    expect(d.out, d.out).toMatch(/Kept user-scope registration\./)
    expect(d.out, d.out).toMatch(QUALIFIED)
    expect(hostConfigRaw(declined)).toBe(USER_ENTRY)
  }, 90_000)
})

describe('the companion is installed by the installer, not from the clone (#74)', () => {
  const cloneInstall = (page: string) =>
    readFileSync(join(ROOT, page), 'utf8')
      .split('\n')
      .map((line, index) => `${page}:${index + 1} ${line.trim()}`)
      .filter((line) => /npm install -g \./.test(line))

  it('package.json files are plain names that exist, as the copy step needs', () => {
    const shipped = JSON.parse(readFileSync(join(ROOT, 'mcp-server', 'package.json'), 'utf8')).files as string[]
    expect(shipped.length).toBeGreaterThan(0)
    for (const entry of shipped) {
      expect(entry, `"${entry}" is copied with cp -R and must be a plain name`).toMatch(/^[A-Za-z0-9._-]+$/)
      expect(existsSync(join(ROOT, 'mcp-server', entry)), `${entry} must exist in mcp-server/`).toBe(true)
    }
  })

  it('the package installs nothing and builds nothing when npm links it', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'mcp-server', 'package.json'), 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      expect(pkg[field], `${field}: the copy has no node_modules`).toBeUndefined()
    }
    for (const script of ['prepare', 'preinstall', 'install', 'postinstall']) {
      expect(pkg.scripts?.[script], `"${script}" would have to run in the copy, which has no src/ and no toolchain`).toBeUndefined()
    }
  })

  it('no user page sends the reader to npm install -g . inside the clone', () => {
    for (const page of ['docs/getting-started.md', 'docs/troubleshooting.md', 'mcp-server/README.md']) {
      expect(cloneInstall(page), `${page} must point at scripts/install.sh instead`).toEqual([])
    }
    expect(cloneInstall('README.md'), 'only the contributor flow in README.md keeps the command').toHaveLength(1)
  })

  it('every npm install -g . the installer runs or prints carries --install-links=false', () => {
    const lines = cloneInstall('scripts/install.sh')
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) expect(line, line).toMatch(/--install-links=false/)
  })
})

describe('architectural boundary — rsct-mcp does not know the host config (#73)', () => {
  const HOST_TOKENS = [
    'mcpServers',
    'enabledMcpjsonServers',
    'disabledMcpjsonServers',
    '.claude.json',
    'mcp-scope',
    'CLAUDE_CONFIG_DIR',
  ]
  const SRC = resolve(ROOT, 'mcp-server', 'src')

  function scanSrc(dir: string): string[] {
    const hits: string[] = []
    for (const rel of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      const abs = join(dir, rel)
      if (!statSync(abs).isFile() || !/\.(ts|js|mjs|cjs)$/.test(rel)) continue
      const text = readFileSync(abs, 'utf8')
      text.split('\n').forEach((line, i) => {
        for (const t of HOST_TOKENS) {
          if (line.includes(t)) hits.push(`${rel}:${i + 1} [${t}] ${line.trim().slice(0, 90)}`)
        }
      })
    }
    return hits
  }

  const REFUSAL_LIST = 'lib/settings-write-guard.ts'
  const EDIT_HOOK = 'lib/edit-scope-hook.ts'
  const ALLOWED_LINES: ReadonlyArray<{ file: string; token: string; line: string }> = [
    { file: REFUSAL_LIST, token: 'enabledMcpjsonServers', line: "'enabledMcpjsonServers'," },
    { file: REFUSAL_LIST, token: 'disabledMcpjsonServers', line: "'disabledMcpjsonServers'," },
    { file: REFUSAL_LIST, token: '.claude.json', line: `['.claude.json', "Claude Code's MCP servers, approvals and folder trust"],` },
    { file: EDIT_HOOK, token: 'CLAUDE_CONFIG_DIR', line: "const value = env.CLAUDE_CONFIG_DIR ?? ''" },
  ]
  const REFUSAL_LINES = ALLOWED_LINES.filter((r) => r.file === REFUSAL_LIST)

  function beyondRefusalList(hits: string[]): string[] {
    return hits.filter((hit) => {
      const m = /^(.+?):\d+ \[(.+?)\] (.*)$/.exec(hit)
      if (!m) return true
      const [, rel, token, text] = m
      return !ALLOWED_LINES.some((r) => r.file === rel!.replace(/\\/g, '/') && r.token === token && r.line === text)
    })
  }

  function reachedFromIndex(): Set<string> {
    const seen = new Set<string>()
    const queue = [join(SRC, 'index.ts')]
    while (queue.length > 0) {
      const file = queue.pop()!
      if (seen.has(file) || !existsSync(file)) continue
      seen.add(file)
      for (const m of readFileSync(file, 'utf8').matchAll(/(?:from |import\()'(\.{1,2}\/[^']+)\.js'/g)) queue.push(join(dirname(file), `${m[1]}.ts`))
    }
    return seen
  }

  it('mcp-server/src/ holds no host-config reference beyond the edit guard\'s refusal list (ADR-044)', () => {
    const hits = beyondRefusalList(scanSrc(SRC))
    expect(hits, `host-config knowledge leaked into the MCP server:\n${hits.join('\n')}`).toEqual([])
  })

  it('the edit guard knows those names only to refuse an edit: it reads no home folder, no environment, writes nothing', () => {
    const text = readFileSync(join(SRC, REFUSAL_LIST), 'utf8')
    for (const banned of ['node:os', 'homedir', 'process.env', 'USERPROFILE', 'writeFileSync', 'mcpServers', 'mcp-scope', 'CLAUDE_CONFIG_DIR']) {
      expect(text.includes(banned), banned).toBe(false)
    }
  })

  it('the server itself never loads the edit guard: src/index.ts does not import it, directly or not', () => {
    const seen = reachedFromIndex()
    expect([...seen].some((f) => f.replace(/\\/g, '/').endsWith(REFUSAL_LIST)), 'settings-write-guard.ts reached from index.ts').toBe(false)
    expect(seen.size, 'the walk must reach the tools').toBeGreaterThan(20)
    expect([...seen].some((f) => f.replace(/\\/g, '/').endsWith('cli/notion-key.ts')), 'the walk must reach the notion-key command too').toBe(true)
  })

  it('the server never loads the edit hook either, the one file allowed to read CLAUDE_CONFIG_DIR', () => {
    const seen = reachedFromIndex()
    expect([...seen].some((f) => f.replace(/\\/g, '/').endsWith(EDIT_HOOK)), 'edit-scope-hook.ts reached from index.ts').toBe(false)
    expect(seen.size, 'the walk must reach the tools').toBeGreaterThan(20)
  })

  it('positive control — a second CLAUDE_CONFIG_DIR line in the edit hook is still reported', () => {
    const fixture = newSandbox()
    mkdirSync(join(fixture, 'lib'), { recursive: true })
    writeFileSync(join(fixture, 'lib', 'edit-scope-hook.ts'), ["const value = env.CLAUDE_CONFIG_DIR ?? ''", 'const other = process.env.CLAUDE_CONFIG_DIR'].join('\n'))
    const hits = beyondRefusalList(scanSrc(fixture))
    expect(hits).toHaveLength(1)
    expect(hits[0]).toContain('process.env.CLAUDE_CONFIG_DIR')
  })

  it('positive control — a new host-config line in the refusal-list file is still reported', () => {
    const fixture = newSandbox()
    mkdirSync(join(fixture, 'lib'), { recursive: true })
    writeFileSync(join(fixture, 'lib', 'settings-write-guard.ts'), [...REFUSAL_LINES.map((r) => r.line), "const file = join(home, '.claude.json')"].join('\n'))
    const hits = beyondRefusalList(scanSrc(fixture))
    expect(hits).toHaveLength(1)
    expect(hits[0]).toContain("join(home, '.claude.json')")
  })

  it('positive control — scanSrc itself finds every token in a seeded tree', () => {
    const fixture = newSandbox()
    mkdirSync(join(fixture, 'deep', 'nested'), { recursive: true })
    HOST_TOKENS.forEach((t, i) => {
      writeFileSync(join(fixture, 'deep', 'nested', `f${i}.ts`), `export const x = { "${t}": 1 }\n`)
    })
    writeFileSync(join(fixture, 'deep', 'nested', 'readme.md'), HOST_TOKENS.join('\n'))

    const hits = scanSrc(fixture)
    for (const t of HOST_TOKENS) {
      expect(hits.some((h) => h.includes(`[${t}]`)), `${t} must be found by the scanner itself`).toBe(true)
    }
    expect(hits.length, hits.join('\n')).toBe(HOST_TOKENS.length)
    expect(hits.some((h) => h.includes('readme.md')), 'non-source files must be skipped').toBe(false)

    const scanned = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((rel) => /\.ts$/.test(rel))
    expect(scanned.length, 'the src/ walk must find TypeScript files').toBeGreaterThan(10)
  })
})
