import { GoogleGenAI } from '@google/genai';
import type {
  AppSettings,
  MistakePattern,
  PracticeMeta,
  SubjectDomain,
} from '../db/schema';
import type { ClusteredSnapshot } from '../engine/strokeClustering';
import {
  auditTranscribedStepsWithCAS,
  verifyMistakeWithCAS,
} from './mathVerifier';

export interface DetectedStepMistake {
  stepId: string;
  subject: SubjectDomain;
  categorySlug: string;
  categoryTitle: string;
  wrongExpression: string;
  ghostLatex: string;
  socraticHint: string;
  shortExplanation: string;
}

export interface MentorAnalysisResult {
  transcribedSteps: { stepId: string; latex: string }[];
  hasMistake: boolean;
  mistakes: DetectedStepMistake[];
  usedOfflineDemoFallback?: boolean;
}

export function normalizeStepId(raw: string): string {
  const trimmed = (raw || '').trim();
  const match = trimmed.match(/s(?:tep)?\s*[-_#]?\s*(\d+)/i);
  if (match) {
    return `S${match[1]}`;
  }
  return trimmed.replace(/^\[|\]$/g, '').toUpperCase();
}

const MENTOR_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    transcribedSteps: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          stepId: { type: 'string', description: 'Exact badge ID such as S1, S2, S3.' },
          latex: { type: 'string', description: 'Accurately transcribed LaTeX or text of this step.' },
        },
        required: ['stepId', 'latex'],
      },
    },
    hasMistake: {
      type: 'boolean',
      description: 'True only if there is a genuine mathematical, physical, or logical mistake.',
    },
    mistakes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          stepId: {
            type: 'string',
            description: 'The exact badge ID (e.g. S2) where the mistake first appears.',
          },
          subject: {
            type: 'string',
            enum: ['math', 'physics', 'logic'],
          },
          categorySlug: {
            type: 'string',
            description: 'Short kebab-case tag such as distributive-sign-error or chain-rule.',
          },
          categoryTitle: {
            type: 'string',
            description: 'Short human-readable skill name (2-4 words).',
          },
          wrongExpression: {
            type: 'string',
            description: 'LaTeX of what the user actually wrote in this flawed step.',
          },
          ghostLatex: {
            type: 'string',
            description:
              'Clean corrected LaTeX for ONLY this step (do NOT jump ahead to the final answer of the whole problem!).',
          },
          socraticHint: {
            type: 'string',
            description:
              'One crisp critical-thinking question (max 18 words) nudging the user to spot the error themselves without spoiling.',
          },
          shortExplanation: {
            type: 'string',
            description:
              'Ultra-clean 1-line explanation (max 16 words) of why the Ghost Ink correction fixes that step.',
          },
        },
        required: [
          'stepId',
          'subject',
          'categorySlug',
          'categoryTitle',
          'wrongExpression',
          'ghostLatex',
          'socraticHint',
          'shortExplanation',
        ],
      },
    },
  },
  required: ['transcribedSteps', 'hasMistake', 'mistakes'],
};

const PRACTICE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    promptLatexOrText: {
      type: 'string',
      description: 'A single concise LaTeX problem targeting the blind spot (e.g. "\\\\text{Solve } 3(2x - 5) = 9").',
    },
    hint: {
      type: 'string',
      description: 'Short 1-line reminder of the blind spot to watch out for.',
    },
    answerLatex: {
      type: 'string',
      description: 'Final simplified answer in LaTeX so the user can self-check when finished.',
    },
  },
  required: ['promptLatexOrText', 'hint', 'answerLatex'],
};

export const FREE_TIER_MODEL_WATERFALL = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-flash-latest',
  'gemini-flash-lite-latest',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.7-flash',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
  'gemini-4-carbon',
  'gemma-4-31b-it',
  'gemma-4-26b-a4b-it',
] as const;

export const CLAUDE_MODEL_WATERFALL = [
  'claude-haiku-4-5-20251001',
  'claude-sonnet-4-6',
  'claude-opus-4-6',
] as const;

export const FAST_CLOUD_MODEL_OPTIONS = [
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (Fast & Accurate)' },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite (Ultra Fast)' },
  { id: 'gemini-flash-latest', label: 'Gemini Flash Latest (Auto)' },
  { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
] as const;

export const FAST_CLAUDE_MODEL_OPTIONS = [
  { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5 (Fastest)' },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (Best Math & Vision)' },
  { id: 'claude-opus-4-6', label: 'Claude Opus 4.6 (Deep Reasoning)' },
] as const;

const CLAUDE_DEFAULT_BASE_URL = 'https://api.mwapi.dev';
const COOLDOWN_STORAGE_KEY = 'notepad_ai_free_model_cooldowns_v1';
let lastActiveFreeModel: string = CLAUDE_MODEL_WATERFALL[0];

export function detectKeyProvider(rawKey?: string): 'anthropic' | 'gemini' | null {
  const firstKey = (rawKey || '')
    .split(',')
    .map((k) => k.trim())
    .find(Boolean);
  if (!firstKey) return null;
  return firstKey.startsWith('sk-') ? 'anthropic' : 'gemini';
}

export interface ServerMentorStatus {
  configured: boolean;
  provider: 'anthropic' | 'gemini' | null;
  baseUrl: string | null;
  defaultModel: string;
}

let cachedServerStatus: { value: ServerMentorStatus; fetchedAt: number } | null = null;

