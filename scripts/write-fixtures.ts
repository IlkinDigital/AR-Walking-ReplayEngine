/**
 * Writes the SYNTHETIC demo files to fixtures/ so they can be opened in the app,
 * fed to the legacy Python parser (legacy/crosscheck.py), or shared.
 *
 *   npm run fixtures
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { generateSyntheticSession } from '../src/demo/synthetic.ts'
import { TRACK } from '../src/geometry/trackConfig.ts'
import { generateSyntheticV1 } from '../src/demo/syntheticV1.ts'

const s = generateSyntheticSession()
mkdirSync('fixtures', { recursive: true })
writeFileSync(`fixtures/${s.questFileName}`, s.questCsv)
writeFileSync(`fixtures/${s.targetFileName}`, s.targetCsv)
writeFileSync(
  'fixtures/labchase_track.json',
  JSON.stringify(
    {
      kind: 'labchase-track',
      version: 1,
      frame: 'Corner0-relative',
      units: 'm',
      source: 'canonical',
      corners: TRACK.corners.map((c) => ({ label: c.id, x: c.x, z: c.z })),
      note: `LabChase track ${TRACK.width} x ${TRACK.depth} m, from the Unity Inspector minus Corner0.`,
    },
    null,
    2,
  ) + '\n',
)
// labchase_replay_v1 four-file session, in the folder layout the Quest app writes.
const v1 = generateSyntheticV1()
const dir = `fixtures/${v1.folder}`
mkdirSync(dir, { recursive: true })
writeFileSync(`${dir}/samples.csv`, v1.samples)
writeFileSync(`${dir}/events.csv`, v1.events)
writeFileSync(`${dir}/corners.csv`, v1.corners)
writeFileSync(`${dir}/centerline_colliders.csv`, v1.colliders)
console.log(`Wrote fixtures/${s.questFileName}, fixtures/${s.targetFileName}, fixtures/labchase_track.json, ${dir}/{samples,events,corners,centerline_colliders}.csv`)
