// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

/**
 * Prepared XML and transform records for a new negative part, ported from
 * `src/embedder/threemf.py` (`_mesh_object`, `_part_xml`, `_component_matrix`).
 *
 * The port returns prepared text and records only. It never opens an archive,
 * never edits a project file and never talks to a printer: the caller supplies
 * the mesh, the part and the project facts as plain data.
 *
 * Deviations from the source, all deliberate:
 *
 * - `uuid.uuid4()` is not called. The caller supplies the UUID text, so the
 *   port has no randomness and no clock.
 * - The source reads `Package` (`item`, `plate_origin`, `bed`, `plate_count`)
 *   from a parsed zip. Here those facts arrive as a snapshot.
 * - The source lets `geometry.inverse` raise `ValueError` and `Package.item` /
 *   `Package.plate_origin` raise `ThreeMFError`. Here every failure is a typed
 *   refusal; nothing throws.
 * - The source writes ids and the production prefix into the XML unescaped and
 *   formats indices with `%d`, which truncates. This port refuses malformed
 *   ids, prefixes, UUIDs and non-integer indices instead of emitting XML that
 *   a parser would reject or geometry that no longer matches the snapshot.
 * - The source trusts its callers for finite numbers. This port refuses
 *   non-finite coordinates, transforms and bed bounds.
 *
 * `geometry.fmt` is ported exactly, including CPython's round-half-to-even on
 * ties, which `Number.prototype.toExponential` does not reproduce. `mul` and
 * `det` port CPython's `sum()`, which has used Neumaier compensated summation
 * for floats since 3.12; the fixtures were derived on CPython 3.14.4, so naive
 * addition would differ from the source in the last bits.
 */

import {
  plateOrigin,
  PlateOriginError,
  type BedBounds,
  type Matrix4,
} from './embedder-variable-layers'

/** A vertex in millimetres, object-local, exactly as the source's `Addition.verts`. */
export type MeshVertex = readonly [number, number, number]

/** Three vertex positions, wound counter-clockwise when seen from outside. */
export type MeshTriangle = readonly [number, number, number]

/**
 * Stable codes for the page, mirroring the source's `ThreeMFError.code` where
 * the source has one (`bad_item`, `bad_mesh`, `no_bed`). The remaining codes
 * are refusals this port adds; see the module comment.
 */
export type MeshXmlRefusalCode =
  | 'bad_face_count'
  | 'bad_id'
  | 'bad_item'
  | 'bad_mesh'
  | 'bad_plate'
  | 'bad_plate_count'
  | 'bad_production_prefix'
  | 'bad_uuid'
  | 'missing_uuid'
  | 'no_bed'
  | 'non_finite'
  | 'singular_matrix'
  | 'unexpected_uuid'

/** A refusal: `code` is stable, `detail` mirrors the source wording where it has one. */
export interface MeshXmlRefusal {
  readonly ok: false
  readonly code: MeshXmlRefusalCode
  /** English detail, the source's own wording where the source has one. */
  readonly detail: string
  /** Accessible pt-BR copy for the page. */
  readonly reason: string
}

/** Everything `_mesh_object` needs, supplied as data. */
export interface MeshObjectSnapshot {
  /** The new object id, written into `id="..."` unchanged. */
  readonly id: string
  /** Vertices in millimetres, in the order they must be written. */
  readonly vertices: readonly MeshVertex[]
  /** Triangles in the order and winding they must be written. */
  readonly triangles: readonly MeshTriangle[]
  /**
   * The first non-empty XML prefix bound to the production namespace in the
   * model file that will hold the mesh, or null when the file binds none.
   */
  readonly productionPrefix: string | null
  /**
   * The UUID text the source would have generated. Required exactly when
   * `productionPrefix` is set, and ignored (must be null) otherwise.
   */
  readonly uuid: string | null
}

/** Everything `_part_xml` needs, supplied as data. */
export interface PartSnapshot {
  /** The new part id, written into `id="..."` unchanged. */
  readonly id: string
  /** Part name, written as an escaped attribute value. */
  readonly name: string
  /** Part-to-object transform, written as the Orca `matrix` metadata text. */
  readonly matrix: Matrix4
  /** Extruder slot, written as an escaped attribute value. */
  readonly extruder: string
  /** Number of triangles in the mesh this part describes. */
  readonly faceCount: number
}

/** A build item as `_component_matrix` reads it from `Package.items`. */
export interface BuildItemSnapshot {
  /** Position of the item in `<build>`, the source's `Item.index`. */
  readonly index: number
  /** Object frame to project frame transform. */
  readonly transform: Matrix4
  /** 1-based plate; null and 0 both mean plate 1, as the source's `plate or 1`. */
  readonly plate: number | null
}

