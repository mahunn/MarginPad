import type { ShapeKind, Stroke } from '../db/schema';
import { computePointsBBox } from './inkRenderer';

function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function segmentToSegmentDist(
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  bx1: number,
  by1: number,
  bx2: number,
  by2: number
): number {
  return Math.min(
    pointToSegmentDist(ax1, ay1, bx1, by1, bx2, by2),
    pointToSegmentDist(ax2, ay2, bx1, by1, bx2, by2),
    pointToSegmentDist(bx1, by1, ax1, ay1, ax2, ay2),
    pointToSegmentDist(bx2, by2, ax1, ay1, ax2, ay2)
  );
}

/**
 * Ramer-Douglas-Peucker polyline simplification for corner detection (triangles, polygons).
 */
function simplifyRDP(
  pts: [number, number, number][],
  epsilon: number
): [number, number, number][] {
  if (pts.length <= 2) return pts;
  let maxDist = 0;
  let index = 0;
  const first = pts[0];
  const last = pts[pts.length - 1];

  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointToSegmentDist(pts[i][0], pts[i][1], first[0], first[1], last[0], last[1]);
    if (d > maxDist) {
      index = i;
      maxDist = d;
    }
  }

  if (maxDist > epsilon) {
    const left = simplifyRDP(pts.slice(0, index + 1), epsilon);
    const right = simplifyRDP(pts.slice(index), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function getTriangleEdges(pts: [number, number, number][]): [number, number, number, number][] {
  if (pts.length >= 3) {
    const [p0, p1, p2] = pts;
    return [
      [p0[0], p0[1], p1[0], p1[1]],
      [p1[0], p1[1], p2[0], p2[1]],
      [p2[0], p2[1], p0[0], p0[1]],
    ];
  }
  const [minX, minY, maxX, maxY] = computePointsBBox(pts, 0);
  const apexX = (minX + maxX) / 2;
  return [
    [apexX, minY, maxX, maxY],
    [maxX, maxY, minX, maxY],
    [minX, maxY, apexX, minY],
  ];
}

/**
 * Exact geometric hit-test between an eraser sweep (prevWx,prevWy)->(wx,wy) and any stroke
 * (including freehand ink, 2-point lines/arrows, triangles, 4-edge rectangles, and ellipses).
 */
export function doesEraserHitStroke(
  stroke: Pick<Stroke, 'tool' | 'shapeKind' | 'points' | 'bbox' | 'width'>,
  wx: number,
  wy: number,
  prevWx: number,
  prevWy: number,
  eraserRadius: number
): boolean {
  const pad = eraserRadius + stroke.width * 0.75 + 2;
  const minSweepX = Math.min(wx, prevWx) - pad;
  const maxSweepX = Math.max(wx, prevWx) + pad;
  const minSweepY = Math.min(wy, prevWy) - pad;
  const maxSweepY = Math.max(wy, prevWy) + pad;

  if (
    stroke.bbox[2] < minSweepX ||
    stroke.bbox[0] > maxSweepX ||
    stroke.bbox[3] < minSweepY ||
    stroke.bbox[1] > maxSweepY
  ) {
    return false;
  }

  const pts = stroke.points;
  if (pts.length === 0) return false;
  const threshold = eraserRadius + stroke.width * 0.55;

  if (stroke.tool === 'shape' && stroke.shapeKind) {
    const [minX, minY, maxX, maxY] = computePointsBBox(pts, 0);
    if (stroke.shapeKind === 'line' || stroke.shapeKind === 'arrow') {
      const p0 = pts[0];
      const p1 = pts[pts.length - 1];
      return (
        segmentToSegmentDist(prevWx, prevWy, wx, wy, p0[0], p0[1], p1[0], p1[1]) <=
        threshold
      );
    }
    if (stroke.shapeKind === 'triangle') {
      const edges = getTriangleEdges(pts);
      return edges.some(
        ([x1, y1, x2, y2]) =>
          segmentToSegmentDist(prevWx, prevWy, wx, wy, x1, y1, x2, y2) <= threshold
      );
    }
    if (stroke.shapeKind === 'rect') {
      const edges: [number, number, number, number][] = [
        [minX, minY, maxX, minY],
        [maxX, minY, maxX, maxY],
        [maxX, maxY, minX, maxY],
        [minX, maxY, minX, minY],
      ];
      return edges.some(
        ([x1, y1, x2, y2]) =>
          segmentToSegmentDist(prevWx, prevWy, wx, wy, x1, y1, x2, y2) <= threshold
      );
    }
    if (stroke.shapeKind === 'ellipse') {
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const rx = Math.max(6, (maxX - minX) / 2);
      const ry = Math.max(6, (maxY - minY) / 2);
      const steps = 24;
      for (let i = 0; i < steps; i++) {
        const a1 = (i / steps) * Math.PI * 2;
        const a2 = ((i + 1) / steps) * Math.PI * 2;
        const x1 = cx + rx * Math.cos(a1);
        const y1 = cy + ry * Math.sin(a1);
        const x2 = cx + rx * Math.cos(a2);
        const y2 = cy + ry * Math.sin(a2);
        if (segmentToSegmentDist(prevWx, prevWy, wx, wy, x1, y1, x2, y2) <= threshold) {
          return true;
        }
      }
      return false;
    }
  }

  if (pts.length === 1) {
    return pointToSegmentDist(pts[0][0], pts[0][1], prevWx, prevWy, wx, wy) <= threshold;
  }

  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    if (segmentToSegmentDist(prevWx, prevWy, wx, wy, p0[0], p0[1], p1[0], p1[1]) <= threshold) {
      return true;
    }
  }
  return false;
}

/**
 * Precision Split-Segment Eraser:
 * Splits a freehand stroke where the eraser sweep crosses it, returning the remaining
 * un-erased sub-point arrays so the user can erase part of a long line or curve.
 */
export function splitStrokeByEraser(
  stroke: Stroke,
  wx: number,
  wy: number,
  prevWx: number,
  prevWy: number,
  eraserRadius: number
): [number, number, number][][] | null {
  if (!doesEraserHitStroke(stroke, wx, wy, prevWx, prevWy, eraserRadius)) {
    return null;
  }

  // Geometric shapes or very short strokes erase as a single unit
  if (stroke.tool === 'shape' || stroke.points.length < 6) {
    return [];
  }

  const threshold = eraserRadius + stroke.width * 0.6;
  // Subdivide long segments first so erasing the middle of a fast straight stroke splits cleanly
  const densePts: [number, number, number][] = [];
  for (let i = 0; i < stroke.points.length; i++) {
    const cur = stroke.points[i];
    if (i > 0) {
      const prev = stroke.points[i - 1];
      const dist = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
      if (dist > 8) {
        const steps = Math.min(16, Math.ceil(dist / 6));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          densePts.push([
            prev[0] + (cur[0] - prev[0]) * t,
            prev[1] + (cur[1] - prev[1]) * t,
            prev[2] + (cur[2] - prev[2]) * t,
          ]);
        }
      }
    }
    densePts.push(cur);
  }

  const survivingRuns: [number, number, number][][] = [];
  let currentRun: [number, number, number][] = [];

  for (const pt of densePts) {
    const d = pointToSegmentDist(pt[0], pt[1], prevWx, prevWy, wx, wy);
    if (d <= threshold) {
      if (currentRun.length >= 2) {
        survivingRuns.push(currentRun);
      }
      currentRun = [];
    } else {
      currentRun.push(pt);
    }
  }
  if (currentRun.length >= 2) {
    survivingRuns.push(currentRun);
  }

  return survivingRuns;
}

