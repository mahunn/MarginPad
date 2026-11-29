import getStroke from 'perfect-freehand';
import type {
  GhostAnnotation,
  LayoutMode,
  PaperTemplate,
  PaperTheme,
  ShapeKind,
  Stroke,
} from '../db/schema';
import { PAPER_THEMES, resolveInkColor } from '../theme/paperThemes';

export const NOTEBOOK_PAGE_WIDTH = 920;
export const PDF_SLICE_HEIGHT = 1260;

export interface LaserTrail {
  id: string;
  points: [number, number][];
  lastUpdatedAt: number;
}

const strokePathCache = new WeakMap<
  object,
  { len: number; width: number; tool: string; path: Path2D }
>();

export function computePointsBBox(
  points: [number, number, number][],
  pad = 4
): [number, number, number, number] {
  if (points.length === 0) return [0, 0, 0, 0];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX - pad, minY - pad, maxX + pad, maxY + pad];
}

export function getSvgPathFromStroke(points: number[][]): string {
  const len = points.length;
  if (len === 0) return '';
  const r = (n: number) => Math.round(n * 10) / 10;
  let d = `M ${r(points[0][0])} ${r(points[0][1])} Q`;
  const lastIdx = len - 1;
  for (let i = 0; i < lastIdx; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    d += ` ${r(p0[0])} ${r(p0[1])} ${r((p0[0] + p1[0]) * 0.5)} ${r((p0[1] + p1[1]) * 0.5)}`;
  }
  const last = points[lastIdx];
  d += ` ${r(last[0])} ${r(last[1])} Z`;
  return d;
}

export function drawPaperBackground(
  ctx: CanvasRenderingContext2D,
  opts: {
    theme: PaperTheme;
    template: PaperTemplate;
    layoutMode: LayoutMode;
    pageHeight: number;
    viewBounds: { minX: number; minY: number; maxX: number; maxY: number };
    forceWhiteExport?: boolean;
  }
): void {
  const palette = opts.forceWhiteExport ? PAPER_THEMES.light : PAPER_THEMES[opts.theme];
  const { minX, minY, maxX, maxY } = opts.viewBounds;

  if (opts.layoutMode === 'vertical') {
    ctx.fillStyle = palette.workspaceBg;
    ctx.fillRect(minX, minY, maxX - minX, maxY - minY);

    // Lightweight layered page edge shadow (avoids expensive full-page Gaussian shadowBlur every frame)
    if (!opts.forceWhiteExport) {
      ctx.fillStyle = palette.isDark ? 'rgba(0,0,0,0.45)' : 'rgba(15,23,42,0.07)';
      ctx.fillRect(4, 6, NOTEBOOK_PAGE_WIDTH, opts.pageHeight);
    }

    ctx.fillStyle = palette.canvasBg;
    ctx.fillRect(0, 0, NOTEBOOK_PAGE_WIDTH, opts.pageHeight);
    if (!opts.forceWhiteExport) {
      ctx.strokeStyle = palette.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.08)';
      ctx.lineWidth = 1;
      ctx.strokeRect(0, 0, NOTEBOOK_PAGE_WIDTH, opts.pageHeight);
    }

    drawTemplatePattern(ctx, palette.gridLine, palette.ruledMargin, opts.template, {
      left: 0,
      top: Math.max(0, minY),
      right: NOTEBOOK_PAGE_WIDTH,
      bottom: Math.min(opts.pageHeight, maxY),
      isPaged: true,
    });

    if (!opts.forceWhiteExport) {
      ctx.save();
      ctx.strokeStyle = palette.isDark
        ? 'rgba(99, 102, 241, 0.22)'
        : 'rgba(99, 102, 241, 0.28)';
      ctx.fillStyle = palette.isDark
        ? 'rgba(148, 163, 184, 0.38)'
        : 'rgba(100, 116, 139, 0.55)';
      ctx.font = '500 10px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.setLineDash([6, 6]);
      ctx.lineWidth = 1;

      for (
        let breakY = PDF_SLICE_HEIGHT, pageIdx = 1;
        breakY < opts.pageHeight;
        breakY += PDF_SLICE_HEIGHT, pageIdx++
      ) {
        if (breakY < minY - 40 || breakY > maxY + 40) continue;
        ctx.beginPath();
        ctx.moveTo(0, breakY);
        ctx.lineTo(NOTEBOOK_PAGE_WIDTH, breakY);
        ctx.stroke();

        ctx.fillText(`Page ${pageIdx} · PDF Break`, NOTEBOOK_PAGE_WIDTH - 12, breakY - 6);
      }
      ctx.restore();
    }
  } else {
    ctx.fillStyle = palette.canvasBg;
    ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
    drawTemplatePattern(ctx, palette.gridLine, palette.ruledMargin, opts.template, {
      left: minX,
      top: minY,
      right: maxX,
      bottom: maxY,
      isPaged: false,
    });
  }
}

