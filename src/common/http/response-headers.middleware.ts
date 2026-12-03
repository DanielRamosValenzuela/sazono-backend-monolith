import { gzip } from 'node:zlib';
import type { NextFunction, Request, Response } from 'express';

export const GZIP_MIN_BYTES = 1024;

const COMPRESSIBLE_TYPE = /^application\/json\b/i;
const BODYLESS_STATUS = new Set([204, 304]);

export function gzipJsonResponses(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const acceptEncoding = req.headers['accept-encoding'];

  if (req.method === 'HEAD' || !/\bgzip\b/i.test(acceptEncoding ?? '')) {
    next();
    return;
  }

  const send = res.send.bind(res);

  res.send = ((body?: unknown) => {
    const type = res.getHeader('Content-Type');

    if (
      typeof type !== 'string' ||
      !COMPRESSIBLE_TYPE.test(type) ||
      res.getHeader('Content-Encoding') !== undefined ||
      BODYLESS_STATUS.has(res.statusCode) ||
      (typeof body !== 'string' && !Buffer.isBuffer(body))
    ) {
      return send(body);
    }

    res.vary('Accept-Encoding');

    const buffer = typeof body === 'string' ? Buffer.from(body) : body;

    if (buffer.length < GZIP_MIN_BYTES) {
      return send(body);
    }

    gzip(buffer, (error, compressed) => {
      if (error) {
        send(body);
        return;
      }

      if (!/charset=/i.test(type)) {
        res.setHeader('Content-Type', `${type}; charset=utf-8`);
      }

      res.setHeader('Content-Encoding', 'gzip');
      send(compressed);
    });

    return res;
  }) as Response['send'];

  next();
}

export function noStoreResponses(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
}
