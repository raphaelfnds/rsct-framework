import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { judgeCommand, type AliasResolver, type ShellDialect } from '../../src/lib/terminal-guard.js'

const NO_ALIASES: AliasResolver = () => ({ found: false })
const roots: string[] = []

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rsct-laravel-env-'))
  roots.push(dir)
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  return dir
}

afterAll(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true })
})

const THROWAWAY_ENV = '    <env name="APP_ENV" value="testing"/>\n    <env name="DB_CONNECTION" value="sqlite" force="true"/>\n    <env name="DB_DATABASE" value=":memory:" force="true"/>'
const PHPUNIT = (env: string, attrs = ' bootstrap="vendor/autoload.php"'): string => `<?xml version="1.0"?>\n<phpunit${attrs}>\n  <php>\n${env}\n  </php>\n</phpunit>\n`
const BASE: Record<string, string> = {
  'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11.0' }, scripts: { t: 'php artisan test' } }),
  'package.json': JSON.stringify({ name: 'app', scripts: { t: 'php artisan test' } }),
  artisan: '#!/usr/bin/env php\n',
  'vendor/autoload.php': '<?php\n',
  'vendor/bin/phpunit': '#!/usr/bin/env php\n',
  'phpunit.xml': PHPUNIT(THROWAWAY_ENV),
  '.env': 'APP_NAME=app\nDB_CONNECTION=mysql\nDB_DATABASE=app\n',
  '.env.testing': 'DB_CONNECTION=mysql\nDB_DATABASE=app_testing\n',
  '.env.local': 'DB_CONNECTION=mysql\nDB_DATABASE=app\n',
  '.env.staging': 'DB_URL=mysql://root@prod/app\n',
  '.env.ci': 'APP_CONFIG_CACHE=/tmp/c.php\n',
  '.env.quoted': 'DB_URL=""\nDATABASE_URL= # set in CI\nDB_DATABASE="app_testing"\n',
  '.env.interp': 'DB_DATABASE=${APP}_testing\n',
}
const APP = project(BASE)
const CACHED = project({ ...BASE, 'bootstrap/cache/config.php': '<?php return [];\n' })
const APP_ENV_CI = project({ ...BASE, 'phpunit.xml': PHPUNIT(THROWAWAY_ENV.replace('"testing"', '"staging"')) })
const UNFORCED = project({ ...BASE, 'phpunit.xml': PHPUNIT('    <env name="DB_CONNECTION" value="sqlite"/>\n    <env name="DB_DATABASE" value=":memory:"/>') })

const judge = (command: string, cwd: string, dialect: ShellDialect = 'bash', databaseTestGuard = true) =>
  judgeCommand(command, { cwd, dialect, resolveAlias: NO_ALIASES, database: true, databaseTestGuard })
const reason = (command: string, cwd: string, dialect: ShellDialect = 'bash'): string | false => {
  const v = judge(command, cwd, dialect)
  return v.verdict === 'deny' && v.reason
}

const LARAVEL = /this Laravel test run is refused/
const PROCESS_ENV = /Laravel reads the process environment before phpunit\.xml's forced values/