export async function fetchServerMentorStatus(force = false): Promise<ServerMentorStatus> {
  const now = Date.now();
  if (!force && cachedServerStatus && now - cachedServerStatus.fetchedAt < 30_000) {
    return cachedServerStatus.value;
  }
  try {
    const resp = await fetchWithTimeout('/api/mentor', { method: 'GET' }, 2500);
    const isJson = resp.headers.get('content-type')?.includes('application/json');
    if (resp.ok && isJson) {
      const data = (await resp.json()) as Partial<ServerMentorStatus>;
      const val: ServerMentorStatus = {
        configured: Boolean(data.configured),
        provider:
          data.provider === 'anthropic' || data.provider === 'gemini'
            ? data.provider
            : null,
        baseUrl: typeof data.baseUrl === 'string' ? data.baseUrl : null,
        defaultModel:
          typeof data.defaultModel === 'string'
            ? data.defaultModel
            : 'claude-haiku-4-5-20251001',
      };
      cachedServerStatus = { value: val, fetchedAt: now };
      return val;
    }
  } catch {
    // ignore in offline/APK context
  }
  const fallback: ServerMentorStatus = {
    configured: false,
    provider: null,
    baseUrl: null,
    defaultModel: 'claude-haiku-4-5-20251001',
  };
  cachedServerStatus = { value: fallback, fetchedAt: now };
  return fallback;
}

function buildModelCandidates(
  preferredModel?: string,
  provider?: 'anthropic' | 'gemini' | null
): string[] {
  const preferred = preferredModel?.trim() || '';
  if (provider === 'anthropic' || (!provider && preferred.startsWith('claude-'))) {
    return preferred.startsWith('claude-')
      ? [preferred, ...CLAUDE_MODEL_WATERFALL.filter((m) => m !== preferred)]
      : [...CLAUDE_MODEL_WATERFALL];
  }
  return preferred && !preferred.startsWith('claude-')
    ? [preferred, ...FREE_TIER_MODEL_WATERFALL.filter((m) => m !== preferred)]
    : [...FREE_TIER_MODEL_WATERFALL];
}

export function getActiveFreeModelName(
  preferredModel?: string,
  provider?: 'anthropic' | 'gemini' | null
): string {
  const cooldowns = loadModelCooldowns();
  const now = Date.now();
  const candidates = buildModelCandidates(preferredModel, provider);
  for (const model of candidates) {
    if (!cooldowns[model] || cooldowns[model] <= now) {
      return model;
    }
  }
  return candidates[0] ?? lastActiveFreeModel;
}

