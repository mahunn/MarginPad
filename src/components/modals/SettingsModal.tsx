import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Cloud,
  Cpu,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  PenTool,
  PlugZap,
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
  clearMentorAnalysisCache,
  detectKeyProvider,
  FAST_CLAUDE_MODEL_OPTIONS,
  FAST_CLOUD_MODEL_OPTIONS,
  fetchServerMentorStatus,
  getActiveFreeModelName,
  normalizeOllamaUrl,
  resetFreeTierModelCooldowns,
  testGeminiConnection,
  testOllamaConnection,
  type GeminiConnectionResult,
  type OllamaConnectionResult,
  type ServerMentorStatus,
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
  const [claudeBaseUrlInput, setClaudeBaseUrlInput] = useState(
    settings.claudeBaseUrl || 'https://api.mwapi.dev'
  );
  const [showApiKey, setShowApiKey] = useState(false);
  const [isTestingGemini, setIsTestingGemini] = useState(false);
  const [geminiTestResult, setGeminiTestResult] =
    useState<GeminiConnectionResult | null>(null);
  const [serverStatus, setServerStatus] = useState<ServerMentorStatus | null>(null);
  const [ollamaUrlInput, setOllamaUrlInput] = useState(
    settings.ollamaUrl || 'http://192.168.1.92:11434'
  );
  const [ollamaModelInput, setOllamaModelInput] = useState(
    settings.ollamaModel || 'qwen2.5vl:3b'
  );
  const [isTestingOllama, setIsTestingOllama] = useState(false);
  const [ollamaTestResult, setOllamaTestResult] =
    useState<OllamaConnectionResult | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [, setRefreshTick] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setApiKeyInput(settings.geminiApiKey);
    setClaudeBaseUrlInput(settings.claudeBaseUrl || 'https://api.mwapi.dev');
    setOllamaUrlInput(settings.ollamaUrl || 'http://192.168.1.92:11434');
    setOllamaModelInput(settings.ollamaModel || 'qwen2.5vl:3b');
    fetchServerMentorStatus().then((st) => setServerStatus(st));
  }, [
    isOpen,
    settings.geminiApiKey,
    settings.claudeBaseUrl,
    settings.ollamaUrl,
    settings.ollamaModel,
  ]);

  if (!isOpen) return null;

  const activeProvider: 'anthropic' | 'gemini' | null =
    detectKeyProvider(apiKeyInput) ?? serverStatus?.provider ?? null;
  const isAnthropicActive = activeProvider === 'anthropic';
  const modelOptions = isAnthropicActive
    ? FAST_CLAUDE_MODEL_OPTIONS
    : FAST_CLOUD_MODEL_OPTIONS;
  const effectivePreferredModel = isAnthropicActive
    ? settings.preferredModel?.startsWith('claude-')
      ? settings.preferredModel
      : 'claude-haiku-4-5-20251001'
    : settings.preferredModel && !settings.preferredModel.startsWith('claude-')
      ? settings.preferredModel
      : 'gemini-2.5-flash';

  const updateSetting = async (patch: Partial<AppSettings>) => {
    await db.settings.update('singleton', patch);
    if (
      'geminiApiKey' in patch ||
      'claudeBaseUrl' in patch ||
      'preferredModel' in patch ||
      'useServerProxy' in patch ||
      'ollamaEnabled' in patch ||
      'ollamaUrl' in patch ||
      'ollamaModel' in patch
    ) {
      clearMentorAnalysisCache();
    }
  };

  const notify = (msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(null), 2600);
  };

  const handleSaveKey = async () => {
    const cleanKey = apiKeyInput.trim();
    const cleanBaseUrl = claudeBaseUrlInput.trim() || 'https://api.mwapi.dev';
    const resolvedProvider =
      detectKeyProvider(cleanKey) ?? serverStatus?.provider ?? 'anthropic';
    const nextModel =
      resolvedProvider === 'anthropic'
        ? settings.preferredModel?.startsWith('claude-')
          ? settings.preferredModel
          : 'claude-haiku-4-5-20251001'
        : settings.preferredModel && !settings.preferredModel.startsWith('claude-')
          ? settings.preferredModel
          : 'gemini-2.5-flash';

    await updateSetting({
      geminiApiKey: cleanKey,
      claudeBaseUrl: cleanBaseUrl,
      preferredModel: nextModel,
      ...(cleanKey || serverStatus?.configured ? { ollamaEnabled: false } : {}),
    });
    resetFreeTierModelCooldowns();
    setRefreshTick((t) => t + 1);
    notify(
      cleanKey
        ? resolvedProvider === 'anthropic'
          ? 'Claude API key saved locally.'
          : 'Gemini API key saved locally.'
        : serverStatus?.configured
          ? 'Using server .env key automatically.'
          : 'API key cleared.'
    );
  };

  const handleTestGemini = async () => {
    const cleanKey = apiKeyInput.trim();
    const cleanBaseUrl = claudeBaseUrlInput.trim() || 'https://api.mwapi.dev';
    if (cleanKey !== settings.geminiApiKey || cleanBaseUrl !== settings.claudeBaseUrl) {
      await updateSetting({
        geminiApiKey: cleanKey,
        claudeBaseUrl: cleanBaseUrl,
        ollamaEnabled: false,
      });
    }
    setIsTestingGemini(true);
    try {
      const result = await testGeminiConnection(
        cleanKey,
        effectivePreferredModel,
        cleanBaseUrl
      );
      setGeminiTestResult(result);
      if (result.ok && result.activeModel) {
        await updateSetting({
          geminiApiKey: cleanKey,
          claudeBaseUrl: cleanBaseUrl,
          preferredModel: result.activeModel,
          ollamaEnabled: false,
        });
        resetFreeTierModelCooldowns();
        setRefreshTick((t) => t + 1);
      }
    } finally {
      setIsTestingGemini(false);
    }
  };

  const handleSaveOllama = async (silent = false) => {
    const cleanUrl = normalizeOllamaUrl(ollamaUrlInput);
    const cleanModel = ollamaModelInput.trim() || 'qwen2.5vl:3b';
    setOllamaUrlInput(cleanUrl);
    setOllamaModelInput(cleanModel);
    await updateSetting({
      ollamaUrl: cleanUrl,
      ollamaModel: cleanModel,
    });
    if (!silent) {
      notify('Local Ollama settings saved.');
    }
  };

  const handleTestOllama = async () => {
    const cleanUrl = normalizeOllamaUrl(ollamaUrlInput);
    const cleanModel = ollamaModelInput.trim() || 'qwen2.5vl:3b';
    setOllamaUrlInput(cleanUrl);
    setOllamaModelInput(cleanModel);
    await updateSetting({
      ollamaUrl: cleanUrl,
      ollamaModel: cleanModel,
    });
    setIsTestingOllama(true);
    try {
      const result = await testOllamaConnection(cleanUrl, cleanModel);
      setOllamaTestResult(result);
    } finally {
      setIsTestingOllama(false);
    }
  };

  const handleResetCooldowns = () => {
    resetFreeTierModelCooldowns();
    clearMentorAnalysisCache();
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
          {/* AI Engine Mode Selector */}
          <section className="space-y-2.5">
            <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-500/15 p-1">
              <button
                type="button"
                onClick={() => {
                  updateSetting({ ollamaEnabled: false });
                  notify('Switched to Fast Cloud AI.');
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-[11px] font-semibold transition ${
                  !settings.ollamaEnabled
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'opacity-65 hover:opacity-100'
                }`}
              >
                <Cloud className="h-3.5 w-3.5" />
                <span>Cloud AI (Fast)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  updateSetting({
                    ollamaEnabled: true,
                    ollamaUrl: normalizeOllamaUrl(ollamaUrlInput),
                    ollamaModel: ollamaModelInput.trim() || 'qwen2.5vl:3b',
                  });
                  notify('Switched to Local Wi-Fi Ollama.');
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-[11px] font-semibold transition ${
                  settings.ollamaEnabled
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'opacity-65 hover:opacity-100'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" />
                <span>Local Ollama ($0)</span>
              </button>
            </div>

            {!settings.ollamaEnabled && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 font-semibold text-indigo-400">
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>
                      {isAnthropicActive
                        ? 'Claude API Key (MWAPI)'
                        : 'Claude / Gemini API Key'}
                    </span>
                  </span>
                  <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                    {apiKeyInput.trim()
                      ? isAnthropicActive
                        ? 'Claude Ready'
                        : 'Gemini Ready'
                      : serverStatus?.configured
                        ? `Server .env ${serverStatus.provider === 'anthropic' ? 'Claude' : 'Gemini'} Active`
                        : 'Fastest Response'}
                  </span>
                </div>

                <div className="flex gap-1.5">
                  <div className="relative flex flex-1">
                    <input
                      type={showApiKey ? 'text' : 'password'}
                      value={apiKeyInput}
                      onChange={(e) => {
                        setApiKeyInput(e.target.value);
                        setGeminiTestResult(null);
                      }}
                      placeholder={
                        serverStatus?.configured
                          ? 'Using server .env key (or paste sk-... / AIzaSy... override)'
                          : 'sk-... (Claude/MWAPI) or AIzaSy... (Gemini)'
                      }
                      className={`h-8 w-full rounded-lg border pr-8 pl-2.5 text-xs outline-none ${
                        isDarkUi
                          ? 'border-white/[0.08] bg-white/[0.03] text-slate-100 focus:border-indigo-500'
                          : 'border-slate-300 bg-slate-50 text-slate-900 focus:border-indigo-500'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((v) => !v)}
                      title={showApiKey ? 'Hide key' : 'Show key'}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 opacity-55 hover:opacity-100"
                    >
                      {showApiKey ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={handleTestGemini}
                    disabled={isTestingGemini}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-500/25 px-2.5 font-medium transition hover:bg-slate-500/15 disabled:opacity-50"
                  >
                    <PlugZap className="h-3.5 w-3.5 text-indigo-400" />
                    <span>{isTestingGemini ? '...' : 'Test'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveKey}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-indigo-600 px-3 font-medium text-white transition hover:bg-indigo-500"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>Save</span>
                  </button>
                </div>

                {isAnthropicActive && (
                  <input
                    type="text"
                    value={claudeBaseUrlInput}
                    onChange={(e) => setClaudeBaseUrlInput(e.target.value)}
                    onBlur={() =>
                      updateSetting({
                        claudeBaseUrl: claudeBaseUrlInput.trim() || 'https://api.mwapi.dev',
                      })
                    }
                    placeholder="https://api.mwapi.dev"
                    className={`h-7 w-full rounded-lg border px-2.5 text-[11px] outline-none ${
                      isDarkUi
                        ? 'border-white/[0.08] bg-white/[0.03] text-slate-200 focus:border-indigo-500'
                        : 'border-slate-300 bg-slate-50 text-slate-900 focus:border-indigo-500'
                    }`}
                  />
                )}

                {geminiTestResult && (
                  <div
                    className={`rounded-lg border px-2.5 py-1.5 text-[10px] font-medium ${
                      geminiTestResult.ok
                        ? isDarkUi
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                          : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700'
                        : isDarkUi
                          ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                          : 'border-rose-500/30 bg-rose-500/10 text-rose-700'
                    }`}
                  >
                    {geminiTestResult.message}
                  </div>
                )}

                <div
                  className={`space-y-2 rounded-xl border p-2.5 ${
                    isDarkUi
                      ? 'border-white/[0.07] bg-white/[0.02]'
                      : 'border-slate-200 bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-medium">
                        Active Model:{' '}
                        <code className="text-indigo-400">
                          {getActiveFreeModelName(effectivePreferredModel, activeProvider)}
                        </code>
                      </div>
                      <div className="mt-0.5 text-[10px] opacity-55">
                        {isAnthropicActive
                          ? 'Auto-failover across Claude Haiku 4.5, Sonnet 4.6 & Opus 4.6.'
                          : 'Direct single-shot Flash inference with auto-rotation fallback.'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleResetCooldowns}
                      title="Reset model cooldowns"
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-slate-500/25 px-2 text-[11px] opacity-75 hover:bg-slate-500/15 hover:opacity-100"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Reset</span>
                    </button>
                  </div>

                  <select
                    value={effectivePreferredModel}
                    onChange={(e) => {
                      updateSetting({ preferredModel: e.target.value });
                      resetFreeTierModelCooldowns();
                      setRefreshTick((t) => t + 1);
                      notify(`Preferred model: ${e.target.value}`);
                    }}
                    className={`h-7 w-full rounded-lg border px-2 text-[11px] outline-none ${
                      isDarkUi
                        ? 'border-white/[0.08] bg-[#131929] text-slate-100 focus:border-indigo-500'
                        : 'border-slate-300 bg-white text-slate-900 focus:border-indigo-500'
                    }`}
                  >
                    {modelOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                    {effectivePreferredModel &&
                      !modelOptions.some((opt) => opt.id === effectivePreferredModel) && (
                        <option value={effectivePreferredModel}>
                          {effectivePreferredModel}
                        </option>
                      )}
                  </select>
                </div>
              </div>
            )}

            {/* Local PC Wi-Fi Ollama Section */}
            {settings.ollamaEnabled && (
              <div
                className={`space-y-2 rounded-xl border p-2.5 ${
                  isDarkUi
                    ? 'border-white/[0.07] bg-white/[0.02]'
                    : 'border-slate-200 bg-slate-50'
                }`}
              >
                <div>
                  <div className="text-[11px] font-semibold">
                    Local Wi-Fi Ollama (Unlimited Free)
                  </div>
                  <div className="text-[10px] opacity-55">
                    Runs on your PC over Wi-Fi or localhost (slower than Gemini API)
                  </div>
                </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <input
                      type="text"
                      value={ollamaUrlInput}
                      onChange={(e) => {
                        setOllamaUrlInput(e.target.value);
                        setOllamaTestResult(null);
                      }}
                      onBlur={() => handleSaveOllama(true)}
                      placeholder="http://192.168.1.92:11434"
                      className={`col-span-2 h-7 rounded-lg border px-2 text-[11px] outline-none ${
                        isDarkUi
                          ? 'border-white/[0.08] bg-white/[0.03] text-slate-100 focus:border-indigo-500'
                          : 'border-slate-300 bg-white text-slate-900 focus:border-indigo-500'
                      }`}
                    />
                    <input
                      type="text"
                      value={ollamaModelInput}
                      onChange={(e) => {
                        setOllamaModelInput(e.target.value);
                        setOllamaTestResult(null);
                      }}
                      onBlur={() => handleSaveOllama(true)}
                      placeholder="qwen2.5vl:3b"
                      className={`h-7 rounded-lg border px-2 text-[11px] outline-none ${
                        isDarkUi
                          ? 'border-white/[0.08] bg-white/[0.03] text-slate-100 focus:border-indigo-500'
                          : 'border-slate-300 bg-white text-slate-900 focus:border-indigo-500'
                      }`}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={handleTestOllama}
                      disabled={isTestingOllama}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-500/25 px-2.5 text-[11px] font-medium transition hover:bg-slate-500/15 disabled:opacity-50"
                    >
                      <PlugZap className="h-3 w-3 text-indigo-400" />
                      <span>{isTestingOllama ? 'Testing...' : 'Test Connection'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleSaveOllama(false)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 text-[11px] font-medium text-white transition hover:bg-indigo-500"
                    >
                      <Check className="h-3 w-3" />
                      <span>Save Local</span>
                    </button>
                  </div>

                  {ollamaTestResult && (
                    <div
                      className={`rounded-lg border px-2.5 py-2 text-[10px] leading-relaxed ${
                        ollamaTestResult.ok && ollamaTestResult.hasTargetModel
                          ? isDarkUi
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                            : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700'
                          : ollamaTestResult.ok
                            ? isDarkUi
                              ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                              : 'border-amber-500/30 bg-amber-500/10 text-amber-800'
                            : isDarkUi
                              ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                              : 'border-rose-500/30 bg-rose-500/10 text-rose-700'
                      }`}
                    >
                      <div className="font-medium">{ollamaTestResult.message}</div>
                      {ollamaTestResult.models.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {ollamaTestResult.models.slice(0, 6).map((m) => {
                            const selected = ollamaModelInput.trim() === m;
                            return (
                              <button
                                key={m}
                                type="button"
                                onClick={() => {
                                  setOllamaModelInput(m);
                                  updateSetting({ ollamaModel: m });
                                  setOllamaTestResult((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          hasTargetModel: true,
                                          message: `Connected (${prev.baseUrl}) · ${m} ready`,
                                        }
                                      : prev
                                  );
                                  notify(`Selected Ollama model: ${m}`);
                                }}
                                className={`rounded px-1.5 py-0.5 text-[10px] transition ${
                                  selected
                                    ? 'bg-indigo-600 text-white'
                                    : 'bg-slate-500/20 hover:bg-slate-500/35'
                                }`}
                              >
                                {m}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
              </div>
            )}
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
