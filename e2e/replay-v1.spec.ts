import { expect, test, type Page } from '@playwright/test'
import { deflateRawSync, crc32 } from 'node:zlib'
import { generateSyntheticV1 } from '../src/demo/syntheticV1.ts'
import { questReplica, QUEST_HEADERS } from '../src/data/v1/questReplica.ts'
import { buildV1Session } from '../src/data/v1/session.ts'
import { file } from '../src/data/v1/testkit.ts'

const errors: string[] = []
const SHOTS = process.env.SHOT_DIR

test.beforeEach(async ({ page }) => {
  errors.length = 0
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.addInitScript(() => localStorage.clear())
})

test.afterEach(() => {
  expect(errors, 'no console errors').toEqual([])
})

async function loadV1Demo(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Try the Quest session demo' }).click()
  await expect(page.locator('header').getByText('v1 session')).toBeVisible()
}

const hud = (page: Page) => page.locator('#stage [role=status]').first()

test('v1 demo: laps with status, recorded track, and the overlay block', async ({ page }) => {
  await loadV1Demo(page)
  const laps = page.getByRole('list', { name: 'Laps' }).getByRole('button')
  await expect(laps).toHaveCount(4)
  await expect(page.getByRole('list', { name: 'Laps' })).toContainText('aborted (manual)')
  await expect(page.getByRole('list', { name: 'Laps' })).toContainText('before first lap')
  await expect(page.locator('#stage')).toContainText('Lap 1')
  await expect(page.getByText('recorded at lap start')).toBeVisible()
  await expect(page.locator('#stage canvas')).toBeVisible()
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/v1-lap1.png` })
})

test('v1: flashing overlay shows configuration and GameObject state at event time', async ({ page }) => {
  await loadV1Demo(page)
  await page.getByRole('list', { name: 'Laps' }).getByRole('button').nth(2).click()
  await page.locator('input.scrubber').fill('9.2')
  await expect(hud(page)).toContainText('30° | Horizontal | Binocular | BSOD')
  await expect(hud(page)).toContainText(/Overlay enabled\s*Yes/)
  await expect(hud(page)).toContainText(/Flashing\s*Yes/)
  // 9.2 s: first pulse (9.0–9.5) is active; 9.7 s: inactive.
  await expect(hud(page)).toContainText(/GameObject active\s*Yes/)
  await page.locator('input.scrubber').fill('9.7')
  await expect(hud(page)).toContainText(/GameObject active\s*No/)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/v1-flashing.png` })
  await page.locator('input.scrubber').fill('40')
  await expect(hud(page)).toContainText('70° | Square | Monocular | White')
  await expect(page.getByText('2 different configurations in this lap')).toBeVisible()
})

