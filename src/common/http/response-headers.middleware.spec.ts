import { once } from 'node:events';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import express from 'express';
import {
  GZIP_MIN_BYTES,
  gzipJsonResponses,
  noStoreResponses,
} from './response-headers.middleware';

type Reply = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
};

describe('response headers middleware', () => {
  const rows = Array.from({ length: 200 }, (_, index) => ({
    id: index,
    label: `fila ${index}`,
    amount: '10000',
  }));
  let server: Server;
  let port: number;

  beforeAll(async () => {
    const app = express();

    app.use(gzipJsonResponses);
    app.use('/reports', noStoreResponses);
    app.get('/reports/sales', (_req, res) => {
      res.json(rows);
    });
    app.get('/small', (_req, res) => {
      res.json({ ok: true });
    });
    app.get('/html', (_req, res) => {
      res.type('text/html').send('x'.repeat(GZIP_MIN_BYTES * 2));
    });
    app.get('/empty', (_req, res) => {
      res.status(204).send();
    });
    server = app.listen(0);
    await once(server, 'listening');
    port = (server.address() as AddressInfo).port;
  });

  afterAll(() => {
    server.close();
  });

  const get = (
    path: string,
    headers: Record<string, string> = {},
    method = 'GET',
  ) =>
    new Promise<Reply>((resolve, reject) => {
      const req = request({ port, path, method, headers }, (res) => {
        const chunks: Buffer[] = [];

        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      });

      req.on('error', reject);
      req.end();
    });

  it('gzips a large JSON body for a client that accepts gzip and keeps it intact', async () => {
    const plain = await get('/reports/sales');
    const zipped = await get('/reports/sales', { 'accept-encoding': 'gzip' });

    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(zipped.headers['content-encoding']).toBe('gzip');
    expect(zipped.headers['vary']).toMatch(/Accept-Encoding/i);
    expect(zipped.headers['content-type']).toMatch(
      /^application\/json; charset=utf-8/,
    );
    expect(zipped.headers['content-length']).toBe(String(zipped.body.length));
    expect(zipped.body.length).toBeLessThan(plain.body.length / 3);
    expect(JSON.parse(gunzipSync(zipped.body).toString())).toEqual(rows);
  });

  it('leaves small bodies, other content types, empty replies and HEAD requests alone', async () => {
    const gzipHeader = { 'accept-encoding': 'gzip' };

    expect((await get('/small', gzipHeader)).headers['content-encoding']).toBe(
      undefined,
    );
    expect((await get('/html', gzipHeader)).headers['content-encoding']).toBe(
      undefined,
    );
    expect((await get('/empty', gzipHeader)).status).toBe(204);
    expect(
      (await get('/reports/sales', gzipHeader, 'HEAD')).headers[
        'content-encoding'
      ],
    ).toBeUndefined();
  });

  it('marks report responses private and not storable', async () => {
    const reply = await get('/reports/sales');

    expect(reply.headers['cache-control']).toBe('private, no-store');
    expect((await get('/small')).headers['cache-control']).toBeUndefined();
  });
});
