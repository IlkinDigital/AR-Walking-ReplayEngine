/**
 * Console diagnostics for imports: what each file looked like to the parser
 * (bytes, lines, header, data rows, session ids, schema) and, on failure, the
 * error code and the parser's own message. Nothing leaves the browser.
 */
import type { V1Session } from '../v1/session'
import { V1ImportError, type FileDiagnostic } from '../v1/table'

const TAG = '[ReplayEngine import]'

function describe(d: FileDiagnostic) {
  return {
    kind: d.kind,
    bytes: d.bytes,
    lines: d.physicalLines,
    columns: d.header.length,
    header: d.header,
    dataRows: d.dataRows,
    sessionIds: d.sessionIds,
    schema: d.schemas,
    parseErrors: d.parseErrors,
  }
}

export function logImportSuccess(s: V1Session, ms: number) {
  console.info(`${TAG} ${s.sessionId}: ${s.laps.length} lap segment(s) [${s.laps.map((l) => l.label).join(', ')}] in ${Math.round(ms)} ms`)
  for (const d of s.diagnostics) console.info(`${TAG} ${d.file}`, describe(d))
}

export function logImportFailure(e: unknown, inputs: { path: string; size: number }[]) {
  if (e instanceof V1ImportError) {
    console.error(`${TAG} failed (${e.code}): ${e.message}`)
    for (const d of e.diagnostics) console.info(`${TAG} ${d.file}`, describe(d))
  } else {
    console.error(`${TAG} failed: ${(e as Error)?.message ?? String(e)}`, e)
  }
  console.info(`${TAG} files received`, inputs.map((f) => ({ path: f.path, bytes: f.size })))
}