function drawTemplatePattern(
  ctx: CanvasRenderingContext2D,
  lineColor: string,
  marginColor: string,
  template: PaperTemplate,
  rect: { left: number; top: number; right: number; bottom: number; isPaged: boolean }
): void {
  if (template === 'blank') return;

  const step = template === 'ruled' || template === 'cornell' ? 36 : 32;
  const startX = Math.floor(rect.left / step) * step;
  const startY = Math.floor(rect.top / step) * step;

  ctx.save();
  ctx.strokeStyle = lineColor;
  ctx.fillStyle = lineColor;
  ctx.lineWidth = 1;

  if (template === 'grid') {
    ctx.beginPath();
    for (let x = startX; x <= rect.right; x += step) {
      ctx.moveTo(x, rect.top);
      ctx.lineTo(x, rect.bottom);
    }
    for (let y = startY; y <= rect.bottom; y += step) {
      ctx.moveTo(rect.left, y);
      ctx.lineTo(rect.right, y);
    }
    ctx.stroke();
  } else if (template === 'ruled') {
    ctx.beginPath();
    const firstRuledY = rect.isPaged ? Math.max(step * 2, startY) : startY;
    for (let y = firstRuledY; y <= rect.bottom; y += step) {
      ctx.moveTo(rect.left, y);
      ctx.lineTo(rect.right, y);
    }
    ctx.stroke();

    if (rect.isPaged) {
      ctx.strokeStyle = marginColor;
      ctx.beginPath();
      ctx.moveTo(72, rect.top);
      ctx.lineTo(72, rect.bottom);
      ctx.stroke();
    }
  } else if (template === 'cornell') {
    // Academic Cornell Study Template: Header rule + 210px Cue column + Main Notes grid
    const cueX = rect.isPaged ? 210 : 180;
    ctx.beginPath();
    for (let y = Math.max(step * 3, startY); y <= rect.bottom; y += step) {
      ctx.moveTo(cueX, y);
      ctx.lineTo(rect.right, y);
    }
    ctx.stroke();

    ctx.strokeStyle = marginColor;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    if (rect.top <= 96) {
      ctx.moveTo(rect.left, 96);
      ctx.lineTo(rect.right, 96);
    }
    ctx.moveTo(cueX, Math.max(96, rect.top));
    ctx.lineTo(cueX, rect.bottom);
    ctx.stroke();
  } else if (template === 'isometric') {
    // Isometric 30°/60° Engineering & 3D Vector Dot Lattice (single batched path for speed)
    const rowH = 28;
    const colW = Math.round(rowH * 1.1547); // 2 / sqrt(3)
    const firstRow = Math.floor(rect.top / rowH);
    const lastRow = Math.ceil(rect.bottom / rowH);
    const firstCol = Math.floor(rect.left / colW);
    const lastCol = Math.ceil(rect.right / colW);

    ctx.beginPath();
    for (let r = firstRow; r <= lastRow; r++) {
      const y = r * rowH;
      const xOffset = (Math.abs(r) % 2) * (colW / 2);
      for (let c = firstCol; c <= lastCol; c++) {
        const x = c * colW + xOffset;
        if (x < rect.left || x > rect.right) continue;
        ctx.rect(x - 1.25, y - 1.25, 2.5, 2.5);
      }
    }
    ctx.fill();
  } else if (template === 'dotted') {
    ctx.beginPath();
    for (let x = startX; x <= rect.right; x += step) {
      for (let y = startY; y <= rect.bottom; y += step) {
        ctx.rect(x - 1.25, y - 1.25, 2.5, 2.5);
      }
    }
    ctx.fill();
  }
  ctx.restore();
}

