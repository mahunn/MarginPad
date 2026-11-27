import React, { useEffect, useMemo, useState } from 'react';
import {
  Brain,
  Calculator,
  Download,
  FilePlus2,
  FileText,
  Grid,
  LineChart,
  Moon,
  PenTool,
  Search,
  Settings,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import type { Note, PaperTemplate, PaperTheme } from '../../db/schema';
import { PAPER_TEMPLATE_LABELS, PAPER_THEMES } from '../../theme/paperThemes';

interface CommandPaletteModalProps {
  isOpen: boolean;
  onClose: () => void;
  notes: Note[];
  activeNote: Note;
  isDarkUi: boolean;
  onSelectNote: (noteId: string) => void;
  onNewNote: () => void;
  onCheckWorkNow: () => void;
  onSpawnMathCard: () => void;
  onSpawnGraphCard: () => void;
  onChangeTemplate: (tpl: PaperTemplate) => void;
  onChangeTheme: (theme: PaperTheme) => void;
  onTogglePenOnly: () => void;
  onExportPdf: () => void;
  onOpenInsights: () => void;
  onOpenSettings: () => void;
}

interface CommandItem {
  id: string;
  group: 'Actions' | 'Notes' | 'Templates & Themes';
  title: string;
  subtitle?: string;
  badge?: string;
  icon: React.FC<{ className?: string }>;
  onRun: () => void;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  isOpen,
  onClose,
  notes,
  activeNote,
  isDarkUi,
  onSelectNote,
  onNewNote,
  onCheckWorkNow,
  onSpawnMathCard,
  onSpawnGraphCard,
  onChangeTemplate,
  onChangeTheme,
  onTogglePenOnly,
  onExportPdf,
  onOpenInsights,
  onOpenSettings,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
    }
  }, [isOpen]);

  const allItems = useMemo<CommandItem[]>(() => {
    const actions: CommandItem[] = [
      {
        id: 'act-check',
        group: 'Actions',
        title: 'Inspect Steps with AI Mentor',
        subtitle: 'Transcribe & verify handwritten math, physics, or logic',
        badge: 'Mentor',
        icon: Sparkles,
        onRun: onCheckWorkNow,
      },
      {
        id: 'act-new',
        group: 'Actions',
        title: 'Create New Note',
        subtitle: 'Start a fresh sheet in current workspace',
        badge: 'Note',
        icon: FilePlus2,
        onRun: onNewNote,
      },
      {
        id: 'act-math-card',
        group: 'Actions',
        title: 'Insert LaTeX Equation & CAS Solver Card',
        subtitle: 'Type or solve symbolic equations offline via CortexJS CAS',
        badge: 'CAS',
        icon: Calculator,
        onRun: onSpawnMathCard,
      },
      {
        id: 'act-graph-card',
        group: 'Actions',
        title: 'Insert 2D Function Graph Plotter',
        subtitle: 'Plot f(x) curves and detect real roots interactively',
        badge: 'Plot',
        icon: LineChart,
        onRun: onSpawnGraphCard,
      },
      {
        id: 'act-spen',
        group: 'Actions',
        title: 'Toggle S Pen Strict Palm Rejection',
        subtitle: 'Stylus writes, fingers pan & pinch-zoom',
        badge: 'Stylus',
        icon: PenTool,
        onRun: onTogglePenOnly,
      },
      {
        id: 'act-pdf',
        group: 'Actions',
        title: 'Export Current Note to White-Paper PDF',
        subtitle: 'Auto-inverts OLED adaptive ink to crisp charcoal print',
        badge: 'PDF',
        icon: Download,
        onRun: onExportPdf,
      },
      {
        id: 'act-insights',
        group: 'Actions',
        title: 'Open Learning Insights & Blind Spots',
        subtitle: 'Review recurring mistake patterns and generate practice',
        badge: 'Insights',
        icon: Brain,
        onRun: onOpenInsights,
      },
      {
        id: 'act-settings',
        group: 'Actions',
        title: 'Open Studio Settings & API Key',
        subtitle: 'Configure Google AI Studio key or JSON workspace backup',
        badge: 'Config',
        icon: Settings,
        onRun: onOpenSettings,
      },
    ];

    const noteItems: CommandItem[] = notes.map((n) => ({
      id: `note-${n.id}`,
      group: 'Notes',
      title: n.title,
      subtitle: n.searchIndexText
        ? `Math: ${n.searchIndexText}`
        : n.tags.length > 0
          ? `#${n.tags.join(' #')}`
          : 'Notebook Sheet',
      badge: n.id === activeNote.id ? 'Active' : undefined,
      icon: FileText,
      onRun: () => onSelectNote(n.id),
    }));

    const templateItems: CommandItem[] = (
      Object.keys(PAPER_TEMPLATE_LABELS) as PaperTemplate[]
    ).map((tpl) => ({
      id: `tpl-${tpl}`,
      group: 'Templates & Themes',
      title: `Paper Template: ${PAPER_TEMPLATE_LABELS[tpl]}`,
      subtitle: `Switch active sheet background to ${PAPER_TEMPLATE_LABELS[tpl]}`,
      badge: activeNote.paperTemplate === tpl ? 'Current' : undefined,
      icon: Grid,
      onRun: () => onChangeTemplate(tpl),
    }));

    const themeItems: CommandItem[] = (['oled-dark', 'warm', 'light'] as PaperTheme[]).map(
      (th) => ({
        id: `theme-${th}`,
        group: 'Templates & Themes',
        title: `Theme: ${PAPER_THEMES[th].label}`,
        subtitle: PAPER_THEMES[th].isDark
          ? 'True OLED dark studio surface'
          : 'High-contrast daylight paper surface',
        badge: activeNote.paperTheme === th ? 'Current' : undefined,
        icon: PAPER_THEMES[th].isDark ? Moon : Sun,
        onRun: () => onChangeTheme(th),
      })
    );

    return [...actions, ...noteItems, ...templateItems, ...themeItems];
  }, [
    activeNote.id,
    activeNote.paperTemplate,
    activeNote.paperTheme,
    notes,
    onChangeTemplate,
    onChangeTheme,
    onCheckWorkNow,
    onExportPdf,
    onNewNote,
    onOpenInsights,
    onOpenSettings,
    onSelectNote,
    onSpawnGraphCard,
    onSpawnMathCard,
    onTogglePenOnly,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.subtitle && item.subtitle.toLowerCase().includes(q)) ||
        item.group.toLowerCase().includes(q)
    );
  }, [allItems, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!isOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) =>
        filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0
      );
    } else if (e.key === 'Enter' && filtered[selectedIndex]) {
      e.preventDefault();
      filtered[selectedIndex].onRun();
      onClose();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 p-4 pt-[11vh] backdrop-blur-xs"
    >
      {/* Machined Double-Bezel Outer Shell */}
      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className={`mp-animate-in w-full max-w-lg rounded-[20px] border p-1.5 shadow-2xl ${
          isDarkUi
            ? 'border-white/[0.09] bg-[#090c14]/95 text-slate-100'
            : 'border-slate-300/80 bg-slate-100/95 text-slate-900'
        }`}
      >
        <div
          className={`overflow-hidden rounded-[15px] border ${
            isDarkUi
              ? 'mp-surface-dark border-white/[0.07]'
              : 'mp-surface-light border-white'
          }`}
        >
          {/* Search Input Header */}
          <div className="flex h-12 items-center gap-2.5 border-b border-slate-500/15 px-3.5">
            <Search className="h-4 w-4 shrink-0 text-indigo-400" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search notes, transcribed math equations, templates, or actions..."
              className="flex-1 bg-transparent text-xs font-medium outline-none placeholder:opacity-45 sm:text-[13px]"
            />
            {query && (
              <button
                onClick={() => setQuery('')}
                className="rounded p-1 opacity-50 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            <kbd
              className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] opacity-55 ${
                isDarkUi ? 'border-white/15 bg-white/5' : 'border-slate-300 bg-slate-100'
              }`}
            >
              ESC
            </kbd>
          </div>

          {/* Results List */}
          <div className="thin-scroll max-h-[54vh] overflow-y-auto p-1.5">
            {filtered.length === 0 ? (
              <div className="py-10 text-center text-xs opacity-50">
                No matching notes, equations, or commands.
              </div>
            ) : (
              filtered.map((item, idx) => {
                const Icon = item.icon;
                const active = idx === selectedIndex;
                return (
                  <button
                    key={item.id}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => {
                      item.onRun();
                      onClose();
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-xs transition ${
                      active
                        ? isDarkUi
                          ? 'bg-indigo-500/18 text-white ring-1 ring-indigo-500/40'
                          : 'bg-indigo-50 text-slate-900 ring-1 ring-indigo-300/80'
                        : 'opacity-85 hover:opacity-100'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                          active
                            ? 'bg-indigo-600 text-white shadow-xs'
                            : isDarkUi
                              ? 'bg-white/[0.05] text-slate-300'
                              : 'bg-slate-200/70 text-slate-700'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{item.title}</div>
                        {item.subtitle && (
                          <div className="truncate text-[11px] opacity-55">
                            {item.subtitle}
                          </div>
                        )}
                      </div>
                    </div>

                    {item.badge && (
                      <span
                        className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                          active
                            ? 'bg-indigo-500/25 text-indigo-300'
                            : isDarkUi
                              ? 'bg-white/[0.05] text-slate-400'
                              : 'bg-slate-200/80 text-slate-600'
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
