if (process.argv[2] === 'notion-key') {
  const { processNotionKeyIO, runNotionKey } = await import('./cli/notion-key.js')
  const code = await runNotionKey(process.argv.slice(3), processNotionKeyIO())
  process.exitCode = code
  setTimeout(() => process.exit(code), 2_000).unref()
} else if (process.argv[2] === 'auditor') {
  const { processAuditorIO, runAuditor } = await import('./cli/auditor.js')
  const code = await runAuditor(process.argv.slice(3), processAuditorIO())
  process.exitCode = code
  setTimeout(() => process.exit(code), 2_000).unref()
} else if (process.argv[2] === 'governance') {
  const { runGovernance } = await import('./cli/governance.js')
  process.exitCode = runGovernance(process.argv.slice(3), { stdout: process.stdout, stderr: process.stderr, cwd: process.cwd() })
} else {
  await import('./server.js')
}
