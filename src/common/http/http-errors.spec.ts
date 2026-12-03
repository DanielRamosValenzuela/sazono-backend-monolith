import {
  Body,
  Controller,
  Get,
  INestApplication,
  Post,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppThrottlerGuard } from './app-throttler.guard';
import { validationExceptionFactory } from './validation-exception.factory';

enum Kind {
  A = 'A',
  B = 'B',
}

class LineDto {
  @IsInt()
  @Min(1)
  @Max(5)
  quantity!: number;
}

class SampleDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(20)
  password!: string;

  @IsNotEmpty({ message: 'El nombre es obligatorio.' })
  name!: string;

  @IsUUID()
  branchId!: string;

  @IsEnum(Kind)
  kind!: Kind;

  @Matches(/^\d+$/)
  code!: string;

  @ArrayMaxSize(1)
  @ValidateNested({ each: true })
  @Type(() => LineDto)
  lines!: LineDto[];
}

@Controller()
class SampleController {
  @Post('sample')
  create(@Body() dto: SampleDto) {
    return dto;
  }

  @Get('ping')
  ping() {
    return { ok: true };
  }
}

describe('HTTP error contract', () => {
  let app: INestApplication;
  let server: App;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 2 }])],
      controllers: [SampleController],
      providers: [{ provide: APP_GUARD, useClass: AppThrottlerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
        exceptionFactory: validationExceptionFactory,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
    server = app.getHttpServer() as App;
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers validation failures with a stable code, Spanish messages and field constraints', async () => {
    const response = await request(server)
      .post('/sample')
      .send({
        email: 'x',
        password: '1',
        name: '',
        branchId: 'nope',
        kind: 'Z',
        code: 'abc',
        lines: [{ quantity: 9 }, { quantity: 1 }],
        extra: true,
      })
      .expect(400);
    const body = response.body as {
      statusCode: number;
      code: string;
      error: string;
      message: string[];
      fields: Array<{ field: string; constraints: string[] }>;
    };

    expect(body).toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      error: 'Bad Request',
    });
    expect(body.message).toEqual(
      expect.arrayContaining([
        'email: debe ser un correo válido',
        'password: debe tener al menos 8 caracteres',
        'El nombre es obligatorio.',
        'branchId: no es un identificador válido',
        'kind: debe ser uno de estos valores: A, B',
        'code: no tiene un formato válido',
        'lines: debe tener como máximo 1 elementos',
        'lines.0.quantity: no puede ser mayor que 5',
        'extra: no es un campo permitido',
      ]),
    );
    expect(body.message.join(' ')).not.toMatch(/\bmust\b|should not/);
    expect(body.fields).toEqual(
      expect.arrayContaining([
        { field: 'email', constraints: ['isEmail'] },
        { field: 'password', constraints: ['minLength'] },
        { field: 'lines.0.quantity', constraints: ['max'] },
        { field: 'extra', constraints: ['whitelistValidation'] },
      ]),
    );
  });

  it('lets a valid payload through untouched', async () => {
    await request(server)
      .post('/sample')
      .send({
        email: 'a@b.cl',
        password: '12345678',
        name: 'Ana',
        branchId: '6f1c1b9e-6c1e-4f7e-9d1c-7a1e3b2c4d5e',
        kind: 'A',
        code: '123',
        lines: [{ quantity: 2 }],
      })
      .expect(201);
  });

  it('answers 429 with a stable code, Spanish message and retry seconds', async () => {
    await request(server).get('/ping').expect(200);
    await request(server).get('/ping').expect(200);
    const response = await request(server).get('/ping').expect(429);
    const body = response.body as Record<string, unknown>;

    expect(body).toMatchObject({
      statusCode: 429,
      code: 'RATE_LIMITED',
      error: 'Too Many Requests',
      message: 'Demasiadas solicitudes. Intenta de nuevo en unos segundos.',
    });
    expect(body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(Number(response.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });
});
