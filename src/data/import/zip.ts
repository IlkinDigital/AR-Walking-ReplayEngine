/**
 * Minimal, dependency-free ZIP reader for local session archives. Reads the
 * central directory and inflates entries with the platform's
 * DecompressionStream('deflate-raw') (all evergreen browsers, Node ≥ 18).
 * Supports stored (0) and deflate (8) entries. ZIP64 and encryption are
 * rejected with a clear message. Nothing leaves the machine.
 */

export class ZipError extends Error {}

export interface ZipEntry {
  /** Path inside the archive, forward slashes. */
  path: string
  compressedSize: number
  size: number
  method: number
  read(): Promise<Uint8Array>
}

const EOCD = 0x06054b50
const CEN = 0x02014b50
const LOC = 0x04034b50

export const isZip = (bytes: Uint8Array) => bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5) && (bytes[3] === 4 || bytes[3] === 6)

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new ZipError('This browser cannot decompress ZIP files. Extract the archive and import the folder or the four CSV files instead.')
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export function listZip(bytes: Uint8Array): ZipEntry[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // End of central directory: 22 bytes + comment (≤ 65535).
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === EOCD) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new ZipError('This is not a readable ZIP archive (no central directory found).')
  const count = dv.getUint16(eocd + 10, true)
  const cdSize = dv.getUint32(eocd + 12, true)
  const cdOffset = dv.getUint32(eocd + 16, true)
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new ZipError('ZIP64 archives are not supported. Re-create the archive with standard ZIP, or import the folder.')
  if (cdOffset + cdSize > bytes.length) throw new ZipError('The ZIP archive is truncated.')

  const decoder = new TextDecoder()
  const entries: ZipEntry[] = []
  let p = cdOffset
  for (let k = 0; k < count; k++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== CEN) throw new ZipError('The ZIP central directory is corrupt.')
    const flags = dv.getUint16(p + 8, true)
    const method = dv.getUint16(p + 10, true)
    const compressedSize = dv.getUint32(p + 20, true)
    const size = dv.getUint32(p + 24, true)
    const nameLen = dv.getUint16(p + 28, true)
    const extraLen = dv.getUint16(p + 30, true)
    const commentLen = dv.getUint16(p + 32, true)
    const localOffset = dv.getUint32(p + 42, true)
    const path = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen)).replaceAll('\\', '/')
    p += 46 + nameLen + extraLen + commentLen
    if (path.endsWith('/')) continue
    if (flags & 1) throw new ZipError(`"${path}" is encrypted; encrypted archives are not supported.`)
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw new ZipError('ZIP64 archives are not supported.')
    entries.push({
      path,
      compressedSize,
      size,
      method,
      read: async () => {
        if (localOffset + 30 > bytes.length || dv.getUint32(localOffset, true) !== LOC) throw new ZipError(`The local header of "${path}" is corrupt.`)
        const start = localOffset + 30 + dv.getUint16(localOffset + 26, true) + dv.getUint16(localOffset + 28, true)
        const data = bytes.subarray(start, start + compressedSize)
        if (data.length !== compressedSize) throw new ZipError(`"${path}" is truncated in the archive.`)
        if (method === 0) return data
        if (method === 8) return inflateRaw(data)
        throw new ZipError(`"${path}" uses compression method ${method}; only stored and deflate are supported.`)
      },
    })
  }
  return entries
}

/** Files that are archive debris rather than content. */
export const isJunkPath = (path: string) => /(^|\/)(__MACOSX|\.DS_Store)(\/|$)|(^|\/)\._/.test(path)