test('v1: event jumping and the aborted, moved-track lap', async ({ page }) => {
  await loadV1Demo(page)
  await page.getByRole('list', { name: 'Laps' }).getByRole('button').nth(3).click()
  // Reported in Details, not as a banner over the 3D view.
  await expect(page.locator('#stage')).not.toContainText('Track moved')
  await expect(page.getByText(/Corner0 moved during this lap/)).toBeVisible()
  await page.locator('#stage').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Home')
  await page.keyboard.press('.')
  await page.keyboard.press('.')
  const t = await page.locator('input.scrubber').inputValue()
  expect(Number(t)).toBeGreaterThan(0)
  await page.getByRole('radio', { name: 'Top-down (2)' }).or(page.getByRole('button', { name: 'Top-down (2)' })).click()
  await page.waitForTimeout(700)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/v1-lap3-top.png` })
})

function zip(entries: [string, string][]): Buffer {
  const parts: Buffer[] = []
  const cen: Buffer[] = []
  let off = 0
  for (const [name, text] of entries) {
    const data = Buffer.from(text)
    const body = deflateRawSync(data)
    const n = Buffer.from(name)
    const loc = Buffer.alloc(30)
    loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(8, 8)
    loc.writeUInt32LE(crc32(data), 14); loc.writeUInt32LE(body.length, 18); loc.writeUInt32LE(data.length, 22); loc.writeUInt16LE(n.length, 26)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10)
    c.writeUInt32LE(crc32(data), 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42)
    parts.push(loc, n, body)
    cen.push(c, n)
    off += 30 + n.length + body.length
  }
  const cd = Buffer.concat(cen)
  const e = Buffer.alloc(22)
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16)
  return Buffer.concat([...parts, cd, e])
}

test('v1: a ZIP of the session folder imports locally', async ({ page }) => {
  const g = generateSyntheticV1({ laps: 1 })
  await page.goto('/')
  const buffer = zip([
    [`${g.folder}/samples.csv`, g.samples],
    [`${g.folder}/events.csv`, g.events],
    [`${g.folder}/corners.csv`, g.corners],
    [`${g.folder}/centerline_colliders.csv`, g.colliders],
  ])
  await page.getByTestId('file-input').first().setInputFiles({ name: 'session.zip', mimeType: 'application/zip', buffer })
  await expect(page.locator('header').getByText('v1 session')).toBeVisible()
  await expect(page.getByRole('list', { name: 'Laps' }).getByRole('button')).toHaveCount(2)
  await expect(page.getByText('Read 4 files from session.zip.')).toBeAttached()
})

test('v1: samples.csv alone loads with clear warnings', async ({ page }) => {
  const g = generateSyntheticV1({ laps: 1 })
  await page.goto('/')
  await page.getByTestId('file-input').first().setInputFiles({ name: 'samples.csv', mimeType: 'text/csv', buffer: Buffer.from(g.samples) })
  await expect(page.locator('header').getByText('v1 session')).toBeVisible()
  await expect(page.locator('#stage')).not.toContainText('Overlay from samples only')
  await expect(page.locator('#stage')).not.toContainText('No recorded track geometry')
  await expect(page.getByText(/No corners\.csv snapshot is available/)).toBeVisible()
  await expect(page.getByText('Only samples.csv was imported.', { exact: false })).toBeVisible()
  await page.getByLabel('Show the nominal LabChase layout (configured, not recorded)').check()
  await expect(page.getByText(/nominal LabChase layout \(36\.534 × 14\.7 m\) is drawn dashed/)).toBeVisible()
  await expect(page.locator('#stage')).not.toContainText('Nominal track · not recorded')
})

test('v1: a real-shaped Quest export (four files, ~9 MB samples, per-lap sample_index) opens with laps 1–4', async ({ page }) => {
  const g = questReplica()
  await page.goto('/')
  const files = ([['samples.csv', g.samples], ['events.csv', g.events], ['corners.csv', g.corners], ['centerline_colliders.csv', g.colliders]] as const).map(([name, text]) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) }))
  await page.getByTestId('file-input').first().setInputFiles(files)
  await expect(page.locator('header').getByText(g.sessionId)).toBeVisible()
  const laps = page.getByRole('list', { name: 'Laps' })
  await expect(laps.getByRole('button')).toHaveCount(4)
  for (const label of ['Lap 1', 'Lap 2', 'Lap 3', 'Lap 4']) await expect(laps).toContainText(label)
  await expect(page.getByText('has no session_id')).toHaveCount(0)
})

test('v1: a header-only samples.csv is reported as having no data rows', async ({ page }) => {
  await page.goto('/')
  const text = QUEST_HEADERS.samples + '\n'
  await page.getByTestId('file-input').first().setInputFiles({ name: 'samples.csv', mimeType: 'text/csv', buffer: Buffer.from(text) })
  await expect(page.getByRole('alert')).toContainText('samples.csv has a header but no data rows')
  await expect(page.getByRole('alert')).not.toContainText('no session_id')
  // The failure is logged with its code; that console error is expected here.
  expect(errors.some((e) => e.includes('failed (no-data-rows)'))).toBe(true)
  errors.length = 0
})

test('v1: floor / raw-heights toggle; no overlay caption or corner coordinates in the viewport', async ({ page }) => {
  // Corner0 mounted ~1 m above the floor: head only 0.57 m above Corner0.
  const g = questReplica({ samples: 4000, headY: 0.57 })
  await page.goto('/')
  await page.getByTestId('file-input').first().setInputFiles((['samples', 'events', 'corners', 'colliders'] as const).map((k) => ({ name: k === 'colliders' ? 'centerline_colliders.csv' : `${k}.csv`, mimeType: 'text/csv', buffer: Buffer.from(g[k]) })))
  await page.getByRole('list', { name: 'Laps' }).getByRole('button').nth(1).click()
  await page.locator('input.scrubber').fill('3.1')
  await expect(hud(page)).toContainText(/Overlay enabled\s*Yes/)
  const stage = page.locator('#stage')
  // Overlay configuration lives in the HUD only, not as a caption on the in-scene marker.
  await expect(stage).not.toContainText('not calibrated')
  // The head ray is explained in the legend only, not by a floating caption.
  await expect(stage.getByText('head-forward (not eye gaze)')).toHaveCount(0)
  await expect(stage.getByText('30° | Horizontal | Binocular | BSOD')).toHaveCount(1)
  // Corner labels are off by default; the toolbar toggle shows names (never coordinates).
  await expect(stage.getByText('Corner2', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Show corner labels' }).click()
  await expect(stage.getByText('Corner2', { exact: true })).toBeVisible()
  await expect(stage).not.toContainText('36.534, 14.7')
  await page.getByRole('button', { name: 'Hide corner labels' }).click()
  await expect(stage.getByText('Corner2', { exact: true })).toHaveCount(0)
  // Floor view is the default and says where the floor is; raw view shows recorded heights.
  await expect(page.getByRole('radio', { name: 'Floor' })).toHaveAttribute('aria-checked', 'true')
  await expect(stage).toContainText(/Floor 1\.0\d m below Corner0/)
  await page.getByRole('radio', { name: 'Raw heights' }).click()
  await expect(stage).toContainText('Lines at recorded heights')
  // Recorded values are identical in both views.
  await expect(stage).toContainText(/Head x, y, z\s*[\d.]+, 0\.57, /)
  await expect(page.getByRole('radio', { name: 'Raw heights' })).toHaveAttribute('aria-checked', 'true')
})

test.describe('dark theme', () => {
  test.use({ colorScheme: 'dark' })
  test('v1 demo renders in the dark research theme, follow camera on', async ({ page }) => {
    await loadV1Demo(page)
    await page.getByRole('list', { name: 'Laps' }).getByRole('button').nth(2).click()
    await page.locator('input.scrubber').fill('12.3')
    await page.keyboard.press('3')
    await page.waitForTimeout(900)
    await expect(hud(page)).toContainText(/Flashing\s*Yes/)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/v1-dark-follow.png` })
  })
})

