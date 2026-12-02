import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, Plugin } from 'vite';
import dotenv from 'dotenv';

// Carrega as variáveis do .env no processo
dotenv.config();

function ixcDevApiPlugin(): Plugin {
  return {
    name: 'ixc-dev-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url === '/api/cadastrar-ixc' && req.method === 'POST') {
          let body = '';
          req.on('data', chunk => {
            body += chunk;
          });
          req.on('end', async () => {
            try {
              const payload = JSON.parse(body || '{}');
              const { handleIxcRegistration } = await import('./api/cadastrar-ixc.ts');
              const result = await handleIxcRegistration(payload);
              res.setHeader('Content-Type', 'application/json');
              res.statusCode = 200;
              res.end(JSON.stringify(result));
            } catch (err: any) {
              res.setHeader('Content-Type', 'application/json');
              res.statusCode = 400;
              res.end(JSON.stringify({
                success: false,
                error: err.message || 'Erro ao processar cadastro no IXC'
              }));
            }
          });
          return;
        }
        if (req.url?.startsWith('/api/push') && (req.method === 'GET' || req.method === 'POST')) {
          if (req.method === 'GET') {
            try {
              const { handlePushGet } = await server.ssrLoadModule('/api/push.ts');
              const result = await handlePushGet();
              res.setHeader('Content-Type', 'application/json');
              res.statusCode = 200;
              res.end(JSON.stringify(result));
            } catch (err: any) {
              res.setHeader('Content-Type', 'application/json');
              res.statusCode = 500;
              res.end(JSON.stringify({ success: false, error: err?.message || 'Erro no Push' }));
            }
            return;
          }

          let body = '';
          req.on('data', chunk => {
            body += chunk;
          });
          req.on('end', async () => {
            try {
              const payload = JSON.parse(body || '{}');
              const { handlePushPost } = await server.ssrLoadModule('/api/push.ts');
              const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
              const result = await handlePushPost(payload, authHeader);
              res.setHeader('Content-Type', 'application/json');
              res.statusCode = 200;
              res.end(JSON.stringify(result));
            } catch (err: any) {
              res.setHeader('Content-Type', 'application/json');
              res.statusCode = 400;
              res.end(JSON.stringify({
                success: false,
                error: err?.message || 'Erro ao processar notificação Push'
              }));
            }
          });
          return;
        }
        next();
      });
    }
  };
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), ixcDevApiPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
