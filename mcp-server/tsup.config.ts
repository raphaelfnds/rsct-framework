import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig } from 'tsup'
import { auditorDefinitionText } from './src/lib/auditor-definition.js'
import { RSCT_MCP_VERSION } from './src/lib/version.js'

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/scripts/sanitize-permissions.ts',
    'src/scripts/edit-scope-guard.ts',
    'src/scripts/terminal-guard.ts',
    'src/scripts/governance-guard.ts',
    'src/scripts/auditor-agent-guard.ts',
    'src/scripts/auditor-caller-guard.ts',
    'src/scripts/auditor-subagent-start.ts',
  ],
  format: ['esm'],
  target: 'node20',
  outDir: 'dist',
  clean: true,
  splitting: false,
  sourcemap: true,
  shims: true,
  noExternal: ['@modelcontextprotocol/sdk', 'pino', 'zod', 'web-tree-sitter', 'parse5'],
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire } from 'module';\nconst require = createRequire(import.meta.url);",
  },
  dts: false,
  treeshake: true,
  onSuccess: async () => {
    mkdirSync(join('dist', 'agents'), { recursive: true })
    writeFileSync(join('dist', 'agents', 'rsct-auditor.md'), auditorDefinitionText(RSCT_MCP_VERSION))
  },
})
