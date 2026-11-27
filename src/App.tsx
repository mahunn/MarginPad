import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  db,
  type CanvasBlock,
  type MistakePattern,
  type SemanticInkColor,
  type ShapeKind,
  type Stroke,
  type ToolType,
} from './db/schema';
import {
  createQuickNote,
  DEFAULT_SETTINGS,
  ensureInitialized,
  incrementPatternResolved,
  recordMistakePattern,
  uid,
  updateNote,
} from './db/repositories';
import { PAPER_THEMES } from './theme/paperThemes';
import { Sidebar } from './components/sidebar/Sidebar';
import { FloatingToolbar } from './components/toolbar/FloatingToolbar';
import { NoteCanvas } from './components/canvas/NoteCanvas';
import { SettingsModal } from './components/modals/SettingsModal';
import { MistakeMemoryModal } from './components/modals/MistakeMemoryModal';
import { CommandPaletteModal } from './components/modals/CommandPaletteModal';
import {
  exportNoteToPdf,
  importImageToNote,
  importPdfToNote,
} from './utils/pdfUtils';
import {
  buildClusteredSnapshot,
  selectActiveProblemStrokes,
} from './engine/strokeClustering';
import {
  analyzeHandwrittenSteps,
  generateSimilarPracticeProblem,
  normalizeStepId,
} from './ai/geminiClient';
import {
  solveOrSimplifyWithCAS,
  verifyMistakeWithCAS,
} from './ai/mathVerifier';

type HistoryAction =
  | { type: 'add-stroke'; stroke: Stroke }
  | { type: 'delete-strokes'; strokes: Stroke[] }
  | { type: 'move-strokes'; strokeIds: string[]; dx: number; dy: number }
  | { type: 'replace-strokes'; before: Stroke[]; after: Stroke[] };

