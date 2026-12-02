import { Injectable } from '@nestjs/common';
import { SupabaseService } from '../../../../common/supabase/supabase.service';
import {
  AuthenticatedIdentity,
  AuthProvider,
  CreateAuthUserInput,
  PasswordRejectedError,
} from '../../application/ports/auth-provider.port';

const GET_USER_BY_ID_RETRY_DELAY_MS = 300;

@Injectable()
export class SupabaseAuthProvider implements AuthProvider {
  constructor(private readonly supabaseService: SupabaseService) {}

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

  async findUserByEmail(email: string): Promise<AuthenticatedIdentity | null> {
    const normalizedEmail = email.trim().toLowerCase();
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
