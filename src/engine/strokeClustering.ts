import type { AssetBlob, CanvasBlock, Stroke } from '../db/schema';
import { drawSingleStroke } from './inkRenderer';

export interface StepCluster {
  stepId: string; // e.g., "S1", "S2"
  strokeIds: string[];
  bbox: [number, number, number, number];
}

export interface ClusteredSnapshot {
  clusters: StepCluster[];
  base64Png: string;
  cropBBox: [number, number, number, number];
  nearbyTextContext: string;
  hasUntouchedStarterFlaw: boolean;
}

interface MutableGroup {
  strokes: Stroke[];
  bbox: [number, number, number, number];
}

/**
 * Scopes automatic pen-pause checks to the contiguous problem region around the most recently
 * drawn stroke so old solved problems higher up on a multi-page note are not re-checked.
 */
export function selectActiveProblemStrokes(
  allStrokes: Stroke[],
  maxVerticalGap = 210
): Stroke[] {
  const ink = allStrokes.filter((s) => s.tool !== 'highlighter' && s.points.length > 0);
  if (ink.length <= 18) return allStrokes;

  const latest = ink.reduce((best, cur) =>
    cur.createdAt >= best.createdAt ? cur : best
  );

  // Sort by vertical position to expand contiguously upward and downward from latest stroke
  const sortedByY = [...ink].sort((a, b) => a.bbox[1] - b.bbox[1]);
  const anchorIdx = sortedByY.findIndex((s) => s.id === latest.id);
  if (anchorIdx === -1) return allStrokes;

  let regionMinY = latest.bbox[1];
  let regionMaxY = latest.bbox[3];

  for (let i = anchorIdx - 1; i >= 0; i--) {
    const s = sortedByY[i];
    if (regionMinY - s.bbox[3] <= maxVerticalGap && regionMaxY - s.bbox[1] <= 780) {
      regionMinY = Math.min(regionMinY, s.bbox[1]);
      regionMaxY = Math.max(regionMaxY, s.bbox[3]);
    }
  }

  for (let i = anchorIdx + 1; i < sortedByY.length; i++) {
    const s = sortedByY[i];
    if (s.bbox[1] - regionMaxY <= maxVerticalGap && s.bbox[3] - regionMinY <= 780) {
      regionMinY = Math.min(regionMinY, s.bbox[1]);
      regionMaxY = Math.max(regionMaxY, s.bbox[3]);
    }
  }

  return ink.filter((s) => s.bbox[3] >= regionMinY - 12 && s.bbox[1] <= regionMaxY + 12);
}

function shouldMergeGroups(a: MutableGroup, b: MutableGroup): boolean {
  const [aMinX, aMinY, aMaxX, aMaxY] = a.bbox;
  const [bMinX, bMinY, bMaxX, bMaxY] = b.bbox;

  const aMidY = (aMinY + aMaxY) / 2;
  const bMidY = (bMinY + bMaxY) / 2;
  const aH = Math.max(10, aMaxY - aMinY);
  const bH = Math.max(10, bMaxY - bMinY);
  const maxH = Math.max(18, aH, bH);

  const hGap = Math.max(0, aMinX - bMaxX, bMinX - aMaxX);
  const vOverlap = Math.min(aMaxY, bMaxY) - Math.max(aMinY, bMinY);
  const vMidDist = Math.abs(aMidY - bMidY);

  // 1. Multi-stroke symbols (=, +, x, i-dots), exponents (x^2), subscripts
  if (hGap <= 22 && vOverlap >= -10 && vMidDist <= maxH * 0.78 + 10) {
    return true;
  }

  // 2. Horizontal step line continuation (handles wide equations cleanly left-to-right)
  if (hGap <= 250 && vOverlap >= -2 && vMidDist <= maxH * 0.64 + 9) {
    return true;
  }

  return false;
}

