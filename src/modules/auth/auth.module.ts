import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import type { StringValue } from 'ms';
import { AuditModule } from '../../common/audit/audit.module';
import { MailModule } from '../mail/mail.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LoginAttemptsService } from './application/login-attempts.service';
import { RefreshSessionService } from './application/refresh-session.service';
import { PasswordRecoveryService } from './application/password-recovery.service';
import { AUTH_PROVIDER } from './application/ports/auth-provider.port';
import { SupabaseAuthProvider } from './infrastructure/providers/supabase-auth.provider';
import { JwtStrategy } from './strategies/jwt.strategy';

@Module({
  imports: [
    AuditModule,
    MailModule,
    PassportModule.register({
      defaultStrategy: 'jwt',
    }),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const expiresIn = (configService.get<string>(
          'JWT_ACCESS_TOKEN_EXPIRES_IN',
        ) ?? '15m') as StringValue;

        return {
          secret:
            configService.get<string>('JWT_ACCESS_TOKEN_SECRET') ?? 'change-me',
          signOptions: {
            expiresIn,
          },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    LoginAttemptsService,
    RefreshSessionService,
    PasswordRecoveryService,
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
