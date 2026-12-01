/**
 * Collect files from <input type=file> (multi-select or webkitdirectory) and
 * from drag-and-drop, including dropped folders. Everything is read locally.
 */
import type { InputFile } from './detect'

/**
 * Read one File completely. A failed read (permissions, a cloud placeholder
 * that cannot be fetched, the file changing on disk) or a short read is kept
 * on the result and reported by name instead of being parsed as partial data.
 */
export async function toInput(file: Pick<File, 'name' | 'size' | 'arrayBuffer'> & { webkitRelativePath?: string }, path?: string): Promise<InputFile> {
  const p = path || file.webkitRelativePath || file.name
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (bytes.length !== file.size) {
      return { path: p, size: file.size, bytes, readError: { code: 'incomplete-read', message: `only ${bytes.length.toLocaleString()} of ${file.size.toLocaleString()} bytes could be read (the file changed or is still being copied).` } }
    }
    return { path: p, size: file.size, bytes }
  } catch (e) {
    const err = e as Error
    return { path: p, size: file.size, bytes: new Uint8Array(0), readError: { code: 'read-failed', message: `${err.name && err.name !== 'Error' ? `${err.name}: ` : ''}${err.message || 'the browser refused to read it'}` } }
  }
}

export async function fromFileList(list: FileList | File[]): Promise<InputFile[]> {
  return Promise.all(Array.from(list).map((f) => toInput(f)))
}

interface FsEntry {
  isFile: boolean
  isDirectory: boolean
  name: string
  fullPath: string
  file?(ok: (f: File) => void, err: (e: unknown) => void): void
  createReader?(): { readEntries(ok: (e: FsEntry[]) => void, err: (e: unknown) => void): void }
}

async function walk(entry: FsEntry, out: InputFile[], depth = 0): Promise<void> {
  if (depth > 6) return
  if (entry.isFile && entry.file) {
    const path = entry.fullPath.replace(/^\//, '')
    try {
      const file = await new Promise<File>((res, rej) => entry.file!(res, rej))
      out.push(await toInput(file, path))
    } catch (e) {
      out.push({ path, size: 0, bytes: new Uint8Array(0), readError: { code: 'read-failed', message: (e as Error)?.message || 'the browser refused to read it' } })
    }
    return
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader()
    // readEntries returns results in batches until an empty batch.
    for (;;) {
      const batch = await new Promise<FsEntry[]>((res, rej) => reader.readEntries(res, rej))
      if (!batch.length) break
      for (const e of batch) await walk(e, out, depth + 1)
    }
  }
}

/** Files and folders dropped on the page. Falls back to plain files where entries are unsupported. */
export async function fromDataTransfer(dt: DataTransfer): Promise<InputFile[]> {
  const items = Array.from(dt.items ?? [])
  const entries = items
    .map((it) => (it.kind === 'file' && 'webkitGetAsEntry' in it ? (it.webkitGetAsEntry() as unknown as FsEntry | null) : null))
    .filter((e): e is FsEntry => e !== null)
  if (entries.length && entries.length === items.filter((i) => i.kind === 'file').length) {
    const out: InputFile[] = []
    for (const e of entries) await walk(e, out)
    return out
  }
  return fromFileList(dt.files)
}

/** Whether this browser supports choosing a whole folder in a file input. */
export const supportsDirectoryInput = () => typeof document !== 'undefined' && 'webkitdirectory' in document.createElement('input')
