import { db, type CanvasBlock, type Note, type Stroke } from '../db/schema';
import { saveAsset, uid, updateNote } from '../db/repositories';
import {
  drawPaperBackground,
  drawSingleStroke,
  NOTEBOOK_PAGE_WIDTH,
} from '../engine/inkRenderer';

/**
 * Imports an image file (PNG/JPG/WebP) onto the active note page.
 */
export async function importImageToNote(
  file: File,
  note: Note,
  insertY = 140
): Promise<void> {
  const dataUrl = await readFileAsDataUrl(file);
  const dims = await measureImageDimensions(dataUrl);
  const maxWidth = Math.min(640, NOTEBOOK_PAGE_WIDTH - 120);
  const scale = dims.width > maxWidth ? maxWidth / dims.width : 1;
  const w = Math.round(dims.width * scale);
  const h = Math.round(dims.height * scale);

  const asset = await saveAsset({
    noteId: note.id,
    mimeType: file.type || 'image/png',
    dataUrl,
    width: w,
    height: h,
  });

  const now = Date.now();
  const block: CanvasBlock = {
    id: uid('blk'),
    noteId: note.id,
    type: 'image',
    x: 80,
    y: insertY,
    width: w,
    height: h,
    content: file.name,
    assetId: asset.id,
    createdAt: now,
    updatedAt: now,
  };

  await db.blocks.add(block);
  if (insertY + h + 300 > note.pageHeight) {
    await updateNote(note.id, { pageHeight: insertY + h + 400 });
  }
}

/**
 * Imports a PDF (up to 10 pages at a time) as crisp background sheets so the user can write math/notes directly over slides or worksheets.
 */
export async function importPdfToNote(
  file: File,
  note: Note,
  startY = 120
): Promise<number> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString();

  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data: arrayBuffer }).promise;
  const pageCount = Math.min(pdf.numPages, 10);
  let cursorY = startY;

  for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const baseViewport = page.getViewport({ scale: 1 });
    const targetWidth = NOTEBOOK_PAGE_WIDTH - 80;
    const renderScale = (targetWidth / baseViewport.width) * 1.5;
    const viewport = page.getViewport({ scale: renderScale });

    const offscreen = document.createElement('canvas');
    offscreen.width = viewport.width;
    offscreen.height = viewport.height;
    const ctx = offscreen.getContext('2d')!;
    await page.render({ canvasContext: ctx, viewport }).promise;

    const dataUrl = offscreen.toDataURL('image/jpeg', 0.88);
    const displayHeight = Math.round(
      baseViewport.height * (targetWidth / baseViewport.width)
    );

    const asset = await saveAsset({
      noteId: note.id,
      mimeType: 'image/jpeg',
      dataUrl,
      width: targetWidth,
      height: displayHeight,
      pageNumber: pageNum,
    });

    const now = Date.now();
    await db.blocks.add({
      id: uid('blk'),
      noteId: note.id,
      type: 'pdf-page',
      x: 40,
      y: cursorY,
      width: targetWidth,
      height: displayHeight,
      content: `${file.name} — Page ${pageNum}`,
      assetId: asset.id,
      createdAt: now,
      updatedAt: now,
    });

    cursorY += displayHeight + 36;
  }

  if (cursorY + 300 > note.pageHeight) {
    await updateNote(note.id, { pageHeight: cursorY + 400 });
  }
  return pageCount;
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const result: string[] = [];
  for (const rawLine of text.split('\n')) {
    const words = rawLine.split(/\s+/);
    let currentLine = '';
    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (ctx.measureText(candidate).width > maxWidth && currentLine) {
        result.push(currentLine);
        currentLine = word;
      } else {
        currentLine = candidate;
      }
    }
    result.push(currentLine);
  }
  return result;
}

function estimateBlockHeight(block: CanvasBlock): number {
  if (block.type === 'practice-card') return Math.max(block.height, 118);
  if (block.type === 'math-card' || block.type === 'graph-card') {
    const lines = (block.graphLatex || block.content || '').split('\n').filter(Boolean);
    return Math.max(block.height, 36 + lines.length * 24);
  }
  return Math.max(40, block.height);
}

