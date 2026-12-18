import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { serverLogger } from './src/services/monitoring/logger.ts';
import { APP_VERSION, createApiApp } from './src/server/createApp.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer(): Promise<void> {
  const isProd = process.env.NODE_ENV === 'production';
  const app = createApiApp({ isProduction: isProd });

  // Mount Vite middleware in development or serve static dist in production
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '1y',
        immutable: true,
      }),
    );
    app.use(
      express.static(distDir, {
        maxAge: '1h',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, '0.0.0.0', () => {
    serverLogger.info('system', 'Melody X server listening', {
      port,
      version: APP_VERSION,
      environment: isProd ? 'production' : 'development',
    });
  });

  const shutdown = (signal: string) => {
    serverLogger.info('system', 'Received shutdown signal, closing HTTP server', {
      signal,
    });
    server.close(() => {
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  serverLogger.error('system', 'Failed to start Melody X server', {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
