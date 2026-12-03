import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { CACHE_STORE } from '../../../../common/cache/cache-store';
import type { CacheStore } from '../../../../common/cache/cache-store';
import { PrismaService } from '../../../../common/prisma/prisma.service';
import { SupabaseService } from '../../../../common/supabase/supabase.service';
import {
  AuthenticatedIdentity,
  AuthProvider,
  CreateAuthUserInput,
  PasswordRejectedError,
} from '../../application/ports/auth-provider.port';

const GET_USER_BY_ID_RETRY_DELAY_MS = 300;
const IDENTITY_EMAIL_TTL_MS = 10 * 60 * 1000;

type AuthIdentityRow = { id: string; email: string | null };

export const AUTH_PROVIDER_UNAVAILABLE_CODE = 'AUTH_PROVIDER_UNAVAILABLE';

function isProviderUnavailable(error: {
  name?: string;
  status?: number;
}): boolean {
  return (
    error.name === 'AuthRetryableFetchError' ||
    error.status === 0 ||
    error.status === 429 ||
    (error.status ?? 0) >= 500
  );
}

@Injectable()
export class SupabaseAuthProvider implements AuthProvider {
  private readonly logger = new Logger(SupabaseAuthProvider.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly prisma: PrismaService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  async signInWithPassword(
    email: string,
    password: string,
  ): Promise<AuthenticatedIdentity | null> {
    const { data, error } =
      await this.supabaseService.publicClient.auth.signInWithPassword({
        email,
        password,
      });

    if (error && isProviderUnavailable(error)) {
      this.logger.warn(
        `Supabase Auth no disponible al iniciar sesión (status ${error.status ?? 'n/a'}, code ${error.code ?? 'n/a'}).`,
      );

      throw new ServiceUnavailableException({
        message:
          'El servicio de inicio de sesión no está disponible por un momento. Intenta de nuevo en unos segundos.',
        code: AUTH_PROVIDER_UNAVAILABLE_CODE,
      });
    }

    if (error || !data.user) {
      return null;
    }

    return {
      authUserId: data.user.id,
      email: data.user.email ?? null,
    };
  }

  async getUserById(authUserId: string): Promise<AuthenticatedIdentity | null> {
    return this.getUserByIdWithRetry(authUserId, true);
  }

  private async getUserByIdWithRetry(
    authUserId: string,
    allowRetry: boolean,
  ): Promise<AuthenticatedIdentity | null> {
    const { data, error } =
      await this.supabaseService.adminClient.auth.admin.getUserById(authUserId);

    if (!error) {
      if (!data.user) {
        return null;
      }

      const sessionsValidAfter: unknown =
        data.user.app_metadata?.sessions_valid_after;

      return {
        authUserId: data.user.id,
        email: data.user.email ?? null,
        sessionsValidAfter:
          typeof sessionsValidAfter === 'number' ? sessionsValidAfter : null,
      };
    }

    const isUserNotFoundError =
      error.status === 404 || error.code === 'user_not_found';

    if (isUserNotFoundError) {
      return null;
    }

    if (allowRetry) {
      await new Promise((resolve) =>
        setTimeout(resolve, GET_USER_BY_ID_RETRY_DELAY_MS),
      );

      return this.getUserByIdWithRetry(authUserId, false);
    }

    throw error;
  }

  async getUsersByIds(authUserIds: string[]): Promise<AuthenticatedIdentity[]> {
    const ids = [...new Set(authUserIds)];
    const identities: AuthenticatedIdentity[] = [];
    const missingIds: string[] = [];

    await Promise.all(
      ids.map(async (id) => {
        const cachedEmail = await this.cache.get<string | null>(
          this.identityCacheKey(id),
        );

        if (cachedEmail === undefined) {
          missingIds.push(id);
          return;
        }

        identities.push({ authUserId: id, email: cachedEmail });
      }),
    );

    if (missingIds.length === 0) {
      return identities;
    }

    const loaded = await this.loadIdentitiesByIds(missingIds);

    await Promise.all(
      loaded.map((identity) =>
        this.cache.set(
          this.identityCacheKey(identity.authUserId),
          identity.email,
          IDENTITY_EMAIL_TTL_MS,
        ),
      ),
    );

    return [...identities, ...loaded];
  }

  private identityCacheKey(authUserId: string): string {
    return `auth-identity-email:${authUserId}`;
  }

  private async loadIdentitiesByIds(
    authUserIds: string[],
  ): Promise<AuthenticatedIdentity[]> {
    try {
      const rows = await this.prisma.$queryRaw<AuthIdentityRow[]>`
        SELECT id::text AS id, email
        FROM auth.users
        WHERE id = ANY(${authUserIds}::uuid[])
      `;

      return rows.map((row) => ({ authUserId: row.id, email: row.email }));
    } catch {
      const identities = await Promise.all(
        authUserIds.map((id) => this.getUserById(id)),
      );

      return identities.filter(
        (identity): identity is AuthenticatedIdentity => identity !== null,
      );
    }
  }

  async findUserByEmail(email: string): Promise<AuthenticatedIdentity | null> {
    const normalizedEmail = email.trim().toLowerCase();

    try {
      const rows = await this.prisma.$queryRaw<AuthIdentityRow[]>`
        SELECT id::text AS id, email
        FROM auth.users
        WHERE lower(email) = ${normalizedEmail}
        LIMIT 1
      `;

      return rows[0] ? { authUserId: rows[0].id, email: rows[0].email } : null;
    } catch {
      return this.scanUserByEmail(normalizedEmail);
    }
  }

  private async scanUserByEmail(
    normalizedEmail: string,
  ): Promise<AuthenticatedIdentity | null> {
    let page = 1;
    const perPage = 1000;

    while (true) {
      const { data, error } =
        await this.supabaseService.adminClient.auth.admin.listUsers({
          page,
          perPage,
        });

      if (error) {
        throw error;
      }

      const matchedUser = data.users.find(
        (user) => user.email?.trim().toLowerCase() === normalizedEmail,
      );

      if (matchedUser) {
        return {
          authUserId: matchedUser.id,
          email: matchedUser.email ?? null,
        };
      }

      if (data.users.length < perPage) {
        return null;
      }

      page += 1;
    }
  }

  async createUser(input: CreateAuthUserInput): Promise<AuthenticatedIdentity> {
    const { data, error } =
      await this.supabaseService.adminClient.auth.admin.createUser({
        email: input.email,
        password: input.password,
        email_confirm: input.emailConfirmed ?? true,
        user_metadata: input.userMetadata,
      });

    if (error || !data.user) {
      throw error ?? new Error('No se pudo crear el usuario en Supabase Auth.');
    }

    return {
      authUserId: data.user.id,
      email: data.user.email ?? null,
    };
  }

  async deleteUser(authUserId: string): Promise<void> {
    const { error } =
      await this.supabaseService.adminClient.auth.admin.deleteUser(authUserId);

    if (error) {
      throw error;
    }

    await this.cache.delete(this.identityCacheKey(authUserId));
  }

  async updatePassword(authUserId: string, newPassword: string): Promise<void> {
    const { error } =
      await this.supabaseService.adminClient.auth.admin.updateUserById(
        authUserId,
        {
          password: newPassword,
          app_metadata: {
            sessions_valid_after: Math.floor(Date.now() / 1000),
          },
        },
      );

    if (error) {
      if (error.status === 422) {
        throw new PasswordRejectedError(error.message);
      }

      throw error;
    }
  }
}