function computeInfiniteContentBounds(
  strokes: Stroke[],
  blocks: CanvasBlock[]
): { minX: number; minY: number; maxX: number; maxY: number } {
  if (strokes.length === 0 && blocks.length === 0) {
    return { minX: 0, minY: 0, maxX: NOTEBOOK_PAGE_WIDTH, maxY: 1100 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    minX = Math.min(minX, s.bbox[0]);
    minY = Math.min(minY, s.bbox[1]);
    maxX = Math.max(maxX, s.bbox[2]);
    maxY = Math.max(maxY, s.bbox[3]);
  }
  for (const b of blocks) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + estimateBlockHeight(b));
  }
  const pad = 64;
  return {
    minX: Math.floor(minX - pad),
    minY: Math.floor(minY - pad),
    maxX: Math.ceil(Math.max(minX + 320, maxX + pad)),
    maxY: Math.ceil(Math.max(minY + 320, maxY + pad)),
  };
}

function renderRegionToCanvas(opts: {
  note: Note;
  strokes: Stroke[];
  blocks: CanvasBlock[];
  loadedImages: Map<string, HTMLImageElement>;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  pageHeight: number;
  scale: number;
}): HTMLCanvasElement {
  const { note, strokes, blocks, loadedImages, bounds, pageHeight, scale } = opts;
  const width = Math.max(1, bounds.maxX - bounds.minX);
  const height = Math.max(1, bounds.maxY - bounds.minY);

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.translate(-bounds.minX, -bounds.minY);

  drawPaperBackground(ctx, {
    theme: 'light',
    template: note.paperTemplate,
    layoutMode: note.layoutMode,
    pageHeight,
    viewBounds: bounds,
    forceWhiteExport: true,
  });

  // Draw image/pdf/text/checklist/practice-card blocks intersecting bounds
  for (const block of blocks) {
    const bh = estimateBlockHeight(block);
    if (
      block.x + block.width < bounds.minX ||
      block.x > bounds.maxX ||
      block.y + bh < bounds.minY ||
      block.y > bounds.maxY
    ) {
      continue;
    }
    if ((block.type === 'image' || block.type === 'pdf-page') && block.assetId) {
      const img = loadedImages.get(block.assetId);
      if (img) {
        ctx.drawImage(img, block.x, block.y, block.width, block.height);
      }
    } else if (block.type === 'practice-card' && block.practiceMeta) {
      ctx.save();
      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = '#c7d2fe';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(block.x, block.y, block.width, 118, 12);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#4f46e5';
      ctx.font = 'bold 12px Inter, sans-serif';
      ctx.fillText(
        `Practice · ${block.practiceMeta.categoryTitle}`,
        block.x + 14,
        block.y + 22
      );

      ctx.fillStyle = '#0f172a';
      ctx.font = '15px Inter, sans-serif';
      const cleanPrompt = block.practiceMeta.promptLatexOrText
        .replace(/\\text\{([^}]*)\}/g, '$1')
        .replace(/\\quad/g, '  ');
      ctx.fillText(cleanPrompt, block.x + 14, block.y + 52);

      ctx.fillStyle = '#64748b';
      ctx.font = '12px Inter, sans-serif';
      ctx.fillText(`Hint: ${block.practiceMeta.hint}`, block.x + 14, block.y + 82);
      if (block.practiceMeta.revealedAnswer) {
        ctx.fillStyle = '#059669';
        ctx.fillText(
          `Answer: ${block.practiceMeta.answerLatex}`,
          block.x + 14,
          block.y + 102
        );
      }
      ctx.restore();
    } else if (block.type === 'math-card' || block.type === 'graph-card') {
      ctx.save();
      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = '#c7d2fe';
      ctx.lineWidth = 1.5;
      const lines = (block.graphLatex || block.content || '').split('\n').filter(Boolean);
      const boxH = Math.max(64, 36 + lines.length * 24);
      ctx.beginPath();
      ctx.roundRect(block.x, block.y, block.width, boxH, 10);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#4f46e5';
      ctx.font = 'bold 11px Inter, sans-serif';
      ctx.fillText(
        block.type === 'graph-card' ? '2D Function Graph' : 'LaTeX Equation Card',
        block.x + 12,
        block.y + 18
      );

      ctx.fillStyle = '#0f172a';
      ctx.font = '14px Inter, sans-serif';
      lines.forEach((line, idx) => {
        ctx.fillText(line, block.x + 12, block.y + 42 + idx * 22);
      });
      ctx.restore();
    } else if (block.type === 'text' || block.type === 'checklist') {
      ctx.save();
      ctx.fillStyle = '#0f172a';
      ctx.font = '15px Inter, sans-serif';
      const rawText =
        block.type === 'checklist'
          ? (block.checklistItems ?? [])
              .map((it) => `${it.checked ? '[x]' : '[ ]'} ${it.text}`)
              .join('\n')
          : block.content;
      const lines = wrapCanvasText(ctx, rawText, Math.max(120, block.width - 20));
      lines.forEach((line, idx) => {
        ctx.fillText(line, block.x + 10, block.y + 24 + idx * 22);
      });
      ctx.restore();
    }
  }

  // Draw vector strokes with forceLightForExport = true so white OLED ink becomes dark charcoal
  for (const s of strokes) {
    if (
      s.bbox[2] < bounds.minX ||
      s.bbox[0] > bounds.maxX ||
      s.bbox[3] < bounds.minY ||
      s.bbox[1] > bounds.maxY
    ) {
      continue;
    }
    drawSingleStroke(ctx, s, 'light', { forceLightForExport: true });
  }

  return canvas;
}

