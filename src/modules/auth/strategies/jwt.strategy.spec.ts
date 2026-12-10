import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { RefreshSessionService } from '../application/refresh-session.service';
import { LoginProfileType } from '../dto/login.dto';
import type { JwtPayload } from '../interfaces/jwt-payload.interface';
import { JwtStrategy } from './jwt.strategy';

const SID = '11111111-1111-4111-8111-111111111111';
const OTHER_SID = '22222222-2222-4222-8222-222222222222';

describe('JwtStrategy', () => {
  const denied = new Set<string>([SID]);
  const sessions = {
    isDenied: jest.fn((familyId: string) => denied.has(familyId)),
  };
  const configService = {
    get: jest.fn(() => 'test-secret'),
  } as unknown as ConfigService;
  const strategy = new JwtStrategy(
    configService,
    sessions as unknown as RefreshSessionService,
  );
  const payload: JwtPayload = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  beforeEach(() => {
    sessions.isDenied.mockClear();
  });

  it('returns the payload untouched when the token has no sid', () => {
    expect(strategy.validate(payload)).toBe(payload);
    expect(sessions.isDenied).not.toHaveBeenCalled();
  });

  it('lets a sid that is not denied through', () => {
    const withSid = { ...payload, sid: OTHER_SID };

    expect(strategy.validate(withSid)).toBe(withSid);
    expect(sessions.isDenied).toHaveBeenCalledWith(OTHER_SID);
  });

  it('rejects a denied sid with 401 SESSION_REVOKED', () => {
    let caught: unknown;

    try {
      strategy.validate({ ...payload, sid: SID });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UnauthorizedException);
    expect((caught as UnauthorizedException).getResponse()).toMatchObject({
      statusCode: 401,
      code: 'SESSION_REVOKED',
    });
  });

  it('passes a token without sid even when the denied list has entries', () => {
    expect(denied.size).toBeGreaterThan(0);
    expect(strategy.validate(payload)).toBe(payload);
  });

  describe('support session tokens', () => {
    const SESSION_ID = '33333333-3333-4333-8333-333333333333';
    const ADMIN_ID = '44444444-4444-4444-8444-444444444444';
    const support: JwtPayload = {
      sub: 'auth-9',
      profileType: LoginProfileType.STAFF,
      profileId: SESSION_ID,
      restaurantId: 'restaurant-1',
      sid: SESSION_ID,
      imp: { sessionId: SESSION_ID, platformAdminId: ADMIN_ID },
    };

    it('accepts a well formed token', () => {
      expect(strategy.validate(support)).toBe(support);
      expect(sessions.isDenied).toHaveBeenCalledWith(SESSION_ID);
    });

    it('rejects an ended session with 401 SUPPORT_SESSION_ENDED', () => {
      denied.add(SESSION_ID);

      try {
        let caught: unknown;

        try {
          strategy.validate(support);
        } catch (error) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(UnauthorizedException);
        expect((caught as UnauthorizedException).getResponse()).toMatchObject({
          statusCode: 401,
          code: 'SUPPORT_SESSION_ENDED',
        });
      } finally {
        denied.delete(SESSION_ID);
      }
    });

    it.each([
      ['a non object imp', { imp: 'x' }],
      ['an imp without platformAdminId', { imp: { sessionId: SESSION_ID } }],
      ['a sid that is not the session id', { sid: OTHER_SID }],
      ['a profileId that is not the session id', { profileId: 'staff-1' }],
      ['no restaurantId', { restaurantId: undefined }],
    ])('rejects %s', (_label, override) => {
      expect(() =>
        strategy.validate({ ...support, ...override } as unknown as JwtPayload),
      ).toThrow(UnauthorizedException);
    });
  });

  it('never accepts a refresh token presented as a bearer', () => {
    expect(() => strategy.validate({ ...payload, type: 'refresh' })).toThrow(
      UnauthorizedException,
    );
  });

  describe('algorithm pinning', () => {
    const signer = new JwtService({ secret: 'test-secret' });
    const supportClaims = {
      ...payload,
      profileId: OTHER_SID,
      sid: OTHER_SID,
      imp: { sessionId: OTHER_SID, platformAdminId: 'admin-1' },
    };

    function authenticate(token: string): Promise<'success' | 'fail'> {
      return new Promise((resolve) => {
        const probe = Object.assign(Object.create(strategy as object), {
          success: () => resolve('success'),
          fail: () => resolve('fail'),
          error: () => resolve('fail'),
        }) as { authenticate: (req: unknown) => void };

        probe.authenticate({
          headers: { authorization: `Bearer ${token}` },
        });
      });
    }

    it('accepts an HS256 access token and an HS256 support token', async () => {
      const access = await signer.signAsync(payload, { algorithm: 'HS256' });
      const impersonation = await signer.signAsync(supportClaims, {
        algorithm: 'HS256',
        expiresIn: 1800,
      });

      await expect(authenticate(access)).resolves.toBe('success');
      await expect(authenticate(impersonation)).resolves.toBe('success');
    });

    it.each(['HS384', 'HS512'] as const)(
      'rejects a token signed with %s even with the right secret',
      async (algorithm) => {
        const token = await signer.signAsync(payload, { algorithm });

        await expect(authenticate(token)).resolves.toBe('fail');
      },
    );

    it('rejects an unsigned token', async () => {
      const unsigned = [
        { alg: 'none', typ: 'JWT' },
        payload as unknown as Record<string, unknown>,
      ]
        .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
        .join('.');

      await expect(authenticate(`${unsigned}.`)).resolves.toBe('fail');
    });
  });
});
