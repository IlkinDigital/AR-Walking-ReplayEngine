import { describe, expect, it } from 'vitest'
import { headRecords, parseCsv } from './csv'

describe('parseCsv', () => {
  it('reads LF, CRLF and lone CR line endings, including a mix in one file', () => {
    const want = [['a', 'b'], ['1', '2'], ['3', '4'], ['5', '6']]
    expect(parseCsv('a,b\n1,2\n3,4\n5,6\n').rows).toEqual(want)
    expect(parseCsv('a,b\r\n1,2\r\n3,4\r\n5,6\r\n').rows).toEqual(want)
    expect(parseCsv('a,b\r1,2\r3,4\r5,6').rows).toEqual(want)
    // Header written with \r\n, rows with \n: Papa Parse merged these into one row.
    const mixed = parseCsv('a,b\r\n1,2\n3,4\r5,6\n')
    expect(mixed.rows).toEqual(want)
    expect(mixed.lines).toEqual([1, 2, 3, 4])
  })

  it('strips a UTF-8 BOM', () => {
    expect(parseCsv('﻿schema,session_id\nx,y\n').rows[0]).toEqual(['schema', 'session_id'])
  })

  it('handles quoted fields with commas, escaped quotes and embedded newlines', () => {
    const r = parseCsv('id,details\n1,"device=Quest 3, v2"\n2,"say ""hi"""\n3,"two\nlines"\n4,plain\n')
    expect(r.rows.slice(1)).toEqual([['1', 'device=Quest 3, v2'], ['2', 'say "hi"'], ['3', 'two\nlines'], ['4', 'plain']])
    // Row 4 starts on physical line 6 because row 3 spans two lines.
    expect(r.lines).toEqual([1, 2, 3, 4, 6])
    expect(r.errors).toEqual([])
  })

  it('keeps empty cells and skips blank lines', () => {
    const r = parseCsv('a,b,c\n\n1,,3\n,,\n\n4,5,\n')
    expect(r.rows).toEqual([['a', 'b', 'c'], ['1', '', '3'], ['4', '5', '']])
    expect(r.lines).toEqual([1, 3, 6])
  })

  it('keeps text after a closing quote literally (Python csv, strict=False)', () => {
    expect(parseCsv('a\n"x"y\n').rows[1]).toEqual(['xy'])
  })

  it('reports an unterminated quote with its line', () => {
    const r = parseCsv('a,b\n1,2\n3,"oops\n5,6\n')
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0]!.line).toBe(3)
  })

  it('notes a final line without a newline', () => {
    expect(parseCsv('a\n1').endsWithoutNewline).toBe(true)
    expect(parseCsv('a\n1\n').endsWithoutNewline).toBe(false)
  })

  it('reads only the first records of a large text', () => {
    const big = 'h1,h2\n' + 'x,y\n'.repeat(500_000)
    expect(headRecords(big, 2)).toEqual([['h1', 'h2'], ['x', 'y']])
    expect(headRecords('"multi\nline header",b\n1,2\n', 2)).toEqual([['multi\nline header', 'b'], ['1', '2']])
    expect(headRecords('', 2)).toEqual([])
  })

  it('parses 15,000 × 69 cells (~10 MB) quickly', () => {
    const row = Array.from({ length: 69 }, (_, i) => (i % 7 === 0 ? '-1.234567E-05' : '12.3456789')).join(',')
    const text = Array.from({ length: 69 }, (_, i) => `c${i}`).join(',') + '\n' + `${row}\n`.repeat(15_272)
    expect(text.length).toBeGreaterThan(10_000_000)
    const t0 = performance.now()
    const r = parseCsv(text)
    const ms = performance.now() - t0
    expect(r.rows).toHaveLength(15_273)
    expect(r.rows[15_272]).toHaveLength(69)
    expect(ms).toBeLessThan(3000)
  })
})
