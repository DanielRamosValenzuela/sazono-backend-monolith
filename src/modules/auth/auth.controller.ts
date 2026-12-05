import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { buildVersionedControllerPath } from '../../common/http/api-version';
import { ipOnlyThrottleTracker } from '../../common/http/ip-throttle-tracker';
import { CurrentAuthUser } from './decorators/current-auth-user.decorator';
import {
  AuthResponseDto,
  AuthenticatedProfileDto,
} from './dto/auth-response.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { LoginDto } from './dto/login.dto';
import { PinLoginDto, SetPinDto } from './dto/pin.dto';
import {
  AcceptedResponseDto,
  ForgotPasswordDto,
  ResetPasswordDto,
  ResetResponseDto,
} from './dto/password-recovery.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import type { JwtPayload } from './interfaces/jwt-payload.interface';
import { AuthService } from './auth.service';
import { PasswordRecoveryService } from './application/password-recovery.service';

const MAX_IP_LENGTH = 200;

function readRequestMeta(request: Request) {
  const userAgent = request.headers['user-agent'];

  return {
    ip: request.ip?.slice(0, MAX_IP_LENGTH) ?? null,
    userAgent: typeof userAgent === 'string' ? userAgent : null,
  };
}

@ApiTags('auth')
@Controller(buildVersionedControllerPath('auth'))
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly passwordRecoveryService: PasswordRecoveryService,
  ) {}

  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Autentica una identidad base y resuelve el perfil operativo.',
  })
  login(@Body() loginDto: LoginDto): Promise<AuthResponseDto> {
    return this.authService.login(loginDto);
  }

  @Post('refresh')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Renueva el access token a partir de un refresh token valido.',
  })
  refresh(@Body() refreshTokenDto: RefreshTokenDto): Promise<AuthResponseDto> {
    return this.authService.refresh(refreshTokenDto.refreshToken);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Retorna el perfil autenticado actual.',
  })
  me(@CurrentAuthUser() user: JwtPayload): Promise<AuthenticatedProfileDto> {
    return this.authService.getCurrentUser(user);
  }

  @Post('password/change')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Cambia la contraseña de la identidad autenticada y cierra sus otras sesiones.',
  })
  changePassword(
    @CurrentAuthUser() user: JwtPayload,
    @Body() dto: ChangePasswordDto,
  ): Promise<AuthResponseDto> {
    return this.authService.changePassword(user, dto);
  }

  @Post('pin/set')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Configura el PIN del staff autenticado. Reemplazar un PIN existente exige currentPassword, salvo justo después de iniciar sesión con contraseña.',
  })
  setPin(
    @CurrentAuthUser() user: JwtPayload,
    @Body() dto: SetPinDto,
  ): Promise<void> {
    return this.authService.setPin(user, dto);
  }

  @Post('pin/login')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Entra con PIN sobre un staffUserId ya conocido en el dispositivo (sin contrasena).',
  })
  loginWithPin(@Body() dto: PinLoginDto): Promise<AuthResponseDto> {
    return this.authService.loginWithPin(dto);
  }

  @Post('password/forgot')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  @Throttle({
    default: { limit: 5, ttl: 60_000, getTracker: ipOnlyThrottleTracker },
  })
  @ApiOperation({
    summary:
      'Solicita el correo de recuperación de contraseña. Responde igual exista o no la cuenta; 503 MAIL_NOT_CONFIGURED si el correo está deshabilitado en el servidor.',
  })
  forgotPassword(
    @Body() dto: ForgotPasswordDto,
    @Req() request: Request,
  ): Promise<AcceptedResponseDto> {
    return this.passwordRecoveryService.request(dto, readRequestMeta(request));
  }

  @Post('password/reset')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Throttle({
    default: { limit: 10, ttl: 60_000, getTracker: ipOnlyThrottleTracker },
  })
  @ApiOperation({
    summary:
      'Restablece la contraseña con el token de un solo uso del correo. No inicia sesión.',
  })
  resetPassword(
    @Body() dto: ResetPasswordDto,
    @Req() request: Request,
  ): Promise<ResetResponseDto> {
    return this.passwordRecoveryService.reset(dto, readRequestMeta(request));
  }
}
