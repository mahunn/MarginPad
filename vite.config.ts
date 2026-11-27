import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

function localMentorApiPlugin(envApiKey?: string): Plugin {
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
            const apiKey = body.apiKey || envApiKey || process.env.GEMINI_API_KEY;
            if (!apiKey) {
              res.statusCode = 501;
              res.setHeader('Content-Type', 'application/json');
              res.end(
                JSON.stringify({
                  error: 'NO_SERVER_KEY',
                  message:
                    'No server GEMINI_API_KEY configured. Paste your free Google AI Studio / Pro key in Settings (BYOK) or add GEMINI_API_KEY to .env.',
                })
              );
              return;
            }

            const { GoogleGenAI } = await import('@google/genai');
            const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
            const model: string = body.model || 'gemini-4-hydrogen';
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
            res.end(JSON.stringify({ outputText }));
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
      localMentorApiPlugin(env.GEMINI_API_KEY),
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
