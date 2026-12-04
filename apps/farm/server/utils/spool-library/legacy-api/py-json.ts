/**
 * Python `json` module behaviour that upstream answers expose: the text of a
 * `JSONDecodeError`, and `json.dumps` with its default separators and ASCII
 * escaping.
 */

const WS = new Set([' ', '\t', '\n', '\r'])
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?/

class Failure {
  readonly message: string
  readonly position: number
  constructor(message: string, position: number) {
    this.message = message
    this.position = position
  }
}

function skip(text: string, at: number): number {
  let i = at
  while (WS.has(text[i] ?? '')) i++
  return i
}

function parseString(text: string, start: number): number {
  let i = start + 1
  for (;;) {
    const ch = text[i]
    if (ch === undefined)
      throw new Failure('Unterminated string starting at', start)
    if (ch === '"') return i + 1
    if (ch === '\\') {
      const next = text[i + 1]
      if (next === undefined)
        throw new Failure('Unterminated string starting at', start)
      if (next === 'u') {
        // Python also rejects an escape that ends the document.
        if (
          i + 6 >= text.length ||
          !/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))
        )
          throw new Failure('Invalid \\uXXXX escape', i + 1)
        i += 6
        continue
      }
      if (!'"\\/bfnrt'.includes(next)) throw new Failure('Invalid \\escape', i)
      i += 2
      continue
    }
    if (ch < ' ') throw new Failure('Invalid control character at', i)
    i++
  }
}

function parseScalar(text: string, at: number): number {
  if (text[at] === '"') return parseString(text, at)
  for (const literal of [
    'null',
    'true',
    'false',
    'NaN',
    'Infinity',
    '-Infinity',
  ])
    if (text.startsWith(literal, at)) return at + literal.length
  const number = NUMBER.exec(text.slice(at))
  if (number) return at + number[0].length
  throw new Failure('Expecting value', at)
}

/** Reads `"key" :` and returns where the member's value starts. */
function parseMemberKey(text: string, at: number): number {
  if (text[at] !== '"')
    throw new Failure('Expecting property name enclosed in double quotes', at)
  const i = skip(text, parseString(text, at))
  if (text[i] !== ':') throw new Failure("Expecting ':' delimiter", i)
  return skip(text, i + 1)
}

/**
 * Scans one value and returns the index after it. Open containers live on a
 * heap stack instead of the call stack, so nesting depth is unbounded.
 */
function parseValue(text: string, at: number, maxDepth: number): number {
  const open: Array<'{' | '['> = []
  let i = at
  for (;;) {
    let end: number
    const ch = text[i]
    if (ch === '{' || ch === '[') {
      const close = ch === '{' ? '}' : ']'
      i = skip(text, i + 1)
      if (text[i] === close) end = i + 1
      else {
        if (open.length >= maxDepth)
          throw new RangeError('JSON nesting too deep')
        open.push(ch)
        if (ch === '{') i = parseMemberKey(text, i)
        continue
      }
    } else end = parseScalar(text, i)

    // Close every container this value completes, then find the next value.
    for (;;) {
      const top = open[open.length - 1]
      if (top === undefined) return end
      i = skip(text, end)
      if (text[i] === (top === '{' ? '}' : ']')) {
        open.pop()
        end = i + 1
        continue
      }
      if (text[i] !== ',') throw new Failure("Expecting ',' delimiter", i)
      i = skip(text, i + 1)
      if (top === '{') i = parseMemberKey(text, i)
      break
    }
  }
}

export interface PyJsonError {
  /** `JSONDecodeError.msg`. */
  msg: string
  /** `str(JSONDecodeError)`. */
  text: string
}

/** Python indexes a string by code point, not by UTF-16 code unit. */
const codePoints = (text: string): number =>
  text.length - (text.match(/[\ud800-\udbff][\udc00-\udfff]/g)?.length ?? 0)

/** What Python's `json.loads` raises for `text`, or null if it is valid. */
export function pyJsonDecodeError(
  text: string,
  maxDepth = Infinity,
): PyJsonError | null {
  try {
    const start = skip(text, 0)
    const end = skip(text, parseValue(text, start, maxDepth))
    if (end !== text.length) throw new Failure('Extra data', end)
    return null
  } catch (error) {
    if (!(error instanceof Failure)) throw error
    const before = text.slice(0, error.position)
    const line = before.split('\n').length
    const column = codePoints(before.slice(before.lastIndexOf('\n') + 1)) + 1
    const char = codePoints(before)
    return {
      msg: error.message,
      text: `${error.message}: line ${line} column ${column} (char ${char})`,
    }
  }
}

const escapeChar = (ch: string): string => {
  const code = ch.charCodeAt(0)
  const named: Record<string, string> = {
    '"': '\\"',
    '\\': '\\\\',
    '\n': '\\n',
    '\r': '\\r',
    '\t': '\\t',
    '\b': '\\b',
    '\f': '\\f',
  }
  return named[ch] ?? `\\u${code.toString(16).padStart(4, '0')}`
}

/** `json.dumps(value)`: `, ` and `: ` separators, non-ASCII escaped. */
export function pyJsonDumps(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string')
    return `"${value.replace(/["\\\u0000-\u001f\u007f-￿]/g, escapeChar)}"`
  if (Array.isArray(value)) return `[${value.map(pyJsonDumps).join(', ')}]`
  const entries = Object.entries(value as Record<string, unknown>)
  return `{${entries
    .map(([key, inner]) => `${pyJsonDumps(key)}: ${pyJsonDumps(inner)}`)
    .join(', ')}}`
}
