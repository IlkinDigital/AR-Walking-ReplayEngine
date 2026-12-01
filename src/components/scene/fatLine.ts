import { useEffect, useMemo } from 'react'
import { Line2 } from 'three/examples/jsm/lines/Line2.js'
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'

export interface FatLineOptions {
  color: string
  /** Screen-space width in CSS pixels. */
  width: number
  opacity?: number
  dashed?: boolean
  dashSize?: number
  gapSize?: number
  /** Per-vertex RGB, same vertex count as positions. */
  colors?: Float32Array | null
  /** Treat positions as independent segment pairs. */
  segments?: boolean
  depthTest?: boolean
  renderOrder?: number
}

/**
 * Instance-owned screen-space line. The object, geometry and material are
 * created here and disposed here; nothing is shared through a cache.
 */
export function useFatLine(positions: Float32Array | null, o: FatLineOptions): Line2 | LineSegments2 | null {
  const { color, width, opacity = 1, dashed = false, dashSize = 0.3, gapSize = 0.2, colors = null, segments = false, depthTest = true, renderOrder = 0 } = o
  const line = useMemo(() => {
    if (!positions || positions.length < 6) return null
    const geom = segments ? new LineSegmentsGeometry() : new LineGeometry()
    geom.setPositions(positions)
    if (colors) geom.setColors(colors)
    const mat = new LineMaterial({
      color: colors ? 0xffffff : color,
      linewidth: width,
      worldUnits: false,
      vertexColors: Boolean(colors),
      transparent: opacity < 1,
      opacity,
      dashed,
      dashSize,
      gapSize,
      depthTest,
      depthWrite: opacity >= 1,
    })
    const obj = segments ? new LineSegments2(geom as LineSegmentsGeometry, mat) : new Line2(geom as LineGeometry, mat)
    if (dashed) obj.computeLineDistances()
    obj.renderOrder = renderOrder
    obj.raycast = () => {}
    return obj
  }, [positions, colors, color, width, opacity, dashed, dashSize, gapSize, segments, depthTest, renderOrder])
  useEffect(
    () => () => {
      if (!line) return
      line.geometry.dispose()
      line.material.dispose()
    },
    [line],
  )
  return line
}

/** Overwrite the two endpoints of a single-segment Line2 in place (no allocation). */
export function setSegment(line: Line2 | LineSegments2, ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  const attr = line.geometry.getAttribute('instanceStart') as unknown as { data: { array: Float32Array; needsUpdate: boolean } }
  const arr = attr.data.array
  arr[0] = ax; arr[1] = ay; arr[2] = az
  arr[3] = bx; arr[4] = by; arr[5] = bz
  attr.data.needsUpdate = true
}