test('v1: opens in Follow; the lap timeline ends one second after LAP_ENDED', async ({ page }) => {
  const g = generateSyntheticV1()
  const s = buildV1Session([file('samples', g.samples), file('events', g.events), file('corners', g.corners), file('colliders', g.colliders, 'centerline_colliders.csv')], { synthetic: true })
  await loadV1Demo(page)
  await expect(page.getByRole('button', { name: 'Follow participant (3)' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.panel-tab').filter({ hasText: 'Viewport' })).toContainText('Follow ·')
  const laps = page.getByRole('list', { name: 'Laps' }).getByRole('button')
  for (const k of [1, 2]) {
    const lap = s.laps[k]!
    expect(lap.t1 - lap.endedS!).toBeGreaterThan(1.5) // the segment runs on past the lap
    await laps.nth(k).click()
    const max = Number(await page.locator('input.scrubber').getAttribute('max'))
    expect(max).toBeCloseTo(lap.endedS! + 1 - lap.t0, 6)
  }
  // Reset returns to the default view.
  await page.keyboard.press('2')
  await expect(page.getByRole('button', { name: 'Top-down (2)' })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('r')
  await expect(page.getByRole('button', { name: 'Follow participant (3)' })).toHaveAttribute('aria-pressed', 'true')
})

test('v1: timeline collapses; viewport, dock and details resize', async ({ page }) => {
  await loadV1Demo(page)
  const lanes = page.getByLabel('Recorded lap state and overlay events')
  const toggle = page.getByRole('button', { name: 'Timeline' })
  await expect(lanes).toBeVisible()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(lanes).toHaveCount(0)
  await expect(page.locator('input.scrubber')).toBeVisible()
  await expect(page.getByRole('button', { name: /^(Play|Pause) \(Space\)$/ })).toBeVisible()
  await toggle.click()
  await expect(lanes).toBeVisible()

  // Drag the viewport / timeline divider up by 120 px: the viewport shrinks.
  const stage = page.locator('#stage')
  const before = (await stage.boundingBox())!.height
  const h = page.getByRole('separator', { name: 'Resize viewport and timeline' })
  const hb = (await h.boundingBox())!
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
  await page.mouse.down()
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 - 120, { steps: 6 })
  await page.mouse.up()
  const after = (await stage.boundingBox())!.height
  expect(before - after).toBeGreaterThan(100)
  expect(before - after).toBeLessThan(140)
  // Double-click restores the default.
  await h.dblclick()
  await expect.poll(async () => Math.round((await stage.boundingBox())!.height)).toBe(Math.round(before))

  // Details panel: keyboard and drag.
  const details = page.getByRole('complementary', { name: 'Session details' })
  const w0 = (await details.boundingBox())!.width
  const v = page.getByRole('separator', { name: 'Resize details panel' })
  await v.focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(async () => Math.round((await details.boundingBox())!.width)).toBe(Math.round(w0) + 16)
  const vb = (await v.boundingBox())!
  await page.mouse.move(vb.x + vb.width / 2, vb.y + 300)
  await page.mouse.down()
  await page.mouse.move(vb.x + vb.width / 2 - 200, vb.y + 300, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => Math.round((await details.boundingBox())!.width)).toBeGreaterThan(Math.round(w0) + 180)
  await expect(page.locator('#stage canvas')).toBeVisible()
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/v1-resized.png` })
})
