export type ThemeName = 'dark' | 'light'

/** Scene colours mirror the CSS tokens in index.css. */
export interface ScenePalette {
  stage: string
  grid: string
  gridSection: string
  headset: string
  headsetCore: string
  reference: string
  overlay: string
  target: string
  illustrative: string
  deviation: string
  devLow: string
  devMid: string
  devHigh: string
  body: string
  axisX: string
  axisZ: string
  hemiSky: string
  hemiGround: string
  /** Reconstructed walking centerline (centerline_colliders.csv). */
  centerline: string
  /** Untracked headset samples. */
  danger: string
}

export const PALETTES: Record<ThemeName, ScenePalette> = {
  dark: {
    stage: '#1c1c1c',
    grid: '#2b2b2b',
    gridSection: '#404040',
    headset: '#3ec3b0',
    headsetCore: '#e6fffb',
    reference: '#a3a3a3',
    overlay: '#f2a93b',
    target: '#8b9dff',
    illustrative: '#d4d4d4',
    deviation: '#e8628f',
    devLow: '#3ec3b0',
    devMid: '#e2e2e2',
    devHigh: '#e8628f',
    body: '#bdbdbd',
    axisX: '#d4503f',
    axisZ: '#3f7fd4',
    hemiSky: '#f0f0f0',
    hemiGround: '#202020',
    centerline: '#b4d455',
    danger: '#ef6b5a',
  },
  light: {
    stage: '#d6d6d6',
    grid: '#c3c3c3',
    gridSection: '#a5a5a5',
    headset: '#0f8a7a',
    headsetCore: '#ffffff',
    reference: '#4f4f4f',
    overlay: '#c47f06',
    target: '#3e58cf',
    illustrative: '#5a5a5a',
    deviation: '#c23a6f',
    devLow: '#0f8a7a',
    devMid: '#9a9a9a',
    devHigh: '#c23a6f',
    body: '#8a8a8a',
    axisX: '#b8402f',
    axisZ: '#2f63a8',
    hemiSky: '#ffffff',
    hemiGround: '#9a9a9a',
    centerline: '#5c7a0e',
    danger: '#c2412f',
  },
}
