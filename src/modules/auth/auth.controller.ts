import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Patch,
  Post,
  Req,
  UploadedFile,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { SupportSessionViewService } from '../../common/branch-access/support-session-view.service';
import { buildVersionedControllerPath } from '../../common/http/api-version';
import { ipOnlyThrottleTracker } from '../../common/http/ip-throttle-tracker';
import { ImageUpload } from '../menus/presentation/http/image-upload.decorator';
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
import { UpdateProfileDto } from './dto/update-profile.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import type { JwtPayload } from './interfaces/jwt-payload.interface';
import type { RequestMeta } from './interfaces/request-meta.interface';
import { AuthService } from './auth.service';
import { PasswordRecoveryService } from './application/password-recovery.service';
import { ProfileService } from './application/profile.service';

const MAX_IP_LENGTH = 200;

function readRequestMeta(request: Request) {
  const userAgent = request.headers['user-agent'];

  return {
    ip: request.ip?.slice(0, MAX_IP_LENGTH) ?? null,
    userAgent: typeof userAgent === 'string' ? userAgent : null,
  };
}

function readMeta(request: Request): RequestMeta {
  const userAgent = request.headers['user-agent'];

  return {
    ip: request.ip?.slice(0, 200) ?? null,
    userAgent: typeof userAgent === 'string' ? userAgent : null,
  };
}

@ApiTags('auth')
@Controller(buildVersionedControllerPath('auth'))
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly passwordRecoveryService: PasswordRecoveryService,
    private readonly profileService: ProfileService,
    private readonly supportView: SupportSessionViewService,
  ) {}

  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Autentica una identidad base y resuelve el perfil operativo.',
  })
  login(
    @Body() loginDto: LoginDto,
    @Req() request: Request,
  ): Promise<AuthResponseDto> {
    return this.authService.login(loginDto, readMeta(request));
  }

  @Post('refresh')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Renueva el access token a partir de un refresh token valido.',
  })
  refresh(
    @Body() refreshTokenDto: RefreshTokenDto,
    @Req() request: Request,
  ): Promise<AuthResponseDto> {
    return this.authService.refresh(
      refreshTokenDto.refreshToken,
      readMeta(request),
    );
  }

  @Post('logout')
  @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Cierra la sesión del refresh token recibido. Responde 204 siempre, sin revelar si el token era válido.',
  })
  logout(@Body() refreshTokenDto: RefreshTokenDto): Promise<void> {
    return this.authService.logout(refreshTokenDto.refreshToken);
  }

  @Post('logout-all')
  @HttpCode(204)
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Cierra todas las sesiones de la identidad autenticada en todos sus dispositivos.',
  })
  logoutAll(
    @CurrentAuthUser() user: JwtPayload,
    @Req() request: Request,
  ): Promise<void> {
    return this.authService.logoutAll(user, readMeta(request));
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Retorna el perfil autenticado actual.',
  })
  me(@CurrentAuthUser() user: JwtPayload): Promise<AuthenticatedProfileDto> {
    if (user.imp) {
      return this.supportView.profile(user);
    }

    return this.authService.getCurrentUser(user, { verifyFamily: true });
  }

  @Patch('me')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Actualiza nombre, apellido y teléfono del perfil autenticado.',
  })
  updateMe(
    @CurrentAuthUser() user: JwtPayload,
    @Body() dto: UpdateProfileDto,
  ): Promise<AuthenticatedProfileDto> {
    return this.profileService.update(user, dto);
  }

  @Post('me/avatar')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ImageUpload()
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Sube (o reemplaza) la foto de perfil. Campo multipart "file", JPEG/PNG/WEBP hasta 5MB; se guarda como WebP cuadrado de 256 px.',
  })
  uploadAvatar(
    @CurrentAuthUser() user: JwtPayload,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<AuthenticatedProfileDto> {
    return this.profileService.uploadAvatar(user, file);
  }

  @Delete('me/avatar')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Quita la foto de perfil.' })
  removeAvatar(
    @CurrentAuthUser() user: JwtPayload,
  ): Promise<AuthenticatedProfileDto> {
    return this.profileService.removeAvatar(user);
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
    @Req() request: Request,
  ): Promise<AuthResponseDto> {
    return this.authService.changePassword(user, dto, readMeta(request));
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
  loginWithPin(
    @Body() dto: PinLoginDto,
    @Req() request: Request,
  ): Promise<AuthResponseDto> {
    return this.authService.loginWithPin(dto, readMeta(request));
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