/** Everything `_component_matrix` needs, supplied as data. */
export interface ComponentMatrixSnapshot {
  /** Build items, in any order; the first match for `itemIndex` wins. */
  readonly items: readonly BuildItemSnapshot[]
  /** The build item the pocket transform was planned on. */
  readonly itemIndex: number
  /** Number of plates in the project, used for the plate grid. */
  readonly plateCount: number
  /** Printable area as `((min x, min y), (max x, max y))`, or null when unknown. */
  readonly bed: BedBounds | null
  /** Local pocket frame to plate frame transform, the source's `Addition.transform`. */
  readonly transform: Matrix4
}

/** The object-frame transform of the new part, ready to be written. */
export interface ComponentTransformRecord {
  /** Object-frame transform, right-handed. */
  readonly matrix: Matrix4
  /** The same transform as 3MF `transform` text: 12 numbers, column by column. */
  readonly transform3mf: string
  /** The same transform as Orca `matrix` metadata text: 16 numbers, row-major. */
  readonly matrixConfig: string
  /** True when the source had to mirror the transform back to right-handed. */
  readonly mirrored: boolean
}

export type MeshObjectResult =
  { readonly ok: true; readonly xml: string } | MeshXmlRefusal

export type PartResult =
  { readonly ok: true; readonly xml: string } | MeshXmlRefusal

export type ComponentMatrixResult =
  ({ readonly ok: true } & ComponentTransformRecord) | MeshXmlRefusal

const SIGNIFICANT_DIGITS = 9
const ID_PATTERN = /^[A-Za-z0-9_.-]+$/
const PREFIX_PATTERN = /^[\p{L}_][\p{L}\p{N}_.-]*$/u
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

function refuse(
  code: MeshXmlRefusalCode,
  detail: string,
  reason: string,
): MeshXmlRefusal {
  return { ok: false, code, detail, reason }
}

// ---------------------------------------------------------------- numbers

/**
 * The exact decimal digits of a finite non-zero double, with `decpt` such that
 * the value is `0.<digits> * 10 ** decpt`. `%.9g` rounds the exact binary
 * value, so the port must round the exact value too.
 */
function exactDecimal(value: number): { digits: string; decpt: number } {
  const buffer = new ArrayBuffer(8)
  const view = new DataView(buffer)
  view.setFloat64(0, value, false)
  const high = view.getUint32(0, false)
  const low = view.getUint32(4, false)
  const biased = (high >>> 20) & 0x7ff
  let mantissa = (BigInt(high & 0xfffff) << 32n) | BigInt(low)
  let exponent: number
  if (biased === 0) {
    exponent = -1074
  } else {
    mantissa |= 1n << 52n
    exponent = biased - 1075
  }
  if (exponent >= 0) {
    const digits = (mantissa << BigInt(exponent)).toString()
    return { digits, decpt: digits.length }
  }
  const scale = -exponent
  const digits = (mantissa * 5n ** BigInt(scale)).toString()
  return { digits, decpt: digits.length - scale }
}

/** Rounds exact decimal digits to 9 significant digits, ties to even. */
function roundToSignificantDigits(input: { digits: string; decpt: number }): {
  digits: string
  decpt: number
} {
  const { digits, decpt } = input
  if (digits.length <= SIGNIFICANT_DIGITS) return { digits, decpt }
  const kept = digits.slice(0, SIGNIFICANT_DIGITS)
  const rest = digits.slice(SIGNIFICANT_DIGITS)
  const first = rest[0]!
  let roundUp = false
  if (first > '5') {
    roundUp = true
  } else if (first === '5') {
    // An exact tie rounds to even, as CPython's %g does.
    roundUp = /[1-9]/.test(rest.slice(1))
      ? true
      : Number(kept[kept.length - 1]) % 2 === 1
  }
  if (!roundUp) return { digits: kept, decpt }
  const carried = (BigInt(kept) + 1n).toString()
  return carried.length > kept.length
    ? { digits: carried, decpt: decpt + 1 }
    : { digits: carried, decpt }
}

