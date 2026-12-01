/**
 * RFC 4180 CSV reader with Python-csv-compatible tolerance.
 *
 * - Line endings are recognised per line (\r\n, \n or a lone \r), like
 *   Python's universal newlines. A file whose header ends in \r\n but whose
 *   rows end in \n (or any other mix) reads row by row. Papa Parse guesses ONE
 *   newline for the whole file from its first megabyte and silently merges
 *   every row into one when the guess is wrong.
 * - A leading UTF-8 BOM is removed.
 * - Quotes are special only at the start of a field; "" inside a quoted field
 *   is a literal quote; quoted fields may contain commas and newlines. Text
 *   after a closing quote is kept literally (Python's strict=False).
 * - Blank lines are skipped. Every record keeps the 1-based physical line it
 *   starts on.
 * - An unterminated quoted field is reported, never silently swallowed.
 *
 * Single pass over char codes, no regular expressions per cell: a 12 MB file
 * with 15,000 × 69 cells parses in well under a second.
 */

export interface CsvError {
  code: 'unterminated-quote'
  /** 1-based physical line where the bad record starts. */
  line: number
  message: string
}

export interface CsvResult {
  rows: string[][]
  /** 1-based physical line of each row's first character. */
  lines: number[]
  errors: CsvError[]
  /** Physical line count (a final line without a newline counts). */
  physicalLines: number
  /** The text did not end with a line break (the last record may be partially written). */
  endsWithoutNewline: boolean
}

const QUOTE = 34
const COMMA = 44
const LF = 10
const CR = 13

export interface CsvOptions {
  /** Stop after this many non-blank records (header sniffing). */
  maxRows?: number
}

export function parseCsv(input: string, opts: CsvOptions = {}): CsvResult {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  const len = text.length
  const maxRows = opts.maxRows ?? Infinity
  const rows: string[][] = []
  const lines: number[] = []
  const errors: CsvError[] = []
  let pos = 0
  let line = 1

  while (pos < len && rows.length < maxRows) {
    const startLine = line
    const fields: string[] = []
    let endOfRecord = false
    while (!endOfRecord) {
      let value: string
      if (text.charCodeAt(pos) === QUOTE) {
        // Quoted field.
        let parts = ''
        let from = pos + 1
        let closed = false
        for (;;) {
          const q = text.indexOf('"', from)
          if (q < 0) break
          if (text.charCodeAt(q + 1) === QUOTE) {
            parts += text.slice(from, q + 1)
            from = q + 2
            continue
          }
          parts += text.slice(from, q)
          from = q + 1
          closed = true
          break
        }
        if (!closed) {
          errors.push({ code: 'unterminated-quote', line: startLine, message: `A quoted field that starts on line ${startLine} is never closed; the rest of the file was read as that one field.` })
          parts += text.slice(from)
          from = len
        }
        for (let k = pos; k < from; k++) {
          const c = text.charCodeAt(k)
          if (c === LF || (c === CR && text.charCodeAt(k + 1) !== LF)) line++
        }
        pos = from
        // Python strict=False: keep anything between the closing quote and the delimiter.
        let tail = pos
        while (tail < len) {
          const c = text.charCodeAt(tail)
          if (c === COMMA || c === LF || c === CR) break
          tail++
        }
        value = tail > pos ? parts + text.slice(pos, tail) : parts
        pos = tail
      } else {
        let end = pos
        while (end < len) {
          const c = text.charCodeAt(end)
          if (c === COMMA || c === LF || c === CR) break
          end++
        }
        value = text.slice(pos, end)
        pos = end
      }
      fields.push(value)
      if (pos >= len) {
        endOfRecord = true
      } else {
        const c = text.charCodeAt(pos)
        if (c === COMMA) pos++
        else {
          // \r\n, \n or \r ends the record.
          pos += c === CR && text.charCodeAt(pos + 1) === LF ? 2 : 1
          line++
          endOfRecord = true
        }
      }
    }
    let blank = true
    for (const f of fields) {
      if (f.trim()) {
        blank = false
        break
      }
    }
    if (!blank) {
      rows.push(fields)
      lines.push(startLine)
    }
  }
  const last = text.charCodeAt(len - 1)
  const endsWithoutNewline = len > 0 && last !== LF && last !== CR
  return { rows, lines, errors, physicalLines: endsWithoutNewline ? line : line - 1, endsWithoutNewline }
}

/** The first `k` records of a (possibly large) text, without parsing the rest. */
export function headRecords(text: string, k: number): string[][] {
  // Sniff a bounded prefix; extend it only if a record is longer (quoted newlines).
  let size = 64 * 1024
  for (;;) {
    const chunk = text.length <= size ? text : text.slice(0, size)
    const r = parseCsv(chunk, { maxRows: k + 1 })
    // With a cut-off chunk the last parsed record may be partial; keep only complete ones.
    if (chunk.length === text.length || r.rows.length > k) return r.rows.slice(0, k)
    if (size >= text.length) return r.rows.slice(0, k)
    size *= 4
  }
}