function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * Groups nearby freehand strokes into horizontal lines/steps (S1, S2, S3...),
 * composites any overlapping or nearby pasted problem images / PDF worksheet regions,
 * and renders a high-contrast cropped PNG with non-overlapping [S1], [S2] margin badges.
 */
export async function buildClusteredSnapshot(
  strokes: Stroke[],
  blocks: CanvasBlock[] = [],
  assets: AssetBlob[] = []
): Promise<ClusteredSnapshot | null> {
  const inkStrokes = strokes.filter((s) => s.tool !== 'highlighter' && s.points.length > 0);
  if (inkStrokes.length === 0) return null;

  const groups: MutableGroup[] = [...inkStrokes]
    .sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0])
    .map((s) => ({
      strokes: [s],
      bbox: [...s.bbox] as [number, number, number, number],
    }));

  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (shouldMergeGroups(groups[i], groups[j])) {
          const gA = groups[i];
          const gB = groups[j];
          gA.strokes.push(...gB.strokes);
          gA.bbox = [
            Math.min(gA.bbox[0], gB.bbox[0]),
            Math.min(gA.bbox[1], gB.bbox[1]),
            Math.max(gA.bbox[2], gB.bbox[2]),
            Math.max(gA.bbox[3], gB.bbox[3]),
          ];
          groups.splice(j, 1);
          mergedAny = true;
          break;
        }
      }
      if (mergedAny) break;
    }
  }

  groups.sort((a, b) => {
    const midYa = (a.bbox[1] + a.bbox[3]) / 2;
    const midYb = (b.bbox[1] + b.bbox[3]) / 2;
    if (Math.abs(midYa - midYb) > 14) return midYa - midYb;
    return a.bbox[0] - b.bbox[0];
  });

  const clusters: StepCluster[] = groups.map((grp, idx) => ({
    stepId: `S${idx + 1}`,
    strokeIds: grp.strokes.map((s) => s.id),
    bbox: grp.bbox,
  }));

  const hasExplicitFlawTag = inkStrokes.some((s) => s.id.startsWith('stk_demo_flaw'));
  const hasLegacyUntouchedDemo =
    !inkStrokes.some((s) => s.id.startsWith('stk_demo_')) &&
    clusters.length === 2 &&
    clusters[0].strokeIds.length === 13 &&
    clusters[1].strokeIds.length === 11 &&
    Math.abs(clusters[1].bbox[1] - 285) < 12;
  const hasUntouchedStarterFlaw = hasExplicitFlawTag || hasLegacyUntouchedDemo;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of clusters) {
    minX = Math.min(minX, c.bbox[0]);
    minY = Math.min(minY, c.bbox[1]);
    maxX = Math.max(maxX, c.bbox[2]);
    maxY = Math.max(maxY, c.bbox[3]);
  }

  // Check for nearby/overlapping pasted images or PDF worksheet regions to composite into snapshot
  const nearbyMediaBlocks = blocks.filter(
    (b) =>
      (b.type === 'image' || b.type === 'pdf-page') &&
      b.assetId &&
      b.y <= maxY + 40 &&
      b.y + b.height >= minY - 240 &&
      b.x <= maxX + 120 &&
      b.x + b.width >= minX - 120
  );

  // If a pasted problem image sits immediately above S1 (height <= 360), expand crop box to include it
  for (const mb of nearbyMediaBlocks) {
    if (mb.type === 'image' && mb.height <= 380) {
      minX = Math.min(minX, mb.x);
      minY = Math.min(minY, mb.y);
      maxX = Math.max(maxX, mb.x + mb.width);
    }
  }

  const leftMarginForBadges = 64;
  const pad = 28;
  const cropMinX = minX - leftMarginForBadges;
  const cropMinY = minY - pad;
  const cropMaxX = maxX + pad;
  const cropMaxY = maxY + pad;

  const rawW = Math.max(180, cropMaxX - cropMinX);
  const rawH = Math.max(120, cropMaxY - cropMinY);
  const maxDim = 680;
  const scale = Math.min(1.25, maxDim / Math.max(rawW, rawH));

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(rawW * scale);
  canvas.height = Math.round(rawH * scale);
  const ctx = canvas.getContext('2d')!;

  ctx.scale(scale, scale);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, rawW, rawH);
  ctx.translate(-cropMinX, -cropMinY);

  // Composite overlapping background images / PDF worksheet crops so Gemini sees visual diagrams
  if (nearbyMediaBlocks.length > 0 && assets.length > 0) {
    const assetMap = new Map(assets.map((a) => [a.id, a]));
    for (const mb of nearbyMediaBlocks) {
      const asset = mb.assetId ? assetMap.get(mb.assetId) : undefined;
      if (!asset) continue;
      const img = await loadImageElement(asset.dataUrl);
      if (img) {
        ctx.save();
        ctx.globalAlpha = 0.92;
        ctx.drawImage(img, mb.x, mb.y, mb.width, mb.height);
        ctx.restore();
      }
    }
  }

  // Draw subtle cluster guide boxes & collision-free [S1], [S2] badges on left margin
  let lastBadgeBottom = cropMinY + 4;
  for (const cluster of clusters) {
    const [bx1, by1, bx2, by2] = cluster.bbox;
    const stepMidY = (by1 + by2) / 2;

    ctx.save();
    ctx.strokeStyle = 'rgba(99, 102, 241, 0.32)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(bx1 - 4, by1 - 4, bx2 - bx1 + 8, by2 - by1 + 8);

    const badgeW = cluster.stepId.length > 2 ? 42 : 36;
    const badgeH = 20;
    const badgeX = cropMinX + 8;
    const badgeY = Math.max(lastBadgeBottom + 4, stepMidY - badgeH / 2);
    lastBadgeBottom = badgeY + badgeH;

    ctx.strokeStyle = 'rgba(99, 102, 241, 0.45)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(badgeX + badgeW, badgeY + badgeH / 2);
    ctx.lineTo(bx1 - 4, stepMidY);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.fillStyle = '#eef2ff';
    ctx.strokeStyle = '#6366f1';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#3730a3';
    ctx.font = 'bold 11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(cluster.stepId, badgeX + badgeW / 2, badgeY + badgeH / 2 + 0.5);
    ctx.restore();
  }

  // Render crisp dark-on-white strokes regardless of OLED Dark Mode
  const strokeMap = new Map(inkStrokes.map((s) => [s.id, s]));
  for (const cluster of clusters) {
    for (const sid of cluster.strokeIds) {
      const s = strokeMap.get(sid);
      if (s) {
        drawSingleStroke(ctx, s, 'light', { forceLightForExport: true });
      }
    }
  }

  // Gather any nearby typed problem prompt blocks, math cards, or checklists above or inside the crop region
  const nearbyTextContext = blocks
    .filter(
      (b) =>
        (b.type === 'text' ||
          b.type === 'practice-card' ||
          b.type === 'checklist' ||
          b.type === 'math-card') &&
        b.y <= cropMaxY + 100 &&
        b.y + b.height >= cropMinY - 320
    )
    .map((b) => {
      if (b.type === 'practice-card' && b.practiceMeta) {
        return `Practice Problem Prompt: ${b.practiceMeta.promptLatexOrText} (Expected Answer: ${b.practiceMeta.answerLatex})`;
      }
      if (b.type === 'checklist' && b.checklistItems) {
        return b.checklistItems.map((it) => `- ${it.text}`).join('\n');
      }
      return b.content;
    })
    .filter(Boolean)
    .join('\n')
    .trim();

  const dataUrl = canvas.toDataURL('image/png');
  const base64Png = dataUrl.replace(/^data:image\/png;base64,/, '');

  return {
    clusters,
    base64Png,
    cropBBox: [cropMinX, cropMinY, cropMaxX, cropMaxY],
    nearbyTextContext,
    hasUntouchedStarterFlaw,
  };
}