export function resetFreeTierModelCooldowns(): void {
  try {
    localStorage.removeItem(COOLDOWN_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

function loadModelCooldowns(): Record<string, number> {
  try {
    const raw = localStorage.getItem(COOLDOWN_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function setModelCooldown(model: string, durationMs: number): void {
  try {
    const current = loadModelCooldowns();
    current[model] = Date.now() + durationMs;
    localStorage.setItem(COOLDOWN_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // ignore storage errors
  }
}

const OLLAMA_DEFAULT_URL = 'http://192.168.1.92:11434';
const OLLAMA_DEFAULT_MODEL = 'qwen2.5vl:3b';
const OLLAMA_TIMEOUT_MS = 35_000;
const OLLAMA_PING_TIMEOUT_MS = 4_000;
const PROXY_TIMEOUT_MS = 30_000;

export interface GeminiConnectionResult {
  ok: boolean;
  activeModel: string;
  provider?: 'anthropic' | 'gemini';
  latencyMs: number;
  message: string;
}

export interface OllamaConnectionResult {
  ok: boolean;
  baseUrl: string;
  models: string[];
  hasTargetModel: boolean;
  message: string;
}

const snapshotAnalysisCache = new Map<string, MentorAnalysisResult>();

export function clearMentorAnalysisCache(): void {
  snapshotAnalysisCache.clear();
}

function getSnapshotCacheKey(snapshot: ClusteredSnapshot, settings: AppSettings): string {
  const clusterPart = snapshot.clusters
    .map((c) => `${c.stepId}:${c.strokeIds.join(',')}:${c.bbox.map((n) => Math.round(n)).join(',')}`)
    .join('|');
  const trimmedKey = settings.geminiApiKey.trim();
  const keySig = trimmedKey ? `${detectKeyProvider(trimmedKey)}:${trimmedKey.slice(-6)}` : 'server';
  const providerPart = settings.ollamaEnabled
    ? `ollama:${normalizeOllamaUrl(settings.ollamaUrl)}:${(settings.ollamaModel || OLLAMA_DEFAULT_MODEL).trim()}`
    : `cloud:${keySig}:${settings.preferredModel || ''}:${Boolean(settings.useServerProxy)}`;
  return `${providerPart}::${clusterPart}::ctx=${snapshot.nearbyTextContext}`;
}

export function normalizeOllamaUrl(raw?: string): string {
  const trimmed = (raw || OLLAMA_DEFAULT_URL).trim().replace(/\/+$/, '');
  if (!trimmed) return OLLAMA_DEFAULT_URL;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function diagnoseOllamaError(err: unknown, baseUrl: string): Error {
  const isHttpsPage =
    typeof window !== 'undefined' &&
    window.location?.protocol === 'https:' &&
    baseUrl.startsWith('http://');
  if (isHttpsPage) {
    return new Error(
      `HTTPS blocks local HTTP Ollama (${baseUrl}) — open MarginPad locally or tunnel Ollama via HTTPS`
    );
  }
  if (err instanceof DOMException && err.name === 'AbortError') {
    return new Error(`Ollama timed out at ${baseUrl} — check PC wake state or model load`);
  }
  if (err instanceof TypeError) {
    return new Error(
      `Ollama unreachable at ${baseUrl} — check Wi-Fi, Ollama running, and OLLAMA_ORIGINS="*"`
    );
  }
  return err instanceof Error ? err : new Error(String(err));
}

export async function testOllamaConnection(
  rawUrl?: string,
  targetModel?: string
): Promise<OllamaConnectionResult> {
  const baseUrl = normalizeOllamaUrl(rawUrl);
  const desired = (targetModel || OLLAMA_DEFAULT_MODEL).trim();

  try {
    const resp = await fetchWithTimeout(
      `${baseUrl}/api/tags`,
      { method: 'GET' },
      OLLAMA_PING_TIMEOUT_MS
    );
    if (!resp.ok) {
      return {
        ok: false,
        baseUrl,
        models: [],
        hasTargetModel: false,
        message: `Ollama responded with HTTP ${resp.status} at ${baseUrl}`,
      };
    }

    const data = (await resp.json().catch(() => ({}))) as {
      models?: Array<{ name?: string; model?: string }>;
    };
    const models = Array.isArray(data.models)
      ? data.models
          .map((m) => String(m?.name || m?.model || '').trim())
          .filter(Boolean)
      : [];

    const hasTargetModel = Boolean(
      desired &&
        models.some((m) => m === desired || m.startsWith(`${desired}:`))
    );

    if (models.length === 0) {
      return {
        ok: true,
        baseUrl,
        models,
        hasTargetModel: false,
        message: `Connected to ${baseUrl}, but no models are installed (run: ollama pull ${desired || OLLAMA_DEFAULT_MODEL})`,
      };
    }

    return {
      ok: true,
      baseUrl,
      models,
      hasTargetModel,
      message: hasTargetModel
        ? `Connected (${baseUrl}) · ${desired} ready`
        : `Connected (${baseUrl}) · "${desired}" not found (${models.length} model${models.length > 1 ? 's' : ''} installed)`,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      baseUrl,
      models: [],
      hasTargetModel: false,
      message: diagnoseOllamaError(err, baseUrl).message,
    };
  }
}

function parseRetryDelayMs(errMsg: string): number {
  const secMatch = errMsg.match(/retry in\s+(\d+(?:\.\d+)?)\s*s/i);
  if (secMatch) {
    const secs = Math.ceil(parseFloat(secMatch[1]));
    return Math.min(Math.max((secs + 1) * 1000, 3000), 30000);
  }
  return 10000;
}

function cleanJsonOutput(rawText: string): string {
  const trimmed = rawText.trim();
  const withoutFence = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const firstBrace = withoutFence.indexOf('{');
  const lastBrace = withoutFence.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return withoutFence.slice(firstBrace, lastBrace + 1);
  }
  return withoutFence || '{}';
}

function safeParseJsonObject<T extends Record<string, unknown>>(rawJson: string): T | null {
  const cleaned = cleanJsonOutput(rawJson);
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' ? (parsed as T) : null;
  } catch {
    return null;
  }
}

async function callViaGenerateContent(params: {
  ai: GoogleGenAI;
  model: string;
  systemInstruction: string;
  input: unknown;
  schema: Record<string, unknown>;
}): Promise<string> {
  const isGemma = params.model.startsWith('gemma-');
  const schemaInstruction = `${params.systemInstruction}\n\nIMPORTANT: Respond with ONLY valid JSON matching this JSON schema (no markdown fences):\n${JSON.stringify(params.schema)}`;

  const parts: any[] = [];
  if (isGemma) {
    parts.push({ text: schemaInstruction });
  }

  if (Array.isArray(params.input)) {
    for (const item of params.input as any[]) {
      if (item && item.type === 'image') {
        parts.push({
          inlineData: {
            data: item.data,
            mimeType: item.mime_type || 'image/png',
          },
        });
      } else if (item && item.text) {
        parts.push({ text: String(item.text) });
      }
    }
  } else {
    parts.push({ text: String(params.input ?? '') });
  }

  const disableThinking = params.model.startsWith('gemini-2.5-flash');
  const response = await params.ai.models.generateContent({
    model: params.model,
    contents: [{ role: 'user', parts }],
    config: isGemma
      ? { temperature: 0.1 }
      : {
          systemInstruction: params.systemInstruction,
          responseMimeType: 'application/json',
          responseJsonSchema: params.schema,
          temperature: 0.1,
          ...(disableThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
        },
  });

  return cleanJsonOutput(response.text ?? '{}');
}

function normalizeClaudeBaseUrl(raw?: string): string {
  const trimmed = (raw || CLAUDE_DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  if (!trimmed) return CLAUDE_DEFAULT_BASE_URL;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

async function callDirectAnthropic(params: {
  apiKey: string;
  baseUrl?: string;
  model: string;
  systemInstruction: string;
  input: unknown;
  schema: Record<string, unknown>;
  ping?: boolean;
}): Promise<string> {
  const baseUrl = normalizeClaudeBaseUrl(params.baseUrl);
  const content: any[] = [];

  if (params.ping) {
    content.push({ type: 'text', text: 'Reply OK' });
  } else if (Array.isArray(params.input)) {
    for (const item of params.input as any[]) {
      if (item && item.type === 'image' && item.data) {
        content.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: item.mime_type || 'image/png',
            data: item.data,
          },
        });
      } else if (item && item.text) {
        content.push({ type: 'text', text: String(item.text) });
      }
    }
  } else {
    content.push({ type: 'text', text: String(params.input ?? '') });
  }

  const systemPrompt = params.ping
    ? 'Reply OK.'
    : `${params.systemInstruction}\n\nRespond ONLY with raw valid JSON (no markdown code fences, no extra prose) matching this JSON schema:\n${JSON.stringify(params.schema || {})}`;

  let resp: Response;
  try {
    resp = await fetchWithTimeout(
      `${baseUrl}/v1/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': params.apiKey,
          Authorization: `Bearer ${params.apiKey}`,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: params.model,
          max_tokens: params.ping ? 16 : 900,
          temperature: params.ping ? 0 : 0.1,
          system: systemPrompt,
          messages: [{ role: 'user', content }],
        }),
      },
      PROXY_TIMEOUT_MS
    );
  } catch (err: unknown) {
    if (err instanceof TypeError) {
      throw new Error(
        `Browser blocked direct call to ${baseUrl} (CORS) and /api/mentor proxy is unavailable on this deployment.`
      );
    }
    throw err;
  }

  const data = (await resp.json().catch(() => null)) as any;
  if (!resp.ok || data?.error) {
    const status = Number(data?.error?.status) || (resp.ok ? 502 : resp.status) || 502;
    const msg =
      data?.error?.message || data?.message || `Claude HTTP ${status}`;
    throw new Error(`${status}: ${msg}`);
  }

  if (params.ping) return 'OK';
  const blocks = Array.isArray(data?.content) ? data.content : [];
  const text = blocks
    .filter((b: any) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b: any) => b.text)
    .join('\n');
  return cleanJsonOutput(text || '{}');
}

export async function testGeminiConnection(
  rawApiKey: string,
  preferredModel?: string,
  claudeBaseUrl?: string
): Promise<GeminiConnectionResult> {
  const firstKey = rawApiKey
    .split(',')
    .map((k) => k.trim())
    .find(Boolean) || '';

  const serverStatus = !firstKey ? await fetchServerMentorStatus(true) : null;
  const activeProvider: 'anthropic' | 'gemini' | null = firstKey
    ? detectKeyProvider(firstKey)
    : serverStatus?.provider ?? null;

  if (!firstKey && !serverStatus?.configured) {
    return {
      ok: false,
      activeModel: '',
      latencyMs: 0,
      message: 'Paste your Claude (sk-...) or Gemini (AIza...) key first.',
    };
  }

  const candidates = buildModelCandidates(preferredModel, activeProvider).slice(0, 3);
  let lastMsg = 'Unable to reach AI API.';

  // 1. Test Anthropic/MWAPI or Server Proxy via /api/mentor (with direct fallback for sk- keys)
  if (activeProvider === 'anthropic' || !firstKey) {
    for (const model of candidates) {
      const t0 = performance.now();
      try {
        const resp = await fetchWithTimeout(
          '/api/mentor',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...(firstKey ? { apiKey: firstKey } : {}),
              ...(claudeBaseUrl ? { claudeBaseUrl } : {}),
              ...(activeProvider ? { provider: activeProvider } : {}),
              model,
              ping: true,
            }),
          },
          15_000
        );
        const isJsonResp =
          resp.headers.get('content-type')?.includes('application/json') ?? false;
        const payload = isJsonResp
          ? ((await resp.json().catch(() => ({}))) as {
              error?: string;
              message?: string;
              model?: string;
              provider?: 'anthropic' | 'gemini';
            })
          : {};
        if (resp.ok && isJsonResp) {
          const latencyMs = Math.round(performance.now() - t0);
          const resolvedModel = payload.model || model;
          const resolvedProvider = payload.provider || activeProvider || 'anthropic';
          return {
            ok: true,
            activeModel: resolvedModel,
            provider: resolvedProvider,
            latencyMs,
            message: `Connected (${resolvedProvider === 'anthropic' ? 'Claude' : 'Gemini'}) · ${resolvedModel} (${latencyMs}ms)`,
          };
        }
        if ((!isJsonResp || resp.status === 404 || resp.status === 405) && firstKey.startsWith('sk-')) {
          await callDirectAnthropic({
            apiKey: firstKey,
            baseUrl: claudeBaseUrl,
            model,
            systemInstruction: '',
            input: '',
            schema: {},
            ping: true,
          });
          const latencyMs = Math.round(performance.now() - t0);
          return {
            ok: true,
            activeModel: model,
            provider: 'anthropic',
            latencyMs,
            message: `Connected (Claude) · ${model} (${latencyMs}ms)`,
          };
        }
        lastMsg = payload.message || payload.error || `HTTP ${resp.status}`;
        if (/invalid api key|unauthorized|401|api_key_invalid/i.test(lastMsg)) {
          return {
            ok: false,
            activeModel: '',
            provider: activeProvider ?? undefined,
            latencyMs: Math.round(performance.now() - t0),
            message: `Invalid API key: ${lastMsg}`,
          };
        }
      } catch (err: unknown) {
        lastMsg = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      ok: false,
      activeModel: '',
      provider: activeProvider ?? undefined,
      latencyMs: 0,
      message: `API check failed: ${lastMsg.slice(0, 140)}`,
    };
  }

  // 2. Direct Google AI Studio check when an AIza... key is supplied
  const ai = new GoogleGenAI({ apiKey: firstKey, apiVersion: 'v1beta' });
  for (const model of candidates) {
    const t0 = performance.now();
    try {
      const disableThinking = model.startsWith('gemini-2.5-flash');
      await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts: [{ text: 'Reply OK' }] }],
        config: {
          maxOutputTokens: 4,
          temperature: 0,
          ...(disableThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
        },
      });
      const latencyMs = Math.round(performance.now() - t0);
      return {
        ok: true,
        activeModel: model,
        provider: 'gemini',
        latencyMs,
        message: `Connected (Gemini) · ${model} (${latencyMs}ms)`,
      };
    } catch (err: unknown) {
      lastMsg = err instanceof Error ? err.message : String(err);
      if (/api_key_invalid|invalid api key|permission_denied/i.test(lastMsg)) {
        return {
          ok: false,
          activeModel: '',
          provider: 'gemini',
          latencyMs: Math.round(performance.now() - t0),
          message: 'Invalid Gemini API key — verify key in Google AI Studio.',
        };
      }
    }
  }

  return {
    ok: false,
    activeModel: '',
    provider: 'gemini',
    latencyMs: 0,
    message: `Gemini check failed: ${lastMsg.slice(0, 120)}`,
  };
}

async function singleModelCall(params: {
  model: string;
  settings: AppSettings;
  systemInstruction: string;
  input: unknown;
  schema: Record<string, unknown>;
  responseFormat: {
    type: 'text';
    mime_type: 'application/json';
    schema: Record<string, unknown>;
  };
}): Promise<string> {
  const trimmedKey = params.settings.geminiApiKey.trim();

  // 1a. Claude / Anthropic-compatible key (sk-...) — prefer /api/mentor to avoid browser CORS, with direct fallback for APK
  if (trimmedKey.startsWith('sk-')) {
    try {
      const resp = await fetchWithTimeout(
        '/api/mentor',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            apiKey: trimmedKey,
            claudeBaseUrl: params.settings.claudeBaseUrl || CLAUDE_DEFAULT_BASE_URL,
            provider: 'anthropic',
            model: params.model,
            systemInstruction: params.systemInstruction,
            input: params.input,
            responseFormat: params.responseFormat,
          }),
        },
        PROXY_TIMEOUT_MS
      );

      const isJsonResp =
        resp.headers.get('content-type')?.includes('application/json') ?? false;
      if (resp.ok && isJsonResp) {
        const data = (await resp.json()) as { outputText?: string };
        return cleanJsonOutput(data.outputText ?? '{}');
      }

      if (isJsonResp && resp.status !== 404 && resp.status !== 405 && resp.status !== 501) {
        const errPayload = await resp.json().catch(() => ({}));
        throw new Error(
          `${resp.status}: ${errPayload?.message || errPayload?.error || `HTTP_${resp.status}`}`
        );
      }
    } catch (proxyErr: unknown) {
      if (proxyErr instanceof Error && /^\d{3}:/.test(proxyErr.message)) {
        throw proxyErr;
      }
      // Proxy unavailable (e.g. offline static host / Android APK): fall back to direct Anthropic endpoint
    }

    return await callDirectAnthropic({
      apiKey: trimmedKey,
      baseUrl: params.settings.claudeBaseUrl,
      model: params.model,
      systemInstruction: params.systemInstruction,
      input: params.input,
      schema: params.schema,
    });
  }

  // 1b. Direct BYOK call when user has saved their own Google AI Studio key locally
  if (trimmedKey) {
    const ai = new GoogleGenAI({ apiKey: trimmedKey, apiVersion: 'v1beta' });
    try {
      return await callViaGenerateContent({
        ai,
        model: params.model,
        systemInstruction: params.systemInstruction,
        input: params.input,
        schema: params.schema,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        params.model.startsWith('gemini-4-') &&
        !/404|not found|invalid model|429|rate limit|quota|resource_exhausted|api_key_invalid|invalid api key/i.test(msg)
      ) {
        const interaction = await ai.interactions.create({
          model: params.model as any,
          system_instruction: params.systemInstruction,
          input: params.input as any,
          response_format: params.responseFormat as any,
          store: false,
        });
        return cleanJsonOutput(interaction.output_text ?? '{}');
      }
      throw err;
    }
  }

  // 2. Otherwise call the /api/mentor serverless proxy (reads .env ANTHROPIC_API_KEY or GEMINI_API_KEY)
  if (!params.settings.useServerProxy) {
    throw new Error('NO_API_KEY');
  }

  let resp: Response;
  try {
    resp = await fetchWithTimeout(
      '/api/mentor',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(params.settings.claudeBaseUrl
            ? { claudeBaseUrl: params.settings.claudeBaseUrl }
            : {}),
          model: params.model,
          systemInstruction: params.systemInstruction,
          input: params.input,
          responseFormat: params.responseFormat,
        }),
      },
      PROXY_TIMEOUT_MS
    );
  } catch {
    throw new Error('NO_API_KEY');
  }

  if (!resp.ok) {
    const errPayload = await resp.json().catch(() => ({}));
    const code = errPayload?.error || `HTTP_${resp.status}`;
    throw new Error(
      code === 'NO_SERVER_KEY' || resp.status === 404 || resp.status === 405
        ? 'NO_API_KEY'
        : `${resp.status}: ${errPayload?.message || code}`
    );
  }

  const data = (await resp.json()) as { outputText?: string };
  return cleanJsonOutput(data.outputText ?? '{}');
}

async function callLocalOllama(params: {
  settings: AppSettings;
  systemInstruction: string;
  input: unknown;
  schema: Record<string, unknown>;
}): Promise<string> {
  const baseUrl = normalizeOllamaUrl(params.settings.ollamaUrl);
  const model = (params.settings.ollamaModel || OLLAMA_DEFAULT_MODEL).trim();

  let userText = '';
  const images: string[] = [];

  if (Array.isArray(params.input)) {
    for (const item of params.input as any[]) {
      if (item && item.type === 'image' && item.data) {
        images.push(String(item.data));
      } else if (item && item.text) {
        userText += (userText ? '\n' : '') + String(item.text);
      }
    }
  } else {
    userText = String(params.input ?? '');
  }

  const fullSystem = [
    params.systemInstruction.trim(),
    images.length > 0
      ? 'Respond ONLY with valid JSON matching the schema. Transcribe every labeled badge ([S1], [S2], ...) into clean LaTeX in transcribedSteps.'
      : 'Respond ONLY with valid JSON matching the schema.',
  ]
    .filter(Boolean)
    .join('\n\n');

  let resp: Response;
  try {
    resp = await fetchWithTimeout(
      `${baseUrl}/api/chat`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          format: params.schema,
          options: {
            num_ctx: 4096,
            temperature: images.length > 0 ? 0.1 : 0.25,
          },
          messages: [
            { role: 'system', content: fullSystem },
            {
              role: 'user',
              content: userText,
              ...(images.length > 0 ? { images } : {}),
            },
          ],
        }),
      },
      OLLAMA_TIMEOUT_MS
    );
  } catch (err: unknown) {
    throw diagnoseOllamaError(err, baseUrl);
  }

  if (!resp.ok) {
    const errPayload = (await resp.json().catch(() => null)) as { error?: string } | null;
    const detail = errPayload?.error?.trim();
    throw new Error(
      detail
        ? `Ollama (${model}): ${detail}`
        : `Ollama (${baseUrl}) returned HTTP ${resp.status}`
    );
  }

  const data = (await resp.json()) as {
    message?: { content?: string };
    error?: string;
  };
  if (data?.error) {
    throw new Error(`Ollama (${model}): ${data.error}`);
  }
  return cleanJsonOutput(data?.message?.content ?? '{}');
}

async function invokeGeminiInteraction(params: {
  settings: AppSettings;
  systemInstruction: string;
  input: unknown;
  schema: Record<string, unknown>;
  onCooldownWait?: (waitSeconds: number) => void;
}): Promise<string> {
  let ollamaErr: Error | null = null;

  // 0. If Local Wi-Fi Ollama is enabled, try local GPU first (unlimited $0 checks!)
  if (params.settings.ollamaEnabled) {
    try {
      return await callLocalOllama(params);
    } catch (err: unknown) {
      ollamaErr = err instanceof Error ? err : new Error(String(err));
      const hasCloudPath =
        Boolean(params.settings.geminiApiKey.trim()) ||
        Boolean(params.settings.useServerProxy);
      if (!hasCloudPath) {
        throw ollamaErr;
      }
    }
  }

  const responseFormat = {
    type: 'text' as const,
    mime_type: 'application/json' as const,
    schema: params.schema,
  };

  // Support comma-separated multiple API keys (Claude sk-... or Google AIza...)
  const rawKeys = params.settings.geminiApiKey
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  const keyPool = rawKeys.length > 0 ? rawKeys : [''];

  let providerHint: 'anthropic' | 'gemini' | null = detectKeyProvider(keyPool[0]);
  if (!providerHint && params.settings.useServerProxy) {
    const serverStatus = await fetchServerMentorStatus();
    providerHint = serverStatus.provider;
  }

  const cooldowns = loadModelCooldowns();
  const now = Date.now();
  const baseModels = buildModelCandidates(params.settings.preferredModel, providerHint);

  // Order models: available models first (in speed/quality order), followed by any whose short cooldown is closest to expiring
  const availableModels = baseModels.filter(
    (m) => !cooldowns[m] || cooldowns[m] <= now
  );
  const coolingModels = baseModels.filter(
    (m) => cooldowns[m] && cooldowns[m] > now
  ).sort((a, b) => (cooldowns[a] ?? 0) - (cooldowns[b] ?? 0));

  const candidateQueue = [...availableModels, ...coolingModels];
  let lastError: unknown = null;

  for (const model of candidateQueue) {
    for (const activeKey of keyPool) {
      try {
        const output = await singleModelCall({
          model,
          settings: { ...params.settings, geminiApiKey: activeKey },
          systemInstruction: params.systemInstruction,
          input: params.input,
          schema: params.schema,
          responseFormat,
        });
        lastActiveFreeModel = model;
        return output;
      } catch (err: unknown) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);

        if (
          msg === 'NO_API_KEY' ||
          /api_key_invalid|invalid api key|unauthorized|401:/i.test(msg)
        ) {
          if (keyPool.length > 1) continue;
          if (msg === 'NO_API_KEY' && ollamaErr) {
            throw ollamaErr;
          }
          throw err;
        }

        if (keyPool.indexOf(activeKey) < keyPool.length - 1) {
          continue;
        }

        const isClaude = model.startsWith('claude-');
        const isZeroFreeTier = /limit:\s*0\b/i.test(msg);
        const isDailyQuotaExhausted =
          /requests per day|per day on free tier|retry in\s+\d+h/i.test(msg);
        const isModelUnavailable = /404|not found|not supported|invalid model/i.test(msg);
        const isTransientRelayError =
          /429|502|503|rate limit|quota|resource_exhausted|accounts exhausted|upstream provider/i.test(msg);

        if (isZeroFreeTier || isModelUnavailable) {
          setModelCooldown(model, isClaude ? 5 * 60 * 1000 : 12 * 60 * 60 * 1000);
          break;
        }

        if (isDailyQuotaExhausted) {
          setModelCooldown(model, 4 * 60 * 60 * 1000);
          break;
        }

        if (isTransientRelayError) {
          const delayMs = isClaude ? 15_000 : parseRetryDelayMs(msg);
          setModelCooldown(model, delayMs);
          break;
        }

        setModelCooldown(model, isClaude ? 15_000 : 60_000);
        break;
      }
    }
  }

  throw lastError ?? ollamaErr ?? new Error('All Free Tier models are currently cooling down.');
}

export async function analyzeHandwrittenSteps(
  snapshot: ClusteredSnapshot,
  settings: AppSettings,
  pastBlindSpots: MistakePattern[],
  onCooldownWait?: (waitSeconds: number) => void
): Promise<MentorAnalysisResult> {
  const cacheKey = getSnapshotCacheKey(snapshot, settings);
  const cached = snapshotAnalysisCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const blindSpotSummary =
    pastBlindSpots.length > 0
      ? `User's recurring blind spots: ${pastBlindSpots
          .slice(0, 5)
          .map((p) => `${p.title} (${p.categorySlug}, ${p.occurrences}x)`)
          .join('; ')}. Reuse matching categorySlug if the same mistake recurs.`
      : 'No prior blind spots logged yet.';

  const systemInstruction = `You are MarginPad's Socratic Math, Physics & Logic Mentor.
Examine the cropped image of the user's handwritten work. Each horizontal line/step has an indigo badge on the left ([S1], [S2], ...) connected to its dashed bounding box.
Rules:
1. Transcribe every badged step accurately into clean LaTeX using exact stepId values ("S1", "S2", ...).
2. Verify whether each step follows validly from the preceding step (and any problem prompt context).
3. Accept all algebraically valid rearrangements (such as dividing both sides by a common factor, reordering terms, or combining steps). ONLY flag genuine mathematical, physical, or logical errors.
4. Never flag unfinished work in progress if valid so far, and never solve the entire remaining problem.
5. For ghostLatex, provide ONLY the corrected version of that specific flawed step so it renders cleanly beside the user's step.
6. If a step causes cascading downstream numbers, flag ONLY the root step where the mistake first occurred.
7. Keep socraticHint (critical-thinking question) and shortExplanation under 18 words each.
${blindSpotSummary}`;

  const promptText = [
    `Labeled step IDs in image: ${snapshot.clusters.map((c) => c.stepId).join(', ')}.`,
    snapshot.nearbyTextContext ? `Nearby note context:\n${snapshot.nearbyTextContext}` : '',
    'Inspect the steps and return JSON matching the schema.',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const rawJson = await invokeGeminiInteraction({
      settings,
      systemInstruction,
      input: [
        { type: 'text', text: promptText },
        {
          type: 'image',
          data: snapshot.base64Png,
          mime_type: 'image/png',
        },
      ],
      schema: MENTOR_RESPONSE_SCHEMA,
      onCooldownWait,
    });

    const parsed = safeParseJsonObject<Partial<MentorAnalysisResult> & Record<string, unknown>>(rawJson);
    if (!parsed) {
      throw new Error('Mentor returned unreadable JSON — try checking again');
    }

    const rawSteps = Array.isArray(parsed.transcribedSteps) ? parsed.transcribedSteps : [];
    const rawMistakes = Array.isArray(parsed.mistakes) ? parsed.mistakes : [];

    // Normalize stepIds and deduplicate so at most one annotation attaches per step cluster
    const seenStepIds = new Set<string>();
    const normalizedMistakes: DetectedStepMistake[] = [];
    for (const m of rawMistakes) {
      if (!m || typeof m.wrongExpression !== 'string' || typeof m.ghostLatex !== 'string') {
        continue;
      }
      const cleanStepId = normalizeStepId(m.stepId);
      if (seenStepIds.has(cleanStepId)) continue;

      // Verify whether the model's proposed ghostLatex is actually different from wrongExpression
      const casCheck = await verifyMistakeWithCAS(m.wrongExpression, m.ghostLatex);
      if (casCheck.checkedByCAS && !casCheck.verifiedDistinct) {
        // The vision model echoed the wrong expression as the fix; let CAS compute the true fix below
        continue;
      }

      seenStepIds.add(cleanStepId);
      normalizedMistakes.push({
        ...m,
        stepId: cleanStepId,
      });
    }

    const cleanTranscribed = rawSteps
      .filter((s) => s && typeof s.latex === 'string' && s.latex.trim().length > 0)
      .map((s) => ({
        stepId: normalizeStepId(s.stepId),
        latex: s.latex.trim(),
      }));

    // Hybrid Vision + Symbolic CAS Audit:
    // If the vision model transcribed the steps (e.g. qwen2.5vl:3b OCR) but missed the algebraic error
    // or echoed the same expression for ghostLatex, run CortexJS CAS across the transcribed steps!
    if (normalizedMistakes.length === 0 && cleanTranscribed.length >= 2) {
      const casAudit = await auditTranscribedStepsWithCAS(cleanTranscribed);
      if (casAudit) {
        normalizedMistakes.push({
          stepId: casAudit.stepId,
          subject: 'math',
          categorySlug: casAudit.categorySlug,
          categoryTitle: casAudit.categoryTitle,
          wrongExpression: casAudit.wrongExpression,
          ghostLatex: casAudit.ghostLatex,
          socraticHint: casAudit.socraticHint,
          shortExplanation: casAudit.shortExplanation,
        });
      }
    }

    // Fallback if a small local model failed to OCR the untouched starter demo equation
    if (normalizedMistakes.length === 0 && snapshot.hasUntouchedStarterFlaw && snapshot.clusters.length >= 2) {
      const flawedCluster =
        snapshot.clusters.find((c) =>
          c.strokeIds.some((id) => id.startsWith('stk_demo_flaw'))
        ) ?? snapshot.clusters[1];
      normalizedMistakes.push({
        stepId: flawedCluster.stepId,
        subject: 'math',
        categorySlug: 'distributive-property',
        categoryTitle: 'Distributive Multiplication',
        wrongExpression: '2x - 3 = 10',
        ghostLatex: '2x - 6 = 10',
        socraticHint:
          'When multiplying (x - 3) by 2, did both terms inside the brackets get multiplied?',
        shortExplanation: 'Multiply both x and -3 by 2 -> 2x - 6 = 10.',
      });
    }

    const result: MentorAnalysisResult = {
      transcribedSteps: cleanTranscribed,
      hasMistake: normalizedMistakes.length > 0,
      mistakes: normalizedMistakes,
    };
    if (cleanTranscribed.length > 0 || normalizedMistakes.length > 0) {
      snapshotAnalysisCache.set(cacheKey, result);
    }
    return result;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const isStarterDemoNote = snapshot.clusters.some((c) =>
      c.strokeIds.some((id) => id.startsWith('stk_demo'))
    );

    if (msg === 'NO_API_KEY' && (snapshot.hasUntouchedStarterFlaw || isStarterDemoNote)) {
      if (snapshot.hasUntouchedStarterFlaw && snapshot.clusters.length >= 2) {
        // Find the specific cluster containing the starter demo flaw (or fallback to cluster 2)
        const flawedCluster =
          snapshot.clusters.find((c) =>
            c.strokeIds.some((id) => id.startsWith('stk_demo_flaw'))
          ) ?? snapshot.clusters[1];

        return {
          transcribedSteps: [
            { stepId: snapshot.clusters[0].stepId, latex: '2(x - 3) = 10' },
            { stepId: flawedCluster.stepId, latex: '2x - 3 = 10' },
          ],
          hasMistake: true,
          usedOfflineDemoFallback: true,
          mistakes: [
            {
              stepId: flawedCluster.stepId,
              subject: 'math',
              categorySlug: 'distributive-property',
              categoryTitle: 'Distributive Multiplication',
              wrongExpression: '2x - 3 = 10',
              ghostLatex: '2x - 6 = 10',
              socraticHint:
                'When multiplying (x - 3) by 2, did both terms inside the brackets get multiplied?',
              shortExplanation:
                'Multiply both x and -3 by 2 -> 2x - 6 = 10 (Add Gemini API key in Settings for live vision!).',
            },
          ],
        };
      }

      // User erased the flawed '3' in the starter demo note! Acknowledge the fix cleanly.
      return {
        transcribedSteps: snapshot.clusters.map((c, idx) => ({
          stepId: c.stepId,
          latex: idx === 0 ? '2(x - 3) = 10' : '2x - 6 = 10',
        })),
        hasMistake: false,
        usedOfflineDemoFallback: true,
        mistakes: [],
      };
    }
    throw err;
  }
}

export async function generateSimilarPracticeProblem(
  pattern: MistakePattern,
  settings: AppSettings
): Promise<PracticeMeta> {
  const latestExample = pattern.examples[0];
  const systemInstruction = `Create ONE fresh, concise ${pattern.subject} practice problem targeting the user's specific blind spot: "${pattern.title}" (${pattern.categorySlug}). Keep numbers clean and solvable by hand in 3-4 lines.`;

  try {
    const rawJson = await invokeGeminiInteraction({
      settings,
      systemInstruction,
      input: `Blind spot: ${pattern.title}. Past mistake example: wrote "${latestExample?.wrongExpr ?? ''}" instead of "${latestExample?.rightLatex ?? ''}". Generate 1 similar practice problem.`,
      schema: PRACTICE_RESPONSE_SCHEMA,
    });
    const parsed = safeParseJsonObject<Partial<PracticeMeta> & Record<string, unknown>>(rawJson);
    return {
      categorySlug: pattern.categorySlug,
      categoryTitle: pattern.title,
      promptLatexOrText: parsed?.promptLatexOrText || '\\text{Solve } 3(x - 4) = 15',
      hint: parsed?.hint || `Watch out for: ${pattern.title}`,
      answerLatex: parsed?.answerLatex || 'x = 9',
    };
  } catch {
    // Clean offline fallback practice generator so 1-tap practice always works at $0
    return {
      categorySlug: pattern.categorySlug,
      categoryTitle: pattern.title,
      promptLatexOrText: '\\text{Solve for } x:\\quad 3(2x - 4) - (x - 5) = 13',
      hint: `Carefully apply ${pattern.title.toLowerCase()} on every bracketed term.`,
      answerLatex: '5x - 7 = 13 \\implies x = 4',
    };
  }
}
