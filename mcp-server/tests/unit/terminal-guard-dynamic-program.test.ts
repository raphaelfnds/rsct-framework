import { describe, it, expect } from 'vitest'
import { judgeCommand, type AliasResolver, type ShellDialect } from '../../src/lib/terminal-guard.js'

const NO_ALIASES: AliasResolver = () => ({ found: false })
const judge = (command: string, dialect: ShellDialect, database: boolean) =>
  judgeCommand(command, { dialect, resolveAlias: NO_ALIASES, database })

const PROGRAM = /the program name '.*' comes from a variable, a substitution or an expression/
const SEVERAL = /can expand to several arguments the guard cannot read/
const VERB = /command or task '.*' comes from a variable or a substitution/

describe('terminal guard — a program name the guard cannot read, with database rules on', () => {
  it.each<[string, ShellDialect, string, RegExp]>([
    ['a program kept in a variable with a default', 'bash', 'PSQL="${PSQL:-psql}"; "$PSQL" -c "DELETE FROM sessions"', PROGRAM],
    ['a variable glued to an empty quote', 'bash', `''"$P" -c "DELETE FROM users"`, PROGRAM],
    ['a substitution in quotes', 'bash', '"$(echo psql)" -c "DELETE FROM users"', PROGRAM],
    ['a variable after sudo', 'bash', 'sudo "$P" -c "DELETE FROM users"', PROGRAM],
    ['a variable after uv run', 'bash', 'uv run "$P" -c "DELETE FROM users"', PROGRAM],
    ['a variable after npx', 'bash', 'npx "$P" migrate reset', PROGRAM],
    ['a PowerShell expression after the call operator', 'powershell', `& ('ps'+'ql') -c "DELETE FROM users"`, PROGRAM],
    ['a PowerShell variable after the call operator', 'powershell', '& $exe', PROGRAM],
    ['input piped into a variable program asking only for its version', 'bash', 'echo x | "$C" --version', PROGRAM],
    ['a file fed into a variable program asking only for its version', 'bash', '"$C" --version < x.cmd', PROGRAM],
    ['a here-document fed into a variable program asking only for its version', 'bash', '"$C" --version <<EOF\nx\nEOF', PROGRAM],
    ['a PowerShell array splatted into psql', 'powershell', '$psqlArgs = @("-c", "DELETE FROM sessions"); psql @psqlArgs', SEVERAL],
    ['a PowerShell array literal given to psql', 'powershell', '& psql @("-c","DELETE FROM sessions")', SEVERAL],
    ['every argument of a script given to psql', 'bash', 'psql "$@"', SEVERAL],
    ['every item of a bash array given to psql', 'bash', 'psql "${ARGS[@]}"', SEVERAL],
    ['every argument of a script, unquoted, given to psql', 'bash', 'psql $*', SEVERAL],
    ['every argument of a script in braces given to psql', 'bash', 'psql "${@}"', SEVERAL],
    ['the arguments of a script from the second on given to psql', 'bash', 'psql "${@:2}"', SEVERAL],
    ['a slice of a bash array given to psql', 'bash', 'psql "${A[@]:1}"', SEVERAL],
    ['the keys of a bash array given to psql', 'bash', 'psql "${!A[@]}"', SEVERAL],
    ['the names of variables with a prefix given to psql', 'bash', 'psql "${!PG@}"', SEVERAL],
    ['every argument of a script glued to text given to psql', 'bash', 'psql "x$@"', SEVERAL],
    ['every item of a bash array glued to text given to psql', 'bash', 'psql "-d${DBS[@]}"', SEVERAL],
    ['the keys of a bash array glued to text given to psql', 'bash', 'psql "-d${!DBS[@]}"', SEVERAL],
    ['a PowerShell subexpression given to psql', 'powershell', 'psql $(Get-Content args.txt)', SEVERAL],
    ['a here-document piped into a variable program asking only for its version', 'bash', 'cat <<EOF | "$C" --version\nx\nEOF', PROGRAM],
    ['an artisan command ending in a variable', 'bash', 'php artisan migrate:"$X"', VERB],
    ['a knex command ending in a variable', 'bash', 'knex migrate:"$C"', VERB],
    ['a docker volume command from a variable', 'bash', 'docker volume "$V" x', VERB],
    ['a rake task from a variable', 'bash', 'rake "$T"', VERB],
    ['a flask db command from a variable', 'bash', 'flask db "$A"', VERB],
  ])('refuses %s', (_name, dialect, command, reason) => {
    const v = judge(command, dialect, true)
    expect(v.verdict).toBe('deny')
    expect(v.verdict === 'deny' && v.reason).toMatch(reason)
  })

  it.each<[string, ShellDialect, string]>([
    ['a variable program asking only for its version', 'bash', '"$C" --version'],
    ['a variable program asking only for its help', 'bash', '"$C" --help'],
    ['a variable program asking only for its version, piped onward', 'bash', '"$C" --version | head -1'],
    ['a quoted bash variable given to psql', 'bash', 'psql "$ARGS"'],
    ['an unquoted bash variable given to psql', 'bash', 'psql $ARGS'],
    ['an unquoted PowerShell variable given to psql', 'powershell', 'psql -h $pgHost -c "SELECT 1"'],
    ['every argument of a script joined into one word given to psql', 'bash', 'psql "$*"'],
    ['every item of a bash array joined into one word given to psql', 'bash', 'psql "${A[*]}"'],
    ['a file pattern given to sqlite3', 'bash', 'sqlite3 data/*.db .tables'],
    ['a connection URL with a user glued to a variable host', 'bash', 'psql "postgres://app@$HOST/app" -c "SELECT 1"'],
    ['a quoted PowerShell variable given to psql', 'powershell', 'psql -h "$pgHost" -c "SELECT 1"'],
    ['a PowerShell environment variable given to psql', 'powershell', 'psql -h $env:PGHOST -c "SELECT 1"'],
    ['the cmd program from ComSpec', 'powershell', '& $env:ComSpec /c ver'],
    ['eval of ssh-agent', 'bash', 'eval "$(ssh-agent -s)"'],
    ['a variable as an argument of rm', 'bash', 'rm -rf "$DIR"'],
    ['variables as arguments of cp', 'bash', 'cp "$A" "$B"'],
    ['a connection URL from a variable', 'bash', 'psql "$DATABASE_URL" -c "SELECT 1"'],
    ['a host from a variable', 'bash', 'psql -h "$HOST" -c "SELECT 1"'],
    ['a dbmate URL from a variable', 'bash', 'dbmate --url "$DATABASE_URL" status'],
    ['a docker image from a variable', 'bash', 'docker run "$IMAGE"'],
    ['a compose service from a variable', 'bash', 'docker compose up -d "$SVC"'],
    ['a container name from a variable', 'bash', 'docker exec "$C" ls'],
    ['an artisan environment option before a written command', 'bash', 'php artisan --env=testing route:list'],
    ['case patterns that start with an empty quote', 'bash', "case \"$x\" in\n  ''|*[!0-9]*) echo no ;;\n  *) echo yes ;;\nesac"],
    ['PowerShell assignments that read a variable', 'powershell', '$a = 1; $b = $a + 1'],
    ['a program name split by an empty quote', 'bash', "ec''ho hi"],
  ])('allows %s', (_name, dialect, command) => {
    expect(judge(command, dialect, true).verdict).toBe('allow')
  })

  it.each<[string, ShellDialect, string]>([
    ['a program kept in a variable', 'bash', '"$PSQL" -c "DELETE FROM sessions"'],
    ['a variable after sudo', 'bash', 'sudo "$P" -c "DELETE FROM users"'],
    ['a PowerShell array splatted into psql', 'powershell', 'psql @psqlArgs'],
    ['an artisan command ending in a variable', 'bash', 'php artisan migrate:"$X"'],
  ])('leaves %s to the plain rules when database rules are off', (_name, dialect, command) => {
    expect(judge(command, dialect, false).verdict).toBe('allow')
  })
})

describe('terminal guard — a git verb after a program name glued to an empty quote', () => {
  it.each([`''"$G" push`, `"""$G" push`, `$''"$G" push`])('refuses %s with and without database rules', (command) => {
    for (const database of [false, true]) {
      const v = judge(command, 'bash', database)
      expect(v.verdict).toBe('deny')
      expect(v.verdict === 'deny' && v.reason).toMatch(/a command name built from a variable, a substitution or a brace or glob pattern is followed by 'push'/)
    }
  })

  it('still allows a git name split by an empty quote, which the guard reads', () => {
    expect(judge("gi''t status", 'bash', false).verdict).toBe('allow')
  })
})