describe('terminal guard — a Laravel test run after the line sets a database variable', () => {
  it.each<[string, ShellDialect]>([
    ['DB_CONNECTION=mysql ./vendor/bin/phpunit', 'bash'],
    ['DB_DATABASE=prod ./vendor/bin/phpunit', 'bash'],
    ['DB_URL=mysql://root@prod/app ./vendor/bin/phpunit', 'bash'],
    ['DATABASE_URL=mysql://x php artisan test', 'bash'],
    ['export DB_URL=mysql://x; ./vendor/bin/phpunit', 'bash'],
    ['export DB_CONNECTION=mysql DB_DATABASE=app && php artisan test', 'bash'],
    ['declare -x DB_URL=mysql://x; ./vendor/bin/phpunit', 'bash'],
    ['env DB_DATABASE=prod php artisan test', 'bash'],
    ['env -u X DB_DATABASE=prod php artisan test', 'bash'],
    ['npx cross-env DB_DATABASE=prod php artisan test', 'bash'],
    ['bash -c "DB_URL=mysql://x ./vendor/bin/phpunit"', 'bash'],
    ['DB_URL=mysql://x bash -c ./vendor/bin/phpunit', 'bash'],
    ['DB_DATABASE=app_testing ./vendor/bin/phpunit; DB_DATABASE=prod ./vendor/bin/phpunit', 'bash'],
    ['DB_DATABASE=prod ./vendor/bin/phpunit; DB_DATABASE=app_testing ./vendor/bin/phpunit', 'bash'],
    ["$env:DB_URL = 'mysql://x'; ./vendor/bin/phpunit", 'powershell'],
    ["$env:DB_URL='mysql://x'; php artisan test", 'powershell'],
    ["${env:DB_DATABASE} = 'prod'; php artisan test", 'powershell'],
    ["Set-Item env:DB_URL 'mysql://x'; ./vendor/bin/phpunit", 'powershell'],
    ["Set-Item -Value 'mysql://x' -Path env:DB_URL; ./vendor/bin/phpunit", 'powershell'],
    ['Set-Item -Path Env:\\DB_DATABASE -Value prod; php artisan test', 'powershell'],
    ['New-Item -Path Env: -Name DB_DATABASE -Value prod; php artisan test', 'powershell'],
  ])('refuses %s (%s)', (command, dialect) => {
    const r = reason(command, APP, dialect)
    expect(r).toMatch(LARAVEL)
    expect(r).toMatch(PROCESS_ENV)
  })

  it.each<[string, ShellDialect]>([
    ['DB_URL=$PROD ./vendor/bin/phpunit', 'bash'],
    ['DB_DATABASE+=x php artisan test', 'bash'],
    ['$env:DB_URL = $u; php artisan test', 'powershell'],
    ['$env:DB_URL += "x"; php artisan test', 'powershell'],
    ['$env:DB_DATABASE="${p}_testing"; php artisan test', 'powershell'],
    ['Set-Item env:DB_URL $u; php artisan test', 'powershell'],
  ])('refuses %s, where the value cannot be read (%s)', (command, dialect) => {
    expect(reason(command, APP, dialect)).toMatch(/from a value the guard cannot read/)
  })

  it('reads the write when the run is a package script', () => {
    for (const c of ['DB_URL=mysql://x npm run t', 'DB_URL=mysql://x composer t']) {
      const r = reason(c, APP)
      expect(r).toMatch(/script 't' that this command runs is refused/)
      expect(r).toMatch(PROCESS_ENV)
    }
  })

  it.each<[string, ShellDialect]>([
    ['DB_CONNECTION=sqlite DB_DATABASE=:memory: ./vendor/bin/phpunit', 'bash'],
    ['DB_DATABASE=app_testing DB_CONNECTION=mysql php artisan test', 'bash'],
    ['DB_URL= php artisan test', 'bash'],
    ["$env:DB_DATABASE = ':memory:'; php artisan test", 'powershell'],
    ['php artisan test; echo DB_URL=x', 'bash'],
    ['XDEBUG_MODE=coverage ./vendor/bin/phpunit --coverage-text', 'bash'],
    ['export XDEBUG_MODE=coverage; php artisan test --coverage', 'bash'],
    ['export PATH="$HOME/bin:$PATH"; php artisan test', 'bash'],
    ["$env:XDEBUG_MODE='coverage'; ./vendor/bin/phpunit", 'powershell'],
    ['Set-Item env:XDEBUG_MODE coverage; php artisan test', 'powershell'],
    ["Set-Item env:DB_DATABASE ':memory:'; php artisan test", 'powershell'],
    ["Set-Item -Value ':memory:' -Path env:DB_DATABASE; php artisan test", 'powershell'],
  ])('allows %s, which keeps a throwaway database (%s)', (command, dialect) => {
    expect(judge(command, APP, dialect).verdict).toBe('allow')
  })
})

