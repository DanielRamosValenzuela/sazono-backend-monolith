import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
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

  it('never accepts a refresh token presented as a bearer', () => {
    expect(() =>
      strategy.validate({ ...payload, type: 'refresh' } as JwtPayload),
    ).toThrow(UnauthorizedException);
  });
});