export function drawSingleStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Pick<
    Stroke,
    'tool' | 'shapeKind' | 'semanticColor' | 'width' | 'opacity' | 'points'
  >,
  theme: PaperTheme,
  opts?: {
    forceLightForExport?: boolean;
    dimmed?: boolean;
    selected?: boolean;
    offsetX?: number;
    offsetY?: number;
    scaleTransform?: {
      originX: number;
      originY: number;
      scaleX: number;
      scaleY: number;
    };
  }
): void {
  if (stroke.points.length === 0) return;
  const color = resolveInkColor(stroke.semanticColor, theme, opts?.forceLightForExport);

  ctx.save();
  if (opts?.offsetX || opts?.offsetY) {
    ctx.translate(opts.offsetX ?? 0, opts.offsetY ?? 0);
  }
  if (opts?.scaleTransform) {
    const { originX, originY, scaleX, scaleY } = opts.scaleTransform;
    ctx.translate(originX, originY);
    ctx.scale(scaleX, scaleY);
    ctx.translate(-originX, -originY);
  }

  let alpha = stroke.tool === 'highlighter' ? 0.34 : stroke.opacity;
  if (opts?.dimmed) alpha *= 0.48;
  ctx.globalAlpha = alpha;

  if (stroke.tool === 'shape' && stroke.shapeKind) {
    drawGeometricShape(ctx, stroke.shapeKind, stroke.points, color, stroke.width);
  } else {
    const p0 = stroke.points[0];
    const pLast = stroke.points[stroke.points.length - 1];
    const isTinyDot =
      stroke.points.length <= 4 &&
      Math.hypot(pLast[0] - p0[0], pLast[1] - p0[1]) < 1.8 &&
      stroke.points.every((p) => Math.hypot(p[0] - p0[0], p[1] - p0[1]) < 2.0);

    if (isTinyDot) {
      const pr = p0[2] || 0.55;
      const r =
        stroke.tool === 'highlighter'
          ? stroke.width * 1.6
          : Math.max(1.2, stroke.width * (0.42 + pr * 0.32));
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(p0[0], p0[1], r, 0, Math.PI * 2);
      ctx.fill();
    } else {
      let cached = strokePathCache.get(stroke);
      if (
        !cached ||
        cached.len !== stroke.points.length ||
        cached.width !== stroke.width ||
        cached.tool !== stroke.tool
      ) {
        const outlinePoints = getStroke(stroke.points, {
          size: stroke.tool === 'highlighter' ? stroke.width * 3.4 : stroke.width,
          thinning: stroke.tool === 'highlighter' ? 0.05 : 0.42,
          smoothing: 0.58,
          streamline: 0.52,
          simulatePressure: stroke.points.every((p) => p[2] === 0.5),
        });
        const pathData = getSvgPathFromStroke(outlinePoints);
        if (pathData) {
          cached = {
            len: stroke.points.length,
            width: stroke.width,
            tool: stroke.tool,
            path: new Path2D(pathData),
          };
          strokePathCache.set(stroke, cached);
        }
      }

      if (cached) {
        ctx.fillStyle = color;
        ctx.fill(cached.path);
      }
    }
  }

  if (opts?.selected) {
    const [minX, minY, maxX, maxY] = computePointsBBox(stroke.points, 5);
    ctx.globalAlpha = 0.78;
    ctx.strokeStyle = '#6366f1';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
  }

  ctx.restore();
}

/**
 * Renders ephemeral glowing presentation Laser Pointer trails that dissolve smoothly.
 */
