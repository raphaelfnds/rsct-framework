export const keyBody = (n: number, chars = 'aB3'): string => chars.repeat(Math.ceil(n / chars.length)).slice(0, n)
const jwtOf = (): string => ['ey', 'J', keyBody(30), '.ey', 'J', keyBody(40), '.', keyBody(43)].join('')

export const FAKE_KEYS: Readonly<Record<string, string>> = {
  anthropic: ['sk', '-ant-api03-', keyBody(93), 'AA'].join(''),
  'openai project': ['sk', '-proj-', keyBody(120)].join(''),
  'openai service account': ['sk', '-svcacct-', keyBody(60)].join(''),
  'openai admin': ['sk', '-admin-', keyBody(40)].join(''),
  'github classic': ['gh', 'p_', keyBody(36)].join(''),
  'github oauth': ['gh', 'o_', keyBody(36)].join(''),
  'github fine-grained': ['github', '_pat_', keyBody(22), '_', keyBody(59)].join(''),
  'github installation with a jwt': ['gh', 's_123456_', jwtOf()].join(''),
  jwt: jwtOf(),
  'stripe secret': ['s', 'k_live_', keyBody(24)].join(''),
  'stripe restricted': ['r', 'k_live_', keyBody(24)].join(''),
  'stripe organization': ['s', 'k_org_live_', keyBody(24)].join(''),
  'slack bot': ['xo', 'xb-123456789012-1234567890123-', keyBody(24)].join(''),
  'slack rotating': ['xo', 'xe.xoxp-1-', keyBody(40)].join(''),
  'slack app': ['xa', 'pp-1-A0', keyBody(20)].join(''),
  google: ['AI', 'za', keyBody(35)].join(''),
  gitlab: ['gl', 'pat-', keyBody(20)].join(''),
  npm: ['np', 'm_', keyBody(36)].join(''),
  'aws temporary': ['AS', 'IA', 'ABCDEFGHIJKLMNOP'].join(''),
  'hugging face': ['h', 'f_', keyBody(34)].join(''),
}
