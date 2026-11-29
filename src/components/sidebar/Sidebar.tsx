import React, { useMemo, useState } from 'react';
import {
  Brain,
  ChevronLeft,
  FolderPlus,
  Pin,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { Folder, MistakePattern, Note } from '../../db/schema';
import {
  createFolder,
  createQuickNote,
  deleteFolder,
  deleteNoteCascade,
  updateNote,
} from '../../db/repositories';
import { PAPER_TEMPLATE_LABELS } from '../../theme/paperThemes';

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
  folders: Folder[];
  notes: Note[];
  activeNoteId: string | null;
  onSelectNote: (noteId: string) => void;
  mistakePatterns: MistakePattern[];
  onOpenMistakeMemory: () => void;
  onOpenSettings: () => void;
  isDarkUi: boolean;
}

const FOLDER_COLORS = ['#818cf8', '#34d399', '#fbbf24', '#fb7185', '#38bdf8', '#a78bfa'];

export const Sidebar: React.FC<SidebarProps> = React.memo(({
  isOpen,
  onClose,
  folders,
  notes,
  activeNoteId,
  onSelectNote,
  mistakePatterns,
  onOpenMistakeMemory,
  onOpenSettings,
  isDarkUi,
}) => {
  const [selectedFilter, setSelectedFilter] = useState<
    | { kind: 'all' }
    | { kind: 'pinned' }
    | { kind: 'folder'; id: string }
    | { kind: 'tag'; tag: string }
  >({ kind: 'all' });
  const [searchQuery, setSearchQuery] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderColor, setNewFolderColor] = useState(FOLDER_COLORS[0]);

  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const n of notes) {
      for (const t of n.tags) set.add(t);
    }
    return Array.from(set).sort();
  }, [notes]);

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return notes
      .filter((note) => {
        if (selectedFilter.kind === 'pinned' && !note.isPinned) return false;
        if (selectedFilter.kind === 'folder' && note.folderId !== selectedFilter.id)
          return false;
        if (selectedFilter.kind === 'tag' && !note.tags.includes(selectedFilter.tag))
          return false;

        if (!q) return true;
        return (
          note.title.toLowerCase().includes(q) ||
          note.searchIndexText.toLowerCase().includes(q) ||
          note.tags.some((t) => t.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      });
  }, [notes, selectedFilter, searchQuery]);

  const masteryStats = useMemo(() => {
    let totalSpotted = 0;
    let totalResolved = 0;
    for (const p of mistakePatterns) {
      totalSpotted += p.occurrences;
      totalResolved += p.resolvedCount;
    }
    const pct =
      totalSpotted > 0
        ? Math.min(100, Math.round((totalResolved / totalSpotted) * 100))
        : 0;
    return { totalSpotted, totalResolved, pct };
  }, [mistakePatterns]);

  const handleQuickNote = async () => {
    const folderId = selectedFilter.kind === 'folder' ? selectedFilter.id : null;
    const created = await createQuickNote(folderId);
    onSelectNote(created.id);
    if (window.innerWidth < 1024) onClose();
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    const folder = await createFolder(newFolderName, newFolderColor);
    setNewFolderName('');
    setCreatingFolder(false);
    setSelectedFilter({ kind: 'folder', id: folder.id });
  };

  const pinnedCount = useMemo(() => notes.filter((n) => n.isPinned).length, [notes]);

  if (!isOpen) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-30 bg-black/50 backdrop-blur-[2px] lg:hidden"
        onClick={onClose}
      />

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-68 select-none flex-col border-r transition-colors lg:static ${
          isDarkUi
            ? 'border-white/[0.07] bg-[#080b12] text-slate-100'
            : 'border-slate-200/85 bg-[#f8fafc] text-slate-900'
        }`}
      >
        {/* Constant 48px Studio Brand Header */}
        <div
          className={`flex h-12 shrink-0 items-center justify-between border-b px-3.5 ${
            isDarkUi
              ? 'mp-bezel-top-dark border-white/[0.06]'
              : 'mp-bezel-top-light border-slate-200/75'
          }`}
        >
          <div className="flex items-center gap-2">
            <div className="flex h-6.5 w-6.5 items-center justify-center rounded-lg bg-indigo-500/16 text-indigo-400 shadow-[inset_0_1px_0_rgba(255,255,255,0.15)] ring-1 ring-indigo-500/35">
              <Sparkles className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-bold tracking-tight">MarginPad</span>
            <span
              className={`rounded-md px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-wider uppercase ${
                isDarkUi
                  ? 'bg-indigo-500/15 text-indigo-300'
                  : 'bg-indigo-100 text-indigo-700'
              }`}
            >
              Studio
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={handleQuickNote}
              title="New Note"
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-xs transition hover:bg-indigo-500 active:scale-95"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={onClose}
              title="Collapse Sidebar"
              className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                isDarkUi
                  ? 'text-slate-400 hover:bg-white/[0.06] hover:text-slate-200'
                  : 'text-slate-500 hover:bg-slate-200/70 hover:text-slate-900'
              }`}
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Search + Segmented Filter */}
        <div className="space-y-2 p-2.5">
          <div
            className={`flex h-8.5 items-center gap-2 rounded-xl border px-2.5 text-xs transition ${
              isDarkUi
                ? 'border-white/[0.07] bg-white/[0.03] text-slate-200 focus-within:border-indigo-500/50'
                : 'border-slate-200/90 bg-white text-slate-800 focus-within:border-indigo-400'
            }`}
          >
            <Search className="h-3.5 w-3.5 shrink-0 opacity-45" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search notes or math..."
              className="w-full bg-transparent text-xs outline-none placeholder:opacity-45"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="opacity-50 hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* All / Pinned Segmented Pill */}
          <div
            className={`grid grid-cols-2 rounded-xl p-0.5 text-[11px] font-medium ${
              isDarkUi ? 'bg-white/[0.04]' : 'bg-slate-200/75'
            }`}
          >
            <button
              onClick={() => setSelectedFilter({ kind: 'all' })}
              className={`flex items-center justify-center gap-1.5 rounded-[9px] py-1 transition ${
                selectedFilter.kind === 'all'
                  ? isDarkUi
                    ? 'bg-white/[0.1] text-white shadow-2xs'
                    : 'bg-white text-slate-900 shadow-2xs'
                  : 'opacity-60 hover:opacity-100'
              }`}
            >
              <span>All Sheets</span>
              <span className="tabular-nums font-mono text-[10px] opacity-60">
                {notes.length}
              </span>
            </button>
            <button
              onClick={() => setSelectedFilter({ kind: 'pinned' })}
              className={`flex items-center justify-center gap-1.5 rounded-[9px] py-1 transition ${
                selectedFilter.kind === 'pinned'
                  ? isDarkUi
                    ? 'bg-white/[0.1] text-white shadow-2xs'
                    : 'bg-white text-slate-900 shadow-2xs'
                  : 'opacity-60 hover:opacity-100'
              }`}
            >
              <Pin className="h-3 w-3" />
              <span>Pinned</span>
              <span className="tabular-nums font-mono text-[10px] opacity-60">
                {pinnedCount}
              </span>
            </button>
          </div>
        </div>

        {/* Scrollable Workspace Content */}
        <div className="thin-scroll flex-1 space-y-4 overflow-y-auto px-2.5 py-1">
          {/* Folders */}
          <div>
            <div className="mb-1 flex items-center justify-between px-1.5">
              <span className="text-[10px] font-semibold tracking-wider uppercase opacity-40">
                Folders
              </span>
              <button
                onClick={() => setCreatingFolder((v) => !v)}
                title="New Folder"
                className="rounded p-0.5 opacity-50 hover:opacity-100"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
            </div>

            {creatingFolder && (
              <form
                onSubmit={handleCreateFolder}
                className={`mb-1.5 space-y-2 rounded-xl border p-2.5 text-xs ${
                  isDarkUi
                    ? 'border-white/[0.08] bg-white/[0.03]'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <input
                  type="text"
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="Folder name..."
                  className="w-full bg-transparent outline-none"
                />
                <div className="flex items-center justify-between">
                  <div className="flex gap-1.5">
                    {FOLDER_COLORS.map((c) => (
                      <button
                        type="button"
                        key={c}
                        onClick={() => setNewFolderColor(c)}
                        className={`h-3.5 w-3.5 rounded-full transition ${
                          newFolderColor === c
                            ? 'scale-110 ring-2 ring-white/80'
                            : 'opacity-65'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                  <button
                    type="submit"
                    className="rounded-md bg-indigo-600 px-2.5 py-0.5 text-[11px] font-semibold text-white"
                  >
                    Add
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-0.5 text-xs">
              {folders.map((folder) => {
                const isSelected =
                  selectedFilter.kind === 'folder' && selectedFilter.id === folder.id;
                const folderCount = notes.filter((n) => n.folderId === folder.id).length;
                return (
                  <div
                    key={folder.id}
                    className={`group flex h-7.5 items-center justify-between rounded-lg px-2 transition ${
                      isSelected
                        ? isDarkUi
                          ? 'bg-white/[0.09] font-semibold text-white'
                          : 'bg-slate-200/85 font-semibold text-slate-900'
                        : isDarkUi
                          ? 'text-slate-300 hover:bg-white/[0.04]'
                          : 'text-slate-700 hover:bg-slate-200/50'
                    }`}
                  >
                    <button
                      onClick={() =>
                        setSelectedFilter(
                          isSelected
                            ? { kind: 'all' }
                            : { kind: 'folder', id: folder.id }
                        )
                      }
                      className="flex flex-1 items-center gap-2 truncate text-left"
                    >
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: folder.color }}
                      />
                      <span className="truncate">{folder.name}</span>
                    </button>
                    <div className="flex items-center gap-1">
                      <span className="tabular-nums font-mono text-[10px] opacity-45">
                        {folderCount}
                      </span>
                      <button
                        onClick={() => deleteFolder(folder.id)}
                        title="Delete Folder"
                        className="hidden rounded p-0.5 text-rose-400 opacity-70 hover:opacity-100 group-hover:inline-flex"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Compact Tags */}
          {allTags.length > 0 && (
            <div>
              <div className="mb-1 px-1.5 text-[10px] font-semibold tracking-wider uppercase opacity-40">
                Tags
              </div>
              <div className="flex flex-wrap gap-1 px-1">
                {allTags.map((tag) => {
                  const active =
                    selectedFilter.kind === 'tag' && selectedFilter.tag === tag;
                  return (
                    <button
                      key={tag}
                      onClick={() =>
                        setSelectedFilter(active ? { kind: 'all' } : { kind: 'tag', tag })
                      }
                      className={`rounded-md px-2 py-0.5 text-[11px] transition ${
                        active
                          ? 'bg-indigo-600 font-medium text-white'
                          : isDarkUi
                            ? 'bg-white/[0.04] text-slate-400 hover:bg-white/[0.08] hover:text-slate-200'
                            : 'bg-slate-200/70 text-slate-600 hover:bg-slate-300/70'
                      }`}
                    >
                      #{tag}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Notes List with Transcribed Math Snippet & Template Chip */}
          <div>
            <div className="mb-1.5 flex items-center justify-between px-1.5">
              <span className="text-[10px] font-semibold tracking-wider uppercase opacity-40">
                Notebook Sheets
              </span>
              <span className="tabular-nums font-mono text-[10px] opacity-40">
                {filteredNotes.length}
              </span>
            </div>

            <div className="space-y-1.5">
              {filteredNotes.map((note) => {
                const isActive = note.id === activeNoteId;
                const noteFolder = note.folderId ? folderMap.get(note.folderId) : null;
                return (
                  <div
                    key={note.id}
                    onClick={() => {
                      onSelectNote(note.id);
                      if (window.innerWidth < 1024) onClose();
                    }}
                    className={`group relative cursor-pointer rounded-xl border px-2.5 py-2 transition ${
                      isActive
                        ? isDarkUi
                          ? 'mp-bezel-top-dark border-indigo-500/45 bg-indigo-500/14 text-white shadow-sm'
                          : 'border-indigo-300 bg-indigo-50/90 text-slate-900 shadow-2xs'
                        : isDarkUi
                          ? 'border-white/[0.04] bg-white/[0.015] text-slate-300 hover:border-white/[0.08] hover:bg-white/[0.04]'
                          : 'border-slate-200/70 bg-white/80 text-slate-700 hover:border-slate-300 hover:bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {noteFolder && (
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: noteFolder.color }}
                          />
                        )}
                        <span className="truncate text-xs font-semibold">
                          {note.title}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            updateNote(note.id, { isPinned: !note.isPinned });
                          }}
                          title={note.isPinned ? 'Unpin' : 'Pin'}
                          className={`rounded p-0.5 transition ${
                            note.isPinned
                              ? 'text-amber-400 opacity-100'
                              : 'opacity-0 group-hover:opacity-55 hover:!opacity-100'
                          }`}
                        >
                          <Pin className="h-3 w-3" />
                        </button>
                        {notes.length > 1 && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteNoteCascade(note.id);
                            }}
                            title="Delete"
                            className="rounded p-0.5 text-rose-400 opacity-0 transition group-hover:opacity-55 hover:!opacity-100"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Transcribed Math Preview Snippet */}
                    {note.searchIndexText && (
                      <div
                        className={`mt-1 truncate rounded-md px-1.5 py-0.5 font-mono text-[10px] ${
                          isDarkUi
                            ? 'bg-black/30 text-indigo-300/85'
                            : 'bg-slate-100 text-indigo-700/85'
                        }`}
                      >
                        {note.searchIndexText}
                      </div>
                    )}

                    <div className="mt-1 flex items-center justify-between gap-2 text-[10px] opacity-50">
                      <div className="flex items-center gap-1.5">
                        <span className="tabular-nums">
                          {new Date(note.updatedAt).toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </span>
                        <span>·</span>
                        <span>{PAPER_TEMPLATE_LABELS[note.paperTemplate]}</span>
                      </div>
                      {note.tags.length > 0 && (
                        <span className="truncate font-medium">#{note.tags[0]}</span>
                      )}
                    </div>
                  </div>
                );
              })}

              {filteredNotes.length === 0 && (
                <p className="py-6 text-center text-xs opacity-40">No matching notes</p>
              )}
            </div>
          </div>
        </div>

        {/* Mastery Progress Bar + 2-Action Footer */}
        <div
          className={`space-y-2 border-t p-2.5 ${
            isDarkUi ? 'border-white/[0.06]' : 'border-slate-200/80'
          }`}
        >
          {mistakePatterns.length > 0 && (
            <button
              onClick={onOpenMistakeMemory}
              className={`w-full rounded-xl border p-2 text-left transition ${
                isDarkUi
                  ? 'border-white/[0.06] bg-white/[0.025] hover:bg-white/[0.05]'
                  : 'border-slate-200/80 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center justify-between text-[10px] font-semibold">
                <span className="text-emerald-400">Blind-Spot Mastery</span>
                <span className="tabular-nums font-mono opacity-75">
                  {masteryStats.totalResolved}/{masteryStats.totalSpotted} fixed (
                  {masteryStats.pct}%)
                </span>
              </div>
              <div
                className={`mt-1.5 h-1.5 w-full overflow-hidden rounded-full ${
                  isDarkUi ? 'bg-white/[0.07]' : 'bg-slate-200'
                }`}
              >
                <div
                  className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all duration-500"
                  style={{ width: `${Math.max(8, masteryStats.pct)}%` }}
                />
              </div>
            </button>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <button
              onClick={onOpenMistakeMemory}
              className={`flex h-8.5 items-center justify-center gap-1.5 rounded-xl border px-2 text-xs font-medium transition active:scale-96 ${
                isDarkUi
                  ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100/80'
              }`}
            >
              <Brain className="h-3.5 w-3.5 shrink-0" />
              <span>Insights</span>
              {mistakePatterns.length > 0 && (
                <span className="tabular-nums rounded-full bg-emerald-500/20 px-1.5 font-mono text-[10px] font-semibold">
                  {mistakePatterns.length}
                </span>
              )}
            </button>

            <button
              onClick={onOpenSettings}
              className={`flex h-8.5 items-center justify-center gap-1.5 rounded-xl border px-2 text-xs font-medium transition active:scale-96 ${
                isDarkUi
                  ? 'border-white/[0.07] bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Settings className="h-3.5 w-3.5 shrink-0 opacity-75" />
              <span>Settings</span>
            </button>
          </div>
        </div>
      </aside>
    </>
  );
});
