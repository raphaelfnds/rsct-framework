export const SUBAGENT_NAME = 'rsct-auditor'

export function frontmatterText(text: string): string {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  let first = 0
  while (first < lines.length && lines[first]!.trim() === '') first += 1
  if (lines[first]?.trim() !== '---') return ''
  const body: string[] = []
  for (let i = first + 1; i < lines.length; i += 1) {
    if (lines[i]!.trim() === '---') break
    body.push(lines[i]!)
  }
  return body.join('\n')
}

export function declaresAuditor(text: string): boolean {
  const front = frontmatterText(text)
  if (front.toLowerCase().includes(SUBAGENT_NAME)) return true
  const lines = front.split('\n')
  if (lines.some((line) => line.includes('"') && line.includes('\\'))) return true
  return lines.some((line, i) => {
    const m = /^\s*(['"]?)(name|agent)\1\s*:(.*)$/i.exec(line)
    if (m === null) return false
    let value = m[3]!
    for (let j = i + 1; j < lines.length && /^\s/.test(lines[j]!); j += 1) value += `\n${lines[j]!}`
    return value.includes('\\') || value.trim().startsWith('*')
  })
}
