import {
  RequestMethod,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { validationExceptionFactory } from '../src/common/http/validation-exception.factory';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { LoginProfileType } from '../src/modules/auth/dto/login.dto';
import type { JwtPayload } from '../src/modules/auth/interfaces/jwt-payload.interface';

type MockFn = jest.Mock;
export type PrismaMock = Record<string, Record<string, MockFn>> &
  Record<string, MockFn>;

export function createPrismaMock(): PrismaMock {
  const delegates = new Map<string, Record<string, MockFn>>();
  const root: Record<string, unknown> = {
    $connect: jest.fn().mockResolvedValue(undefined),
    $disconnect: jest.fn().mockResolvedValue(undefined),
    $queryRaw: jest.fn().mockResolvedValue([]),
    autocommit: { $disconnect: jest.fn().mockResolvedValue(undefined) },
  };

  return new Proxy(root, {
    get(target, property) {
      if (typeof property !== 'string' || property in target) {
        return Reflect.get(target, property) as unknown;
      }

      if (property === 'then' || property.startsWith('on')) {
        return undefined;
      }

      let delegate = delegates.get(property);

      if (!delegate) {
        const methods: Record<string, MockFn> = {};

        delegate = new Proxy(methods, {
          get(methodTarget, method) {
            if (typeof method !== 'string') {
              return undefined;
            }

            methodTarget[method] ??= jest.fn().mockResolvedValue(null);

            return methodTarget[method];
          },
        });
        delegates.set(property, delegate);
      }

      return delegate;
    },
  }) as PrismaMock;
}

export type TestApp = {
  app: INestApplication;
  prisma: PrismaMock;
  tokenFor: (payload: Partial<JwtPayload>) => string;
  close: () => Promise<void>;
};

export async function createTestApp(): Promise<TestApp> {
  const prisma = createPrismaMock();
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .compile();

  const app = moduleRef.createNestApplication();

  app.setGlobalPrefix('api', {
    exclude: [{ path: '', method: RequestMethod.GET }],
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      exceptionFactory: validationExceptionFactory,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );
  await app.init();

  const jwt = new JwtService({ secret: process.env.JWT_ACCESS_TOKEN_SECRET });
  let issued = 0;

  return {
    app,
    prisma,
    tokenFor: (payload) =>
      jwt.sign(
        {
          sub: 'auth-user-1',
          profileType: LoginProfileType.STAFF,
          profileId: `staff-${++issued}`,
          restaurantId: 'restaurant-1',
          ...payload,
        },
        { expiresIn: '5m' },
      ),
    close: () => app.close(),
  };
}
