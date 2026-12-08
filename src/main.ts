import 'dotenv/config';

import { Logger, RequestMethod, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger as PinoLogger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { API_V1_PREFIX } from './common/http/api-version';
import { forwardedClientIpMiddleware } from './common/http/forwarded-client-ip';
import { invalidJsonErrorHandler } from './common/http/invalid-json';
import {
  gzipJsonResponses,
  noStoreResponses,
} from './common/http/response-headers.middleware';
import { securityHeaders } from './common/http/security-headers';
import { validationExceptionFactory } from './common/http/validation-exception.factory';
import { startTelemetry } from './common/observability/tracing';

const KEEP_ALIVE_TIMEOUT_MS = 65_000;

async function bootstrap() {
  startTelemetry();

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });

  app.useLogger(app.get(PinoLogger));
  app.flushLogs();
  app.enableShutdownHooks();

  const configService = app.get(ConfigService);
  const port = configService.get<number>('PORT') ?? 3000;
  const apiPrefix = configService.get<string>('API_PREFIX') ?? 'api';
  const swaggerEnabled = configService.get<boolean>('SWAGGER_ENABLED') ?? false;
  const isProduction = configService.get<string>('NODE_ENV') === 'production';
  const trustProxyHops = configService.get<number>('TRUST_PROXY_HOPS') ?? 0;
  const proxySharedSecret = configService.get<string>('PROXY_SHARED_SECRET');
  const corsEnabled = configService.get<boolean>('CORS_ENABLED') ?? true;
  const corsOrigin = configService.get<string>('CORS_ORIGIN') ?? '*';

  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.use(securityHeaders);

  if (trustProxyHops > 0) {
    app.getHttpAdapter().getInstance().set('trust proxy', trustProxyHops);
  }

  if (proxySharedSecret) {
    app.use(forwardedClientIpMiddleware(proxySharedSecret));
    Logger.log('Forwarded client IP enabled', 'Bootstrap');
  }

  if (corsEnabled) {
    if (corsOrigin === '*') {
      if (isProduction) {
        Logger.warn(
          'CORS_ORIGIN=* se ignora en produccion: define CORS_ORIGIN con los origenes permitidos o CORS_ENABLED=false.',
          'Bootstrap',
        );
      }

      app.enableCors({ origin: !isProduction, credentials: false });
    } else {
      app.enableCors({
        origin: corsOrigin
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
        credentials: true,
      });
    }
  }

  app.use(gzipJsonResponses);
  app.use(`/${apiPrefix}/${API_V1_PREFIX}/reports`, noStoreResponses);
  app.use(`/${apiPrefix}/${API_V1_PREFIX}/platform`, noStoreResponses);
  app.useBodyParser('json');
  app.use(invalidJsonErrorHandler);

  app.setGlobalPrefix(apiPrefix, {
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

  if (swaggerEnabled) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Sazono API')
      .setDescription(
        'Backend operativo de Sazono para salon, carta, ordenes, cocina y pagos.',
      )
      .setVersion('0.1.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document, {
      swaggerOptions: {
        persistAuthorization: true,
      },
    });
  }

  await app.listen(port);

  const httpServer = app.getHttpServer();
  httpServer.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  httpServer.headersTimeout = KEEP_ALIVE_TIMEOUT_MS + 1000;

  Logger.log(`HTTP server listening on port ${port}`, 'Bootstrap');
}
void bootstrap();