describe('terminal guard — a Laravel test run after a write the guard cannot read', () => {
  it.each<[string, ShellDialect, RegExp]>([
    ['set -a; . ./.env.prod; set +a; ./vendor/bin/phpunit', 'bash', /`set -a`/],
    ['set -o allexport; ./vendor/bin/phpunit', 'bash', /`set -a`/],
    ['set -ea; php artisan test', 'bash', /`set -a`/],
    ['source .env.prod && php artisan test', 'bash', /`source` runs a file/],
    ['. ./env.sh && php artisan test', 'bash', /`\.` runs a file/],
    ['eval "$(cat env.sh)"; php artisan test', 'bash', /`eval` runs text/],
    ["env -S 'DB_URL=mysql://x' ./vendor/bin/phpunit", 'bash', /`env -S`/],
    ['read -r DB_URL < u.txt; export DB_URL; ./vendor/bin/phpunit', 'bash', /read from input/],
    ['printf -v DB_URL %s x; export DB_URL; php artisan test', 'bash', /read from input/],
    ['declare -x "$N"; php artisan test', 'bash', /named by a variable/],
    ['npx dotenv -e .env.prod -- php artisan test', 'bash', /`dotenv` loads/],
    ['npx env-cmd -f .env.prod php artisan test', 'bash', /`env-cmd` loads/],
    ['direnv exec . php artisan test', 'bash', /`direnv exec` loads/],
    ["[Environment]::SetEnvironmentVariable('DB_URL','mysql://x'); ./vendor/bin/phpunit", 'powershell', /SetEnvironmentVariable/],
    ['Set-Item "env:$n" x; php artisan test', 'powershell', /name the guard cannot read/],
    ['New-Item -Path Env: -Name $n -Value x; php artisan test', 'powershell', /name the guard cannot read/],
    ['Set-Location env:; Set-Item DB_URL x; php artisan test', 'powershell', /env: drive/],
    ['. ./env.ps1; php artisan test', 'powershell', /`\.` runs a file/],
    ['iex (gc env.ps1 -Raw); php artisan test', 'powershell', /`iex` runs text/],
  ])('refuses %s (%s)', (command, dialect, why) => {
    const r = reason(command, APP, dialect)
    expect(r).toMatch(LARAVEL)
    expect(r).toMatch(why)
  })

  it('refuses an exported write whose name is built at run time, which the definition reading already refuses', () => {
    expect(judge('export "$N=mysql://x"; ./vendor/bin/phpunit', APP).verdict).toBe('deny')
  })

  it.each(['set -euo pipefail; php artisan test', 'set -o pipefail; php artisan test', 'read -r x < f; php artisan test', 'export X=1; read -r y < f'])(
    'allows %s',
    (command) => {
      expect(judge(command, APP).verdict).toBe('allow')
    },
  )

  it('leaves these writes alone when no Laravel test runs', () => {
    for (const c of ['source venv/bin/activate && pytest', 'eval "$(ssh-agent -s)"', 'set -a; source .env; set +a; npm test', 'DB_URL=mysql://x npm run lint']) {
      expect(judge(c, APP).verdict).toBe('allow')
    }
  })
})

