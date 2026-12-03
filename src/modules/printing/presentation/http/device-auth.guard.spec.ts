import type { ExecutionContext } from '@nestjs/common';
import { UnauthorizedException } from '@nestjs/common';
import type { DeviceProtocolService } from '../../application/device-protocol.service';
import { DeviceAuthGuard } from './device-auth.guard';

function setup(authenticate: jest.Mock) {
  const request: {
    headers: { authorization?: string };
    printDevice?: unknown;
  } = { headers: { authorization: 'Bearer dev-token' } };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  const guard = new DeviceAuthGuard({
    authenticate,
  } as unknown as DeviceProtocolService);

  return { guard, context, request };
}

describe('DeviceAuthGuard', () => {
  const device = {
    deviceId: 'device-1',
    branchId: 'branch-1',
    restaurantId: 'restaurant-1',
    kind: 'TABLET',
  };

  it('autentica con el header Authorization y adjunta el dispositivo a la solicitud', async () => {
    const authenticate = jest.fn().mockResolvedValue(device);
    const { guard, context, request } = setup(authenticate);

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(authenticate).toHaveBeenCalledWith('Bearer dev-token', null);
    expect(request.printDevice).toBe(device);
  });

  it('sin header Authorization delega igual y deja que el protocolo rechace', async () => {
    const authenticate = jest
      .fn()
      .mockRejectedValue(new UnauthorizedException('Token requerido.'));
    const { guard, context, request } = setup(authenticate);
    delete request.headers.authorization;

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(authenticate).toHaveBeenCalledWith(undefined, null);
    expect(request.printDevice).toBeUndefined();
  });

  it('un token invalido o revocado no adjunta ningun dispositivo', async () => {
    const authenticate = jest
      .fn()
      .mockRejectedValue(new UnauthorizedException('Token invalido.'));
    const { guard, context, request } = setup(authenticate);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(request.printDevice).toBeUndefined();
  });
});
