import React, { useRef, useState } from 'react';
import {
  CheckSquare,
  Command,
  Download,
  Eraser,
  Eye,
  FileUp,
  FolderIcon,
  Hand,
  Highlighter,
  ImagePlus,
  Infinity as InfinityIcon,
  Lasso,
  Lightbulb,
  Maximize2,
  Menu,
  Minimize2,
  Moon,
  PenTool,
  Plus,
  Redo2,
  Scissors,
  Shapes,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Type,
  Undo2,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  Folder,
  MentorMode,
  Note,
  PaperTemplate,
  PaperTheme,
  SemanticInkColor,
  ShapeKind,
  ToolType,
} from '../../db/schema';
import {
  PAPER_TEMPLATE_LABELS,
  PAPER_THEMES,
  SEMANTIC_INK_HEX,
} from '../../theme/paperThemes';
import { updateNote } from '../../db/repositories';

interface FloatingToolbarProps {
  note: Note;
  folders: Folder[];
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onOpenCommandPalette: () => void;
  activeTool: ToolType;
  onChangeTool: (tool: ToolType) => void;
  activeShapeKind: ShapeKind;
  onChangeShapeKind: (kind: ShapeKind) => void;
  activeColor: SemanticInkColor;
  onChangeColor: (color: SemanticInkColor) => void;
  strokeWidth: number;
  onChangeStrokeWidth: (w: number) => void;
  penOnlyMode: boolean;
  onTogglePenOnly: () => void;
  precisionEraser: boolean;
  onTogglePrecisionEraser: (precision: boolean) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onAddChecklistBlock: () => void;
  onImportImage: (file: File) => void;
  onImportPdf: (file: File) => void;
  onExportPdf: () => void;
  onCheckWorkNow: () => void;
  isCheckingMentor: boolean;
}