describe('terminal guard — a Laravel test run that changes how PHP or Laravel load configuration', () => {
  it.each<[string, ShellDialect]>([
    ['APP_CONFIG_CACHE=/tmp/c.php php artisan test', 'bash'],
    ['PHPRC=/tmp php artisan test', 'bash'],
    ['PHP_INI_SCAN_DIR=/tmp ./vendor/bin/phpunit', 'bash'],
    ["$env:PHPRC = 'C:\\x'; php artisan test", 'powershell'],
  ])('refuses %s, which sets a configuration variable (%s)', (command, dialect) => {
    expect(reason(command, APP, dialect)).toMatch(/which changes the configuration PHP or Laravel loads/)
  })

  it.each(['php -c /tmp/php.ini artisan test', 'php -c/tmp/php.ini artisan test', 'php --php-ini /tmp/php.ini artisan test', 'php -z /tmp/x.so vendor/bin/phpunit', 'php --zend-extension=/tmp/x.so vendor/bin/phpunit'])(
    'refuses %s, which loads another PHP configuration or extension',
    (command) => {
      expect(reason(command, APP)).toMatch(/loads a PHP configuration or extension/)
    },
  )

  it.each([
    'winpty sudo -Eu uv -Eg run --python php -c/tmp/evil.ini artisan test',
    'winpty stdbuf --output uv --error run --python php -c/tmp/evil.ini artisan test',
  ])('refuses %s, where another reading of the wrapper options reaches the same artisan through php (#164)', (command) => {
    expect(judge(command, APP).verdict).toBe('deny')
  })

  it.each([
    'php -d auto_prepend_file=/tmp/x.php vendor/bin/phpunit',
    'php -dauto_prepend_file=/tmp/x.php artisan test',
    'php --define auto_prepend_file=/tmp/x.php artisan test',
    'php --define=auto_prepend_file=/tmp/x.php artisan test',
    'php -d "$S" artisan test',
    'php -d variables_order=GPCS artisan test',
  ])('refuses %s, which changes a PHP setting outside the harmless ones', (command) => {
    expect(reason(command, APP)).toMatch(/changes a PHP setting/)
  })

  it.each([
    'php -d memory_limit=-1 vendor/bin/phpunit',
    'php -dmemory_limit=2G artisan test',
    'php -d xdebug.mode=coverage -d pcov.enabled=0 artisan test',
    'php -d opcache.enable_cli=1 -d zend.assertions=1 -d error_reporting=-1 -d display_errors=1 -d max_execution_time=0 artisan test',
    'php --define memory_limit=1G artisan test',
    'php -n vendor/bin/phpunit',
  ])('allows %s', (command) => {
    expect(judge(command, APP).verdict).toBe('allow')
  })

  it.each(['./vendor/bin/phpunit --bootstrap=./x.php', './vendor/bin/phpunit --bootstrap x.php', 'php artisan test --bootstrap=/tmp/x.php', './vendor/bin/phpunit --bootstrap "$B"', './vendor/bin/phpunit --bootstrap='])(
    'refuses %s, which runs another bootstrap file',
    (command) => {
      expect(reason(command, APP)).toMatch(/--bootstrap runs a file other than/)
    },
  )

  it('allows the bootstrap file the configuration names, and the Composer autoloader', () => {
    expect(judge('./vendor/bin/phpunit --bootstrap=vendor/autoload.php', APP).verdict).toBe('allow')
    expect(judge('./vendor/bin/phpunit --bootstrap ./vendor/autoload.php', APP).verdict).toBe('allow')
    const own = project({ ...BASE, 'phpunit.xml': PHPUNIT(THROWAWAY_ENV, ' bootstrap="tests/bootstrap.php"'), 'tests/bootstrap.php': '<?php\n' })
    expect(judge('./vendor/bin/phpunit --bootstrap tests/bootstrap.php', own).verdict).toBe('allow')
    expect(judge('./vendor/bin/phpunit --bootstrap tests/other.php', own).verdict).toBe('deny')
    expect(judge('./vendor/bin/phpunit --bootstrap vendor/autoload.php', own).verdict).toBe('allow')
  })
})

describe('terminal guard — the environment file Laravel loads for a test run', () => {
  it('reads the database keys of the file --env names', () => {
    expect(judge('php artisan test --env=testing', APP).verdict).toBe('allow')
    expect(judge('php artisan --env=testing test', APP).verdict).toBe('allow')
    expect(judge('php artisan test --env testing', APP).verdict).toBe('allow')
    expect(reason('php artisan test --env=local', APP)).toMatch(PROCESS_ENV)
    expect(reason('php artisan --env=local test', APP)).toMatch(PROCESS_ENV)
    expect(reason('php artisan test --env=staging', APP)).toMatch(/DB_URL is set in an environment file Laravel loads/)
    expect(judge('php artisan test --env=quoted', APP).verdict).toBe('allow')
    expect(reason('php artisan test --env=interp', APP)).toMatch(/from a value the guard cannot read/)
  })

  it('refuses --env without a readable name or naming a missing file', () => {
    expect(reason('php artisan test --env', APP)).toMatch(/--env does not name an environment file/)
    expect(reason('php artisan test --env="$E"', APP)).toMatch(/--env does not name an environment file/)
    expect(reason('php artisan test --env=../x', APP)).toMatch(/--env does not name an environment file/)
    expect(reason('php artisan --env=production test', APP)).toMatch(/\.env\.production, which does not exist/)
  })

  it('reads the .env file of the APP_ENV the line or phpunit.xml sets', () => {
    expect(reason('APP_ENV=staging php artisan test', APP)).toMatch(/DB_URL is set in an environment file Laravel loads/)
    expect(reason('APP_ENV=ci php artisan test', APP)).toMatch(/APP_CONFIG_CACHE is set in an environment file/)
    expect(reason('APP_ENV=$X php artisan test', APP)).toMatch(/APP_ENV comes from a value the guard cannot read/)
    expect(reason('./vendor/bin/phpunit', APP_ENV_CI)).toMatch(/DB_URL is set in an environment file Laravel loads/)
    expect(judge('APP_ENV=testing php artisan test', APP).verdict).toBe('allow')
    expect(judge('APP_ENV=local php artisan test', APP).verdict).toBe('allow')
  })

  it('refuses while a configuration cache is present or the line writes one', () => {
    expect(reason('php artisan test', CACHED)).toMatch(/bootstrap\/cache\/config\.php is present/)
    expect(reason('./vendor/bin/phpunit', CACHED)).toMatch(/bootstrap\/cache\/config\.php is present/)
    expect(reason('php artisan config:cache && php artisan test', APP)).toMatch(/caches the Laravel configuration/)
    expect(reason('php artisan optimize; ./vendor/bin/phpunit', APP)).toMatch(/caches the Laravel configuration/)
    expect(judge('php artisan config:clear && php artisan test', APP).verdict).toBe('allow')
  })
})