/**
 * Detects whether a held freehand stroke genuinely resembles a straight line, triangle,
 * rectangle, or ellipse/circle, and returns normalized shape points + ShapeKind.
 */
export function detectQuickShape(
  points: [number, number, number][]
): { kind: ShapeKind; snappedPoints: [number, number, number][] } | null {
  if (points.length < 6) return null;

  const first = points[0];
  const last = points[points.length - 1];
  const [minX, minY, maxX, maxY] = computePointsBBox(points, 0);
  const width = maxX - minX;
  const height = maxY - minY;
  const diag = Math.hypot(width, height);
  if (diag < 26) return null;

  let pathLength = 0;
  for (let i = 1; i < points.length; i++) {
    pathLength += Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1]
    );
  }

  const endDist = Math.hypot(last[0] - first[0], last[1] - first[1]);

  // 1. Straight Line Check
  if (endDist / Math.max(1, pathLength) > 0.885) {
    let maxPerpDev = 0;
    for (const [px, py] of points) {
      const dev = pointToSegmentDist(px, py, first[0], first[1], last[0], last[1]);
      if (dev > maxPerpDev) maxPerpDev = dev;
    }

    if (maxPerpDev / Math.max(1, endDist) < 0.085) {
      let x2 = last[0];
      let y2 = last[1];
      const dx = x2 - first[0];
      const dy = y2 - first[1];
      const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;

      if (Math.abs(angleDeg) < 6 || Math.abs(Math.abs(angleDeg) - 180) < 6) {
        y2 = first[1];
      } else if (Math.abs(Math.abs(angleDeg) - 90) < 6) {
        x2 = first[0];
      } else if (Math.abs(Math.abs(angleDeg) - 45) < 4.5) {
        const avg = (Math.abs(dx) + Math.abs(dy)) / 2;
        x2 = first[0] + Math.sign(dx) * avg;
        y2 = first[1] + Math.sign(dy) * avg;
      } else if (Math.abs(Math.abs(angleDeg) - 135) < 4.5) {
        const avg = (Math.abs(dx) + Math.abs(dy)) / 2;
        x2 = first[0] + Math.sign(dx) * avg;
        y2 = first[1] + Math.sign(dy) * avg;
      }

      return {
        kind: 'line',
        snappedPoints: [
          [first[0], first[1], 0.65],
          [x2, y2, 0.65],
        ],
      };
    }
  }

  // 2. Closed Loop Check (Triangle vs Circle/Ellipse vs Rectangle)
  if (endDist < diag * 0.36 && width > 20 && height > 20 && pathLength > diag * 1.85) {
    // 2a. Triangle check via Ramer-Douglas-Peucker corner simplification
    const simplified = simplifyRDP(points, diag * 0.09);
    // A closed triangle simplifies to 4 points (start, corner1, corner2, end≈start)
    if (simplified.length === 4) {
      const v0: [number, number, number] = [
        (simplified[0][0] + simplified[3][0]) / 2,
        (simplified[0][1] + simplified[3][1]) / 2,
        0.65,
      ];
      const v1: [number, number, number] = [simplified[1][0], simplified[1][1], 0.65];
      const v2: [number, number, number] = [simplified[2][0], simplified[2][1], 0.65];

      const sideA = Math.hypot(v1[0] - v0[0], v1[1] - v0[1]);
      const sideB = Math.hypot(v2[0] - v1[0], v2[1] - v1[1]);
      const sideC = Math.hypot(v0[0] - v2[0], v0[1] - v2[1]);
      const minSide = Math.min(sideA, sideB, sideC);

      // Triangle area via cross product to ensure non-degenerate vertices
      const twiceArea = Math.abs(
        (v1[0] - v0[0]) * (v2[1] - v0[1]) - (v2[0] - v0[0]) * (v1[1] - v0[1])
      );

      if (minSide > diag * 0.32 && twiceArea > width * height * 0.38) {
        let triErrSum = 0;
        for (const [px, py] of points) {
          const d0 = pointToSegmentDist(px, py, v0[0], v0[1], v1[0], v1[1]);
          const d1 = pointToSegmentDist(px, py, v1[0], v1[1], v2[0], v2[1]);
          const d2 = pointToSegmentDist(px, py, v2[0], v2[1], v0[0], v0[1]);
          triErrSum += Math.min(d0, d1, d2) / diag;
        }
        const meanTriErr = triErrSum / points.length;

        if (meanTriErr < 0.055) {
          // Snap near-horizontal or near-vertical triangle edges within 5 degrees
          const verts: [number, number, number][] = [v0, v1, v2];
          for (let i = 0; i < 3; i++) {
            const a = verts[i];
            const b = verts[(i + 1) % 3];
            const ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
            if (Math.abs(ang) < 5 || Math.abs(Math.abs(ang) - 180) < 5) {
              const avgY = (a[1] + b[1]) / 2;
              a[1] = avgY;
              b[1] = avgY;
            } else if (Math.abs(Math.abs(ang) - 90) < 5) {
              const avgX = (a[0] + b[0]) / 2;
              a[0] = avgX;
              b[0] = avgX;
            }
          }
          return {
            kind: 'triangle',
            snappedPoints: verts,
          };
        }
      }
    }

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const rx = width / 2;
    const ry = height / 2;

    let quadrantMask = 0;
    let ellipseErrSum = 0;
    let rectEdgeErrSum = 0;
    let touchedTop = false;
    let touchedBottom = false;
    let touchedLeft = false;
    let touchedRight = false;
    const edgeTolX = width * 0.18;
    const edgeTolY = height * 0.18;

    for (const [px, py] of points) {
      const qx = px >= cx ? 1 : 0;
      const qy = py >= cy ? 2 : 0;
      quadrantMask |= 1 << (qx + qy);

      const normDist = Math.hypot((px - cx) / rx, (py - cy) / ry);
      ellipseErrSum += Math.abs(normDist - 1);

      const dLeft = Math.abs(px - minX);
      const dRight = Math.abs(px - maxX);
      const dTop = Math.abs(py - minY);
      const dBottom = Math.abs(py - maxY);

      if (dLeft <= edgeTolX) touchedLeft = true;
      if (dRight <= edgeTolX) touchedRight = true;
      if (dTop <= edgeTolY) touchedTop = true;
      if (dBottom <= edgeTolY) touchedBottom = true;

      const minEdgeDist = Math.min(dLeft, dRight, dTop, dBottom);
      rectEdgeErrSum += minEdgeDist / Math.max(1, Math.min(rx, ry));
    }

    if (quadrantMask !== 0b1111) return null;

    const meanEllipseErr = ellipseErrSum / points.length;
    const meanRectEdgeErr = rectEdgeErrSum / points.length;

    if (meanEllipseErr < 0.19 && meanEllipseErr <= meanRectEdgeErr * 1.12) {
      const aspect = width / height;
      if (aspect > 0.82 && aspect < 1.22) {
        const r = (rx + ry) / 2;
        return {
          kind: 'ellipse',
          snappedPoints: [
            [cx - r, cy - r, 0.65],
            [cx + r, cy + r, 0.65],
          ],
        };
      }
      return {
        kind: 'ellipse',
        snappedPoints: [
          [minX, minY, 0.65],
          [maxX, maxY, 0.65],
        ],
      };
    }

    if (
      meanRectEdgeErr < 0.18 &&
      touchedTop &&
      touchedBottom &&
      touchedLeft &&
      touchedRight
    ) {
      return {
        kind: 'rect',
        snappedPoints: [
          [minX, minY, 0.65],
          [maxX, maxY, 0.65],
        ],
      };
    }
  }

  return null;
}

/**
 * Ray-casting point-in-polygon check for Lasso selection.
 */
export function isPointInPolygon(x: number, y: number, polygon: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];

    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}
