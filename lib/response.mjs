import { createHash } from 'node:crypto';
import { API_VERSION } from './api-constants.mjs';

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function createApiHandler(handler, defaultCacheControl = 'no-store') {
  return async function apiHandler(req, res) {
    const startedAt = performance.now();
    const send = (status, body, cacheControl) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, If-None-Match');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', cacheControl);

      if (status === 200 && body.ok && cacheControl && !cacheControl.includes('no-store')) {
        const hashPayload = JSON.stringify({ version: API_VERSION, data: body.data });
        const etag = `W/"${createHash('sha1').update(hashPayload).digest('base64url')}"`;
        res.setHeader('ETag', etag);
        const ifNoneMatch = req.headers?.['if-none-match'];
        if (typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').map(v => v.trim()).includes(etag)) {
          return res.status(304).end();
        }
      }

      const envelope = {
        ok: body.ok,
        meta: {
          version: API_VERSION,
          count: body.meta?.count ?? 0,
          generated_ms: Number((performance.now() - startedAt).toFixed(2))
        },
        data: body.data
      };
      if (body.error) envelope.error = body.error;
      return res.status(status).json(envelope);
    };

    if (req.method === 'OPTIONS') {
      return send(200, { ok: true, data: null, meta: { count: 0 } }, 'no-store');
    }
    if (req.method !== 'GET') {
      return send(405, {
        ok: false,
        data: null,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET requests are supported.' },
        meta: { count: 0 }
      }, 'no-store');
    }

    try {
      const result = await handler(req);
      return send(200, {
        ok: true,
        data: result.data,
        meta: { count: result.count ?? 0 }
      }, result.cacheControl ?? defaultCacheControl);
    } catch (error) {
      if (error instanceof ApiError) {
        return send(error.status, {
          ok: false,
          data: null,
          error: { code: error.code, message: error.message },
          meta: { count: 0 }
        }, 'no-store');
      }
      console.error('Unhandled API error:', error);
      return send(500, {
        ok: false,
        data: null,
        error: { code: 'INTERNAL_ERROR', message: 'The request could not be completed.' },
        meta: { count: 0 }
      }, 'no-store');
    }
  };
}
