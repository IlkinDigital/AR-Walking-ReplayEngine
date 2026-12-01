/**
 * THE single source of LabChase track geometry. Corner0-relative metres:
 * Corner0 is the origin, X/Z is the ground plane, Y is up.
 *
 * Derived from the Unity Inspector world positions, all at world Y = 0.72:
 *   Corner0 (-3.864, 0.72, 0)    Corner1 (-3.864, 0.72, 14.7)
 *   Corner2 (32.67,  0.72, 14.7) Corner3 (32.67,  0.72, 0)
 * by subtracting Corner0. That equals Points[0].InverseTransformPoint only if
 * the Corner0 transform has no rotation and unit scale (see diagnostics).
 *
 * Do not use the world values (e.g. 32.67) anywhere in the replay.
 * Dependency-free so scripts can import it with plain Node.
 */
export const UNITY_WORLD_CORNERS = [
  { id: 'Corner0', x: -3.864, y: 0.72, z: 0 },
  { id: 'Corner1', x: -3.864, y: 0.72, z: 14.7 },
  { id: 'Corner2', x: 32.67, y: 0.72, z: 14.7 },
  { id: 'Corner3', x: 32.67, y: 0.72, z: 0 },
] as const

export const TRACK = {
  corners: [
    { id: 'Corner0', x: 0, y: 0, z: 0 },
    { id: 'Corner1', x: 0, y: 0, z: 14.7 },
    { id: 'Corner2', x: 36.534, y: 0, z: 14.7 },
    { id: 'Corner3', x: 36.534, y: 0, z: 0 },
  ],
  /** Extent along X (Corner0 → Corner3), metres. */
  width: 36.534,
  /** Extent along Z (Corner0 → Corner1), metres. */
  depth: 14.7,
  /** Known capsule start: 2.4384 m (8 ft) along +X from Corner0. */
  capsuleStart: { x: 2.4384, y: 0, z: 0 },
  /**
   * Direction the capsule travels around the track in the experiment, seen
   * from above (+X right, +Z up): COUNTER-clockwise, i.e.
   * Corner0 → Corner3 → Corner2 → Corner1 → Corner0. From its start the
   * capsule heads along +X toward Corner3. Note this is the REVERSE of the
   * corner listing order, which runs clockwise.
   */
  direction: 'counter-clockwise',
  travelOrder: ['Corner0', 'Corner3', 'Corner2', 'Corner1'],
} as const

export type TravelDirection = 'clockwise' | 'counter-clockwise'

export type TrackCornerId = (typeof TRACK.corners)[number]['id']

/** Corners as [x, z] pairs in waypoint order, for geometry routines. */
export const TRACK_XZ: [number, number][] = TRACK.corners.map((c) => [c.x, c.z])
