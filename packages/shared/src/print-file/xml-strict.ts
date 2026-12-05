// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Bounded strict XML 1.0 pull reader over UTF-8 bytes. No DOM, no DTD, no
 * entity expansion beyond the five predefined entities and character
 * references, no CDATA and no processing instructions besides the leading
 * declaration. Offsets are UTF-8 byte offsets into the input.
 */

export type XmlStrictErrorCode =
  'malformed-xml' | 'unsupported-xml' | 'limit-exceeded'

export class XmlStrictError extends Error {
  readonly code: XmlStrictErrorCode
  readonly offset: number
  constructor(code: XmlStrictErrorCode, offset: number, message: string) {
    super(message)
    this.name = 'XmlStrictError'
    this.code = code
    this.offset = offset
  }
}

export interface XmlStrictLimits {
  /** Element nesting depth; the root element has depth 1. */
  readonly maxDepth: number
  /** Attributes per element, namespace declarations included. */
  readonly maxAttributes: number
  /** Raw bytes of one attribute value. */
  readonly maxAttributeValueBytes: number
}

export interface XmlStrictOptions {
  readonly limits: XmlStrictLimits
  /**
   * Elements with this undeclared prefix and one of these local names are
   * tolerated with their whole subtree. Their events carry skipped: true and
   * must not be interpreted. Any other undeclared prefix is refused.
   */
  readonly skipUndeclared?: {
    readonly prefix: string
    readonly elements: readonly string[]
  }
}

export interface XmlName {
  readonly prefix: string
  readonly local: string
  /** Resolved namespace URI, or null for none (and inside skipped subtrees). */
  readonly namespace: string | null
}

export interface XmlAttribute extends XmlName {
  readonly value: string
  /** Byte span of the raw value between the quotes. */
  readonly valueStart: number
  readonly valueEnd: number
}

export type XmlEvent =
  | {
      readonly kind: 'start'
      readonly name: XmlName
      readonly attributes: readonly XmlAttribute[]
      /** Namespace declarations written on this tag; '' is the default. */
      readonly declarations: ReadonlyMap<string, string>
      readonly selfClosing: boolean
      readonly skipped: boolean
      readonly depth: number
      /** Byte offset of '<'. */
      readonly start: number
      /** Byte offset of '/>' or '>' that closes the start tag. */
      readonly close: number
      /** Byte offset after the tag. */
      readonly end: number
    }
  | {
      readonly kind: 'end'
      readonly name: XmlName
      readonly skipped: boolean
      readonly depth: number
      readonly start: number
      readonly end: number
    }
  | {
      readonly kind: 'text'
      readonly whitespace: boolean
      readonly start: number
      readonly end: number
    }
  | { readonly kind: 'comment'; readonly start: number; readonly end: number }

export const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace'
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/'

const LT = 0x3c
const GT = 0x3e
const AMP = 0x26
const SLASH = 0x2f
const EQ = 0x3d
const QUOT = 0x22
const APOS = 0x27
const QUESTION = 0x3f
const BANG = 0x21
const COLON = 0x3a

const UTF8_CHUNK = 1024 * 1024
/** Longest accepted element, attribute or entity name in bytes. */
const MAX_NAME_BYTES = 1024

function isSpace(byte: number | undefined): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d
}

function isNameStart(byte: number | undefined): boolean {
  return (
    byte !== undefined &&
    ((byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      byte === 0x5f)
  )
}

function isNameChar(byte: number | undefined): boolean {
  return (
    isNameStart(byte) ||
    (byte !== undefined &&
      ((byte >= 0x30 && byte <= 0x39) || byte === 0x2e || byte === 0x2d))
  )
}

function isXmlChar(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  )
}

/**
 * Validates UTF-8 and XML character ranges in [from, to). Returns the offset
 * of the first invalid byte, or -1. A sequence may not straddle `to` unless
 * `to` is the end of the input.
 */
