import { EventEmitter } from 'node:events';
import {
  THROTTLER_LIMIT,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import type { Request } from 'express';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import type { WaitBranchPulseService } from '../../application/wait-branch-pulse.service';
import { BranchPulseController } from './branch-pulse.controller';

describe('BranchPulseController', () => {
  const handler = Reflect.get(
    BranchPulseController.prototype,
    'pulse',
  ) as object;

  it('limits the pulse to 60 requests per minute per user', () => {
    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(60);
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(
      60_000,
    );
  });

  it('answers with Cache-Control private, no-store', () => {
    const headers = Reflect.getMetadata('__headers__', handler) as Array<{
      name: string;
      value: string;
    }>;

    expect(headers).toContainEqual({
      name: 'Cache-Control',
      value: 'private, no-store',
    });
  });

  it('cancels the wait when the client closes the request', async () => {
    let received: AbortSignal | undefined;
    let release: (value: unknown) => void = () => undefined;
    const execute = jest.fn(
      (_user: JwtPayload, _query: unknown, signal?: AbortSignal) => {
        received = signal;

        return new Promise((resolve) => {
          release = resolve;
        });
      },
    );
    const controller = new BranchPulseController({
      execute,
    } as unknown as WaitBranchPulseService);
    const request = new EventEmitter() as unknown as Request;
    const user = { profileId: 'staff-1' } as JwtPayload;
    const query = { branchId: 'b1', cursor: 1 };

    const pending = controller.pulse(user, query, request);

    expect(execute).toHaveBeenCalledWith(user, query, expect.any(AbortSignal));
    expect(received?.aborted).toBe(false);

    (request as unknown as EventEmitter).emit('close');

    expect(received?.aborted).toBe(true);

    release({ enabled: true, cursor: 1, changed: [] });
    await expect(pending).resolves.toEqual({
      enabled: true,
      cursor: 1,
      changed: [],
    });
  });
});
