import { main } from '../lib/sanitize-permissions.js'
import { inCallScope } from '../lib/call-scope.js'

process.exit(
  inCallScope(() =>
    main({
      argv: process.argv.slice(2),
      env: process.env,
      cwd: process.cwd(),
      stderr: (msg) => process.stderr.write(msg + '\n'),
    }),
  ),
)
