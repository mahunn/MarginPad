import React, { useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import {
  Calculator,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  Eye,
  GripHorizontal,
  Lightbulb,
  LineChart,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  db,
  type AssetBlob,
  type CanvasBlock,
  type PaperTheme,
  type ToolType,
} from '../../db/schema';
import { uid } from '../../db/repositories';
import {
  evaluateFunctionForGraph,
  solveOrSimplifyWithCAS,
} from '../../ai/mathVerifier';
import { PAPER_THEMES } from '../../theme/paperThemes';

interface BlocksLayerProps {
  blocks: CanvasBlock[];
  assets: AssetBlob[];
  paperTheme: PaperTheme;
  activeTool: ToolType;
  zoom: number;
  onCheckPracticeCard?: (block: CanvasBlock) => void;
  onSpawnGraphFromLatex?: (latex: string, x: number, y: number) => void;
}

const latexHtmlCache = new Map<string, string>();

function renderLatexSafe(latex: string, displayMode = false): string {
  const key = `${displayMode ? 'D' : 'I'}:${latex}`;
  const cached = latexHtmlCache.get(key);
  if (cached !== undefined) return cached;
  try {
    const html = katex.renderToString(latex, {
      throwOnError: false,
      displayMode,
    });
    if (latexHtmlCache.size > 300) latexHtmlCache.clear();
    latexHtmlCache.set(key, html);
    return html;
  } catch {
    return latex;
  }
}

const InteractiveGraphCard: React.FC<{
  block: CanvasBlock;
  isDark: boolean;
  onDragStart: (e: React.PointerEvent, block: CanvasBlock) => void;
  onDragMove: (e: React.PointerEvent) => void;
  onDragEnd: (e: React.PointerEvent) => void;
}> = ({ block, isDark, onDragStart, onDragMove, onDragEnd }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [domainSpan, setDomainSpan] = useState<number>(10);
  const [hoverCoord, setHoverCoord] = useState<{ x: number; y: number } | null>(null);
  const [editingFormula, setEditingFormula] = useState(false);
  const [formulaDraft, setFormulaDraft] = useState(block.graphLatex || block.content);
  const [graphData, setGraphData] = useState<{
    displayFormula: string;
    points: [number, number | null][];
    roots: number[];
  } | null>(null);

  const activeFormula = block.graphLatex || block.content || 'x^2 - 4';

  useEffect(() => {
    let cancelled = false;
    evaluateFunctionForGraph(activeFormula, -domainSpan, domainSpan, 200).then((res) => {
      if (!cancelled) setGraphData(res);
    });
    return () => {
      cancelled = true;
    };
  }, [activeFormula, domainSpan]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !graphData) return;
    const dpr = window.devicePixelRatio || 1;
    const w = 316;
    const h = 196;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = isDark ? '#0b0f1a' : '#f8fafc';
    ctx.fillRect(0, 0, w, h);

    const validYs = graphData.points
      .map((p) => p[1])
      .filter((y): y is number => y !== null && Math.abs(y) <= domainSpan * 4);
    const maxAbsY =
      validYs.length > 0
        ? Math.max(
            2,
            Math.min(
              domainSpan * 2.5,
              Math.max(...validYs.map((y) => Math.abs(y))) * 1.15
            )
          )
        : domainSpan;
    const yMin = -maxAbsY;
    const yMax = maxAbsY;
    const xMin = -domainSpan;
    const xMax = domainSpan;

    const toPxX = (x: number) => ((x - xMin) / (xMax - xMin)) * w;
    const toPxY = (y: number) => h - ((y - yMin) / (yMax - yMin)) * h;

    ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.1)' : 'rgba(100,116,139,0.14)';
    ctx.lineWidth = 1;
    const gridStepX = domainSpan <= 5 ? 1 : domainSpan <= 10 ? 2 : 5;
    const gridStepY = maxAbsY <= 5 ? 1 : maxAbsY <= 12 ? 2 : 5;

    ctx.beginPath();
    for (let gx = Math.ceil(xMin / gridStepX) * gridStepX; gx <= xMax; gx += gridStepX) {
      const px = toPxX(gx);
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
    }
    for (let gy = Math.ceil(yMin / gridStepY) * gridStepY; gy <= yMax; gy += gridStepY) {
      const py = toPxY(gy);
      ctx.moveTo(0, py);
      ctx.lineTo(w, py);
    }
    ctx.stroke();

    const originX = toPxX(0);
    const originY = toPxY(0);
    ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.38)' : 'rgba(71,85,105,0.45)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(0, originY);
    ctx.lineTo(w, originY);
    ctx.moveTo(originX, 0);
    ctx.lineTo(originX, h);
    ctx.stroke();

    ctx.strokeStyle = '#818cf8';
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    let drawing = false;
    for (const [x, y] of graphData.points) {
      if (y === null || y < yMin * 1.4 || y > yMax * 1.4) {
        drawing = false;
        continue;
      }
      const px = toPxX(x);
      const py = toPxY(y);
      if (!drawing) {
        ctx.moveTo(px, py);
        drawing = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    for (const r of graphData.roots) {
      const rx = toPxX(r);
      ctx.fillStyle = '#34d399';
      ctx.beginPath();
      ctx.arc(rx, originY, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    if (hoverCoord) {
      const hx = toPxX(hoverCoord.x);
      const hy = toPxY(hoverCoord.y);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.5)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, 0);
      ctx.lineTo(hx, h);
      ctx.moveTo(0, hy);
      ctx.lineTo(w, hy);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(hx, hy, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }, [domainSpan, graphData, hoverCoord, isDark]);

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!graphData || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const idx = Math.min(
      graphData.points.length - 1,
      Math.max(0, Math.round(relX * (graphData.points.length - 1)))
    );
    const pt = graphData.points[idx];
    if (pt && pt[1] !== null) {
      setHoverCoord({ x: +pt[0].toFixed(2), y: +pt[1].toFixed(2) });
    } else {
      setHoverCoord(null);
    }
  };

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      className={`mp-animate-in pointer-events-auto rounded-2xl border p-3 text-xs ${
        isDark
          ? 'mp-surface-dark border-indigo-500/30 text-slate-100'
          : 'mp-surface-light border-indigo-200/90 text-slate-900'
      }`}
    >
      <div className="flex items-center justify-between gap-2 pb-2">
        <div
          onPointerDown={(e) => onDragStart(e, block)}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          onPointerCancel={onDragEnd}
          className="flex cursor-grab items-center gap-1.5 text-[11px] font-semibold text-indigo-400 active:cursor-grabbing"
        >
          <LineChart className="h-3.5 w-3.5" />
          <span>2D Function Graph</span>
        </div>

        <div className="flex items-center gap-1">
          {[5, 10, 20].map((span) => (
            <button
              key={span}
              onClick={() => setDomainSpan(span)}
              className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition ${
                domainSpan === span
                  ? 'bg-indigo-600 text-white'
                  : 'opacity-55 hover:opacity-100'
              }`}
            >
              ±{span}
            </button>
          ))}
          <button
            onClick={() => setEditingFormula((v) => !v)}
            title="Edit function"
            className="rounded p-1 opacity-60 hover:opacity-100"
          >
            <Edit3 className="h-3 w-3" />
          </button>
          <button
            onClick={() => db.blocks.delete(block.id)}
            title="Remove graph"
            className="rounded p-1 opacity-55 hover:text-rose-400 hover:opacity-100"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {editingFormula ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            db.blocks.update(block.id, {
              graphLatex: formulaDraft,
              content: formulaDraft,
              updatedAt: Date.now(),
            });
            setEditingFormula(false);
          }}
          className="mb-2 flex gap-1.5"
        >
          <input
            type="text"
            autoFocus
            value={formulaDraft}
            onChange={(e) => setFormulaDraft(e.target.value)}
            placeholder="e.g. x^2 - 4 or 2(x - 3) = 10"
            className="flex-1 rounded-lg border border-indigo-500/40 bg-transparent px-2 py-1 text-xs outline-none"
          />
          <button
            type="submit"
            className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white"
          >
            Plot
          </button>
        </form>
      ) : (
        <div
          className={`ghost-katex mb-2 truncate rounded-lg px-2.5 py-1 text-xs ${
            isDark ? 'bg-white/[0.04]' : 'bg-slate-100/80'
          }`}
          dangerouslySetInnerHTML={{
            __html: renderLatexSafe(graphData?.displayFormula ?? activeFormula),
          }}
        />
      )}

      <div className="relative overflow-hidden rounded-xl border border-slate-500/20">
        <canvas
          ref={canvasRef}
          onPointerMove={handleCanvasPointerMove}
          onPointerLeave={() => setHoverCoord(null)}
          className="block h-[196px] w-[316px] cursor-crosshair"
        />
        {hoverCoord && (
          <div className="tabular-nums pointer-events-none absolute top-2 right-2 rounded-md bg-slate-900/85 px-2 py-0.5 font-mono text-[10px] font-medium text-amber-300">
            ({hoverCoord.x}, {hoverCoord.y})
          </div>
        )}
      </div>

      {graphData && graphData.roots.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="font-medium text-emerald-400">Roots (y = 0):</span>
          {graphData.roots.map((r) => (
            <span
              key={r}
              className="tabular-nums rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300"
            >
              x ≈ {r}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export const BlocksLayer: React.FC<BlocksLayerProps> = React.memo(({
  blocks,
  assets,
  paperTheme,
  activeTool,
  zoom,
  onCheckPracticeCard,
  onSpawnGraphFromLatex,
}) => {
  const [draggingState, setDraggingState] = useState<{
    id: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    curX: number;
    curY: number;
  } | null>(null);
  const [editingMathId, setEditingMathId] = useState<string | null>(null);
  const [copiedMathId, setCopiedMathId] = useState<string | null>(null);

  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const isDark = PAPER_THEMES[paperTheme].isDark;

  const inkPassThrough =
    activeTool === 'pen' ||
    activeTool === 'highlighter' ||
    activeTool === 'eraser' ||
    activeTool === 'laser' ||
    activeTool === 'shape';

  const handleDragStart = (e: React.PointerEvent, block: CanvasBlock) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDraggingState({
      id: block.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: block.x,
      origY: block.y,
      curX: block.x,
      curY: block.y,
    });
  };

  const handleDragMove = (e: React.PointerEvent) => {
    if (!draggingState) return;
    e.stopPropagation();
    const safeZoom = Math.max(0.25, zoom);
    const dx = (e.clientX - draggingState.startClientX) / safeZoom;
    const dy = (e.clientY - draggingState.startClientY) / safeZoom;
    setDraggingState((prev) =>
      prev
        ? {
            ...prev,
            curX: Math.round(prev.origX + dx),
            curY: Math.round(prev.origY + dy),
          }
        : null
    );
  };

  const handleDragEnd = async (e: React.PointerEvent) => {
    if (!draggingState) return;
    e.stopPropagation();
    const finalState = draggingState;
    setDraggingState(null);
    if (finalState.curX !== finalState.origX || finalState.curY !== finalState.origY) {
      await db.blocks.update(finalState.id, {
        x: finalState.curX,
        y: finalState.curY,
        updatedAt: Date.now(),
      });
    }
  };

  return (
    <div className="pointer-events-none absolute inset-0">
      {blocks.map((block) => {
        const isDraggingThis = draggingState?.id === block.id;
        const posX = isDraggingThis ? draggingState.curX : block.x;
        const posY = isDraggingThis ? draggingState.curY : block.y;
        const isBackgroundMedia = block.type === 'image' || block.type === 'pdf-page';

        if (isBackgroundMedia) {
          const asset = block.assetId ? assetMap.get(block.assetId) : undefined;
          if (!asset) return null;
          return (
            <div
              key={block.id}
              style={{
                left: posX,
                top: posY,
                width: block.width,
                height: block.height,
              }}
              className={`group absolute rounded-lg shadow-sm ${
                inkPassThrough
                  ? 'pointer-events-none'
                  : 'pointer-events-auto ring-1 ring-indigo-500/40'
              }`}
            >
              <img
                src={asset.dataUrl}
                alt={block.content}
                draggable={false}
                className="h-full w-full rounded-lg object-contain select-none"
              />
              {!inkPassThrough && (
                <div
                  onPointerDown={(e) => handleDragStart(e, block)}
                  onPointerMove={handleDragMove}
                  onPointerUp={handleDragEnd}
                  onPointerCancel={handleDragEnd}
                  className="absolute -top-8 left-0 flex cursor-grab items-center gap-2 rounded-lg bg-slate-900/90 px-2.5 py-1 text-[11px] text-white shadow active:cursor-grabbing"
                >
                  <GripHorizontal className="h-3.5 w-3.5" />
                  <span className="max-w-[180px] truncate">{block.content}</span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      db.blocks.delete(block.id);
                    }}
                    className="text-rose-400 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          );
        }

        if (block.type === 'graph-card') {
          return (
            <div
              key={block.id}
              style={{ left: posX, top: posY, width: 344 }}
              className="absolute"
            >
              <InteractiveGraphCard
                block={block}
                isDark={isDark}
                onDragStart={handleDragStart}
                onDragMove={handleDragMove}
                onDragEnd={handleDragEnd}
              />
            </div>
          );
        }

        if (block.type === 'math-card') {
          const isEditing = editingMathId === block.id;
          const latexLines = block.content
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);

          const handleInstantSolve = async () => {
            const solved = await solveOrSimplifyWithCAS(block.content);
            const nextLine = `\\implies ${solved.resultLatex}`;
            if (!block.content.includes(solved.resultLatex)) {
              await db.blocks.update(block.id, {
                content: `${block.content.trim()}\n${nextLine}`,
                updatedAt: Date.now(),
              });
            }
          };

          return (
            <div
              key={block.id}
              style={{ left: posX, top: posY, width: block.width }}
              onPointerDown={(e) => e.stopPropagation()}
              className={`mp-animate-in pointer-events-auto absolute rounded-2xl border p-3 text-xs transition ${
                isDark
                  ? 'mp-surface-dark border-indigo-500/35 text-slate-100'
                  : 'mp-surface-light border-indigo-200/90 text-slate-900'
              }`}
            >
              <div className="flex items-center justify-between gap-2 pb-2">
                <div
                  onPointerDown={(e) => handleDragStart(e, block)}
                  onPointerMove={handleDragMove}
                  onPointerUp={handleDragEnd}
                  onPointerCancel={handleDragEnd}
                  className="flex cursor-grab items-center gap-1.5 text-[11px] font-semibold text-indigo-400 active:cursor-grabbing"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>LaTeX · CAS Card</span>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    onClick={handleInstantSolve}
                    title="Solve or simplify via in-browser CAS ($0 offline)"
                    className="inline-flex h-6 items-center gap-1 rounded-md bg-amber-500/15 px-1.5 text-[10px] font-semibold text-amber-300 hover:bg-amber-500/25"
                  >
                    <Calculator className="h-3 w-3" />
                    <span>Solve</span>
                  </button>
                  {onSpawnGraphFromLatex && latexLines.length > 0 && (
                    <button
                      onClick={() =>
                        onSpawnGraphFromLatex(
                          latexLines[0],
                          posX + block.width + 20,
                          posY
                        )
                      }
                      title="Plot 2D Graph"
                      className="inline-flex h-6 items-center gap-1 rounded-md bg-indigo-500/15 px-1.5 text-[10px] font-semibold text-indigo-300 hover:bg-indigo-500/25"
                    >
                      <LineChart className="h-3 w-3" />
                      <span>Plot</span>
                    </button>
                  )}
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(block.content);
                      setCopiedMathId(block.id);
                      setTimeout(
                        () => setCopiedMathId((c) => (c === block.id ? null : c)),
                        1800
                      );
                    }}
                    title="Copy LaTeX"
                    className="rounded p-1 opacity-60 hover:opacity-100"
                  >
                    {copiedMathId === block.id ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                  <button
                    onClick={() => setEditingMathId(isEditing ? null : block.id)}
                    title="Edit LaTeX source"
                    className="rounded p-1 opacity-60 hover:opacity-100"
                  >
                    <Edit3 className="h-3 w-3" />
                  </button>
                  <button
                    onClick={() => db.blocks.delete(block.id)}
                    title="Delete card"
                    className="rounded p-1 opacity-55 hover:text-rose-400 hover:opacity-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {isEditing ? (
                <textarea
                  autoFocus
                  value={block.content}
                  rows={Math.max(2, latexLines.length + 1)}
                  onChange={(e) =>
                    db.blocks.update(block.id, {
                      content: e.target.value,
                      updatedAt: Date.now(),
                    })
                  }
                  className="w-full rounded-lg border border-indigo-500/40 bg-transparent p-2 font-mono text-xs outline-none"
                />
              ) : (
                <div
                  className={`space-y-1.5 rounded-xl px-3 py-2.5 ${
                    isDark ? 'bg-white/[0.04]' : 'bg-slate-100/80'
                  }`}
                >
                  {latexLines.map((line, i) => (
                    <div
                      key={i}
                      className="ghost-katex overflow-x-auto"
                      dangerouslySetInnerHTML={{
                        __html: renderLatexSafe(line, false),
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        }

        if (block.type === 'practice-card' && block.practiceMeta) {
          const meta = block.practiceMeta;
          return (
            <div
              key={block.id}
              style={{ left: posX, top: posY, width: block.width }}
              onPointerDown={(e) => e.stopPropagation()}
              className={`mp-animate-in pointer-events-auto absolute rounded-2xl border p-3 text-xs transition ${
                isDark
                  ? 'mp-surface-dark border-indigo-500/30 text-slate-100'
                  : 'mp-surface-light border-indigo-200/90 text-slate-900'
              }`}
            >
              <div className="flex items-center justify-between gap-2 pb-2">
                <div
                  onPointerDown={(e) => handleDragStart(e, block)}
                  onPointerMove={handleDragMove}
                  onPointerUp={handleDragEnd}
                  onPointerCancel={handleDragEnd}
                  className="flex cursor-grab items-center gap-1.5 text-[11px] font-semibold text-indigo-400 active:cursor-grabbing"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>Practice · {meta.categoryTitle}</span>
                  {meta.solvedStatus === 'correct' && (
                    <span className="inline-flex items-center gap-0.5 rounded-md bg-emerald-500/20 px-1.5 py-0.2 text-[10px] font-semibold text-emerald-300">
                      <CheckCircle2 className="h-2.5 w-2.5" />
                      Solved
                    </span>
                  )}
                </div>
                <button
                  onClick={() => db.blocks.delete(block.id)}
                  className="rounded p-0.5 opacity-50 hover:text-rose-400 hover:opacity-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              <div
                className={`ghost-katex rounded-xl px-3 py-2 text-sm font-medium ${
                  isDark ? 'bg-white/[0.04]' : 'bg-slate-100/80'
                }`}
                dangerouslySetInnerHTML={{
                  __html: renderLatexSafe(meta.promptLatexOrText),
                }}
              />

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 rounded-lg bg-amber-500/12 px-2 py-0.5 text-[11px] text-amber-300">
                  <Lightbulb className="h-3 w-3 shrink-0" />
                  <span className="line-clamp-1">{meta.hint}</span>
                </span>

                <div className="flex items-center gap-1.5">
                  {onCheckPracticeCard && (
                    <button
                      onClick={() => onCheckPracticeCard(block)}
                      title="Verify handwritten solution written below this card"
                      className="inline-flex h-6 shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-2 text-[11px] font-semibold text-white transition hover:bg-indigo-500"
                    >
                      <Sparkles className="h-2.5 w-2.5" />
                      <span>Check Work</span>
                    </button>
                  )}

                  <button
                    onClick={() =>
                      db.blocks.update(block.id, {
                        practiceMeta: { ...meta, revealedAnswer: !meta.revealedAnswer },
                      })
                    }
                    className="inline-flex h-6 shrink-0 items-center gap-1 rounded-lg border border-slate-500/25 px-2 text-[11px] font-medium hover:bg-slate-500/15"
                  >
                    <Eye className="h-3 w-3" />
                    <span>{meta.revealedAnswer ? 'Hide' : 'Answer'}</span>
                  </button>
                </div>
              </div>

              {meta.revealedAnswer && (
                <div
                  className="ghost-katex mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-emerald-300"
                  dangerouslySetInnerHTML={{
                    __html: renderLatexSafe(meta.answerLatex),
                  }}
                />
              )}
            </div>
          );
        }

        // Typed Text or Checklist Card
        return (
          <div
            key={block.id}
            style={{ left: posX, top: posY, width: block.width }}
            onPointerDown={(e) => {
              if (!inkPassThrough) e.stopPropagation();
            }}
            className={`group absolute rounded-xl border p-2.5 text-sm transition ${
              inkPassThrough ? 'pointer-events-none border-transparent' : 'pointer-events-auto'
            } ${
              isDark
                ? 'border-slate-800/80 bg-slate-900/65 text-slate-100 focus-within:border-indigo-500/60'
                : 'border-slate-200/90 bg-white/85 text-slate-900 focus-within:border-indigo-400'
            }`}
          >
            <div className="mb-1 flex items-center justify-between opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
              <div
                onPointerDown={(e) => handleDragStart(e, block)}
                onPointerMove={handleDragMove}
                onPointerUp={handleDragEnd}
                onPointerCancel={handleDragEnd}
                className="flex cursor-grab items-center gap-1 text-[11px] opacity-60 hover:opacity-100 active:cursor-grabbing"
              >
                <GripHorizontal className="h-3.5 w-3.5" />
                <span>Move</span>
              </div>
              <button
                onClick={() => db.blocks.delete(block.id)}
                className="rounded p-0.5 text-rose-400 opacity-75 hover:opacity-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>

            {block.type === 'text' ? (
              <textarea
                value={block.content}
                rows={Math.max(2, block.content.split('\n').length)}
                onChange={(e) =>
                  db.blocks.update(block.id, {
                    content: e.target.value,
                    updatedAt: Date.now(),
                  })
                }
                placeholder="Type notes, formulas, or headings..."
                className="w-full resize-none bg-transparent text-xs leading-relaxed outline-none sm:text-sm"
              />
            ) : (
              <div className="space-y-1.5 text-xs">
                {(block.checklistItems ?? []).map((item) => (
                  <div key={item.id} className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        const updated = (block.checklistItems ?? []).map((it) =>
                          it.id === item.id ? { ...it, checked: !it.checked } : it
                        );
                        db.blocks.update(block.id, { checklistItems: updated });
                      }}
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                        item.checked
                          ? 'border-emerald-500 bg-emerald-500 text-white'
                          : 'border-slate-500/40'
                      }`}
                    >
                      {item.checked && <Check className="h-3 w-3" />}
                    </button>
                    <input
                      type="text"
                      value={item.text}
                      onChange={(e) => {
                        const updated = (block.checklistItems ?? []).map((it) =>
                          it.id === item.id ? { ...it, text: e.target.value } : it
                        );
                        db.blocks.update(block.id, { checklistItems: updated });
                      }}
                      placeholder="To-do item..."
                      className={`flex-1 bg-transparent outline-none ${
                        item.checked ? 'line-through opacity-50' : ''
                      }`}
                    />
                  </div>
                ))}
                <button
                  onClick={() => {
                    const updated = [
                      ...(block.checklistItems ?? []),
                      { id: uid('chk'), text: '', checked: false },
                    ];
                    db.blocks.update(block.id, { checklistItems: updated });
                  }}
                  className="inline-flex items-center gap-1 pt-1 text-[11px] text-indigo-400 hover:underline"
                >
                  <Plus className="h-3 w-3" /> Add item
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});