function invalidUtf8(bytes: Uint8Array, from: number, to: number): number {
  let i = from
  while (i < to) {
    const b0 = bytes[i] ?? 0
    if (b0 < 0x80) {
      if (b0 < 0x20 && b0 !== 0x09 && b0 !== 0x0a && b0 !== 0x0d) return i
      i++
      continue
    }
    let need: number
    let low = 0x80
    let high = 0xbf
    if (b0 >= 0xc2 && b0 <= 0xdf) need = 1
    else if (b0 === 0xe0) {
      need = 2
      low = 0xa0
    } else if ((b0 >= 0xe1 && b0 <= 0xec) || b0 === 0xee || b0 === 0xef)
      need = 2
    else if (b0 === 0xed) {
      need = 2
      high = 0x9f
    } else if (b0 === 0xf0) {
      need = 3
      low = 0x90
    } else if (b0 >= 0xf1 && b0 <= 0xf3) need = 3
    else if (b0 === 0xf4) {
      need = 3
      high = 0x8f
    } else return i
    const b1 = bytes[i + 1]
    if (b1 === undefined || b1 < low || b1 > high) return i
    for (let k = 2; k <= need; k++) {
      const next = bytes[i + k]
      if (next === undefined || next < 0x80 || next > 0xbf) return i
    }
    // U+FFFE and U+FFFF are not XML characters.
    if (b0 === 0xef && b1 === 0xbf) {
      const b2 = bytes[i + 2] ?? 0
      if (b2 === 0xbe || b2 === 0xbf) return i
    }
    i += need + 1
  }
  return -1
}

interface Scope {
  readonly parent: Scope | null
  readonly bindings: ReadonlyMap<string, string>
}

function lookup(scope: Scope | null, prefix: string): string | undefined {
  for (let s = scope; s !== null; s = s.parent) {
    const found = s.bindings.get(prefix)
    if (found !== undefined) return found
  }
  return undefined
}

interface OpenElement {
  readonly rawStart: number
  readonly rawEnd: number
  readonly name: XmlName
  readonly scope: Scope | null
  readonly skipped: boolean
  readonly skipRoot: boolean
}

interface RawAttribute {
  readonly prefix: string
  readonly local: string
  readonly value: string
  readonly valueStart: number
  readonly valueEnd: number
}

const decoder = new TextDecoder('utf-8', { fatal: true })

/** Pull reader. Construct with StrictXmlReader.open, then call next(). */
export class StrictXmlReader {
  private readonly bytes: Uint8Array
  private readonly limits: XmlStrictLimits
  private readonly skipPrefix: string | null
  private readonly skipElements: ReadonlySet<string>
  private pos: number
  private readonly stack: OpenElement[] = []
  private rootSeen = false
  private pendingEnd: XmlEvent | null = null
  private skipDepth = 0

  private constructor(
    bytes: Uint8Array,
    options: XmlStrictOptions,
    pos: number,
  ) {
    this.bytes = bytes
    this.limits = options.limits
    this.skipPrefix = options.skipUndeclared?.prefix ?? null
    this.skipElements = new Set(options.skipUndeclared?.elements ?? [])
    this.pos = pos
  }