export function drawLaserTrails(
  ctx: CanvasRenderingContext2D,
  trails: LaserTrail[],
  now: number
): void {
  for (const trail of trails) {
    if (trail.points.length === 0) continue;
    const ageMs = Math.max(0, now - trail.lastUpdatedAt);
    const fade = Math.max(0, 1 - ageMs / 1050);
    if (fade <= 0.01) continue;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(trail.points[0][0], trail.points[0][1]);
    for (let i = 1; i < trail.points.length; i++) {
      ctx.lineTo(trail.points[i][0], trail.points[i][1]);
    }

    // Layered glow without expensive canvas shadowBlur
    ctx.globalAlpha = fade * 0.28;
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 11;
    ctx.stroke();

    ctx.globalAlpha = fade;
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 5.5;
    ctx.stroke();

    // Inner white-hot laser core
    ctx.strokeStyle = '#fff1f2';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Bright laser tip dot
    const tip = trail.points[trail.points.length - 1];
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(tip[0], tip[1], 3.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawGeometricShape(
  ctx: CanvasRenderingContext2D,
  kind: ShapeKind,
  points: [number, number, number][],
  color: string,
  width: number
): void {
  const first = points[0];
  const last = points[points.length - 1];
  const [minX, minY, maxX, maxY] = computePointsBBox(points, 0);

  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, width * 0.85);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (kind === 'line' || kind === 'arrow') {
    ctx.beginPath();
    ctx.moveTo(first[0], first[1]);
    ctx.lineTo(last[0], last[1]);
    ctx.stroke();

    if (kind === 'arrow') {
      const angle = Math.atan2(last[1] - first[1], last[0] - first[0]);
      const headLen = Math.max(12, width * 3.8);
      ctx.beginPath();
      ctx.moveTo(last[0], last[1]);
      ctx.lineTo(
        last[0] - headLen * Math.cos(angle - Math.PI / 6),
        last[1] - headLen * Math.sin(angle - Math.PI / 6)
      );
      ctx.moveTo(last[0], last[1]);
      ctx.lineTo(
        last[0] - headLen * Math.cos(angle + Math.PI / 6),
        last[1] - headLen * Math.sin(angle + Math.PI / 6)
      );
      ctx.stroke();
    }
  } else if (kind === 'triangle') {
    ctx.beginPath();
    if (points.length === 3) {
      ctx.moveTo(points[0][0], points[0][1]);
      ctx.lineTo(points[1][0], points[1][1]);
      ctx.lineTo(points[2][0], points[2][1]);
      ctx.closePath();
    } else {
      const apexX = (minX + maxX) / 2;
      ctx.moveTo(apexX, minY);
      ctx.lineTo(maxX, maxY);
      ctx.lineTo(minX, maxY);
      ctx.closePath();
    }
    ctx.stroke();
  } else if (kind === 'rect') {
    const w = Math.max(8, maxX - minX);
    const h = Math.max(8, maxY - minY);
    ctx.beginPath();
    ctx.roundRect(minX, minY, w, h, 4);
    ctx.stroke();
  } else if (kind === 'ellipse') {
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const rx = Math.max(6, (maxX - minX) / 2);
    const ry = Math.max(6, (maxY - minY) / 2);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
}

export function drawAnnotationUnderlines(
  ctx: CanvasRenderingContext2D,
  annotations: GhostAnnotation[]
): void {
  for (const ann of annotations) {
    if (ann.status !== 'active') continue;
    const [minX, minY, maxX, maxY] = ann.anchorBBox;
    const y = maxY + 5;
    const isGhostShown = ann.revealState === 'ghost';

    ctx.save();
    ctx.fillStyle = isGhostShown
      ? 'rgba(244, 63, 94, 0.06)'
      : 'rgba(245, 158, 11, 0.08)';
    ctx.beginPath();
    ctx.roundRect(minX - 4, minY - 3, maxX - minX + 8, maxY - minY + 8, 6);
    ctx.fill();

    ctx.strokeStyle = isGhostShown ? '#fb7185' : '#fbbf24';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    const waveLen = 8;
    const amp = 2.2;
    ctx.moveTo(minX, y);
    for (let x = minX; x < maxX; x += waveLen / 2) {
      const nextX = Math.min(maxX, x + waveLen / 2);
      const stepIndex = Math.round((x - minX) / (waveLen / 2));
      const offset = stepIndex % 2 === 0 ? -amp : amp;
      ctx.quadraticCurveTo((x + nextX) / 2, y + offset, nextX, y);
    }
    ctx.stroke();
    ctx.restore();
  }
}