/** `geometry.fmt`: `%.9g` with `-0` and `0` written as `0`. */
function formatNumber(value: number): string {
  if (value === 0) return '0'
  const { digits, decpt } = roundToSignificantDigits(
    exactDecimal(Math.abs(value)),
  )
  const significant = digits.replace(/0+$/, '') || '0'
  let text: string
  if (decpt <= -4 || decpt > SIGNIFICANT_DIGITS) {
    const mantissa =
      significant.length > 1
        ? `${significant[0]}.${significant.slice(1)}`
        : significant
    const exponent = decpt - 1
    const magnitude = String(Math.abs(exponent)).padStart(2, '0')
    text = `${mantissa}e${exponent < 0 ? '-' : '+'}${magnitude}`
  } else if (decpt <= 0) {
    text = `0.${'0'.repeat(-decpt)}${significant}`
  } else if (decpt >= significant.length) {
    text = significant + '0'.repeat(decpt - significant.length)
  } else {
    text = `${significant.slice(0, decpt)}.${significant.slice(decpt)}`
  }
  return value < 0 ? `-${text}` : text
}

// --------------------------------------------------------------- matrices

/**
 * CPython's `sum()` over floats: Neumaier compensated summation since 3.12,
 * starting from the integer 0 the source's `sum(...)` calls start from.
 */
function sum(terms: readonly [number, number, number, number]): number {
  let total = 0
  let compensation = 0
  for (const term of terms) {
    const next = total + term
    if (Math.abs(total) >= Math.abs(term)) compensation += total - next + term
    else compensation += term - next + total
    total = next
  }
  return total + compensation
}

/** `geometry.mul`: row-major 4x4 product, summed the way the source sums it. */
function mul(a: Matrix4, b: Matrix4): Matrix4 {
  const out: number[] = []
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      out.push(
        sum([
          a[row * 4]! * b[column]!,
          a[row * 4 + 1]! * b[4 + column]!,
          a[row * 4 + 2]! * b[8 + column]!,
          a[row * 4 + 3]! * b[12 + column]!,
        ]),
      )
    }
  }
  return out as unknown as Matrix4
}

/** `geometry._cofactors`: the 4x4 cofactor matrix, row-major. */
function cofactors(m: Matrix4): number[] {
  const a = [m.slice(0, 4), m.slice(4, 8), m.slice(8, 12), m.slice(12, 16)]
  const minor = (top: readonly number[], bottom: readonly number[]) =>
    [
      top[0]! * bottom[1]! - top[1]! * bottom[0]!,
      top[0]! * bottom[2]! - top[2]! * bottom[0]!,
      top[0]! * bottom[3]! - top[3]! * bottom[0]!,
      top[1]! * bottom[2]! - top[2]! * bottom[1]!,
      top[1]! * bottom[3]! - top[3]! * bottom[1]!,
      top[2]! * bottom[3]! - top[3]! * bottom[2]!,
    ] as const
  const [s0, s1, s2, s3, s4, s5] = minor(a[0]!, a[1]!)
  const [c0, c1, c2, c3, c4, c5] = minor(a[2]!, a[3]!)
  return [
    a[1]![1]! * c5 - a[1]![2]! * c4 + a[1]![3]! * c3,
    -(a[1]![0]! * c5 - a[1]![2]! * c2 + a[1]![3]! * c1),
    a[1]![0]! * c4 - a[1]![1]! * c2 + a[1]![3]! * c0,
    -(a[1]![0]! * c3 - a[1]![1]! * c1 + a[1]![2]! * c0),
    -(a[0]![1]! * c5 - a[0]![2]! * c4 + a[0]![3]! * c3),
    a[0]![0]! * c5 - a[0]![2]! * c2 + a[0]![3]! * c1,
    -(a[0]![0]! * c4 - a[0]![1]! * c2 + a[0]![3]! * c0),
    a[0]![0]! * c3 - a[0]![1]! * c1 + a[0]![2]! * c0,
    a[3]![1]! * s5 - a[3]![2]! * s4 + a[3]![3]! * s3,
    -(a[3]![0]! * s5 - a[3]![2]! * s2 + a[3]![3]! * s1),
    a[3]![0]! * s4 - a[3]![1]! * s2 + a[3]![3]! * s0,
    -(a[3]![0]! * s3 - a[3]![1]! * s1 + a[3]![2]! * s0),
    -(a[2]![1]! * s5 - a[2]![2]! * s4 + a[2]![3]! * s3),
    a[2]![0]! * s5 - a[2]![2]! * s2 + a[2]![3]! * s1,
    -(a[2]![0]! * s4 - a[2]![1]! * s2 + a[2]![3]! * s0),
    a[2]![0]! * s3 - a[2]![1]! * s1 + a[2]![2]! * s0,
  ]
}

/** `geometry.det`: expansion along the first row of the cofactor matrix. */
function det(m: Matrix4): number {
  const cof = cofactors(m)
  return sum([m[0] * cof[0]!, m[1] * cof[1]!, m[2] * cof[2]!, m[3] * cof[3]!])
}

