import React, { useRef, useState } from 'react';
import {
  Check,
  Download,
  KeyRound,
  PenTool,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { db, type AppSettings } from '../../db/schema';
import {
  exportWorkspaceBackupJSON,
  importWorkspaceBackupJSON,
} from '../../db/repositories';
import {
  getActiveFreeModelName,
  resetFreeTierModelCooldowns,
} from '../../ai/geminiClient';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: AppSettings;
  isDarkUi: boolean;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  settings,
  isDarkUi,
}) => {
  const [apiKeyInput, setApiKeyInput] = useState(settings.geminiApiKey);
  const [ollamaUrlInput, setOllamaUrlInput] = useState(
    settings.ollamaUrl || 'http://192.168.1.92:11434'
  );
  const [ollamaModelInput, setOllamaModelInput] = useState(
    settings.ollamaModel || 'qwen2.5vl:3b'
  );
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [, setRefreshTick] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const updateSetting = async (patch: Partial<AppSettings>) => {
    await db.settings.update('singleton', patch);
  };

  const notify = (msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(null), 2600);
  };

  const handleSaveKey = async () => {
    await updateSetting({ geminiApiKey: apiKeyInput.trim() });
    resetFreeTierModelCooldowns();
    setRefreshTick((t) => t + 1);
    notify('API key saved locally.');
  };

  const handleResetCooldowns = () => {
    resetFreeTierModelCooldowns();
    setRefreshTick((t) => t + 1);
    notify('Model quota rotation reset.');
  };

  const handleExportBackup = async () => {
    const json = await exportWorkspaceBackupJSON();
    const fileName = `marginpad-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const androidBridge = (window as any).MarginPadAndroid;
    if (androidBridge?.saveBase64File) {
      const b64 = btoa(unescape(encodeURIComponent(json)));
      androidBridge.saveBase64File(b64, fileName, 'application/json');
      notify('Saved to Downloads.');
      return;
    }
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    notify('Backup exported.');
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await importWorkspaceBackupJSON(text);
      notify('Backup restored.');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Invalid backup file.');
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
      <div
        className={`thin-scroll max-h-[86vh] w-full max-w-md overflow-y-auto rounded-2xl border p-4 shadow-2xl ${
          isDarkUi
            ? 'border-white/[0.09] bg-[#0e131f] text-slate-100'
            : 'border-slate-200 bg-white text-slate-900'
        }`}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-500/15 pb-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold">Settings</h2>
          </div>
          <button
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg opacity-65 hover:bg-slate-500/15 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4 text-xs">
          {/* AI Key & Free-Tier Waterfall */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-semibold text-indigo-400">
                <KeyRound className="h-3.5 w-3.5" />
                <span>Google AI Studio Key</span>
              </span>
              <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                Free Tier Auto-Rotation
              </span>
            </div>

            <div className="flex gap-1.5">
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="AIzaSy... (comma-separate multiple keys)"
                className={`h-8 flex-1 rounded-lg border px-2.5 text-xs outline-none ${
                  isDarkUi
                    ? 'border-white/[0.08] bg-white/[0.03] text-slate-100 focus:border-indigo-500'
                    : 'border-slate-300 bg-slate-50 text-slate-900 focus:border-indigo-500'
                }`}
              />
              <button
                onClick={handleSaveKey}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-indigo-600 px-3 font-medium text-white transition hover:bg-indigo-500"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Save</span>
              </button>
            </div>

            <div
              className={`flex items-center justify-between rounded-xl border p-2.5 ${
                isDarkUi
                  ? 'border-white/[0.07] bg-white/[0.02]'
                  : 'border-slate-200 bg-slate-50'
              }`}
            >
              <div>
                <div className="text-[11px] font-medium">
                  Active Cloud Model:{' '}
                  <code className="text-indigo-400">{getActiveFreeModelName()}</code>
                </div>
                <div className="mt-0.5 text-[10px] opacity-55">
                  Auto-rotates keys &amp; 13 free models when daily limits are reached.
                </div>
              </div>
              <button
                onClick={handleResetCooldowns}
                title="Reset model cooldowns"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-500/25 px-2 text-[11px] opacity-75 hover:bg-slate-500/15 hover:opacity-100"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset</span>
              </button>
            </div>

            {/* Local PC Wi-Fi Ollama Section */}
            <div
              className={`space-y-2 rounded-xl border p-2.5 ${
                isDarkUi
                  ? 'border-white/[0.07] bg-white/[0.02]'
                  : 'border-slate-200 bg-slate-50'
              }`}
            >
              <label className="flex cursor-pointer items-center justify-between">
                <div>
                  <div className="text-[11px] font-semibold">
                    Local PC Wi-Fi Ollama (Unlimited Free)
                  </div>
                  <div className="text-[10px] opacity-55">
                    Use Dell Precision T2000 over home Wi-Fi
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(settings.ollamaEnabled)}
                  onChange={(e) =>
                    updateSetting({
                      ollamaEnabled: e.target.checked,
                      ollamaUrl: ollamaUrlInput.trim(),
                      ollamaModel: ollamaModelInput.trim(),
                    })
                  }
                  className="h-4 w-4 accent-indigo-500"
                />
              </label>

              {settings.ollamaEnabled && (
                <div className="grid grid-cols-3 gap-1.5 pt-1">
                  <input
                    type="text"
                    value={ollamaUrlInput}
                    onChange={(e) => setOllamaUrlInput(e.target.value)}
                    onBlur={() => updateSetting({ ollamaUrl: ollamaUrlInput.trim() })}
                    placeholder="http://192.168.1.92:11434"
                    className={`col-span-2 h-7 rounded-lg border px-2 text-[11px] outline-none ${
                      isDarkUi
                        ? 'border-white/[0.08] bg-white/[0.03] text-slate-100'
                        : 'border-slate-300 bg-white text-slate-900'
                    }`}
                  />
                  <input
                    type="text"
                    value={ollamaModelInput}
                    onChange={(e) => setOllamaModelInput(e.target.value)}
                    onBlur={() => updateSetting({ ollamaModel: ollamaModelInput.trim() })}
                    placeholder="qwen2.5vl:3b"
                    className={`h-7 rounded-lg border px-2 text-[11px] outline-none ${
                      isDarkUi
                        ? 'border-white/[0.08] bg-white/[0.03] text-slate-100'
                        : 'border-slate-300 bg-white text-slate-900'
                    }`}
                  />
                </div>
              )}
            </div>
          </section>

          {/* Stylus & Input */}
          <section className="space-y-2 border-t border-slate-500/15 pt-3.5">
            <div className="flex items-center gap-1.5 font-semibold text-emerald-400">
              <PenTool className="h-3.5 w-3.5" />
              <span>Stylus &amp; Input</span>
            </div>

            <label
              className={`flex cursor-pointer items-center justify-between rounded-xl border p-2.5 ${
                isDarkUi ? 'border-white/[0.07] bg-white/[0.02]' : 'border-slate-200'
              }`}
            >
              <div>
                <div className="font-medium">S Pen Palm Rejection</div>
                <div className="text-[11px] opacity-55">Stylus draws · Fingers pan &amp; zoom</div>
              </div>
              <input
                type="checkbox"
                checked={settings.penOnlyMode}
                onChange={(e) => updateSetting({ penOnlyMode: e.target.checked })}
                className="h-4 w-4 accent-indigo-500"
              />
            </label>

            <label
              className={`flex cursor-pointer items-center justify-between rounded-xl border p-2.5 ${
                isDarkUi ? 'border-white/[0.07] bg-white/[0.02]' : 'border-slate-200'
              }`}
            >
              <div>
                <div className="font-medium">Hold to Snap Shapes</div>
                <div className="text-[11px] opacity-55">Pause 0.45s at stroke end to neaten</div>
              </div>
              <input
                type="checkbox"
                checked={settings.holdToShapeEnabled}
                onChange={(e) => updateSetting({ holdToShapeEnabled: e.target.checked })}
                className="h-4 w-4 accent-indigo-500"
              />
            </label>
          </section>

          {/* Data Backup */}
          <section className="space-y-2 border-t border-slate-500/15 pt-3.5">
            <div className="flex items-center gap-1.5 font-semibold text-amber-400">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Local Backup</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={handleExportBackup}
                className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-slate-500/25 font-medium transition hover:bg-slate-500/10"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export JSON</span>
              </button>

              <button
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-slate-500/25 font-medium transition hover:bg-slate-500/10"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Import JSON</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json"
                onChange={handleImportBackup}
                className="hidden"
              />
            </div>
          </section>

          {statusMsg && (
            <div className="rounded-lg bg-emerald-500/15 px-3 py-2 text-center font-medium text-emerald-300 ring-1 ring-emerald-500/30">
              {statusMsg}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
