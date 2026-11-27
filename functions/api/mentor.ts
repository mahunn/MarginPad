import { GoogleGenAI } from '@google/genai';

export interface Env {
  GEMINI_API_KEY?: string;
}

/**
 * Cloudflare Pages Function: POST /api/mentor
 * Protects your Google AI Pro $10/month credited GEMINI_API_KEY on the edge at $0 hosting cost.
 */
export const onRequestPost = async (context: {
  request: Request;
  env: Env;
}): Promise<Response> => {
  try {
    const body = (await context.request.json()) as {
      apiKey?: string;
      model?: string;
      systemInstruction?: string;
      input?: unknown;
      responseFormat?: {
        type?: string;
        mime_type?: string;
        schema?: Record<string, unknown>;
      };
    };

    const apiKey = body.apiKey || context.env.GEMINI_API_KEY;
    if (!apiKey) {
      return new Response(
        JSON.stringify({
          error: 'NO_SERVER_KEY',
          message:
            'No server GEMINI_API_KEY configured. Paste your Google AI Studio key in Settings (BYOK) or configure GEMINI_API_KEY in Cloudflare Pages.',
        }),
        {
          status: 501,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    const model = body.model || 'gemini-4-hydrogen';
    const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
    const isGemma = model.startsWith('gemma-');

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