/**
 * `geometry.inverse`: adjugate over determinant, or null where the source
 * raises `ValueError('singular matrix')` for `abs(d) < 1e-12`.
 */
function inverse(m: Matrix4): Matrix4 | null {
  const cof = cofactors(m)
  const d = sum([
    m[0] * cof[0]!,
    m[1] * cof[1]!,
    m[2] * cof[2]!,
    m[3] * cof[3]!,
  ])
  if (Math.abs(d) < 1e-12) return null
  const out: number[] = []
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      out.push(cof[column * 4 + row]! / d)
    }
  }
  return out as unknown as Matrix4
}

/** `geometry.translation`. */
function translation(x: number, y: number, z: number): Matrix4 {
  return [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1]
}

/** `geometry.scale`. */
function scale(sx: number, sy: number, sz: number): Matrix4 {
  return [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, 0, 0, 0, 1]
}

/** `geometry.to_3mf`: 12 numbers, column by column. */
function to3mf(m: Matrix4): string {
  return [
    m[0],
    m[4],
    m[8],
    m[1],
    m[5],
    m[9],
    m[2],
    m[6],
    m[10],
    m[3],
    m[7],
    m[11],
  ]
    .map(formatNumber)
    .join(' ')
}

/** `geometry.to_config`: 16 numbers, row-major. */
function toConfig(m: Matrix4): string {
  return m.map(formatNumber).join(' ')
}

// -------------------------------------------------------------------- XML

/**
 * `xml.sax.saxutils.quoteattr`: escapes `&`, `>`, `<`, then newline, carriage
 * return and tab, and picks the quote character that needs no further escape.
 */
function quoteAttribute(value: string): string {
  const escaped = value
    .replace(/&/g, '&amp;')
    .replace(/>/g, '&gt;')
    .replace(/</g, '&lt;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;')
    .replace(/\t/g, '&#9;')
  if (!escaped.includes('"')) return `"${escaped}"`
  if (!escaped.includes("'")) return `'${escaped}'`
  return `"${escaped.replace(/"/g, '&quot;')}"`
}

function isFiniteMatrix(m: Matrix4): boolean {
  return m.every((value) => Number.isFinite(value))
}

function badId(id: string): MeshXmlRefusal {
  return refuse(
    'bad_id',
    `id ${id} cannot be written as an XML attribute`,
    'O identificador informado não pode ser escrito com segurança no XML.',
  )
}

function nonFinite(what: string): MeshXmlRefusal {
  return refuse(
    'non_finite',
    `${what} is not finite`,
    'Os valores informados precisam ser números finitos.',
  )
}

/**
 * The `<object>` element holding the new mesh, with vertices and triangles in
 * the order given and no unit attribute, exactly as `_mesh_object` writes it.
 */
export function meshObjectXml(snapshot: MeshObjectSnapshot): MeshObjectResult {
  const { id, vertices, triangles, productionPrefix, uuid } = snapshot
  if (!ID_PATTERN.test(id)) return badId(id)
  if (productionPrefix !== null && !PREFIX_PATTERN.test(productionPrefix))
    return refuse(
      'bad_production_prefix',
      `prefix ${productionPrefix} is not an XML prefix`,
      'O prefixo do namespace de produção não é um nome XML válido.',
    )
  if (productionPrefix === null && uuid !== null)
    return refuse(
      'unexpected_uuid',
      'a UUID was supplied for a file without a production prefix',
      'Não informe UUID quando o arquivo não tiver prefixo de produção.',
    )
  if (productionPrefix !== null && uuid === null)
    return refuse(
      'missing_uuid',
      'the production prefix needs a UUID',
      'Informe o UUID da malha quando o prefixo de produção estiver definido.',
    )
  if (uuid !== null && !UUID_PATTERN.test(uuid))
    return refuse(
      'bad_uuid',
      `UUID ${uuid} is not in canonical form`,
      'O UUID informado não está no formato canônico.',
    )
  for (const vertex of vertices) {
    if (!vertex.every((coordinate) => Number.isFinite(coordinate)))
      return nonFinite(`a vertex of object ${id}`)
  }
  for (const triangle of triangles) {
    for (const index of triangle) {
      if (!Number.isInteger(index))
        return refuse(
          'bad_mesh',
          `object ${id} has a triangle index that is not an integer`,
          'A malha gerada tem um índice de triângulo que não é um número inteiro.',
        )
      if (index < 0 || index >= vertices.length)
        return refuse(
          'bad_mesh',
          `object ${id} has a triangle outside its vertices`,
          'A malha gerada tem um triângulo fora dos vértices informados.',
        )
    }
  }
  const uuidAttribute =
    productionPrefix === null ? '' : ` ${productionPrefix}:UUID="${uuid}"`
  const verticesXml = vertices
    .map(
      (vertex) =>
        `     <vertex x="${formatNumber(vertex[0])}" y="${formatNumber(vertex[1])}" z="${formatNumber(vertex[2])}"/>\n`,
    )
    .join('')
  const trianglesXml = triangles
    .map(
      (triangle) =>
        `     <triangle v1="${triangle[0]}" v2="${triangle[1]}" v3="${triangle[2]}"/>\n`,
    )
    .join('')
  return {
    ok: true,
    xml:
      `  <object id="${id}"${uuidAttribute} type="other">\n` +
      '   <mesh>\n' +
      `    <vertices>\n${verticesXml}    </vertices>\n` +
      `    <triangles>\n${trianglesXml}    </triangles>\n` +
      '   </mesh>\n' +
      '  </object>\n',
  }
}

