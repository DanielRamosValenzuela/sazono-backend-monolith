import { Inject, Injectable } from '@nestjs/common';
import { CACHE_STORE } from '../../../../common/cache/cache-store';
import type { CacheStore } from '../../../../common/cache/cache-store';
import { PrismaService } from '../../../../common/prisma/prisma.service';
import { SupabaseService } from '../../../../common/supabase/supabase.service';
import {
  AuthenticatedIdentity,
  AuthProvider,
  CreateAuthUserInput,
} from '../../application/ports/auth-provider.port';

const GET_USER_BY_ID_RETRY_DELAY_MS = 300;
const IDENTITY_EMAIL_TTL_MS = 10 * 60 * 1000;

type AuthIdentityRow = { id: string; email: string | null };

@Injectable()
export class SupabaseAuthProvider implements AuthProvider {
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
      return data.user
        ? { authUserId: data.user.id, email: data.user.email ?? null }
        : null;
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
}
