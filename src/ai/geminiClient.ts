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
  'gemini-4-hydrogen',
  'gemini-4-carbon',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-flash-latest',
  'gemini-flash-lite-latest',
  'gemma-4-31b-it',
  'gemma-4-26b-a4b-it',
] as const;

const COOLDOWN_STORAGE_KEY = 'notepad_ai_free_model_cooldowns_v1';
let lastActiveFreeModel: string = FREE_TIER_MODEL_WATERFALL[0];

export function getActiveFreeModelName(): string {
  const cooldowns = loadModelCooldowns();
  const now = Date.now();
  for (const model of FREE_TIER_MODEL_WATERFALL) {
    if (!cooldowns[model] || cooldowns[model] <= now) {
      return model;
    }
  }
  return lastActiveFreeModel;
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

const snapshotAnalysisCache = new Map<string, MentorAnalysisResult>();

function getSnapshotCacheKey(snapshot: ClusteredSnapshot): string {
  const clusterPart = snapshot.clusters
    .map((c) => `${c.stepId}:${c.strokeIds.join(',')}:${c.bbox.map((n) => Math.round(n)).join(',')}`)
    .join('|');
  return `${clusterPart}::ctx=${snapshot.nearbyTextContext}`;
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
        },
  });

  return cleanJsonOutput(response.text ?? '{}');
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

  // 1. Direct BYOK call when user has saved their own Google AI Studio key locally
  if (trimmedKey) {
    const ai = new GoogleGenAI({ apiKey: trimmedKey, apiVersion: 'v1beta' });
    if (params.model.startsWith('gemma-')) {
      return await callViaGenerateContent({
        ai,
        model: params.model,
        systemInstruction: params.systemInstruction,
        input: params.input,
        schema: params.schema,
      });
    }

    try {
      const interaction = await ai.interactions.create({
        model: params.model as any,
        system_instruction: params.systemInstruction,
        input: params.input as any,
        response_format: params.responseFormat as any,
        store: false,
      });
      return cleanJsonOutput(interaction.output_text ?? '{}');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      // If interactions endpoint isn't supported for this model but it's not a 429 quota error, fallback to generateContent
      if (!/429|rate limit|quota|resource_exhausted|api_key_invalid|invalid api key/i.test(msg)) {
        return await callViaGenerateContent({
          ai,
          model: params.model,
          systemInstruction: params.systemInstruction,
          input: params.input,
          schema: params.schema,
        });
      }
      throw err;
    }
  }

  // 2. Otherwise call the /api/mentor serverless proxy (Vite dev middleware or Cloudflare Pages Function)
  let resp: Response;
  try {
    resp = await fetch('/api/mentor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: params.model,
        systemInstruction: params.systemInstruction,
        input: params.input,
        responseFormat: params.responseFormat,
      }),
    });
  } catch {
    throw new Error('NO_API_KEY');
  }

  if (!resp.ok) {
    const errPayload = await resp.json().catch(() => ({}));
    const code = errPayload?.error || `HTTP_${resp.status}`;
    throw new Error(
      code === 'NO_SERVER_KEY' || resp.status === 404 || resp.status === 405
        ? 'NO_API_KEY'
        : errPayload?.message || code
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
  const baseUrl = (params.settings.ollamaUrl || 'http://192.168.1.92:11434')
    .trim()
    .replace(/\/+$/, '');
  const model = (params.settings.ollamaModel || 'qwen2.5vl:3b').trim();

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

  const fullSystem = `You are a math OCR and step checker. Transcribe each badged step ([S1], [S2], ...) into LaTeX in transcribedSteps, check if each step follows algebraically from the previous step, and output JSON.`;

  const resp = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      format: params.schema,
      options: {
        num_ctx: 2048,
        temperature: 0.1,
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
  });

  if (!resp.ok) {
    throw new Error(`Ollama (${baseUrl}) returned HTTP ${resp.status}`);
  }

  const data = (await resp.json()) as { message?: { content?: string } };
  return cleanJsonOutput(data?.message?.content ?? '{}');
}