export const FloatingToolbar: React.FC<FloatingToolbarProps> = ({
  note,
  folders,
  sidebarOpen,
  onToggleSidebar,
  onOpenCommandPalette,
  activeTool,
  onChangeTool,
  activeShapeKind,
  onChangeShapeKind,
  activeColor,
  onChangeColor,
  strokeWidth,
  onChangeStrokeWidth,
  penOnlyMode,
  onTogglePenOnly,
  precisionEraser,
  onTogglePrecisionEraser,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  zoom,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onAddChecklistBlock,
  onImportImage,
  onImportPdf,
  onExportPdf,
  onCheckWorkNow,
  isCheckingMentor,
}) => {
  const [showPageMenu, setShowPageMenu] = useState(false);
  const [addingTag, setAddingTag] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const [sPenBarrelActive, setSPenBarrelActive] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement)
  );
  const imageInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore if fullscreen is blocked
    }
  };

  React.useEffect(() => {
    const onSPenState = (e: Event) => {
      const detail = (e as CustomEvent<{ detected?: boolean; barrel?: boolean }>).detail;
      if (detail) {
        setSPenBarrelActive(Boolean(detail.barrel));
      }
    };
    window.addEventListener('spen-hardware-state', onSPenState);
    return () => window.removeEventListener('spen-hardware-state', onSPenState);
  }, []);

  const isDark = PAPER_THEMES[note.paperTheme].isDark;
  const activeFolder = folders.find((f) => f.id === note.folderId);

  const handleAddTag = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = tagDraft.trim().toLowerCase();
    if (clean && !note.tags.includes(clean)) {
      await updateNote(note.id, { tags: [...note.tags, clean] });
    }
    setTagDraft('');
    setAddingTag(false);
  };

  const handleRemoveTag = async (tag: string) => {
    await updateNote(note.id, { tags: note.tags.filter((t) => t !== tag) });
  };

  const cycleTheme = async () => {
    const order: PaperTheme[] = ['oled-dark', 'warm', 'light'];
    const next = order[(order.indexOf(note.paperTheme) + 1) % order.length];
    await updateNote(note.id, { paperTheme: next });
  };

  const toggleMentorMode = async (mode: MentorMode) => {
    await updateNote(note.id, { mentorMode: mode });
  };

  return (
    <>
      {/* Constant 48px Studio Chrome Header — Never Wraps or Shifts */}
      <header
        className={`relative z-20 flex h-12 shrink-0 select-none items-center justify-between gap-2 border-b px-3 backdrop-blur-xl transition-colors ${
          isDark
            ? 'mp-bezel-top-dark border-white/[0.07] bg-[#080b12]/94 text-slate-100'
            : 'mp-bezel-top-light border-slate-200/85 bg-white/94 text-slate-900'
        }`}
      >
        {/* Left: Sidebar Toggle + Folder Breadcrumb + Editable Title + Tags */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {!sidebarOpen && (
            <button
              onClick={onToggleSidebar}
              title="Open Workspace Sidebar"
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition active:scale-95 ${
                isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-slate-200/60'
              }`}
            >
              <Menu className="h-4 w-4" />
            </button>
          )}

          {activeFolder && (
            <span
              className={`hidden items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium sm:inline-flex ${
                isDark ? 'bg-white/[0.04] text-slate-400' : 'bg-slate-100 text-slate-600'
              }`}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: activeFolder.color }}
              />
              <span className="max-w-[96px] truncate">{activeFolder.name}</span>
            </span>
          )}

          <input
            type="text"
            value={note.title}
            onChange={(e) => updateNote(note.id, { title: e.target.value })}
            className="w-32 truncate rounded-md bg-transparent px-1.5 py-1 text-[13px] font-semibold tracking-tight outline-none transition focus:w-48 focus:ring-1 focus:ring-indigo-500/50 sm:w-44"
            placeholder="Untitled"
          />

          <div className="hidden items-center gap-1 lg:flex">
            {note.tags.map((t) => (
              <button
                key={t}
                onClick={() => handleRemoveTag(t)}
                title="Remove tag"
                className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium transition ${
                  isDark
                    ? 'bg-white/[0.05] text-slate-400 hover:bg-rose-500/20 hover:text-rose-300'
                    : 'bg-slate-100 text-slate-600 hover:bg-rose-100 hover:text-rose-700'
                }`}
              >
                #{t}
              </button>
            ))}
            {addingTag ? (
              <form onSubmit={handleAddTag}>
                <input
                  type="text"
                  autoFocus
                  onBlur={() => setAddingTag(false)}
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  placeholder="tag"
                  className="w-16 rounded border border-indigo-500/40 bg-transparent px-1.5 py-0.5 text-[11px] outline-none"
                />
              </form>
            ) : (
              <button
                onClick={() => setAddingTag(true)}
                title="Add tag"
                className="flex h-5 w-5 items-center justify-center rounded opacity-40 hover:bg-slate-500/15 hover:opacity-100"
              >
                <Plus className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* Right: Quick Command Pill + Concentric Mentor Control Capsule + Utility Actions */}
        <div className="flex shrink-0 items-center gap-1.5">
          {/* Quick Command Palette Trigger (Ctrl+K) */}
          <button
            onClick={onOpenCommandPalette}
            title="Command Palette & Equation Search (Ctrl+K)"
            className={`hidden h-8 items-center gap-1.5 rounded-xl border px-2.5 text-[11px] font-medium transition active:scale-96 md:inline-flex ${
              isDark
                ? 'border-white/[0.08] bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]'
                : 'border-slate-200/90 bg-slate-100/80 text-slate-700 hover:bg-slate-200/70'
            }`}
          >
            <Command className="h-3 w-3 text-indigo-400" />
            <span>Commands</span>
            <kbd
              className={`rounded px-1 py-0.2 font-mono text-[9px] opacity-60 ${
                isDark ? 'bg-white/10' : 'bg-slate-200'
              }`}
            >
              ⌘K
            </kbd>
          </button>

          {/* Machined Concentric Mentor Control Capsule */}
          <div
            className={`flex h-8 items-center gap-0.5 rounded-xl border p-0.5 text-xs ${
              isDark
                ? 'mp-bezel-top-dark border-white/[0.09] bg-[#101522]'
                : 'border-slate-200/90 bg-slate-100/95'
            }`}
          >
            {/* Auto Check Toggle */}
            <button
              onClick={() =>
                updateNote(note.id, { liveMentorEnabled: !note.liveMentorEnabled })
              }
              title="Auto-check active problem steps when stylus pauses"
              className={`inline-flex h-7 items-center gap-1.5 rounded-[9px] px-2 text-[11px] font-medium transition active:scale-96 ${
                note.liveMentorEnabled
                  ? isDark
                    ? 'bg-white/[0.09] text-white'
                    : 'bg-white text-slate-900 shadow-2xs'
                  : 'opacity-55 hover:opacity-100'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  note.liveMentorEnabled
                    ? 'bg-emerald-400 shadow-[0_0_6px_#34d399]'
                    : 'bg-slate-500'
                }`}
              />
              <span>Auto</span>
            </button>

            <div className="mx-0.5 h-3.5 w-px bg-slate-500/20" />

            {/* Hint vs Fix Segmented Mode */}
            <button
              onClick={() => toggleMentorMode('hint')}
              title="Hint mode: Socratic question first"
              className={`inline-flex h-7 items-center gap-1 rounded-[9px] px-2 text-[11px] font-medium transition active:scale-96 ${
                note.mentorMode === 'hint'
                  ? isDark
                    ? 'bg-amber-500/18 text-amber-300'
                    : 'bg-amber-100 text-amber-800'
                  : 'opacity-55 hover:opacity-100'
              }`}
            >
              <Lightbulb className="h-3 w-3" />
              <span className="hidden sm:inline">Hint</span>
            </button>

            <button
              onClick={() => toggleMentorMode('ghost')}
              title="Fix mode: Immediate Ghost Ink correction"
              className={`inline-flex h-7 items-center gap-1 rounded-[9px] px-2 text-[11px] font-medium transition active:scale-96 ${
                note.mentorMode === 'ghost'
                  ? isDark
                    ? 'bg-emerald-500/18 text-emerald-300'
                    : 'bg-emerald-100 text-emerald-800'
                  : 'opacity-55 hover:opacity-100'
              }`}
            >
              <Eye className="h-3 w-3" />
              <span className="hidden sm:inline">Fix</span>
            </button>

            {/* Primary Check Action */}
            <button
              onClick={onCheckWorkNow}
              disabled={isCheckingMentor}
              title="Inspect handwritten steps"
              className="ml-0.5 inline-flex h-7 min-w-[68px] items-center justify-center gap-1 rounded-[9px] bg-indigo-600 px-2.5 text-[11px] font-semibold text-white shadow-2xs transition hover:bg-indigo-500 active:scale-96 disabled:opacity-60"
            >
              <Sparkles
                className={`h-3 w-3 shrink-0 ${isCheckingMentor ? 'animate-spin' : ''}`}
              />
              <span>{isCheckingMentor ? 'Wait' : 'Check'}</span>
            </button>
          </div>

          {/* Undo / Redo */}
          <div className="flex items-center">
            <button
              onClick={onUndo}
              disabled={!canUndo}
              title="Undo (Ctrl+Z)"
              className="flex h-8 w-8 items-center justify-center rounded-lg transition hover:bg-slate-500/15 active:scale-95 disabled:opacity-25"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={onRedo}
              disabled={!canRedo}
              title="Redo (Ctrl+Y)"
              className="flex h-8 w-8 items-center justify-center rounded-lg transition hover:bg-slate-500/15 active:scale-95 disabled:opacity-25"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Theme Switch */}
          <button
            onClick={cycleTheme}
            title={`Theme: ${PAPER_THEMES[note.paperTheme].label}`}
            className="flex h-8 w-8 items-center justify-center rounded-lg transition hover:bg-slate-500/15 active:scale-95"
          >
            {isDark ? (
              <Moon className="h-3.5 w-3.5 text-indigo-300" />
            ) : (
              <Sun className="h-3.5 w-3.5 text-amber-500" />
            )}
          </button>

          {/* 1-Tap Full-Screen Mode (Hides Chrome URL Bar & Tabs on Tablet) */}
          <button
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Exit Full Screen' : 'Full Screen (Hide Browser Bar)'}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition active:scale-95 ${
              isFullscreen
                ? 'bg-indigo-500/20 text-indigo-400'
                : 'hover:bg-slate-500/15'
            }`}
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>

          {/* Page, Folder & PDF Popover */}
          <div className="relative">
            <button
              onClick={() => setShowPageMenu((v) => !v)}
              title="Page, Paper Templates & PDF"
              className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition active:scale-96 ${
                isDark
                  ? 'border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.07]'
                  : 'border-slate-200 bg-white hover:bg-slate-100'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 opacity-75" />
              <span className="hidden sm:inline">Page</span>
            </button>

            {showPageMenu && (
              <div
                onMouseLeave={() => setShowPageMenu(false)}
                className={`mp-animate-in absolute right-0 mt-1.5 w-60 space-y-2.5 rounded-2xl border p-3 text-xs ${
                  isDark
                    ? 'mp-surface-dark border-white/[0.09] text-slate-100'
                    : 'mp-surface-light border-slate-200 text-slate-900'
                }`}
              >
                <div>
                  <div className="mb-1 px-1 text-[10px] font-semibold tracking-wider uppercase opacity-45">
                    Layout
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      onClick={() => updateNote(note.id, { layoutMode: 'vertical' })}
                      className={`rounded-lg border py-1 font-medium transition ${
                        note.layoutMode === 'vertical'
                          ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-400'
                          : 'border-transparent bg-slate-500/10 opacity-75 hover:opacity-100'
                      }`}
                    >
                      Sheet
                    </button>
                    <button
                      onClick={() => updateNote(note.id, { layoutMode: 'infinite' })}
                      className={`inline-flex items-center justify-center gap-1 rounded-lg border py-1 font-medium transition ${
                        note.layoutMode === 'infinite'
                          ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-400'
                          : 'border-transparent bg-slate-500/10 opacity-75 hover:opacity-100'
                      }`}
                    >
                      <InfinityIcon className="h-3 w-3" />
                      Infinite
                    </button>
                  </div>
                </div>

                <div>
                  <div className="mb-1 px-1 text-[10px] font-semibold tracking-wider uppercase opacity-45">
                    Paper Template
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    {(Object.keys(PAPER_TEMPLATE_LABELS) as PaperTemplate[]).map((tpl) => (
                      <button
                        key={tpl}
                        onClick={() => updateNote(note.id, { paperTemplate: tpl })}
                        className={`rounded-lg border px-2 py-1 text-left transition ${
                          note.paperTemplate === tpl
                            ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-400'
                            : 'border-transparent bg-slate-500/10 opacity-75 hover:opacity-100'
                        }`}
                      >
                        {PAPER_TEMPLATE_LABELS[tpl]}
                      </button>
                    ))}
                  </div>
                </div>

                {folders.length > 0 && (
                  <div>
                    <div className="mb-1 flex items-center gap-1 px-1 text-[10px] font-semibold tracking-wider uppercase opacity-45">
                      <FolderIcon className="h-2.5 w-2.5" />
                      <span>Folder</span>
                    </div>
                    <select
                      value={note.folderId ?? ''}
                      onChange={(e) =>
                        updateNote(note.id, {
                          folderId: e.target.value ? e.target.value : null,
                        })
                      }
                      className={`w-full rounded-lg border px-2 py-1 text-xs outline-none ${
                        isDark
                          ? 'border-white/10 bg-[#151c2c] text-slate-100'
                          : 'border-slate-200 bg-slate-50 text-slate-900'
                      }`}
                    >
                      <option value="">Unfiled</option>
                      {folders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="space-y-0.5 border-t border-slate-500/15 pt-1.5">
                  <button
                    onClick={() => {
                      setShowPageMenu(false);
                      imageInputRef.current?.click();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 transition hover:bg-slate-500/15"
                  >
                    <ImagePlus className="h-3.5 w-3.5 text-sky-400" />
                    <span>Insert Image</span>
                  </button>
                  <button
                    onClick={() => {
                      setShowPageMenu(false);
                      pdfInputRef.current?.click();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 transition hover:bg-slate-500/15"
                  >
                    <FileUp className="h-3.5 w-3.5 text-indigo-400" />
                    <span>Import PDF</span>
                  </button>
                  <button
                    onClick={() => {
                      setShowPageMenu(false);
                      onExportPdf();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 transition hover:bg-slate-500/15"
                  >
                    <Download className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Export PDF</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Hidden File Inputs */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onImportImage(f);
          e.target.value = '';
        }}
        className="hidden"
      />
      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onImportPdf(f);
          e.target.value = '';
        }}
        className="hidden"
      />

      {/* Machined Double-Bezel Bottom Floating Stylus Dock (20px outer shell / 14px inner island / 10px buttons) */}
      <div className="pointer-events-none fixed inset-x-0 bottom-3.5 z-20 flex select-none justify-center px-2.5">
        <div
          className={`pointer-events-auto rounded-[20px] border p-1 shadow-2xl backdrop-blur-2xl ${
            isDark
              ? 'border-white/[0.08] bg-black/45'
              : 'border-slate-300/75 bg-slate-200/55'
          }`}
        >
          <div
            className={`flex max-w-full flex-wrap items-center justify-center gap-1 rounded-[15px] border px-1.5 py-1 ${
              isDark
                ? 'mp-surface-dark border-white/[0.07] text-slate-100'
                : 'mp-surface-light border-white text-slate-900'
            }`}
          >
            {/* Core Stylus & Presentation Tools */}
            {(
              [
                { id: 'pen', icon: PenTool, label: 'Pen (P)' },
                { id: 'highlighter', icon: Highlighter, label: 'Highlighter (H)' },
                { id: 'eraser', icon: Eraser, label: 'Eraser (E or hold S Pen button)' },
                { id: 'lasso', icon: Lasso, label: 'Lasso Select (L)' },
                { id: 'shape', icon: Shapes, label: 'Geometric Shape (S)' },
                { id: 'laser', icon: Wand2, label: 'Laser Pointer Trail (R)' },
                { id: 'text', icon: Type, label: 'Text Box (T)' },
                { id: 'pan', icon: Hand, label: 'Pan Canvas (V)' },
              ] as const
            ).map(({ id, icon: Icon, label }) => {
              const isBarrelEraserHighlight = id === 'eraser' && sPenBarrelActive;
              const active =
                isBarrelEraserHighlight || (!sPenBarrelActive && activeTool === id);
              return (
                <button
                  key={id}
                  onClick={() => onChangeTool(id)}
                  title={label}
                  className={`mp-spring relative flex h-9 w-9 items-center justify-center rounded-[10px] transition active:scale-94 ${
                    isBarrelEraserHighlight
                      ? 'bg-rose-600 text-white shadow-xs ring-2 ring-rose-400/60'
                      : active
                        ? id === 'laser'
                          ? 'bg-rose-600 text-white shadow-[0_0_12px_rgba(244,63,94,0.5)]'
                          : 'bg-indigo-600 text-white shadow-[0_0_12px_rgba(99,102,241,0.45)]'
                        : 'opacity-65 hover:bg-slate-500/15 hover:opacity-100'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </button>
              );
            })}

            <button
              onClick={onAddChecklistBlock}
              title="Add Checklist Block"
              className="flex h-9 w-9 items-center justify-center rounded-[10px] opacity-65 transition hover:bg-slate-500/15 hover:opacity-100 active:scale-94"
            >
              <CheckSquare className="h-4 w-4" />
            </button>

            {/* Eraser Mode Sub-Picker: Whole Stroke vs Precision Segment Split */}
            {(activeTool === 'eraser' || sPenBarrelActive) && (
              <>
                <div className="mx-0.5 h-5 w-px bg-slate-500/20" />
                <button
                  onClick={() => onTogglePrecisionEraser(false)}
                  title="Erase entire touched stroke"
                  className={`rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                    !precisionEraser
                      ? 'bg-indigo-500/20 text-indigo-400'
                      : 'opacity-60 hover:opacity-100'
                  }`}
                >
                  Stroke
                </button>
                <button
                  onClick={() => onTogglePrecisionEraser(true)}
                  title="Precision Split: erase only the touched segment of a stroke"
                  className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                    precisionEraser
                      ? 'bg-indigo-500/20 text-indigo-400'
                      : 'opacity-60 hover:opacity-100'
                  }`}
                >
                  <Scissors className="h-3 w-3" />
                  <span>Split</span>
                </button>
              </>
            )}

            {/* Shape Sub-Picker */}
            {activeTool === 'shape' && (
              <>
                <div className="mx-0.5 h-5 w-px bg-slate-500/20" />
                {(['line', 'arrow', 'triangle', 'rect', 'ellipse'] as ShapeKind[]).map(
                  (kind) => (
                    <button
                      key={kind}
                      onClick={() => onChangeShapeKind(kind)}
                      className={`rounded-lg px-2 py-1 text-[11px] font-medium capitalize transition ${
                        activeShapeKind === kind
                          ? 'bg-indigo-500/20 text-indigo-400'
                          : 'opacity-60 hover:opacity-100'
                      }`}
                    >
                      {kind}
                    </button>
                  )
                )}
              </>
            )}

            <div className="mx-0.5 h-5 w-px bg-slate-500/20" />

            {/* Semantic Ink Swatches */}
            <div className="flex items-center gap-1.5 px-1">
              {(Object.keys(SEMANTIC_INK_HEX) as SemanticInkColor[]).map((colorKey) => {
                const entry = SEMANTIC_INK_HEX[colorKey];
                const displayHex = isDark ? entry.dark : entry.light;
                const selected = activeColor === colorKey;
                return (
                  <button
                    key={colorKey}
                    onClick={() => onChangeColor(colorKey)}
                    title={entry.label}
                    className={`h-4.5 w-4.5 rounded-full border transition active:scale-90 ${
                      selected
                        ? 'scale-115 ring-2 ring-indigo-500 ring-offset-1 ring-offset-transparent'
                        : 'opacity-75 hover:scale-105 hover:opacity-100'
                    }`}
                    style={{
                      backgroundColor: displayHex,
                      borderColor: isDark
                        ? 'rgba(255,255,255,0.24)'
                        : 'rgba(0,0,0,0.18)',
                    }}
                  />
                );
              })}
            </div>

            {/* Stroke Weights */}
            <div className="flex items-center gap-0.5 pl-0.5">
              {[2.2, 3.4, 5.2].map((w) => (
                <button
                  key={w}
                  onClick={() => onChangeStrokeWidth(w)}
                  title={`Stroke size ${w}`}
                  className={`flex h-7 w-7 items-center justify-center rounded-lg transition active:scale-92 ${
                    Math.abs(strokeWidth - w) < 0.3
                      ? 'bg-indigo-500/20 text-indigo-400'
                      : 'opacity-50 hover:opacity-100'
                  }`}
                >
                  <span
                    className="rounded-full bg-current"
                    style={{ width: w * 1.7, height: w * 1.7 }}
                  />
                </button>
              ))}
            </div>

            <div className="mx-0.5 h-5 w-px bg-slate-500/20" />

            {/* S Pen Lock & Barrel Button Status Toggle */}
            <button
              onClick={onTogglePenOnly}
              title="S Pen Palm Rejection (Stylus writes, fingers pan, side button erases)"
              className={`inline-flex h-8 items-center gap-1.5 rounded-[10px] px-2.5 text-[11px] font-medium transition active:scale-95 ${
                sPenBarrelActive
                  ? 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/40'
                  : penOnlyMode
                    ? 'bg-emerald-500/18 text-emerald-300 ring-1 ring-emerald-500/30'
                    : 'bg-slate-500/10 opacity-75 hover:bg-slate-500/20 hover:opacity-100'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  sPenBarrelActive
                    ? 'bg-rose-400 shadow-[0_0_6px_#fb7185]'
                    : penOnlyMode
                      ? 'bg-emerald-400 shadow-[0_0_6px_#34d399]'
                      : 'bg-slate-400'
                }`}
              />
              <span>
                {sPenBarrelActive ? 'S Pen Erase' : penOnlyMode ? 'S Pen ON' : 'S Pen'}
              </span>
            </button>

            {/* Tabular Zoom Readout */}
            <div className="hidden items-center sm:flex">
              <button
                onClick={onZoomOut}
                title="Zoom Out"
                className="flex h-7 w-7 items-center justify-center rounded-lg opacity-60 hover:opacity-100"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={onResetZoom}
                title="Reset Zoom"
                className="tabular-nums min-w-[42px] text-center font-mono text-[11px] font-medium opacity-75 hover:opacity-100"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                onClick={onZoomIn}
                title="Zoom In"
                className="flex h-7 w-7 items-center justify-center rounded-lg opacity-60 hover:opacity-100"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