export const App: React.FC = () => {
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => window.innerWidth >= 1024);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mistakeMemoryOpen, setMistakeMemoryOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);

  const [activeTool, setActiveTool] = useState<ToolType>('pen');
  const [activeShapeKind, setActiveShapeKind] = useState<ShapeKind>('line');
  const [activeColor, setActiveColor] = useState<SemanticInkColor>('ink');
  const [strokeWidth, setStrokeWidth] = useState<number>(3.4);
  const [zoom, setZoom] = useState<number>(1);

  const [undoStack, setUndoStack] = useState<HistoryAction[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryAction[]>([]);
  const [isCheckingMentor, setIsCheckingMentor] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const isPenDownRef = useRef(false);
  const pauseTimerRef = useRef<number | null>(null);
  const lastMentorCheckAtRef = useRef<number>(0);
  const [userEditTick, setUserEditTick] = useState(0);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 4200);
  }, []);

  // Initialize DB & select latest / starter note
  useEffect(() => {
    ensureInitialized().then((initialNoteId) => {
      setActiveNoteId(initialNoteId);
    });
  }, []);

  const folders = useLiveQuery(() => db.folders.orderBy('sortOrder').toArray(), []) ?? [];
  const notes = useLiveQuery(() => db.notes.toArray(), []) ?? [];
  const settings =
    useLiveQuery(() => db.settings.get('singleton'), []) ?? DEFAULT_SETTINGS;
  const mistakePatterns =
    useLiveQuery(() => db.mistakePatterns.toArray(), []) ?? [];

  useEffect(() => {
    if (notes.length > 0 && activeNoteId && !notes.some((n) => n.id === activeNoteId)) {
      setActiveNoteId(notes[0].id);
    }
  }, [notes, activeNoteId]);

  const activeNote = notes.find((n) => n.id === activeNoteId) ?? null;

  const strokes =
    useLiveQuery(
      () =>
        activeNoteId
          ? db.strokes.where('noteId').equals(activeNoteId).sortBy('createdAt')
          : [],
      [activeNoteId]
    ) ?? [];

  const blocks =
    useLiveQuery(
      () =>
        activeNoteId
          ? db.blocks.where('noteId').equals(activeNoteId).sortBy('createdAt')
          : [],
      [activeNoteId]
    ) ?? [];

  const assets =
    useLiveQuery(
      () =>
        activeNoteId ? db.assets.where('noteId').equals(activeNoteId).toArray() : [],
      [activeNoteId]
    ) ?? [];

  const annotations =
    useLiveQuery(
      () =>
        activeNoteId
          ? db.ghostAnnotations.where('noteId').equals(activeNoteId).toArray()
          : [],
      [activeNoteId]
    ) ?? [];

  useEffect(() => {
    setUndoStack([]);
    setRedoStack([]);
    setUserEditTick(0);
  }, [activeNoteId]);

  const latestStateRef = useRef({
    activeNote,
    strokes,
    blocks,
    assets,
    annotations,
    settings,
    mistakePatterns,
    isCheckingMentor,
  });
  latestStateRef.current = {
    activeNote,
    strokes,
    blocks,
    assets,
    annotations,
    settings,
    mistakePatterns,
    isCheckingMentor,
  };

  // Core Mentor Inspection Runner
  const runMentorCheck = useCallback(
    async (targetSubsetIds?: string[], isAutoPause = false): Promise<boolean> => {
      const {
        activeNote: curNote,
        strokes: curStrokes,
        blocks: curBlocks,
        assets: curAssets,
        annotations: curAnnotations,
        settings: curSettings,
        mistakePatterns: curPatterns,
        isCheckingMentor: busy,
      } = latestStateRef.current;

      if (!curNote || busy) return false;

      const candidateStrokes =
        targetSubsetIds && targetSubsetIds.length > 0
          ? curStrokes.filter((s) => targetSubsetIds.includes(s.id))
          : isAutoPause
            ? selectActiveProblemStrokes(curStrokes)
            : curStrokes;

      const snapshot = await buildClusteredSnapshot(
        candidateStrokes,
        curBlocks,
        curAssets
      );
      if (!snapshot || snapshot.clusters.length === 0) {
        if (!isAutoPause) showToast('Write or select a step first');
        return false;
      }

      setIsCheckingMentor(true);
      lastMentorCheckAtRef.current = Date.now();
      try {
        const analysis = await analyzeHandwrittenSteps(
          snapshot,
          curSettings,
          curPatterns,
          (waitSec) => {
            if (!isAutoPause) {
              showToast(`Quota cooldown · checking in ${waitSec}s`);
            }
          }
        );

        if (analysis.transcribedSteps.length > 0) {
          const joinedLatex = analysis.transcribedSteps.map((s) => s.latex).join(' | ');
          await updateNote(curNote.id, { searchIndexText: joinedLatex });
        }

        const checkedStrokeSet = new Set(candidateStrokes.map((s) => s.id));
        const staleIds = curAnnotations
          .filter(
            (a) =>
              a.status === 'active' &&
              a.targetStrokeIds.some((sid) => checkedStrokeSet.has(sid))
          )
          .map((a) => a.id);
        if (staleIds.length > 0) {
          await db.ghostAnnotations.bulkDelete(staleIds);
        }

        if (!analysis.hasMistake || analysis.mistakes.length === 0) {
          if (analysis.usedOfflineDemoFallback) {
            if (!isAutoPause) {
              showToast('Starter step fixed! Add API key in Settings for live vision');
            }
          } else if (!isAutoPause) {
            showToast('Steps look solid');
          }
          return true;
        }

        const clusterMap = new Map(snapshot.clusters.map((c) => [c.stepId, c]));
        let addedCount = 0;

        for (const item of analysis.mistakes) {
          const cleanId = normalizeStepId(item.stepId);
          let cluster = clusterMap.get(cleanId);

          if (!cluster && analysis.transcribedSteps.length > 0) {
            const matchedTranscribed = analysis.transcribedSteps.find(
              (ts) =>
                ts.latex.replace(/\s+/g, '') === item.wrongExpression.replace(/\s+/g, '')
            );
            if (matchedTranscribed) {
              cluster = clusterMap.get(normalizeStepId(matchedTranscribed.stepId));
            }
          }
          if (!cluster && snapshot.clusters.length === 1) {
            cluster = snapshot.clusters[0];
          }
          if (!cluster) continue;

          const casResult = await verifyMistakeWithCAS(
            item.wrongExpression,
            item.ghostLatex
          );
          if (!casResult.verifiedDistinct) {
            continue;
          }

          const patternTrack = await recordMistakePattern({
            categorySlug: item.categorySlug,
            title: item.categoryTitle,
            subject: item.subject,
            wrongExpr: item.wrongExpression,
            rightLatex: item.ghostLatex,
            shortWhy: item.shortExplanation,
            noteId: curNote.id,
          });

          await db.ghostAnnotations.add({
            id: uid('gho'),
            noteId: curNote.id,
            targetStrokeIds: cluster.strokeIds,
            anchorBBox: cluster.bbox,
            status: 'active',
            revealState: curNote.mentorMode,
            subject: item.subject,
            categorySlug: item.categorySlug,
            categoryTitle: item.categoryTitle,
            isRepeatBlindSpot: patternTrack.isRepeat,
            repeatCount: patternTrack.occurrences,
            wrongExpression: item.wrongExpression,
            socraticHint: item.socraticHint,
            shortExplanation: item.shortExplanation,
            ghostLatex: item.ghostLatex,
            verifiedByCAS: casResult.checkedByCAS,
            createdAt: Date.now(),
          });
          addedCount++;
        }

        if (analysis.usedOfflineDemoFallback && addedCount > 0) {
          showToast('Demo check · Add API key in Settings for live vision');
        } else if (!isAutoPause && addedCount === 0) {
          showToast('Steps verified');
        }
        return addedCount === 0;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === 'NO_API_KEY') {
          if (!isAutoPause) {
            showToast('Add your Google AI Studio key in Settings');
            setSettingsOpen(true);
          }
        } else if (!isAutoPause) {
          showToast(msg);
        }
        return false;
      } finally {
        setIsCheckingMentor(false);
      }
    },
    [showToast]
  );

  // Instant CAS Solve on Lasso Selection
  const handleSolveSelectionWithCAS = useCallback(
    async (selectedIds: string[], bbox: [number, number, number, number]) => {
      const {
        activeNote: curNote,
        strokes: curStrokes,
        blocks: curBlocks,
        assets: curAssets,
        settings: curSettings,
        mistakePatterns: curPatterns,
      } = latestStateRef.current;
      if (!curNote) return;

      const chosen = curStrokes.filter((s) => selectedIds.includes(s.id));
      const snapshot = await buildClusteredSnapshot(chosen, curBlocks, curAssets);
      if (!snapshot) return;

      let latexInput = '2(x - 3) = 10';
      try {
        const analysis = await analyzeHandwrittenSteps(
          snapshot,
          curSettings,
          curPatterns
        );
        if (analysis.transcribedSteps.length > 0) {
          latexInput = analysis.transcribedSteps[0].latex;
        }
      } catch {
        if (curNote.searchIndexText) {
          latexInput = curNote.searchIndexText.split(/->|\|/)[0]?.trim() || latexInput;
        }
      }

      const solved = await solveOrSimplifyWithCAS(latexInput);
      const now = Date.now();
      await db.blocks.add({
        id: uid('blk'),
        noteId: curNote.id,
        type: 'math-card',
        x: Math.min(540, Math.round(bbox[2] + 24)),
        y: Math.max(24, Math.round(bbox[1])),
        width: 340,
        height: 110,
        content: `${solved.inputLatex}\n\\implies ${solved.resultLatex}`,
        createdAt: now,
        updatedAt: now,
      });
      showToast(`${solved.label}: ${solved.resultLatex}`);
    },
    [showToast]
  );

  // Convert Lasso-selected handwritten steps into a clean KaTeX LaTeX card
  const handleConvertSelectionToLatex = useCallback(
    async (selectedIds: string[], bbox: [number, number, number, number]) => {
      const {
        activeNote: curNote,
        strokes: curStrokes,
        blocks: curBlocks,
        assets: curAssets,
        settings: curSettings,
        mistakePatterns: curPatterns,
      } = latestStateRef.current;
      if (!curNote) return;

      const chosen = curStrokes.filter((s) => selectedIds.includes(s.id));
      const snapshot = await buildClusteredSnapshot(chosen, curBlocks, curAssets);
      if (!snapshot) return;

      showToast('Converting handwriting to LaTeX...');
      let latexContent = '2(x - 3) = 10\n2x - 6 = 10';
      try {
        const analysis = await analyzeHandwrittenSteps(
          snapshot,
          curSettings,
          curPatterns
        );
        if (analysis.transcribedSteps.length > 0) {
          latexContent = analysis.transcribedSteps.map((s) => s.latex).join('\n');
        }
      } catch {
        if (curNote.searchIndexText) {
          latexContent = curNote.searchIndexText
            .split('|')
            .map((s) => s.trim())
            .join('\n');
        }
      }

      const now = Date.now();
      await db.blocks.add({
        id: uid('blk'),
        noteId: curNote.id,
        type: 'math-card',
        x: Math.min(540, Math.round(bbox[2] + 24)),
        y: Math.max(24, Math.round(bbox[1])),
        width: 340,
        height: 110,
        content: latexContent,
        createdAt: now,
        updatedAt: now,
      });
      showToast('LaTeX card created');
    },
    [showToast]
  );

  const handleSpawnGraphFromLatex = useCallback(
    async (latex: string, x: number, y: number) => {
      const curNote = latestStateRef.current.activeNote;
      if (!curNote) return;
      const now = Date.now();
      await db.blocks.add({
        id: uid('blk'),
        noteId: curNote.id,
        type: 'graph-card',
        x: Math.min(540, Math.max(36, Math.round(x))),
        y: Math.max(24, Math.round(y)),
        width: 344,
        height: 290,
        content: latex,
        graphLatex: latex,
        createdAt: now,
        updatedAt: now,
      });
      showToast('2D Function Graph plotted');
    },
    [showToast]
  );

  const handlePlotSelectionGraph = useCallback(
    async (selectedIds: string[], bbox: [number, number, number, number]) => {
      const {
        activeNote: curNote,
        strokes: curStrokes,
        blocks: curBlocks,
        assets: curAssets,
        settings: curSettings,
        mistakePatterns: curPatterns,
      } = latestStateRef.current;
      if (!curNote) return;

      const chosen = curStrokes.filter((s) => selectedIds.includes(s.id));
      const snapshot = await buildClusteredSnapshot(chosen, curBlocks, curAssets);

      let formulaToPlot = '2(x - 3) = 10';
      if (snapshot) {
        try {
          const analysis = await analyzeHandwrittenSteps(
            snapshot,
            curSettings,
            curPatterns
          );
          if (analysis.transcribedSteps.length > 0) {
            formulaToPlot = analysis.transcribedSteps[0].latex;
          }
        } catch {
          if (curNote.searchIndexText) {
            formulaToPlot =
              curNote.searchIndexText.split(/->|\|/)[0]?.trim() || formulaToPlot;
          }
        }
      }

      await handleSpawnGraphFromLatex(
        formulaToPlot,
        Math.min(540, Math.round(bbox[2] + 24)),
        Math.max(24, Math.round(bbox[1]))
      );
    },
    [handleSpawnGraphFromLatex]
  );

  const handleCheckPracticeCard = useCallback(
    async (block: CanvasBlock) => {
      if (!block.practiceMeta) return;
      const curStrokes = latestStateRef.current.strokes;
      const belowStrokes = curStrokes.filter(
        (s) =>
          s.tool !== 'highlighter' &&
          s.bbox[3] >= block.y + 80 &&
          s.bbox[1] <= block.y + 620
      );

      if (belowStrokes.length === 0) {
        showToast('Write your solution steps directly below the Practice card first');
        return;
      }

      const allClean = await runMentorCheck(
        belowStrokes.map((s) => s.id),
        false
      );
      if (allClean) {
        await db.blocks.update(block.id, {
          practiceMeta: {
            ...block.practiceMeta,
            solvedStatus: 'correct',
          },
        });
        await incrementPatternResolved(block.practiceMeta.categorySlug);
        showToast(`Solved · ${block.practiceMeta.categoryTitle} mastered!`);
      } else {
        await db.blocks.update(block.id, {
          practiceMeta: {
            ...block.practiceMeta,
            solvedStatus: 'needs-review',
          },
        });
      }
    },
    [runMentorCheck, showToast]
  );

  // Smart Pen-Pause Watcher when Live Mentor is ON
  useEffect(() => {
    if (!activeNote?.liveMentorEnabled || userEditTick === 0) {
      if (pauseTimerRef.current) window.clearTimeout(pauseTimerRef.current);
      return;
    }

    if (pauseTimerRef.current) window.clearTimeout(pauseTimerRef.current);
    const elapsedSinceLastCheck = Date.now() - lastMentorCheckAtRef.current;
    const freeTierPacedDelay = Math.max(4500, 12500 - elapsedSinceLastCheck);

    pauseTimerRef.current = window.setTimeout(() => {
      if (!isPenDownRef.current) {
        runMentorCheck(undefined, true);
      }
    }, freeTierPacedDelay);

    return () => {
      if (pauseTimerRef.current) window.clearTimeout(pauseTimerRef.current);
    };
  }, [activeNote?.liveMentorEnabled, runMentorCheck, userEditTick]);

  const applyStrokeTranslation = async (
    strokeIds: string[],
    dx: number,
    dy: number
  ) => {
    await db.transaction('rw', db.strokes, async () => {
      const items = await db.strokes.bulkGet(strokeIds);
      for (const s of items) {
        if (!s) continue;
        await db.strokes.update(s.id, {
          points: s.points.map(([px, py, pr]) => [px + dx, py + dy, pr]),
          bbox: [s.bbox[0] + dx, s.bbox[1] + dy, s.bbox[2] + dx, s.bbox[3] + dy],
        });
      }
    });
  };

  const handleUndo = useCallback(async () => {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev, last]);

    if (last.type === 'add-stroke') {
      await db.strokes.delete(last.stroke.id);
    } else if (last.type === 'delete-strokes') {
      await db.strokes.bulkPut(last.strokes);
    } else if (last.type === 'move-strokes') {
      await applyStrokeTranslation(last.strokeIds, -last.dx, -last.dy);
    } else if (last.type === 'replace-strokes') {
      await db.transaction('rw', db.strokes, async () => {
        await db.strokes.bulkDelete(last.after.map((s) => s.id));
        await db.strokes.bulkPut(last.before);
      });
    }
  }, [undoStack]);

  const handleRedo = useCallback(async () => {
    const last = redoStack[redoStack.length - 1];
    if (!last) return;
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev, last]);

    if (last.type === 'add-stroke') {
      await db.strokes.put(last.stroke);
    } else if (last.type === 'delete-strokes') {
      await db.strokes.bulkDelete(last.strokes.map((s) => s.id));
    } else if (last.type === 'move-strokes') {
      await applyStrokeTranslation(last.strokeIds, last.dx, last.dy);
    } else if (last.type === 'replace-strokes') {
      await db.transaction('rw', db.strokes, async () => {
        await db.strokes.bulkDelete(last.before.map((s) => s.id));
        await db.strokes.bulkPut(last.after);
      });
    }
  }, [redoStack]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Ctrl+K / Cmd+K Command Palette works everywhere
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
        return;
      }

      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target as HTMLElement | null)?.isContentEditable
      ) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (e.shiftKey) {
          e.preventDefault();
          handleRedo();
        } else {
          e.preventDefault();
          handleUndo();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !settingsOpen &&
        !mistakeMemoryOpen &&
        !commandPaletteOpen
      ) {
        const key = e.key.toLowerCase();
        if (key === 'p') setActiveTool('pen');
        else if (key === 'h') setActiveTool('highlighter');
        else if (key === 'e') setActiveTool('eraser');
        else if (key === 'l') setActiveTool('lasso');
        else if (key === 's') setActiveTool('shape');
        else if (key === 'r') setActiveTool('laser');
        else if (key === 't') setActiveTool('text');
        else if (key === 'v') setActiveTool('pan');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandPaletteOpen, handleRedo, handleUndo, mistakeMemoryOpen, settingsOpen]);

  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      if (!activeNote || !e.clipboardData) return;
      const items = Array.from(e.clipboardData.items);
      const imgItem = items.find((it) => it.type.startsWith('image/'));
      if (imgItem) {
        const file = imgItem.getAsFile();
        if (file) {
          await importImageToNote(file, activeNote, 180);
          showToast('Image pasted');
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [activeNote, showToast]);

  const handleDropPracticeProblem = useCallback(
    async (pattern: MistakePattern, customY?: number) => {
      if (!activeNote) return;
      showToast(`Generating practice · ${pattern.title}`);
      const meta = await generateSimilarPracticeProblem(pattern, settings);
      const maxStrokeY = strokes.reduce((m, s) => Math.max(m, s.bbox[3]), 220);
      const insertY = customY ?? maxStrokeY + 60;
      const now = Date.now();

      await db.blocks.add({
        id: uid('blk'),
        noteId: activeNote.id,
        type: 'practice-card',
        x: 72,
        y: insertY,
        width: 560,
        height: 170,
        content: meta.promptLatexOrText,
        practiceMeta: meta,
        createdAt: now,
        updatedAt: now,
      });

      if (insertY + 420 > activeNote.pageHeight) {
        await updateNote(activeNote.id, { pageHeight: insertY + 550 });
      }
    },
    [activeNote, settings, showToast, strokes]
  );

  const handlePracticeBySlug = useCallback(
    async (slug: string, anchorY: number) => {
      const existing =
        mistakePatterns.find((p) => p.categorySlug === slug) ?? {
          id: uid('mp'),
          categorySlug: slug,
          title: slug.replace(/-/g, ' '),
          subject: 'math' as const,
          occurrences: 1,
          resolvedCount: 0,
          lastSeenAt: Date.now(),
          examples: [],
        };
      await handleDropPracticeProblem(existing, anchorY);
    },
    [handleDropPracticeProblem, mistakePatterns]
  );

  if (!activeNote) {
    return <div className="h-screen w-screen bg-[#06080d]" />;
  }

  const isDarkUi = PAPER_THEMES[activeNote.paperTheme].isDark;

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      <Sidebar
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        folders={folders}
        notes={notes}
        activeNoteId={activeNote.id}
        onSelectNote={(id) => setActiveNoteId(id)}
        mistakePatterns={mistakePatterns}
        onOpenMistakeMemory={() => setMistakeMemoryOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        isDarkUi={isDarkUi}
      />

      <main className="relative flex min-w-0 flex-1 flex-col">
        <FloatingToolbar
          note={activeNote}
          folders={folders}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          activeTool={activeTool}
          onChangeTool={setActiveTool}
          activeShapeKind={activeShapeKind}
          onChangeShapeKind={setActiveShapeKind}
          activeColor={activeColor}
          onChangeColor={setActiveColor}
          strokeWidth={strokeWidth}
          onChangeStrokeWidth={setStrokeWidth}
          penOnlyMode={settings.penOnlyMode}
          onTogglePenOnly={() =>
            db.settings.update('singleton', { penOnlyMode: !settings.penOnlyMode })
          }
          precisionEraser={Boolean(settings.precisionEraser)}
          onTogglePrecisionEraser={(precision) =>
            db.settings.update('singleton', { precisionEraser: precision })
          }
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          onUndo={handleUndo}
          onRedo={handleRedo}
          zoom={zoom}
          onZoomIn={() => setZoom((z) => Math.min(2.6, +(z + 0.15).toFixed(2)))}
          onZoomOut={() => setZoom((z) => Math.max(0.45, +(z - 0.15).toFixed(2)))}
          onResetZoom={() => setZoom(1)}
          onAddChecklistBlock={async () => {
            const now = Date.now();
            await db.blocks.add({
              id: uid('blk'),
              noteId: activeNote.id,
              type: 'checklist',
              x: 96,
              y: 160,
              width: 340,
              height: 120,
              content: 'Checklist',
              checklistItems: [
                { id: uid('chk'), text: 'Review problem steps', checked: false },
              ],
              createdAt: now,
              updatedAt: now,
            });
          }}
          onImportImage={async (file) => {
            await importImageToNote(file, activeNote);
            showToast('Image inserted');
          }}
          onImportPdf={async (file) => {
            showToast('Importing PDF...');
            const count = await importPdfToNote(file, activeNote);
            showToast(`Imported ${count} page${count === 1 ? '' : 's'}`);
          }}
          onExportPdf={async () => {
            showToast('Exporting PDF...');
            await exportNoteToPdf(activeNote, strokes, blocks);
            showToast('PDF exported');
          }}
          onCheckWorkNow={() => runMentorCheck()}
          isCheckingMentor={isCheckingMentor}
        />

        <NoteCanvas
          note={activeNote}
          strokes={strokes}
          blocks={blocks}
          assets={assets}
          annotations={annotations}
          activeTool={activeTool}
          activeShapeKind={activeShapeKind}
          activeColor={activeColor}
          strokeWidth={strokeWidth}
          penOnlyMode={settings.penOnlyMode}
          holdToShapeEnabled={settings.holdToShapeEnabled}
          precisionEraser={Boolean(settings.precisionEraser)}
          onAutoEnablePenOnly={() => {
            db.settings.update('singleton', { penOnlyMode: true });
            showToast('S Pen palm rejection active');
          }}
          zoom={zoom}
          onChangeZoom={setZoom}
          onStrokeCommitted={(stroke) => {
            setUndoStack((prev) => [...prev.slice(-49), { type: 'add-stroke', stroke }]);
            setRedoStack([]);
            setUserEditTick((t) => t + 1);
          }}
          onStrokesDeleted={(deleted) => {
            setUndoStack((prev) => [
              ...prev.slice(-49),
              { type: 'delete-strokes', strokes: deleted },
            ]);
            setRedoStack([]);
            setUserEditTick((t) => t + 1);
          }}
          onStrokesMoved={(strokeIds, dx, dy) => {
            setUndoStack((prev) => [
              ...prev.slice(-49),
              { type: 'move-strokes', strokeIds, dx, dy },
            ]);
            setRedoStack([]);
            setUserEditTick((t) => t + 1);
          }}
          onStrokesReplaced={(before, after) => {
            setUndoStack((prev) => [
              ...prev.slice(-49),
              { type: 'replace-strokes', before, after },
            ]);
            setRedoStack([]);
            setUserEditTick((t) => t + 1);
          }}
          onPointerActivityChange={(down) => {
            isPenDownRef.current = down;
          }}
          onCheckSelectionWithMentor={(selectedIds) => runMentorCheck(selectedIds, false)}
          onSolveSelectionWithCAS={handleSolveSelectionWithCAS}
          onConvertSelectionToLatex={handleConvertSelectionToLatex}
          onPlotSelectionGraph={handlePlotSelectionGraph}
          onCheckPracticeCard={handleCheckPracticeCard}
          onSpawnGraphFromLatex={handleSpawnGraphFromLatex}
          onPracticeSimilar={handlePracticeBySlug}
        />

        {/* Single-Line Fixed-Footprint Toast Pill */}
        {toastMsg && (
          <div className="pointer-events-none fixed top-14 left-1/2 z-50 -translate-x-1/2">
            <div className="mp-animate-in mp-surface-dark max-w-md truncate whitespace-nowrap rounded-full border border-white/12 px-4 py-1.5 text-xs font-medium text-slate-100 backdrop-blur-xl">
              {toastMsg}
            </div>
          </div>
        )}
      </main>

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        isDarkUi={isDarkUi}
      />

      <MistakeMemoryModal
        isOpen={mistakeMemoryOpen}
        onClose={() => setMistakeMemoryOpen(false)}
        patterns={mistakePatterns}
        onDropPracticeProblem={(pat) => handleDropPracticeProblem(pat)}
        isDarkUi={isDarkUi}
      />

      <CommandPaletteModal
        isOpen={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        notes={notes}
        activeNote={activeNote}
        isDarkUi={isDarkUi}
        onSelectNote={(id) => setActiveNoteId(id)}
        onNewNote={async () => {
          const created = await createQuickNote(activeNote.folderId);
          setActiveNoteId(created.id);
        }}
        onCheckWorkNow={() => runMentorCheck()}
        onSpawnMathCard={async () => {
          const now = Date.now();
          await db.blocks.add({
            id: uid('blk'),
            noteId: activeNote.id,
            type: 'math-card',
            x: 120,
            y: 220,
            width: 340,
            height: 110,
            content: '2(x - 3) = 10',
            createdAt: now,
            updatedAt: now,
          });
        }}
        onSpawnGraphCard={() => handleSpawnGraphFromLatex('x^2 - 4', 480, 220)}
        onChangeTemplate={(tpl) => updateNote(activeNote.id, { paperTemplate: tpl })}
        onChangeTheme={(th) => updateNote(activeNote.id, { paperTheme: th })}
        onTogglePenOnly={() =>
          db.settings.update('singleton', { penOnlyMode: !settings.penOnlyMode })
        }
        onExportPdf={() => exportNoteToPdf(activeNote, strokes, blocks)}
        onOpenInsights={() => setMistakeMemoryOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />
    </div>
  );
};
export default App;
