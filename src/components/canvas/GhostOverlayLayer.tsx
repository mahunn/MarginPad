import React, { useMemo } from 'react';
import katex from 'katex';
import {
  Check,
  Eye,
  Lightbulb,
  Repeat,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  db,
  type GhostAnnotation,
  type LayoutMode,
  type PaperTheme,
} from '../../db/schema';
import { incrementPatternResolved } from '../../db/repositories';
import { NOTEBOOK_PAGE_WIDTH } from '../../engine/inkRenderer';
import { PAPER_THEMES } from '../../theme/paperThemes';

interface GhostOverlayLayerProps {
  annotations: GhostAnnotation[];
  paperTheme: PaperTheme;
  layoutMode?: LayoutMode;
  onPracticeSimilar: (categorySlug: string, anchorY: number) => void;
}

const ghostMathCache = new Map<string, string>();

function renderGhostMath(latex: string): string {
  const cached = ghostMathCache.get(latex);
  if (cached !== undefined) return cached;
  try {
    const rendered = katex.renderToString(latex, {
      throwOnError: false,
      displayMode: false,
    });
    if (ghostMathCache.size > 300) ghostMathCache.clear();
    ghostMathCache.set(latex, rendered);
    return rendered;
  } catch {
    return latex;
  }
}

export const GhostOverlayLayer: React.FC<GhostOverlayLayerProps> = React.memo(({
  annotations,
  paperTheme,
  layoutMode = 'vertical',
  onPracticeSimilar,
}) => {
  const isDark = PAPER_THEMES[paperTheme].isDark;
  const activeList = useMemo(
    () =>
      annotations
        .filter((a) => a.status === 'active')
        .sort((a, b) => a.anchorBBox[1] - b.anchorBBox[1]),
    [annotations]
  );

  // Compute collision-free world coordinates for each active annotation card
  const positionedList = useMemo(() => {
    let lastMarginCardBottom = -Infinity;
    return activeList.map((ann) => {
      const [minX, minY, maxX, maxY] = ann.anchorBBox;
      const midY = (minY + maxY) / 2;
      const cardEstimatedW = ann.revealState === 'ghost' ? 305 : 272;
      const cardEstimatedH = ann.revealState === 'ghost' ? 84 : 96;

      const overflowsSheetRight =
        layoutMode === 'vertical' &&
        maxX + 24 + cardEstimatedW > NOTEBOOK_PAGE_WIDTH - 12;

      if (overflowsSheetRight) {
        const left = Math.max(
          24,
          Math.min(minX, NOTEBOOK_PAGE_WIDTH - cardEstimatedW - 16)
        );
        const top = Math.max(12, maxY + 12);
        return { ann, left, top, placedBelow: true };
      }

      const left = maxX + 22;
      const idealTop = layoutMode === 'vertical' ? Math.max(12, midY - 22) : midY - 22;
      const top = Math.max(idealTop, lastMarginCardBottom + 10);
      lastMarginCardBottom = top + cardEstimatedH;
      return { ann, left, top, placedBelow: false };
    });
  }, [activeList, layoutMode]);

  if (positionedList.length === 0) return null;

  const handleSetRevealState = async (id: string, revealState: 'hint' | 'ghost') => {
    await db.ghostAnnotations.update(id, { revealState });
  };

  const handleResolve = async (ann: GhostAnnotation) => {
    await db.ghostAnnotations.update(ann.id, { status: 'resolved' });
    await incrementPatternResolved(ann.categorySlug);
  };

  const handleDismiss = async (id: string) => {
    await db.ghostAnnotations.update(id, { status: 'dismissed' });
  };

  return (
    <div className="pointer-events-none absolute inset-0">
      {positionedList.map(({ ann, left, top, placedBelow }) => {
        const [, , , maxY] = ann.anchorBBox;
        const isGhost = ann.revealState === 'ghost';

        return (
          <div
            key={ann.id}
            style={{ left, top }}
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto absolute z-10 flex items-start gap-2"
          >
            {/* Subtle connector tick when placed in right margin */}
            {!placedBelow && (
              <div
                className={`mt-4 h-[1.5px] w-4 shrink-0 rounded-full ${
                  isGhost ? 'bg-emerald-400/50' : 'bg-amber-400/50'
                }`}
              />
            )}

            {!isGhost ? (
              /* MODE 1: Minimal Socratic Margin Pill */
              <div
                className={`max-w-[276px] rounded-xl border p-2.5 text-xs shadow-md transition ${
                  isDark
                    ? 'border-amber-500/30 bg-[#121622]/96 text-slate-100'
                    : 'border-amber-300/90 bg-white/97 text-slate-900'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 font-semibold text-amber-400">
                    <Lightbulb className="h-3 w-3 shrink-0" />
                    <span className="truncate text-[11px]">{ann.categoryTitle}</span>
                    {ann.verifiedByCAS && (
                      <span
                        title="Verified algebraically distinct by in-browser CAS"
                        className="inline-flex shrink-0 items-center gap-0.5 rounded bg-indigo-500/18 px-1 py-0.2 text-[9px] font-semibold text-indigo-300"
                      >
                        <ShieldCheck className="h-2.5 w-2.5" />
                        CAS
                      </span>
                    )}
                    {ann.isRepeatBlindSpot && (
                      <span className="tabular-nums inline-flex shrink-0 items-center gap-0.5 rounded bg-rose-500/20 px-1 py-0.2 text-[10px] text-rose-300">
                        <Repeat className="h-2.5 w-2.5" />
                        {ann.repeatCount}×
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => handleDismiss(ann.id)}
                    title="Dismiss"
                    className="rounded p-0.5 opacity-45 hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>

                <p className="mt-1 text-[11px] leading-relaxed opacity-85">
                  {ann.socraticHint}
                </p>

                <div className="mt-2 flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => handleSetRevealState(ann.id, 'ghost')}
                      className={`inline-flex h-6 items-center gap-1 rounded-lg px-2 text-[11px] font-medium transition ${
                        isDark
                          ? 'bg-emerald-500/16 text-emerald-300 hover:bg-emerald-500/25'
                          : 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200/80'
                      }`}
                    >
                      <Eye className="h-3 w-3" />
                      <span>Fix</span>
                    </button>

                    <button
                      onClick={() => handleResolve(ann)}
                      className="inline-flex h-6 items-center gap-1 rounded-lg px-2 text-[11px] opacity-65 transition hover:bg-slate-500/15 hover:opacity-100"
                    >
                      <Check className="h-3 w-3" />
                      <span>Done</span>
                    </button>
                  </div>

                  <button
                    onClick={() => onPracticeSimilar(ann.categorySlug, maxY + 48)}
                    className="inline-flex h-6 items-center gap-1 rounded-lg px-1.5 text-[11px] font-medium text-indigo-400 hover:bg-indigo-500/12"
                  >
                    <Sparkles className="h-2.5 w-2.5" />
                    <span>Practice</span>
                  </button>
                </div>
              </div>
            ) : (
              /* MODE 2: Clean Ghost Ink Math + Compact 1-Line Caption */
              <div className="max-w-[320px] space-y-1">
                <div className="flex items-center gap-1.5">
                  <div
                    className={`ghost-katex rounded-xl border border-dashed px-3 py-1 tracking-wide ${
                      isDark
                        ? 'border-emerald-400/40 bg-emerald-500/12 text-emerald-300'
                        : 'border-emerald-500/45 bg-emerald-50/95 text-emerald-800'
                    }`}
                    dangerouslySetInnerHTML={{
                      __html: renderGhostMath(ann.ghostLatex),
                    }}
                  />

                  <button
                    onClick={() => handleSetRevealState(ann.id, 'hint')}
                    title="Show Socratic Hint"
                    className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400 transition hover:bg-amber-500/28"
                  >
                    <Lightbulb className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => handleResolve(ann)}
                    title="Resolve"
                    className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/18 text-emerald-400 transition hover:bg-emerald-500/30"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => handleDismiss(ann.id)}
                    title="Dismiss"
                    className="flex h-7 w-7 items-center justify-center rounded-lg opacity-50 transition hover:bg-slate-500/15 hover:opacity-100"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div
                  className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1 text-[11px] leading-snug shadow-sm ${
                    isDark
                      ? 'border-white/[0.07] bg-[#10141f]/95 text-slate-300'
                      : 'border-slate-200 bg-white/96 text-slate-700'
                  }`}
                >
                  <span className="line-clamp-2 opacity-85">{ann.shortExplanation}</span>
                  <button
                    onClick={() => onPracticeSimilar(ann.categorySlug, maxY + 48)}
                    className="inline-flex shrink-0 items-center gap-1 font-semibold text-indigo-400 hover:underline"
                  >
                    <Sparkles className="h-2.5 w-2.5" />
                    <span>Practice</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});
