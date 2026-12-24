import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

function localMentorApiPlugin(env: Record<string, string>): Plugin {
  const envAnthropicKey = (env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY || '').trim();
  const envAnthropicBaseUrl = (
    env.ANTHROPIC_BASE_URL ||
    process.env.ANTHROPIC_BASE_URL ||
    'https://api.mwapi.dev'
  )
    .trim()
    .replace(/\/+$/, '');
  const envGeminiKey = (env.GEMINI_API_KEY || process.env.GEMINI_API_KEY || '').trim();

  return {
    name: 'local-gemini-mentor-proxy',
    configureServer(server) {
      server.middlewares.use('/api/spen-debug', (req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          console.log('[SPEN-DEBUG]', body);
          res.statusCode = 200;
          res.end('ok');
        });
      });

      server.middlewares.use('/api/mentor', async (req, res) => {
        if (req.method === 'GET') {
          const provider = envAnthropicKey ? 'anthropic' : envGeminiKey ? 'gemini' : null;
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              configured: Boolean(provider),
              provider,
              baseUrl: provider === 'anthropic' ? envAnthropicBaseUrl : null,
              defaultModel:
                provider === 'anthropic' ? 'claude-haiku-4-5-20251001' : 'gemini-2.5-flash',
            })
          );
          return;
        }

        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method Not Allowed' }));
          return;
        }

        let rawBody = '';
        req.on('data', (chunk) => {
          rawBody += chunk;
        });

        req.on('end', async () => {
          try {
            const body = JSON.parse(rawBody || '{}');
            const bodyKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
            const apiKey = bodyKey || envAnthropicKey || envGeminiKey;
            if (!apiKey) {
              res.statusCode = 501;
              res.setHeader('Content-Type', 'application/json');
              res.end(
                JSON.stringify({
                  error: 'NO_SERVER_KEY',
                  message:
                    'No server API key configured. Paste your Claude (sk-...) or Gemini (AIza...) key in Settings, or add ANTHROPIC_API_KEY / GEMINI_API_KEY to .env.',
                })
              );
              return;
            }

            const isAnthropic = bodyKey
              ? bodyKey.startsWith('sk-') || body.provider === 'anthropic'
              : Boolean(envAnthropicKey);

            if (isAnthropic) {
              const baseUrl = (
                typeof body.claudeBaseUrl === 'string' && body.claudeBaseUrl.trim()
                  ? body.claudeBaseUrl
                  : envAnthropicBaseUrl
              )
                .trim()
                .replace(/\/+$/, '');
              const model =
                typeof body.model === 'string' && body.model.startsWith('claude-')
                  ? body.model
                  : 'claude-haiku-4-5-20251001';

              const content: any[] = [];
              if (body.ping) {
                content.push({ type: 'text', text: 'Reply with OK' });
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
                res.statusCode = errStatus;
                res.setHeader('Content-Type', 'application/json');
                res.end(
                  JSON.stringify({
                    error: errStatus === 429 ? 'RATE_LIMIT' : 'ANTHROPIC_ERROR',
                    message: errMsg,
                  })
                );
                return;
              }

              const blocks = Array.isArray(data?.content) ? data.content : [];
              const outputText = blocks
                .filter((b: any) => b && b.type === 'text' && typeof b.text === 'string')
                .map((b: any) => b.text)
                .join('\n');

              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/json');
              res.end(
                JSON.stringify({
                  outputText: outputText || '{}',
                  model,
                  provider: 'anthropic',
                })
              );
              return;
            }

            const { GoogleGenAI } = await import('@google/genai');
            const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
            const model: string =
              typeof body.model === 'string' && !body.model.startsWith('claude-')
                ? body.model
                : 'gemini-2.5-flash';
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
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/json');
              res.end(
                JSON.stringify({
                  outputText: pingResp.text ?? 'OK',
                  model,
                  provider: 'gemini',
                })
              );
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
                  input: body.input,
                  response_format: body.responseFormat,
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

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ outputText, model, provider: 'gemini' }));
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: 'GEMINI_ERROR', message: msg }));
          }
        });
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [
      react(),
      tailwindcss(),
      localMentorApiPlugin(env),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg'],
        manifest: {
          name: 'MarginPad — Stylus Notebook & Thinking Mentor',
          short_name: 'MarginPad',
          description:
            'Everyday S Pen & stylus notebook with clean Ghost Ink mistake detection and Socratic math/logic mentoring.',
          theme_color: '#0b0d13',
          background_color: '#0b0d13',
          display: 'standalone',
          orientation: 'any',
          icons: [
            {
              src: 'icon.svg',
              sizes: 'any',
              type: 'image/svg+xml',
              purpose: 'any maskable',
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        },
      }),
    ],
    optimizeDeps: {
      include: ['perfect-freehand', 'katex', 'dexie', 'dexie-react-hooks'],
    },
  };
});
