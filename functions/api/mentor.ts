import { GoogleGenAI } from '@google/genai';

export interface Env {
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_BASE_URL?: string;
  GEMINI_API_KEY?: string;
}

export const onRequestGet = async (context: {
  env: Env;
}): Promise<Response> => {
  const anthropicKey = context.env.ANTHROPIC_API_KEY?.trim() || '';
  const geminiKey = context.env.GEMINI_API_KEY?.trim() || '';
  const provider = anthropicKey ? 'anthropic' : geminiKey ? 'gemini' : null;
  const baseUrl = (context.env.ANTHROPIC_BASE_URL || 'https://api.mwapi.dev')
    .trim()
    .replace(/\/+$/, '');

  return new Response(
    JSON.stringify({
      configured: Boolean(provider),
      provider,
      baseUrl: provider === 'anthropic' ? baseUrl : null,
      defaultModel:
        provider === 'anthropic' ? 'claude-haiku-4-5-20251001' : 'gemini-2.5-flash',
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
};

/**
 * Cloudflare Pages Function: POST /api/mentor
 * Supports Claude (Anthropic / MWAPI) and Google Gemini keys at $0 hosting cost.
 */
export const onRequestPost = async (context: {
  request: Request;
  env: Env;
}): Promise<Response> => {
  try {
    const body = (await context.request.json()) as {
      apiKey?: string;
      claudeBaseUrl?: string;
      provider?: string;
      model?: string;
      ping?: boolean;
      systemInstruction?: string;
      input?: unknown;
      responseFormat?: {
        type?: string;
        mime_type?: string;
        schema?: Record<string, unknown>;
      };
    };

    const bodyKey = body.apiKey?.trim() || '';
    const envAnthropicKey = context.env.ANTHROPIC_API_KEY?.trim() || '';
    const envGeminiKey = context.env.GEMINI_API_KEY?.trim() || '';
    const apiKey = bodyKey || envAnthropicKey || envGeminiKey;

    if (!apiKey) {
      return new Response(
        JSON.stringify({
          error: 'NO_SERVER_KEY',
          message:
            'No server API key configured. Paste your Claude (sk-...) or Gemini (AIza...) key in Settings, or configure ANTHROPIC_API_KEY / GEMINI_API_KEY.',
        }),
        {
          status: 501,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    const isAnthropic = bodyKey
      ? bodyKey.startsWith('sk-') || body.provider === 'anthropic'
      : Boolean(envAnthropicKey);

    if (isAnthropic) {
      const baseUrl = (
        body.claudeBaseUrl?.trim() ||
        context.env.ANTHROPIC_BASE_URL ||
        'https://api.mwapi.dev'
      )
        .trim()
        .replace(/\/+$/, '');
      const model =
        body.model && body.model.startsWith('claude-')
          ? body.model
          : 'claude-haiku-4-5-20251001';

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
        return new Response(
          JSON.stringify({
            error: errStatus === 429 ? 'RATE_LIMIT' : 'ANTHROPIC_ERROR',
            message: errMsg,
          }),
          { status: errStatus, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const blocks = Array.isArray(data?.content) ? data.content : [];
      const outputText = blocks
        .filter((b: any) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b: any) => b.text)
        .join('\n');

      return new Response(
        JSON.stringify({
          outputText: outputText || '{}',
          model,
          provider: 'anthropic',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const model =
      body.model && !body.model.startsWith('claude-')
        ? body.model
        : 'gemini-2.5-flash';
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
      return new Response(
        JSON.stringify({
          outputText: pingResp.text ?? 'OK',
          model,
          provider: 'gemini',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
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

    return new Response(
      JSON.stringify({
        outputText,
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return new Response(
      JSON.stringify({
        error: 'GEMINI_ERROR',
        message: msg,
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
};