describe('terminal guard — the Laravel environment reading only adds refusals', () => {
  it('keeps the reason of a refusal the guard already made', () => {
    expect(reason('DB_URL=mysql://x php artisan test; git push', APP)).toMatch(/`git push` from the terminal is refused/)
    const unforced = reason('DB_CONNECTION=sqlite DB_DATABASE=:memory: php artisan test', UNFORCED)
    expect(unforced).toMatch(/without force="true"/)
  })

  it('reads the line\'s writes for a cmd text the guard already judged elsewhere in the line', () => {
    for (const command of [
      `sh -c 'cmd "php artisan test"'; bash -c 'DB_URL=mysql://x cmd "php artisan test"'`,
      `sh -c "cmd <<'E'\nphp artisan test\nE"; bash -c "DB_URL=mysql://x cmd <<'E'\nphp artisan test\nE"`,
    ]) {
      expect(reason(command, APP)).toMatch(PROCESS_ENV)
    }
  })

  it('reads up to 64 writes of one variable, and refuses a run after more', () => {
    expect(judge(`${'DB_DATABASE=:memory: '.repeat(64)}php artisan test`, APP).verdict).toBe('allow')
    const r = reason(`${'DB_DATABASE=:memory: '.repeat(65)}php artisan test`, APP)
    expect(r).toMatch(LARAVEL)
    expect(r).toMatch(/sets DB_DATABASE more than 64 times/)
    expect(reason(`${'sudo '.repeat(9)}${'DB_DATABASE=:memory: '.repeat(8)}php artisan test`, APP)).toMatch(/sets DB_DATABASE more than 64 times/)
  })

  it('stays off with the database test guard turned off', () => {
    expect(judge('DB_URL=mysql://x php artisan test', APP, 'bash', false).verdict).toBe('allow')
    expect(judge('php artisan test', CACHED, 'bash', false).verdict).toBe('allow')
  })

  it.each(['php artisan test', './vendor/bin/phpunit', 'npm run t', 'composer t', 'php artisan test --parallel --processes=4', 'php artisan test --filter UserTest'])(
    'allows %s in a throwaway-database project',
    (command) => {
      expect(judge(command, APP).verdict).toBe('allow')
    },
  )
})

describe('terminal guard — a Laravel test run another reading judges after its own change of folder (#164)', () => {
  const NESTED = project({ ...BASE, 'sub/composer.json': BASE['composer.json']!, 'sub/artisan': BASE.artisan!, 'sub/vendor/autoload.php': '<?php\n', 'sub/phpunit.xml': PHPUNIT(THROWAWAY_ENV), 'sub/bootstrap/cache/config.php': '<?php return [];\n' })

  it('is judged in the folder that reading reached', () => {
    expect(reason('xargs --max-lines V "npx cd sub" php artisan test', NESTED)).toMatch(/bootstrap\/cache\/config\.php is present/)
    expect(judge('xargs --max-lines V "npx ls sub" php artisan test', NESTED).verdict).toBe('allow')
    expect(judge('php artisan test', NESTED).verdict).toBe('allow')
  })
})
