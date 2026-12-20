import type { IncomingMessage, ServerResponse } from 'node:http';
import type express from 'express';
import { createApiApp } from './createApp.ts';

let cachedApp: express.Express | null = null;

function getServerlessApp(): express.Express {
  if (!cachedApp) {
    cachedApp = createApiApp({ isProduction: process.env.NODE_ENV !== 'test' });
  }
  return cachedApp;
}

/**
 * Ensures rewritten Vercel API requests always pass the intended `/api/*` path + query
 * into Express even if a rewrite forwards `/api/index` or `/api/index.mjs`.
 */
export function normalizeVercelRequestUrl(req: IncomingMessage): string {
  const currentUrl = req.url || '/';

  if (
    (currentUrl.startsWith('/api/') && !currentUrl.startsWith('/api/index')) ||
    currentUrl === '/auth/callback' ||
    currentUrl.startsWith('/auth/callback?') ||
    currentUrl.startsWith('/auth/callback/') ||
    currentUrl === '/auth/google/callback' ||
    currentUrl.startsWith('/auth/google/callback?') ||
    currentUrl.startsWith('/auth/google/callback/')
  ) {
    return currentUrl;
  }

  const headerOriginal =
    (typeof req.headers['x-vercel-original-url'] === 'string' &&
      req.headers['x-vercel-original-url']) ||
    (typeof req.headers['x-forwarded-uri'] === 'string' &&
      req.headers['x-forwarded-uri']) ||
    (typeof req.headers['x-invoke-path'] === 'string' &&
      req.headers['x-invoke-path']) ||
    '';

  if (
    headerOriginal.startsWith('/api/') ||
    headerOriginal.startsWith('/auth/callback') ||
    headerOriginal.startsWith('/auth/google/callback')
  ) {
    const qIdx = currentUrl.indexOf('?');
    if (!headerOriginal.includes('?') && qIdx !== -1) {
      return `${headerOriginal}${currentUrl.slice(qIdx)}`;
    }
    return headerOriginal;
  }

  if (
    currentUrl === '/api' ||
    currentUrl.startsWith('/api?') ||
    currentUrl.startsWith('/api/index')
  ) {
    const qIdx = currentUrl.indexOf('?');
    if (qIdx !== -1) {
      const params = new URLSearchParams(currentUrl.slice(qIdx + 1));
      const matchedSubpath = params.get('__path') || params.get('path');
      if (matchedSubpath) {
        params.delete('__path');
        params.delete('path');
        const cleanSub = matchedSubpath.replace(/^\/+/, '');
        const remainingQuery = params.toString();
        return `/api/${cleanSub}${remainingQuery ? `?${remainingQuery}` : ''}`;
      }
    }
  }

  if (!currentUrl.startsWith('/api')) {
    return `/api${currentUrl.startsWith('/') ? '' : '/'}${currentUrl}`;
  }

  return currentUrl;
}

/**
 * Vercel Serverless Function handler for `/api/*`.
 * Bundled by `npm run build` into `api/index.mjs` with all `src/` dependencies
 * inlined so Node ESM on Vercel never fails resolving TypeScript modules.
 */
export default function handler(
  req: IncomingMessage,
  res: ServerResponse,
): void {
  req.url = normalizeVercelRequestUrl(req);
  const app = getServerlessApp();
  app(req as unknown as express.Request, res as unknown as express.Response);
}
