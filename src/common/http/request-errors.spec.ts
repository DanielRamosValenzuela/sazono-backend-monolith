import { Body, Controller, Get, Post, UploadedFile } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, HttpAdapterHost } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { App } from 'supertest/types';
import { ImageUpload } from '../../modules/menus/presentation/http/image-upload.decorator';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { AppThrottlerGuard } from './app-throttler.guard';
import {
  INVALID_JSON_CODE,
  INVALID_JSON_MESSAGE,
  invalidJsonErrorHandler,
} from './invalid-json';
import { createThrottleTracker } from './throttle-tracker';

@Controller()
class SampleController {
  @Post('echo')
  echo(@Body() body: Record<string, unknown>) {
    return body;
  }

  @Post('image')
  @ImageUpload()
  image(@UploadedFile() file: { size: number }) {
    return { size: file.size };
  }

  @Get('ping')
  ping() {
    return { ok: true };
  }
}

describe('request level error contract', () => {
  let app: NestExpressApplication;
  let server: App;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }])],
      controllers: [SampleController],
      providers: [
        {
          provide: APP_FILTER,
          useFactory: (host: HttpAdapterHost) => new AllExceptionsFilter(host),
          inject: [HttpAdapterHost],
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.useBodyParser('json');
    app.use(invalidJsonErrorHandler);
    await app.init();
    server = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers a malformed JSON body with INVALID_JSON and a generic message', async () => {
    const response = await request(server)
      .post('/echo')
      .set('Content-Type', 'application/json')
      .send('{bad json')
      .expect(400);

    expect(response.body).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      code: INVALID_JSON_CODE,
      message: INVALID_JSON_MESSAGE,
    });
    expect(JSON.stringify(response.body)).not.toMatch(/position|token/i);
  });

  it.each(['{', '{"a":', '[1,', '', 'undefined', '{"a":1}}'])(
    'maps the body %j to INVALID_JSON or accepts it as an empty body',
    async (payload) => {
      const response = await request(server)
        .post('/echo')
        .set('Content-Type', 'application/json')
        .send(payload);

      if (payload === '') {
        expect(response.status).toBe(201);

        return;
      }

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: INVALID_JSON_CODE });
    },
  );

  it('keeps accepting valid JSON', async () => {
    const response = await request(server)
      .post('/echo')
      .send({ a: 1 })
      .expect(201);

    expect(response.body).toEqual({ a: 1 });
  });

  it('keeps answering oversized JSON bodies with PAYLOAD_TOO_LARGE', async () => {
    const response = await request(server)
      .post('/echo')
      .send({ text: 'x'.repeat(200 * 1024) })
      .expect(413);

    expect(response.body).toMatchObject({
      statusCode: 413,
      code: 'PAYLOAD_TOO_LARGE',
    });
  });

  it('answers an oversized image upload with PAYLOAD_TOO_LARGE and the image message', async () => {
    const response = await request(server)
      .post('/image')
      .attach('file', Buffer.alloc(6 * 1024 * 1024), 'big.png')
      .expect(413);

    expect(response.body).toEqual({
      statusCode: 413,
      error: 'Payload Too Large',
      code: 'PAYLOAD_TOO_LARGE',
      message: 'La imagen no puede superar los 5MB.',
    });
  });
});

describe('per user throttling', () => {
  const secret = 't'.repeat(40);
  const signer = new JwtService({ secret });
  let app: NestExpressApplication;
  let server: App;

  const tokenFor = (profileId: string) =>
    `Bearer ${signer.sign({ sub: `auth-${profileId}`, profileType: 'staff', profileId })}`;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot([
          {
            ttl: 60_000,
            limit: 2,
            getTracker: createThrottleTracker(secret),
          },
        ]),
      ],
      controllers: [SampleController],
      providers: [{ provide: APP_GUARD, useClass: AppThrottlerGuard }],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    await app.init();
    server = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
  });

  it('gives each authenticated user behind the same address its own bucket', async () => {
    for (let call = 0; call < 2; call += 1) {
      await request(server)
        .get('/ping')
        .set('Authorization', tokenFor('cashier-1'))
        .expect(200);
    }

    await request(server)
      .get('/ping')
      .set('Authorization', tokenFor('cashier-1'))
      .expect(429);

    for (let call = 0; call < 2; call += 1) {
      await request(server)
        .get('/ping')
        .set('Authorization', tokenFor('cashier-2'))
        .expect(200);
    }
  });

  it('still pools anonymous callers and forged tokens by address', async () => {
    const forged = `Bearer ${new JwtService({ secret: 'z'.repeat(40) }).sign({ profileId: 'cashier-9' })}`;

    await request(server).get('/ping').expect(200);
    await request(server).get('/ping').set('Authorization', forged).expect(200);
    await request(server).get('/ping').expect(429);
    await request(server).get('/ping').set('Authorization', forged).expect(429);
  });
});
