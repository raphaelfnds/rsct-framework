export interface JsonMember {
  key: string
  start: number
  valueStart: number
  valueEnd: number
  lead: string
}

const SPACE = /[ \t\r\n]/

function skipSpace(text: string, at: number): number {
  let i = at
  while (i < text.length && SPACE.test(text[i]!)) i++
  return i
}

function stringEnd(text: string, at: number): number {
  let i = at + 1
  while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1
  return i + 1
}

function valueEnd(text: string, at: number): number {
  const first = text[at]
  if (first === '"') return stringEnd(text, at)
  let i = at
  if (first !== '{' && first !== '[') {
    while (i < text.length && !/[ \t\r\n,\]}]/.test(text[i]!)) i++
    return i
  }
  let depth = 0
  do {
    const c = text[i]
    if (c === '"') {
      i = stringEnd(text, i)
      continue
    }
    if (c === '{' || c === '[') depth++
    else if (c === '}' || c === ']') depth--
    i++
  } while (depth > 0)
  return i
}

export function jsonMembers(text: string, open: number): JsonMember[] {
  const keyed = text[open] === '{'
  const members: JsonMember[] = []
  let from = open + 1
  for (;;) {
    const start = skipSpace(text, from)
    if (text[start] === '}' || text[start] === ']') return members
    const lead = text.slice(from, start)
    const keyEnd = keyed ? stringEnd(text, start) : start
    const at = keyed ? skipSpace(text, skipSpace(text, keyEnd) + 1) : start
    const end = valueEnd(text, at)
    members.push({ key: keyed ? (JSON.parse(text.slice(start, keyEnd)) as string) : String(members.length), start, valueStart: at, valueEnd: end, lead })
    const next = skipSpace(text, end)
    if (text[next] !== ',') return members
    from = next + 1
  }
}

export function rootObject(text: string): number {
  return skipSpace(text, 0)
}

export function replaceValue(text: string, member: JsonMember, value: string): string {
  return text.slice(0, member.valueStart) + value + text.slice(member.valueEnd)
}

export function appendMember(text: string, open: number, member: string): string {
  const last = jsonMembers(text, open).at(-1)
  if (last !== undefined) return `${text.slice(0, last.valueEnd)},${last.lead}${member}${text.slice(last.valueEnd)}`
  const close = skipSpace(text, open + 1)
  const pad = text[open] === '{' ? ' ' : ''
  return `${text.slice(0, open + 1)}${pad}${member}${pad}${text.slice(close)}`
}
