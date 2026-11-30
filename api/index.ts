import 'dotenv/config';
import type { IncomingMessage, ServerResponse } from 'http';

function normalizeVercelApiUrl(req: IncomingMessage): void {
  const rawUrl = req.url || '/api/health';
  const parsed = new URL(rawUrl, 'http://localhost');
  const forwardedPath = parsed.searchParams.get('__sunio_path');

  if (forwardedPath !== null) {
    parsed.searchParams.delete('__sunio_path');
    const cleanSubPath = forwardedPath.replace(/^\/+/, '');
    const nextPath = cleanSubPath ? `/api/${cleanSubPath}` : '/api';
    const nextSearch = parsed.searchParams.toString();
    req.url = nextSearch ? `${nextPath}?${nextSearch}` : nextPath;
    return;
  }

  if (parsed.pathname === '/api/index' || parsed.pathname === '/api/index/') {
    const nextSearch = parsed.searchParams.toString();
    req.url = nextSearch ? `/api?${nextSearch}` : '/api';
    return;
  }

  if (!parsed.pathname.startsWith('/api')) {
    const normalizedPath = parsed.pathname.startsWith('/')
      ? `/api${parsed.pathname}`
      : `/api/${parsed.pathname}`;
    const nextSearch = parsed.searchParams.toString();
    req.url = nextSearch ? `${normalizedPath}?${nextSearch}` : normalizedPath;
  }
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  try {
    normalizeVercelApiUrl(req);
    const { createApp } = await import('../server.ts');
    const app = await createApp();

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      res.once('finish', done);
      res.once('close', done);
      res.once('error', (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      });

      app(req as never, res as never, (err?: unknown) => {
        if (err && !res.headersSent) {
          const message = err instanceof Error ? err.message : 'Unexpected server error.';
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: message }));
        } else if (!res.writableEnded) {
          res.statusCode = res.statusCode || 404;
          if (!res.headersSent) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
          }
          res.end(JSON.stringify({ error: 'API endpoint not found.' }));
        }
        done();
      });
    });
  } catch (err: unknown) {
    console.error('[SuniO Vercel Handler] Unhandled API error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    if (!res.writableEnded) {
      const message = err instanceof Error ? err.message : 'Internal server error.';
      res.end(JSON.stringify({ error: message }));
    }
  }
}
