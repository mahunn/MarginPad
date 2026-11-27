import React from 'react';
import katex from 'katex';
import { Brain, CheckCircle2, Sparkles, Trash2, X } from 'lucide-react';
import { db, type MistakePattern } from '../../db/schema';

interface MistakeMemoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  patterns: MistakePattern[];
  onDropPracticeProblem: (pattern: MistakePattern) => void;
  isDarkUi: boolean;
}

function safeLatex(s: string): string {
  try {
    return katex.renderToString(s, { throwOnError: false });
  } catch {
    return s;
  }
}

export const MistakeMemoryModal: React.FC<MistakeMemoryModalProps> = ({
  isOpen,
  onClose,
  patterns,
  onDropPracticeProblem,
  isDarkUi,
}) => {
  if (!isOpen) return null;

  const sorted = [...patterns].sort((a, b) => b.occurrences - a.occurrences);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
      <div
        className={`thin-scroll max-h-[84vh] w-full max-w-xl overflow-y-auto rounded-2xl border p-4 shadow-2xl ${
          isDarkUi
            ? 'border-white/[0.09] bg-[#0e131f] text-slate-100'
            : 'border-slate-200 bg-white text-slate-900'
        }`}
      >
        <div className="flex items-center justify-between border-b border-slate-500/15 pb-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
              <Brain className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-semibold">Learning Insights</h2>
          </div>

          <button
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg opacity-65 hover:bg-slate-500/15 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3.5 space-y-2.5 text-xs">
          {sorted.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-500/25 py-10 text-center opacity-55">
              No patterns logged yet. Use <strong>Check</strong> on handwritten steps to track
              recurring blind spots.
            </div>
          ) : (
            sorted.map((pat) => {
              const latest = pat.examples[0];
              return (
                <div
                  key={pat.id}
                  className={`rounded-xl border p-3 ${
                    isDarkUi
                      ? 'border-white/[0.07] bg-white/[0.02]'
                      : 'border-slate-200 bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded-md bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-indigo-400">
                        {pat.subject}
                      </span>
                      <h3 className="text-xs font-semibold">{pat.title}</h3>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="tabular-nums rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                        {pat.occurrences}× spotted
                      </span>
                      <span className="tabular-nums inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        {pat.resolvedCount}×
                      </span>
                      <button
                        onClick={() => db.mistakePatterns.delete(pat.id)}
                        title="Remove"
                        className="rounded p-1 text-rose-400 opacity-55 hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {latest && (
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      <div className="rounded-lg border border-rose-500/20 bg-rose-500/8 px-2.5 py-1.5">
                        <div className="text-[10px] font-medium text-rose-400">Written</div>
                        <div
                          className="ghost-katex mt-0.5"
                          dangerouslySetInnerHTML={{ __html: safeLatex(latest.wrongExpr) }}
                        />
                      </div>

                      <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/8 px-2.5 py-1.5">
                        <div className="text-[10px] font-medium text-emerald-400">Correction</div>
                        <div
                          className="ghost-katex mt-0.5"
                          dangerouslySetInnerHTML={{ __html: safeLatex(latest.rightLatex) }}
                        />
                      </div>
                    </div>
                  )}

                  <div className="mt-2.5 flex items-center justify-between gap-2">
                    <span className="truncate text-[11px] opacity-65">{latest?.shortWhy}</span>
                    <button
                      onClick={() => {
                        onDropPracticeProblem(pat);
                        onClose();
                      }}
                      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 text-[11px] font-medium text-white transition hover:bg-indigo-500"
                    >
                      <Sparkles className="h-3 w-3" />
                      <span>Practice</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
