import {
  createParamDecorator,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  DeviceAuthThrottledException,
  DeviceProtocolService,
  type DeviceContext,
} from '../../application/device-protocol.service';

type DeviceRequest = Request & { printDevice?: DeviceContext };

@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(private readonly protocol: DeviceProtocolService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<DeviceRequest>();

    try {
      request.printDevice = await this.protocol.authenticate(
        request.headers.authorization,
        request.ip?.slice(0, 200) ?? null,
      );
    } catch (error) {
      if (error instanceof DeviceAuthThrottledException) {
        context
          .switchToHttp()
          .getResponse<Response>()
          .setHeader('Retry-After', String(error.retryAfterSeconds));
      }

      throw error;
    }

    return true;
  }
}

export const CurrentPrintDevice = createParamDecorator(
  (_data: unknown, context: ExecutionContext): DeviceContext =>
    context.switchToHttp().getRequest<DeviceRequest>()
      .printDevice as DeviceContext,
);