  /**
   * Validates the whole input as UTF-8 XML characters, calling checkpoint
   * between 1 MiB chunks, and parses the optional declaration.
   */
  static async open(
    bytes: Uint8Array,
    options: XmlStrictOptions,
    checkpoint: () => Promise<void>,
  ): Promise<StrictXmlReader> {
    let from = 0
    while (from < bytes.length) {
      let to = Math.min(bytes.length, from + UTF8_CHUNK)
      // Do not split a multi-byte sequence across chunks.
      while (to < bytes.length && ((bytes[to] ?? 0) & 0xc0) === 0x80) to++
      const bad = invalidUtf8(bytes, from, to)
      if (bad >= 0)
        throw new XmlStrictError(
          'malformed-xml',
          bad,
          'Invalid UTF-8 or XML character',
        )
      from = to
      if (from < bytes.length) await checkpoint()
    }
    let pos = 0
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) pos = 3
    pos = parseDeclaration(bytes, pos)
    return new StrictXmlReader(bytes, options, pos)
  }

  /** Decodes a byte range of the validated input. */
  text(start: number, end: number): string {
    return decoder.decode(this.bytes.subarray(start, end))
  }

  next(): XmlEvent | null {
    if (this.pendingEnd !== null) {
      const event = this.pendingEnd
      this.pendingEnd = null
      return event
    }
    const bytes = this.bytes
    if (this.pos >= bytes.length) {
      if (this.stack.length > 0 || !this.rootSeen)
        this.fail('malformed-xml', 'Unexpected end of document')
      return null
    }
    if (bytes[this.pos] !== LT) return this.readText()
    const second = bytes[this.pos + 1]
    if (second === BANG) {
      if (this.startsWith(this.pos, '<!--')) return this.readComment()
      if (this.startsWith(this.pos, '<![CDATA['))
        this.fail('unsupported-xml', 'CDATA sections are not supported')
      this.fail('unsupported-xml', 'DOCTYPE and declarations are not supported')
    }
    if (second === QUESTION)
      this.fail('unsupported-xml', 'Processing instructions are not supported')
    if (second === SLASH) return this.readEndTag()
    return this.readStartTag()
  }

  private fail(
    code: XmlStrictErrorCode,
    message: string,
    at = this.pos,
  ): never {
    throw new XmlStrictError(code, at, message)
  }

  private startsWith(at: number, ascii: string): boolean {
    for (let i = 0; i < ascii.length; i++)
      if (this.bytes[at + i] !== ascii.charCodeAt(i)) return false
    return true
  }

  private readText(): XmlEvent {
    const bytes = this.bytes
    const start = this.pos
    let whitespace = true
    let i = start
    while (i < bytes.length && bytes[i] !== LT) {
      const byte = bytes[i]
      if (byte === AMP) {
        i = this.reference(i, null)
        whitespace = false
        continue
      }
      if (byte === 0x5d && bytes[i + 1] === 0x5d && bytes[i + 2] === GT)
        this.fail('malformed-xml', "']]>' is not allowed in text", i)
      if (!isSpace(byte)) whitespace = false
      i++
    }
    if (this.stack.length === 0 && !whitespace)
      this.fail('malformed-xml', 'Text outside the root element', start)
    this.pos = i
    return { kind: 'text', whitespace, start, end: i }
  }

  private readComment(): XmlEvent {
    const bytes = this.bytes
    const start = this.pos
    let i = start + 4
    for (;;) {
      if (i + 2 >= bytes.length)
        this.fail('malformed-xml', 'Unterminated comment', start)
      if (bytes[i] === 0x2d && bytes[i + 1] === 0x2d) {
        if (bytes[i + 2] !== GT)
          this.fail('malformed-xml', "'--' is not allowed in comments", i)
        break
      }
      i++
    }
    this.pos = i + 3
    return { kind: 'comment', start, end: this.pos }
  }

  /** Validates a reference at `at` ('&'), appends its text when out is given. */
  private reference(
    at: number,
    out: string[] | null,
    valueStart?: number,
  ): number {
    const checkLimit = (position: number) => {
      if (
        valueStart !== undefined &&
        position - valueStart >= this.limits.maxAttributeValueBytes
      )
        this.fail(
          'limit-exceeded',
          'Attribute value exceeds the limit',
          valueStart,
        )
    }
    const bytes = this.bytes
    let i = at + 1
    checkLimit(i)
    if (bytes[i] === 0x23) {
      i++
      checkLimit(i)
      let hex = false
      if (bytes[i] === 0x78) {
        hex = true
        i++
        checkLimit(i)
      }
      const digitsStart = i
      let code = 0
      for (;;) {
        checkLimit(i)
        const byte = bytes[i]
        if (byte === undefined) break
        let digit = -1
        if (byte >= 0x30 && byte <= 0x39) digit = byte - 0x30
        else if (hex && byte >= 0x61 && byte <= 0x66) digit = byte - 0x57
        else if (hex && byte >= 0x41 && byte <= 0x46) digit = byte - 0x37
        if (digit < 0) break
        code = code * (hex ? 16 : 10) + digit
        if (code > 0x10ffff)
          this.fail('malformed-xml', 'Character reference out of range', at)
        i++
      }
      if (i === digitsStart || bytes[i] !== 0x3b || !isXmlChar(code))
        this.fail('malformed-xml', 'Invalid character reference', at)
      if (out !== null) out.push(String.fromCodePoint(code))
      return i + 1
    }
    const nameStart = i
    while (isNameChar(bytes[i]) && i - nameStart < MAX_NAME_BYTES) {
      checkLimit(i)
      i++
    }
    checkLimit(i)
    if (bytes[i] !== 0x3b)
      this.fail('malformed-xml', 'Invalid entity reference', at)
    const name = String.fromCharCode(...bytes.subarray(nameStart, i))
    const replacement =
      name === 'lt'
        ? '<'
        : name === 'gt'
          ? '>'
          : name === 'amp'
            ? '&'
            : name === 'quot'
              ? '"'
              : name === 'apos'
                ? "'"
                : null
    if (replacement === null)
      this.fail('malformed-xml', 'Undefined entity reference', at)
    if (out !== null) out.push(replacement)
    return i + 1
  }

  private readName(): { prefix: string; local: string; raw: string } {
    const bytes = this.bytes
    const start = this.pos
    if (!isNameStart(bytes[start])) {
      const byte = bytes[start]
      if (byte !== undefined && byte >= 0x80)
        this.fail('unsupported-xml', 'Non-ASCII names are not supported')
      this.fail('malformed-xml', 'Invalid name')
    }
    let i = start + 1
    let colon = -1
    for (;;) {
      if (i - start > MAX_NAME_BYTES)
        this.fail('limit-exceeded', 'Name exceeds the limit', start)
      const byte = bytes[i]
      if (isNameChar(byte)) {
        i++
        continue
      }
      if (byte === COLON) {
        if (colon >= 0 || !isNameStart(bytes[i + 1]))
          this.fail('malformed-xml', 'Invalid qualified name', i)
        colon = i
        i++
        continue
      }
      if (byte !== undefined && byte >= 0x80)
        this.fail('unsupported-xml', 'Non-ASCII names are not supported', i)
      break
    }
    this.pos = i
    const raw = String.fromCharCode(...bytes.subarray(start, i))
    if (colon < 0) return { prefix: '', local: raw, raw }
    const split = colon - start
    return { prefix: raw.slice(0, split), local: raw.slice(split + 1), raw }
  }

  private skipSpaces(): boolean {
    const start = this.pos
    while (isSpace(this.bytes[this.pos])) this.pos++
    return this.pos > start
  }

  private readValue(): {
    value: string
    valueStart: number
    valueEnd: number
  } {
    const bytes = this.bytes
    const quote = bytes[this.pos]
    if (quote !== QUOT && quote !== APOS)
      this.fail('malformed-xml', 'Attribute value must be quoted')
    const valueStart = this.pos + 1
    const limit = this.limits.maxAttributeValueBytes
    let i = valueStart
    let plain = true
    for (;;) {
      const byte = bytes[i]
      if (byte === undefined)
        this.fail('malformed-xml', 'Unterminated attribute value', valueStart)
      if (
        i - valueStart > limit ||
        (i - valueStart === limit && byte !== quote)
      )
        this.fail(
          'limit-exceeded',
          'Attribute value exceeds the limit',
          valueStart,
        )
      if (byte === quote) break
      if (byte === LT)
        this.fail('malformed-xml', "'<' is not allowed in attribute values", i)
      if (byte === AMP) {
        plain = false
        i = this.reference(i, null, valueStart)
        continue
      }
      if (byte === 0x09 || byte === 0x0a || byte === 0x0d) plain = false
      i++
    }
    const valueEnd = i
    this.pos = i + 1
    if (plain)
      return { value: this.text(valueStart, valueEnd), valueStart, valueEnd }
    // Attribute-value normalization: line ends then whitespace become spaces.
    const parts: string[] = []
    let run = valueStart
    let j = valueStart
    while (j < valueEnd) {
      const byte = bytes[j]
      if (byte === AMP) {
        parts.push(this.text(run, j))
        j = this.reference(j, parts)
        run = j
        continue
      }
      if (byte === 0x09 || byte === 0x0a || byte === 0x0d) {
        parts.push(this.text(run, j), ' ')
        j += byte === 0x0d && bytes[j + 1] === 0x0a ? 2 : 1
        run = j
        continue
      }
      j++
    }
    parts.push(this.text(run, valueEnd))
    return { value: parts.join(''), valueStart, valueEnd }
  }

  private readStartTag(): XmlEvent {
    const bytes = this.bytes
    const start = this.pos
    if (this.stack.length === 0 && this.rootSeen)
      this.fail('malformed-xml', 'Content after the root element')
    this.pos++
    const qname = this.readName()
    const raw: RawAttribute[] = []
    const rawNames = new Set<string>()
    let selfClosing = false
    let close: number
    for (;;) {
      const spaced = this.skipSpaces()
      const byte = bytes[this.pos]
      if (byte === GT) {
        close = this.pos
        this.pos++
        break
      }
      if (byte === SLASH && bytes[this.pos + 1] === GT) {
        close = this.pos
        selfClosing = true
        this.pos += 2
        break
      }
      if (byte === undefined)
        this.fail('malformed-xml', 'Unterminated start tag', start)
      if (!spaced)
        this.fail('malformed-xml', 'Attributes must be separated by space')
      const name = this.readName()
      this.skipSpaces()
      if (bytes[this.pos] !== EQ) this.fail('malformed-xml', "Expected '='")
      this.pos++
      this.skipSpaces()
      const value = this.readValue()
      if (raw.length >= this.limits.maxAttributes)
        this.fail('limit-exceeded', 'Too many attributes', start)
      if (rawNames.has(name.raw))
        this.fail('malformed-xml', 'Duplicate attribute', start)
      rawNames.add(name.raw)
      raw.push({ prefix: name.prefix, local: name.local, ...value })
    }
    const depth = this.stack.length + 1
    if (depth > this.limits.maxDepth)
      this.fail('limit-exceeded', 'Element nesting is too deep', start)

    const parent = this.stack[this.stack.length - 1]
    const parentScope = parent?.scope ?? null
    const bindings = new Map<string, string>()
    const attributes: RawAttribute[] = []
    for (const attribute of raw) {
      if (attribute.prefix === '' && attribute.local === 'xmlns') {
        if (
          attribute.value === XML_NAMESPACE ||
          attribute.value === XMLNS_NAMESPACE
        )
          this.fail('malformed-xml', 'Reserved namespace', start)
        bindings.set('', attribute.value)
      } else if (attribute.prefix === 'xmlns') {
        if (attribute.local === 'xmlns')
          this.fail('malformed-xml', 'Reserved prefix xmlns', start)
        if (attribute.local === 'xml') {
          if (attribute.value !== XML_NAMESPACE)
            this.fail('malformed-xml', 'Reserved prefix xml', start)
          continue
        }
        if (
          attribute.value === '' ||
          attribute.value === XML_NAMESPACE ||
          attribute.value === XMLNS_NAMESPACE
        )
          this.fail('malformed-xml', 'Invalid namespace declaration', start)
        bindings.set(attribute.local, attribute.value)
      } else attributes.push(attribute)
    }
    const scope: Scope | null =
      bindings.size > 0 ? { parent: parentScope, bindings } : parentScope

    const inSkip = this.skipDepth > 0
    let skipRoot = false
    const elementNamespace = this.resolve(scope, qname.prefix, true)
    if (elementNamespace === undefined) {
      const tolerated =
        this.skipPrefix !== null && qname.prefix === this.skipPrefix
      if (!tolerated || (!inSkip && !this.skipElements.has(qname.local)))
        this.fail('malformed-xml', `Undeclared prefix "${qname.prefix}"`, start)
      if (!inSkip) skipRoot = true
    }
    const skipped = inSkip || skipRoot
    const name: XmlName = {
      prefix: qname.prefix,
      local: qname.local,
      namespace: elementNamespace ?? null,
    }
    const resolved: XmlAttribute[] = []
    const seen = new Set<string>()
    for (const attribute of attributes) {
      let namespace: string | null = null
      if (attribute.prefix !== '') {
        const found = this.resolve(scope, attribute.prefix, false)
        if (found === undefined) {
          if (!skipped || attribute.prefix !== this.skipPrefix)
            this.fail(
              'malformed-xml',
              `Undeclared prefix "${attribute.prefix}"`,
              start,
            )
        } else namespace = found
      }
      const key = `${namespace ?? `#${attribute.prefix}`}|${attribute.local}`
      if (seen.has(key))
        this.fail('malformed-xml', 'Duplicate attribute', start)
      seen.add(key)
      resolved.push({ ...attribute, namespace })
    }
    this.rootSeen = true
    if (skipRoot) this.skipDepth = 1
    else if (inSkip) this.skipDepth++
    const end = this.pos
    const event: XmlEvent = {
      kind: 'start',
      name,
      attributes: resolved,
      declarations: bindings,
      selfClosing,
      skipped,
      depth,
      start,
      close,
      end,
    }
    const open: OpenElement = {
      rawStart: start + 1,
      rawEnd: start + 1 + qname.raw.length,
      name,
      scope,
      skipped,
      skipRoot,
    }
    if (selfClosing) {
      this.leave(open)
      this.pendingEnd = { kind: 'end', name, skipped, depth, start, end }
    } else this.stack.push(open)
    return event
  }

  private resolve(
    scope: Scope | null,
    prefix: string,
    element: boolean,
  ): string | null | undefined {
    if (prefix === 'xml') return XML_NAMESPACE
    if (prefix === '') {
      if (!element) return null
      const found = lookup(scope, '')
      return found === undefined || found === '' ? null : found
    }
    return lookup(scope, prefix)
  }

  private leave(open: OpenElement): void {
    if (open.skipped) this.skipDepth = open.skipRoot ? 0 : this.skipDepth - 1
  }

  private readEndTag(): XmlEvent {
    const start = this.pos
    this.pos += 2
    const nameStart = this.pos
    const qname = this.readName()
    this.skipSpaces()
    if (this.bytes[this.pos] !== GT)
      this.fail('malformed-xml', "Expected '>'", start)
    this.pos++
    const open = this.stack.pop()
    if (open === undefined)
      this.fail('malformed-xml', 'Unexpected end tag', start)
    const length = open.rawEnd - open.rawStart
    let matches = this.pos - 1 >= nameStart && qname.raw.length === length
    for (let i = 0; matches && i < length; i++)
      if (this.bytes[nameStart + i] !== this.bytes[open.rawStart + i])
        matches = false
    if (!matches) this.fail('malformed-xml', 'Mismatched end tag', start)
    this.leave(open)
    return {
      kind: 'end',
      name: open.name,
      skipped: open.skipped,
      depth: this.stack.length + 1,
      start,
      end: this.pos,
    }
  }
}

const DECLARATION =
  /^<\?xml\s+version\s*=\s*(["'])1\.0\1(?:\s+encoding\s*=\s*(["'])(?:utf-8|UTF-8)\2)?(?:\s+standalone\s*=\s*(["'])(?:yes|no)\3)?\s*\?>$/

function parseDeclaration(bytes: Uint8Array, pos: number): number {
  const head = '<?xml'
  for (let i = 0; i < head.length; i++)
    if (bytes[pos + i] !== head.charCodeAt(i)) return pos
  if (!isSpace(bytes[pos + head.length])) return pos
  const limit = Math.min(bytes.length, pos + 256)
  for (let i = pos; i + 1 < limit; i++) {
    if (bytes[i] === QUESTION && bytes[i + 1] === GT) {
      const text = String.fromCharCode(...bytes.subarray(pos, i + 2))
      if (!DECLARATION.test(text))
        throw new XmlStrictError(
          'unsupported-xml',
          pos,
          'Unsupported XML declaration',
        )
      return i + 2
    }
  }
  throw new XmlStrictError('malformed-xml', pos, 'Unterminated declaration')
}
