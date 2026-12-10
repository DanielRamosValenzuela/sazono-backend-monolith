import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { buildJwtModuleOptions } from './auth.module';

const ACCESS_SECRET = 'a'.repeat(40);
const REFRESH_SECRET = 'r'.repeat(40);

function configWith(values: Record<string, string>) {
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
}

describe('buildJwtModuleOptions', () => {
  const options = buildJwtModuleOptions(
    configWith({
      JWT_ACCESS_TOKEN_SECRET: ACCESS_SECRET,
      JWT_ACCESS_TOKEN_EXPIRES_IN: '15m',
    }),
  );
  const jwt = new JwtService(options);
  const header = (token: string) =>
    jwt.decode<{ header: { alg: string } }>(token, { complete: true }).header
      .alg;

  it('signs access and refresh tokens with HS256', async () => {
    const access = await jwt.signAsync({ profileId: 'staff-1' });
    const refresh = await jwt.signAsync(
      { profileId: 'staff-1', type: 'refresh' },
      { secret: REFRESH_SECRET, expiresIn: '30d' },
    );

    expect(header(access)).toBe('HS256');
    expect(header(refresh)).toBe('HS256');
  });

  it('verifies HS256 tokens signed with either secret', async () => {
    const access = await jwt.signAsync({ profileId: 'staff-1' });
    const refresh = await jwt.signAsync(
      { profileId: 'staff-1', type: 'refresh' },
      { secret: REFRESH_SECRET, expiresIn: '30d' },
    );

    await expect(jwt.verifyAsync(access)).resolves.toMatchObject({
      profileId: 'staff-1',
    });
    await expect(
      jwt.verifyAsync(refresh, { secret: REFRESH_SECRET }),
    ).resolves.toMatchObject({ type: 'refresh' });
  });

  it.each(['HS384', 'HS512'] as const)(
    'rejects %s tokens in verifyAsync and verify',
    async (algorithm) => {
      const forged = await new JwtService({
        secret: ACCESS_SECRET,
      }).signAsync({ profileId: 'staff-1' }, { algorithm });
      const forgedRefresh = await new JwtService({
        secret: REFRESH_SECRET,
      }).signAsync({ type: 'refresh' }, { algorithm });

      await expect(jwt.verifyAsync(forged)).rejects.toThrow(
        'invalid algorithm',
      );
      expect(() => jwt.verify(forged)).toThrow('invalid algorithm');
      await expect(
        jwt.verifyAsync(forgedRefresh, { secret: REFRESH_SECRET }),
      ).rejects.toThrow('invalid algorithm');
    },
  );

  it('keeps the configured expiry and the default fallbacks', async () => {
    const token = await jwt.signAsync({ profileId: 'staff-1' });
    const claims = jwt.decode<{ iat: number; exp: number }>(token);
    const fallback = buildJwtModuleOptions(configWith({}));

    expect(claims.exp - claims.iat).toBe(15 * 60);
    expect(fallback.secret).toBe('change-me');
    expect(fallback.signOptions).toMatchObject({
      algorithm: 'HS256',
      expiresIn: '15m',
    });
    expect(fallback.verifyOptions).toEqual({ algorithms: ['HS256'] });
  });
});
