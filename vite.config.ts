import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import {
  getMentorStatusPayload,
  handleMentorPost,
  type MentorRequestBody,
} from './shared/mentorCore';

function localMentorApiPlugin(env: Record<string, string>): Plugin {
  const mentorEnv = {
    ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_BASE_URL: env.ANTHROPIC_BASE_URL || process.env.ANTHROPIC_BASE_URL,
    GEMINI_API_KEY: env.GEMINI_API_KEY || process.env.GEMINI_API_KEY,
  };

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
          const result = getMentorStatusPayload(mentorEnv);
          res.statusCode = result.status;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(result.body));
          return;
        }

        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Method Not Allowed' }));
          return;
        }

        let rawBody = '';
        req.on('data', (chunk) => {
          rawBody += chunk;
        });

        req.on('end', async () => {
          try {
            const body = JSON.parse(rawBody || '{}') as MentorRequestBody;
            const result = await handleMentorPost(body, mentorEnv);
            res.statusCode = result.status;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(result.body));
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: 'MENTOR_ERROR', message: msg }));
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
          navigateFallbackDenylist: [/^\/api\//],
        },
      }),
    ],
    optimizeDeps: {
      include: ['perfect-freehand', 'katex', 'dexie', 'dexie-react-hooks'],
    },
  };
});
