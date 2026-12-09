import {
  ForbiddenException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  AllowImpersonationWrite,
  NoImpersonation,
} from '../decorators/impersonation.decorators';
import { LoginProfileType } from '../dto/login.dto';
import type { JwtPayload } from '../interfaces/jwt-payload.interface';
import { JwtAuthGuard } from './jwt-auth.guard';

class Sample {
  plain() {
    return 'plain';
  }

  @NoImpersonation()
  blocked() {
    return 'blocked';
  }

  @NoImpersonation('csv')
  csvOnly() {
    return 'csv';
  }

  @AllowImpersonationWrite()
  allowedWrite() {
    return 'allowed';
  }
}

@NoImpersonation()
class BlockedController {
  anything() {
    return 'anything';
  }
}

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';

const staffUser: JwtPayload = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};
const supportUser: JwtPayload = {
  sub: 'auth-2',
  profileType: LoginProfileType.STAFF,
  profileId: SESSION_ID,
  restaurantId: 'restaurant-1',
  sid: SESSION_ID,
  imp: { sessionId: SESSION_ID, platformAdminId: ADMIN_ID },
};

function contextOf(
  handler: () => unknown,
  method: string,
  query: Record<string, unknown> = {},
  cls: new () => object = Sample,
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => ({ method, query }) }),
  } as unknown as ExecutionContext;
}

function codeOf(error: unknown): unknown {
  return (error as ForbiddenException).getResponse();
}

describe('JwtAuthGuard', () => {
  const guard = new JwtAuthGuard(new Reflector());
  const handle = (user: unknown, context: ExecutionContext) =>
    guard.handleRequest(null, user, undefined, context);
  const handlerOf = (name: string) =>
    Reflect.get(Sample.prototype, name) as () => unknown;
  const proto = {
    plain: handlerOf('plain'),
    blocked: handlerOf('blocked'),
    csvOnly: handlerOf('csvOnly'),
    allowedWrite: handlerOf('allowedWrite'),
  };

  describe('regular tokens', () => {
    it.each(['GET', 'POST', 'PATCH', 'PUT', 'DELETE'])(
      'lets a %s through untouched',
      (method) => {
        expect(handle(staffUser, contextOf(proto.plain, method))).toBe(
          staffUser,
        );
      },
    );

    it('ignores NoImpersonation and AllowImpersonationWrite', () => {
      expect(handle(staffUser, contextOf(proto.blocked, 'GET'))).toBe(
        staffUser,
      );
      expect(
        handle(staffUser, contextOf(proto.csvOnly, 'GET', { format: 'csv' })),
      ).toBe(staffUser);
    });

    it('still rejects a missing user with 401', () => {
      expect(() => handle(false, contextOf(proto.plain, 'GET'))).toThrow(
        UnauthorizedException,
      );
    });

    it('propagates the strategy error', () => {
      const error = new UnauthorizedException('boom');

      expect(() =>
        guard.handleRequest(
          error,
          false,
          undefined,
          contextOf(proto.plain, 'GET'),
        ),
      ).toThrow(error);
    });
  });

  describe('support tokens (imp)', () => {
    it.each(['GET', 'HEAD', 'get'])('allows %s', (method) => {
      expect(handle(supportUser, contextOf(proto.plain, method))).toBe(
        supportUser,
      );
    });

    it.each(['POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'])(
      'rejects %s with 403 IMPERSONATION_READ_ONLY',
      (method) => {
        let caught: unknown;

        try {
          handle(supportUser, contextOf(proto.plain, method));
        } catch (error) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(ForbiddenException);
        expect(codeOf(caught)).toMatchObject({
          statusCode: 403,
          code: 'IMPERSONATION_READ_ONLY',
        });
      },
    );

    it('lets a write through only on handlers marked with AllowImpersonationWrite', () => {
      expect(handle(supportUser, contextOf(proto.allowedWrite, 'POST'))).toBe(
        supportUser,
      );
      expect(() =>
        handle(supportUser, contextOf(proto.allowedWrite, 'DELETE')),
      ).not.toThrow();
      expect(() => handle(supportUser, contextOf(proto.plain, 'POST'))).toThrow(
        ForbiddenException,
      );
    });

    it('rejects a GET on a NoImpersonation handler with 403 IMPERSONATION_FORBIDDEN', () => {
      let caught: unknown;

      try {
        handle(supportUser, contextOf(proto.blocked, 'GET'));
      } catch (error) {
        caught = error;
      }

      expect(codeOf(caught)).toMatchObject({
        statusCode: 403,
        code: 'IMPERSONATION_FORBIDDEN',
      });
    });

    it('applies a class level NoImpersonation to every handler', () => {
      expect(() =>
        handle(
          supportUser,
          contextOf(
            Reflect.get(
              BlockedController.prototype,
              'anything',
            ) as () => unknown,
            'GET',
            {},
            BlockedController,
          ),
        ),
      ).toThrow(ForbiddenException);
    });

    it('blocks csv downloads only when the scope is csv', () => {
      const csv = (query: Record<string, unknown>) =>
        handle(supportUser, contextOf(proto.csvOnly, 'GET', query));

      expect(() => csv({ format: 'csv' })).toThrow(ForbiddenException);
      expect(() => csv({ format: 'CSV' })).toThrow(ForbiddenException);
      expect(() => csv({ format: ['json', 'csv'] })).toThrow(
        ForbiddenException,
      );
      expect(csv({})).toBe(supportUser);
      expect(csv({ format: 'json' })).toBe(supportUser);
      expect(csv({ from: '2026-12-01' })).toBe(supportUser);
    });

    it.each([
      ['a write', 'POST', 'plain', {}],
      ['a forbidden read', 'GET', 'blocked', {}],
      ['a csv download', 'GET', 'csvOnly', { format: 'csv' }],
    ])(
      'attaches the support token to the request when it rejects %s so the access log names the session',
      (_label, method, handlerName, query) => {
        const request: { method: string; query: object; user?: unknown } = {
          method,
          query,
        };
        const context = {
          getHandler: () => proto[handlerName as keyof typeof proto],
          getClass: () => Sample,
          switchToHttp: () => ({ getRequest: () => request }),
        } as unknown as ExecutionContext;

        expect(() => handle(supportUser, context)).toThrow(ForbiddenException);
        expect(request.user).toBe(supportUser);
      },
    );

    it('leaves the request untouched when a regular token is rejected or accepted', () => {
      const request: { method: string; query: object; user?: unknown } = {
        method: 'POST',
        query: {},
      };
      const context = {
        getHandler: () => proto.plain,
        getClass: () => Sample,
        switchToHttp: () => ({ getRequest: () => request }),
      } as unknown as ExecutionContext;

      expect(handle(staffUser, context)).toBe(staffUser);
      expect(request.user).toBeUndefined();
    });

    it('checks the method before the NoImpersonation policy', () => {
      let caught: unknown;

      try {
        handle(supportUser, contextOf(proto.blocked, 'POST'));
      } catch (error) {
        caught = error;
      }

      expect(codeOf(caught)).toMatchObject({ code: 'IMPERSONATION_READ_ONLY' });
    });
  });
});