/**
 * The `<part>` element for `model_settings.config`, with the escaped name and
 * extruder and the row-major matrix text, exactly as `_part_xml` writes it.
 */
export function partXml(snapshot: PartSnapshot): PartResult {
  const { id, name, matrix, extruder, faceCount } = snapshot
  if (!ID_PATTERN.test(id)) return badId(id)
  if (!isFiniteMatrix(matrix)) return nonFinite(`the matrix of part ${id}`)
  if (!Number.isSafeInteger(faceCount) || faceCount < 0)
    return refuse(
      'bad_face_count',
      `part ${id} has a face count that is not a non-negative integer`,
      'A contagem de faces precisa ser um número inteiro não negativo.',
    )
  return {
    ok: true,
    xml:
      `    <part id="${id}" subtype="negative_part">\n` +
      `      <metadata key="name" value=${quoteAttribute(name)}/>\n` +
      `      <metadata key="matrix" value="${toConfig(matrix)}"/>\n` +
      `      <metadata key="extruder" value=${quoteAttribute(extruder)}/>\n` +
      `      <mesh_stat face_count="${faceCount}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>\n` +
      '    </part>\n',
  }
}

/**
 * The object-frame transform of the new part: `inverse(item) x pocket world`,
 * made right-handed, exactly as `_component_matrix` computes it.
 */
export function componentMatrix(
  snapshot: ComponentMatrixSnapshot,
): ComponentMatrixResult {
  const { items, itemIndex, plateCount, bed, transform } = snapshot
  const item = items.find((candidate) => candidate.index === itemIndex)
  if (item === undefined)
    return refuse(
      'bad_item',
      `no build item ${itemIndex}`,
      'O item de construção informado não existe no projeto.',
    )
  if (
    item.plate !== null &&
    (!Number.isSafeInteger(item.plate) || item.plate < 0)
  )
    return refuse(
      'bad_plate',
      `build item ${itemIndex} has a plate that is not a non-negative integer`,
      'A placa do item de construção precisa ser um número inteiro não negativo.',
    )
  if (!Number.isSafeInteger(plateCount) || plateCount < 0)
    return refuse(
      'bad_plate_count',
      `plate count ${plateCount} is not a non-negative integer`,
      'A quantidade de placas precisa ser um número inteiro não negativo.',
    )
  let origin: readonly [number, number]
  try {
    origin = plateOrigin(item.plate || 1, plateCount, bed)
  } catch (error) {
    if (error instanceof PlateOriginError)
      return refuse(
        'no_bed',
        error.detail,
        'A área imprimível é desconhecida; não é possível distinguir as placas.',
      )
    throw error
  }
  if (!origin.every((value) => Number.isFinite(value)))
    return nonFinite('the printable area')
  if (!isFiniteMatrix(item.transform)) return nonFinite('the item transform')
  if (!isFiniteMatrix(transform)) return nonFinite('the pocket transform')
  const world = mul(translation(origin[0], origin[1], 0), transform)
  const inverseItem = inverse(item.transform)
  if (inverseItem === null)
    return refuse(
      'singular_matrix',
      'singular matrix',
      'A transformação do item de construção não pode ser invertida.',
    )
  const combined = mul(inverseItem, world)
  const mirrored = det(combined) < 0
  const matrix = mirrored ? mul(combined, scale(-1, 1, 1)) : combined
  return {
    ok: true,
    matrix,
    transform3mf: to3mf(matrix),
    matrixConfig: toConfig(matrix),
    mirrored,
  }
}