/**
 * Exports the current note to a crisp white-paper PDF (automatically inverting OLED Dark adaptive ink to crisp dark ink).
 * Supports both paginated vertical notebooks and 4-quadrant infinite canvases.
 */
export async function exportNoteToPdf(
  note: Note,
  strokes: Stroke[],
  blocks: CanvasBlock[]
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const assets = await db.assets.where('noteId').equals(note.id).toArray();
  const assetMap = new Map(assets.map((a) => [a.id, a]));

  // Preload asset images
  const loadedImages = new Map<string, HTMLImageElement>();
  for (const [id, asset] of assetMap.entries()) {
    try {
      const img = await loadHtmlImage(asset.dataUrl);
      loadedImages.set(id, img);
    } catch {
      // Ignore broken asset
    }
  }

  const ptScale = 0.65;
  let pdf: InstanceType<typeof jsPDF>;

  if (note.layoutMode === 'infinite') {
    const bounds = computeInfiniteContentBounds(strokes, blocks);
    const w = bounds.maxX - bounds.minX;
    const h = bounds.maxY - bounds.minY;
    const maxCanvasSide = 4096;
    const renderScale = Math.min(1.6, maxCanvasSide / Math.max(w, h, 1));
    const canvas = renderRegionToCanvas({
      note,
      strokes,
      blocks,
      loadedImages,
      bounds,
      pageHeight: h,
      scale: renderScale,
    });
    pdf = new jsPDF({
      orientation: w > h ? 'landscape' : 'portrait',
      unit: 'pt',
      format: [w * ptScale, h * ptScale],
    });
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, w * ptScale, h * ptScale);
  } else {
    let maxBottom = 1100;
    for (const s of strokes) {
      if (s.bbox[3] + 80 > maxBottom) maxBottom = s.bbox[3] + 80;
    }
    for (const b of blocks) {
      if (b.y + b.height + 80 > maxBottom) maxBottom = b.y + b.height + 80;
    }

    const sliceHeight = 1260;
    const totalSlices = Math.max(1, Math.ceil(maxBottom / sliceHeight));
    pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'pt',
      format: [NOTEBOOK_PAGE_WIDTH * ptScale, sliceHeight * ptScale],
    });

    for (let i = 0; i < totalSlices; i++) {
      if (i > 0) pdf.addPage();
      const topY = i * sliceHeight;
      const canvas = renderRegionToCanvas({
        note,
        strokes,
        blocks,
        loadedImages,
        bounds: {
          minX: 0,
          minY: topY,
          maxX: NOTEBOOK_PAGE_WIDTH,
          maxY: topY + sliceHeight,
        },
        pageHeight: totalSlices * sliceHeight,
        scale: 1.6,
      });
      pdf.addImage(
        canvas.toDataURL('image/jpeg', 0.92),
        'JPEG',
        0,
        0,
        NOTEBOOK_PAGE_WIDTH * ptScale,
        sliceHeight * ptScale
      );
    }
  }

  const safeTitle = note.title.replace(/[^a-z0-9-_]+/gi, '_').slice(0, 48) || 'note';
  const androidBridge = (window as any).MarginPadAndroid;
  if (androidBridge?.saveBase64File) {
    const dataUri = pdf.output('datauristring');
    androidBridge.saveBase64File(dataUri, `${safeTitle}.pdf`, 'application/pdf');
    return;
  }
  pdf.save(`${safeTitle}.pdf`);
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function measureImageDimensions(
  dataUrl: string
): Promise<{ width: number; height: number }> {
  const img = await loadHtmlImage(dataUrl);
  return { width: img.naturalWidth || 400, height: img.naturalHeight || 300 };
}
