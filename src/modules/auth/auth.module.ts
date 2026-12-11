import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, type JwtModuleOptions } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import type { StringValue } from 'ms';
import { AuditModule } from '../../common/audit/audit.module';
import { MailModule } from '../mail/mail.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LoginAttemptsService } from './application/login-attempts.service';
import { JWT_ALGORITHM } from './application/jwt-algorithm';
import { RefreshSessionService } from './application/refresh-session.service';
import { PasswordRecoveryService } from './application/password-recovery.service';
import { ProfileService } from './application/profile.service';
import { AUTH_PROVIDER } from './application/ports/auth-provider.port';
import { SupabaseAuthProvider } from './infrastructure/providers/supabase-auth.provider';
import { JwtStrategy } from './strategies/jwt.strategy';

export function buildJwtModuleOptions(
  configService: ConfigService,
): JwtModuleOptions {
  const expiresIn = (configService.get<string>('JWT_ACCESS_TOKEN_EXPIRES_IN') ??
    '15m') as StringValue;

  return {
    secret: configService.get<string>('JWT_ACCESS_TOKEN_SECRET') ?? 'change-me',
    signOptions: {
      algorithm: JWT_ALGORITHM,
      expiresIn,
    },
    verifyOptions: {
      algorithms: [JWT_ALGORITHM],
    },
  };
}

@Module({
  imports: [
    AuditModule,
    MailModule,
    PassportModule.register({
      defaultStrategy: 'jwt',
    }),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: buildJwtModuleOptions,
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    LoginAttemptsService,
    RefreshSessionService,
    PasswordRecoveryService,
    ProfileService,
    JwtStrategy,
    SupabaseAuthProvider,
    {
      provide: AUTH_PROVIDER,
      useExisting: SupabaseAuthProvider,
    },
  ],
  exports: [
    AuthService,
    LoginAttemptsService,
    RefreshSessionService,
    AUTH_PROVIDER,
  ],
})
export class AuthModule {}