async function invokeGeminiInteraction(params: {
  settings: AppSettings;
  systemInstruction: string;
  input: unknown;
  schema: Record<string, unknown>;
  onCooldownWait?: (waitSeconds: number) => void;
}): Promise<string> {
  // 0. If Local Wi-Fi Ollama is enabled, try local GPU first (unlimited $0 checks!)
  if (params.settings.ollamaEnabled) {
    try {
      return await callLocalOllama(params);
    } catch (ollamaErr: unknown) {
      if (!params.settings.geminiApiKey.trim()) {
        throw ollamaErr;
      }
    }
  }

  const responseFormat = {
    type: 'text' as const,
    mime_type: 'application/json' as const,
    schema: params.schema,
  };

  // Support comma-separated multiple free Google AI Studio API keys
  const rawKeys = params.settings.geminiApiKey
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  const keyPool = rawKeys.length > 0 ? rawKeys : [''];

  const cooldowns = loadModelCooldowns();
  const now = Date.now();

  // Order models: available free models first (in quality order), followed by any whose short cooldown is closest to expiring
  const availableModels = FREE_TIER_MODEL_WATERFALL.filter(
    (m) => !cooldowns[m] || cooldowns[m] <= now
  );
  const coolingModels = FREE_TIER_MODEL_WATERFALL.filter(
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

        if (msg === 'NO_API_KEY' || /api_key_invalid|invalid api key/i.test(msg)) {
          if (keyPool.length > 1) continue;
          throw err;
        }

        if (keyPool.indexOf(activeKey) < keyPool.length - 1) {
          continue;
        }

        const isZeroFreeTier = /limit:\s*0\b/i.test(msg);
        const isDailyQuotaExhausted =
          /requests per day|per day on free tier|retry in\s+\d+h/i.test(msg);
        const isModelUnavailable = /404|not found|not supported|invalid model/i.test(msg);
        const isMinuteRateLimit = /429|rate limit|quota|resource_exhausted/i.test(msg);

        if (isZeroFreeTier || isModelUnavailable) {
          setModelCooldown(model, 12 * 60 * 60 * 1000);
          break;
        }

        if (isDailyQuotaExhausted) {
          setModelCooldown(model, 4 * 60 * 60 * 1000);
          break;
        }

        if (isMinuteRateLimit) {
          const delayMs = parseRetryDelayMs(msg);
          setModelCooldown(model, delayMs);
          break;
        }

        setModelCooldown(model, 60 * 1000);
        break;
      }
    }
  }

  throw lastError ?? new Error('All Free Tier models are currently cooling down.');
}

export async function analyzeHandwrittenSteps(
  snapshot: ClusteredSnapshot,
  settings: AppSettings,
  pastBlindSpots: MistakePattern[],
  onCooldownWait?: (waitSeconds: number) => void
): Promise<MentorAnalysisResult> {
  const cacheKey = getSnapshotCacheKey(snapshot);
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

    const parsed = JSON.parse(rawJson) as MentorAnalysisResult;
    const rawSteps = Array.isArray(parsed.transcribedSteps) ? parsed.transcribedSteps : [];
    const rawMistakes = Array.isArray(parsed.mistakes) ? parsed.mistakes : [];

    // Normalize stepIds and deduplicate so at most one annotation attaches per step cluster
    const seenStepIds = new Set<string>();
    const normalizedMistakes: DetectedStepMistake[] = [];
    for (const m of rawMistakes) {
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

    const cleanTranscribed = rawSteps.map((s) => ({
      stepId: normalizeStepId(s.stepId),
      latex: s.latex,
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
    snapshotAnalysisCache.set(cacheKey, result);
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
    const parsed = JSON.parse(rawJson);
    return {
      categorySlug: pattern.categorySlug,
      categoryTitle: pattern.title,
      promptLatexOrText: parsed.promptLatexOrText || '\\text{Solve } 3(x - 4) = 15',
      hint: parsed.hint || `Watch out for: ${pattern.title}`,
      answerLatex: parsed.answerLatex || 'x = 9',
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
