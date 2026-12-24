const DEFAULT_CLAUDE_BASE_URL = 'https://api.mwapi.dev';
const DEFAULT_CLAUDE_MODEL = 'claude-haiku-4-5-20251001';
const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

function sendJson(res: any, status: number, payload: Record<string, unknown>): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: any): Promise<Record<string, any>> {
  if (req.body && typeof req.body === 'object') {
    return req.body as Record<string, any>;
  }
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body) as Record<string, any>;
  }
  const rawBody = await new Promise<string>((resolve) => {
    let data = '';
    req.on('data', (chunk: unknown) => {
      data += String(chunk);
    });
    req.on('end', () => resolve(data));
  });
  return JSON.parse(rawBody || '{}') as Record<string, any>;
}

export default async function handler(req: any, res: any): Promise<void> {
  try {
    const envAnthropicKey = (process.env.ANTHROPIC_API_KEY || '').trim();
    const envGeminiKey = (process.env.GEMINI_API_KEY || '').trim();
    const envAnthropicBaseUrl = (
      process.env.ANTHROPIC_BASE_URL || DEFAULT_CLAUDE_BASE_URL
    )
      .trim()
      .replace(/\/+$/, '');

    if (req.method === 'GET') {
      const provider = envAnthropicKey ? 'anthropic' : envGeminiKey ? 'gemini' : null;
      sendJson(res, 200, {
        configured: Boolean(provider),
        provider,
        baseUrl: provider === 'anthropic' ? envAnthropicBaseUrl : null,
        defaultModel:
          provider === 'anthropic' ? DEFAULT_CLAUDE_MODEL : DEFAULT_GEMINI_MODEL,
      });
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return;
    }

    const body = await readJsonBody(req);
    const bodyKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const apiKey = bodyKey || envAnthropicKey || envGeminiKey;

    if (!apiKey) {
      sendJson(res, 501, {
        error: 'NO_SERVER_KEY',
        message:
          'No server API key configured. Paste your Claude (sk-...) or Gemini (AIza...) key in Settings, or set ANTHROPIC_API_KEY / GEMINI_API_KEY in Vercel.',
      });
      return;
    }

    const isAnthropic = bodyKey
      ? bodyKey.startsWith('sk-') || body.provider === 'anthropic'
      : Boolean(envAnthropicKey);

    if (isAnthropic) {
      const baseUrl = (
        (typeof body.claudeBaseUrl === 'string' ? body.claudeBaseUrl.trim() : '') ||
        envAnthropicBaseUrl
      ).replace(/\/+$/, '');
      const model =
        typeof body.model === 'string' && body.model.startsWith('claude-')
          ? body.model
          : DEFAULT_CLAUDE_MODEL;

      const content: any[] = [];
      if (body.ping) {
        content.push({ type: 'text', text: 'Reply OK' });
      } else if (Array.isArray(body.input)) {
        for (const item of body.input as any[]) {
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
        content.push({ type: 'text', text: String(body.input ?? '') });
      }

      const schema = body.responseFormat?.schema;
      const systemPrompt = body.ping
        ? 'Reply OK.'
        : `${body.systemInstruction || ''}\n\nRespond ONLY with raw valid JSON (no markdown code fences, no extra prose) matching this JSON schema:\n${JSON.stringify(schema || {})}`;

      const upstreamResp = await fetch(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          Authorization: `Bearer ${apiKey}`,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: body.ping ? 16 : 900,
          temperature: body.ping ? 0 : 0.1,
          system: systemPrompt,
          messages: [{ role: 'user', content }],
        }),
      });

      const data = (await upstreamResp.json().catch(() => null)) as any;
      if (!upstreamResp.ok || data?.error) {
        const errStatus =
          Number(data?.error?.status) || (upstreamResp.ok ? 502 : upstreamResp.status) || 502;
        const errMsg =
          data?.error?.message ||
          data?.message ||
          `Claude upstream returned HTTP ${errStatus}`;
        sendJson(res, errStatus, {
          error: errStatus === 429 ? 'RATE_LIMIT' : 'ANTHROPIC_ERROR',
          message: errMsg,
        });
        return;
      }

      const blocks = Array.isArray(data?.content) ? data.content : [];
      const outputText = blocks
        .filter((b: any) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b: any) => b.text)
        .join('\n');

      sendJson(res, 200, {
        outputText: outputText || '{}',
        model,
        provider: 'anthropic',
      });
      return;
    }

    const { GoogleGenAI } = await import('@google/genai');
    const model =
      typeof body.model === 'string' && !body.model.startsWith('claude-')
        ? body.model
        : DEFAULT_GEMINI_MODEL;
    const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
    const isGemma = model.startsWith('gemma-');

    if (body.ping) {
      const pingResp = await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts: [{ text: 'Reply OK' }] }],
        config: {
          maxOutputTokens: 4,
          temperature: 0,
          ...(model.startsWith('gemini-2.5-flash')
            ? { thinkingConfig: { thinkingBudget: 0 } }
            : {}),
        },
      });
      sendJson(res, 200, {
        outputText: pingResp.text ?? 'OK',
        model,
        provider: 'gemini',
      });
      return;
    }

    const runGenerateContent = async () => {
      const schema = body.responseFormat?.schema;
      const schemaPrompt = `${body.systemInstruction || ''}\n\nIMPORTANT: Respond with ONLY valid JSON matching this JSON schema:\n${JSON.stringify(schema || {})}`;
      const parts: any[] = [];
      if (isGemma) {
        parts.push({ text: schemaPrompt });
      }
      if (Array.isArray(body.input)) {
        for (const item of body.input as any[]) {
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
        parts.push({ text: String(body.input ?? '') });
      }

      const resp = await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts }],
        config: isGemma
          ? { temperature: 0.1 }
          : {
              systemInstruction: body.systemInstruction,
              responseMimeType: 'application/json',
              responseJsonSchema: schema,
              temperature: 0.1,
              ...(model.startsWith('gemini-2.5-flash')
                ? { thinkingConfig: { thinkingBudget: 0 } }
                : {}),
            },
      });
      return resp.text ?? '{}';
    };

    let outputText = '{}';
    if (isGemma) {
      outputText = await runGenerateContent();
    } else {
      try {
        const interaction = await ai.interactions.create({
          model: model as any,
          system_instruction: body.systemInstruction,
          input: body.input as any,
          response_format: body.responseFormat as any,
          store: false,
        });
        outputText = interaction.output_text ?? '{}';
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/429|rate limit|quota|resource_exhausted|api_key_invalid|invalid api key/i.test(msg)) {
          outputText = await runGenerateContent();
        } else {
          throw err;
        }
      }
    }

    sendJson(res, 200, {
      outputText,
      model,
      provider: 'gemini',
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    sendJson(res, 500, { error: 'MENTOR_ERROR', message: msg });
  }
}
