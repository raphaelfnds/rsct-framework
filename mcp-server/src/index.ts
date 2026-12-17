if (process.argv[2] === 'notion-key') {
  const { processNotionKeyIO, runNotionKey } = await import('./cli/notion-key.js')
  const code = await runNotionKey(process.argv.slice(3), processNotionKeyIO())
  process.exitCode = code
  setTimeout(() => process.exit(code), 2_000).unref()
} else {
  await import('./server.js')
}
