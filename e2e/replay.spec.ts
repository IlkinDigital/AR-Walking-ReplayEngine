import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const errors: string[] = []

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

async function loadDemo(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: /Try the (synthetic )?demo/ }).click()
  await expect(page.locator('header').getByText('Synthetic', { exact: true })).toBeVisible()
}

/** True when the WebGL canvas shows more than one colour (not blank). */
async function canvasHasContent(page: Page) {
  const shot = await page.locator('#stage canvas').screenshot()
  const png = shot.toString('base64')
  return png.length > 20_000
}

test('synthetic demo is labelled everywhere and renders a 3D scene', async ({ page }) => {
  await loadDemo(page)
  await expect(page.locator('header').getByText('Synthetic', { exact: true })).toBeVisible()
  // Follow (the default) frames the participant; the isometric view shows the whole track.
  await page.keyboard.press('1')
  await expect(page.locator('#stage').getByText('36.534 m', { exact: true })).toBeVisible()
  await expect(page.locator('#stage').getByText('14.7 m', { exact: true })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Laps' }).getByRole('button')).toHaveCount(3)
  await expect(page.getByRole('list', { name: 'Laps' })).toContainText('incomplete')
  expect(await canvasHasContent(page)).toBe(true)
})

test('scrubbing backwards is deterministic', async ({ page }) => {
  await loadDemo(page)
  const scrub = page.locator('input.scrubber')
  const headset = page.locator('#stage dd').first()
  await scrub.fill('5')
  const at5 = await headset.textContent()
  await scrub.fill('30')
  await page.keyboard.press('Space')
  await page.waitForTimeout(600)
  await page.keyboard.press('Space')
  await scrub.fill('5')
  await expect(headset).toHaveText(at5!)
})

test('overlay state carried into lap 2 is shown and lap 2 is flagged mixed', async ({ page }) => {
  await loadDemo(page)
  await page.keyboard.press('n')
  await expect(page.getByText('on carried in')).toBeVisible()
  await expect(page.getByText('More than one configuration in this lap')).toBeVisible()
  await page.locator('input.scrubber').fill('2')
  await expect(page.getByRole('status')).toContainText('Overlay active')
})

test('without capsule data the simulated capsule is the only option and is labelled', async ({ page }) => {
  await page.goto('/')
  const csv = 'Time,Position.x,Position.y,Position.z,Start/Stop\n12-00-00.000,4,1.6,0.2,Start\n12-00-01.000,6,1.6,0.3,\n12-00-02.000,8,1.6,0.1,Stop\n'
  await page.locator('input[type=file]').first().setInputFiles({ name: 'small.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await expect(page.getByRole('radio', { name: 'Recorded', exact: true }).first()).toBeDisabled()
  await page.getByRole('radio', { name: 'Simulated' }).click()
  // Labelled by the legend and the HUD; no warning banner over the 3D view.
  await expect(page.locator('#stage')).toContainText('simulated')
  await expect(page.locator('#stage')).not.toContainText('Simulated capsule')
})

test('coordinate diagnostics report raw extents; alignment is opt-in and never changes raw deviation', async ({ page }) => {
  await page.goto('/')
  // A small lap recorded 180° rotated: X and Z negative.
  const rows = ['Time,Position.x,Position.y,Position.z,Start/Stop']
  for (let i = 0; i <= 40; i++) rows.push(`12-00-${String(i).padStart(2, '0')}.000,${(-2 - i * 0.8).toFixed(2)},1.6,-0.3,${i === 0 ? 'Start' : i === 40 ? 'Stop' : ''}`)
  await page.locator('input[type=file]').first().setInputFiles({ name: 'rotated.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n')) })
  await page.getByText('Coordinate diagnostics').click()
  const diag = page.locator('section', { hasText: 'Coordinate diagnostics' })
  await expect(diag).toContainText('Corner0-relative')
  await expect(diag).toContainText('36.534 × 14.700 m')
  await expect(diag).toContainText('−34.00 / −2.00')
  await expect(diag).toContainText('Most recorded X values are negative')
  await expect(diag.getByLabel('Show the path rotated and shifted (display only)')).not.toBeChecked()

  const rawDev = page.locator('#stage dd.text-deviation')
  const before = await rawDev.textContent()
  await diag.getByLabel('Show the path rotated and shifted (display only)').check()
  await diag.getByRole('button', { name: 'Yaw 180°' }).click()
  await expect(diag.getByLabel('Show the path rotated and shifted (display only)')).toBeChecked()
  await expect(page.locator('#stage')).toContainText('diagnostic')
  await expect(rawDev).toHaveText(before!)
  await expect(page.getByText('After diagnostic alignment')).toBeVisible()
})

test('a custom track and alignment do not carry over to the next recording', async ({ page }) => {
  await loadDemo(page)
  await page.getByText('Use different corners for this session').click()
  await page.locator('#track-corners').fill('0,0\n0,10\n30,10\n30,0')
  await page.getByRole('button', { name: 'Apply corners' }).click()
  await expect(page.getByText('custom for this session', { exact: true })).toBeVisible()
  const csv = 'Time,Position.x,Position.y,Position.z\n12-00-00.000,0,1.6,0\n12-00-01.000,0,1.6,1\n'
  await page.locator('input[type=file]').first().setInputFiles({ name: 'real.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await expect(page.getByText('LabChase configuration')).toBeVisible()
  await expect(page.getByText('custom for this session', { exact: true })).toHaveCount(0)
  await expect(page.locator('header').getByText('Synthetic', { exact: true })).toHaveCount(0)
})

test('session summary export is marked synthetic', async ({ page }) => {
  await loadDemo(page)
  await page.getByRole('button', { name: 'Export' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /Session summary JSON/ }).click()])
  expect(download.suggestedFilename()).toMatch(/^SYNTHETIC_/)
  const json = JSON.parse(await readFile((await download.path())!, 'utf8'))
  expect(json.synthetic).toBe(true)
  expect(json.track.source).toBe('canonical')
  expect(json.coordinateSystem.name).toBe('Corner0-relative')
  expect(json.diagnosticAlignment.enabled).toBe(false)
  expect(json.laps).toHaveLength(3)
})

test('40,000-sample recording loads and plays without freezing', async ({ page }) => {
  await page.goto('/')
  const rows = ['Time,Position.x,Position.y,Position.z']
  const t0 = 9 * 3600
  for (let i = 0; i < 40_000; i++) {
    const t = t0 + i / 19
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60
    const a = (i / 40_000) * Math.PI * 2 * 20
    rows.push(`${String(h).padStart(2, '0')}-${String(m).padStart(2, '0')}-${s.toFixed(3).padStart(6, '0')},${(4 + 4 * Math.cos(a)).toFixed(3)},1.6,${(12 + 12 * Math.sin(a)).toFixed(3)}`)
  }
  const started = Date.now()
  await page.locator('input[type=file]').first().setInputFiles({ name: 'large.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n')) })
  await expect(page.getByText('40,000 samples', { exact: false }).first()).toBeVisible()
  const loadMs = Date.now() - started
  expect(loadMs).toBeLessThan(5000)

  await page.getByRole('radio', { name: '4×' }).click()
  await page.keyboard.press('Space')
  const fps = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let n = 0
        const start = performance.now()
        const tick = () => {
          n++
          if (performance.now() - start < 2000) requestAnimationFrame(tick)
          else resolve(n / 2)
        }
        requestAnimationFrame(tick)
      }),
  )
  await page.keyboard.press('Space')
  console.log(`large file: load ${loadMs} ms, ${fps.toFixed(0)} frames/s during 4× playback`)
  expect(fps).toBeGreaterThan(20)
})
