import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { CreateStaffUserService } from '../../application/create-staff-user.service';
import { ListStaffUsersService } from '../../application/list-staff-users.service';
import { ResetStaffPasswordService } from '../../application/reset-staff-password.service';
import { ResetStaffPinService } from '../../application/reset-staff-pin.service';
import { UpdateStaffUserService } from '../../application/update-staff-user.service';
import {
  CreateStaffUserDto,
  ResetStaffPasswordDto,
  ResetStaffPasswordResponseDto,
  StaffUserResponseDto,
  UpdateStaffUserDto,
} from './dto/staff.dto';

@ApiTags('staff')
@ApiBearerAuth()
@Controller(buildVersionedControllerPath('staff'))
export class StaffController {
  constructor(
    private readonly createStaffUserService: CreateStaffUserService,
    private readonly listStaffUsersService: ListStaffUsersService,
    private readonly updateStaffUserService: UpdateStaffUserService,
    private readonly resetStaffPasswordService: ResetStaffPasswordService,
    private readonly resetStaffPinService: ResetStaffPinService,
  ) {}

  @Get()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Lista los usuarios internos del restaurante autenticado con sus roles activos por sucursal.',
  })
  findAll(
    @CurrentAuthUser() authUser: JwtPayload,
  ): Promise<StaffUserResponseDto[]> {
    return this.listStaffUsersService.execute(authUser);
  }

  @Post()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Crea o vincula un usuario interno y le asigna roles activos por sucursal.',
  })
  create(
    @CurrentAuthUser() authUser: JwtPayload,
    @Body() dto: CreateStaffUserDto,
  ): Promise<StaffUserResponseDto> {
    return this.createStaffUserService.execute(authUser, dto);
  }

  @Patch(':staffUserId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Actualiza parcialmente un usuario interno y opcionalmente reemplaza sus roles por sucursal.',
  })
  update(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('staffUserId', ParseUUIDPipe) staffUserId: string,
    @Body() dto: UpdateStaffUserDto,
  ): Promise<StaffUserResponseDto> {
    return this.updateStaffUserService.execute(authUser, staffUserId, dto);
  }

  @Post(':staffUserId/password')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Restablece la contraseña de un usuario interno (ADMIN de sus sucursales). Devuelve una contraseña temporal una sola vez si no se envía newPassword.',
  })
  resetPassword(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('staffUserId', ParseUUIDPipe) staffUserId: string,
    @Body() dto: ResetStaffPasswordDto,
  ): Promise<ResetStaffPasswordResponseDto> {
    return this.resetStaffPasswordService.execute(authUser, staffUserId, dto);
  }

  @Delete(':staffUserId/pin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Borra el PIN de un usuario interno y limpia su bloqueo; la persona debe configurar uno nuevo.',
  })
  async resetPin(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('staffUserId', ParseUUIDPipe) staffUserId: string,
  ): Promise<void> {
    await this.resetStaffPinService.execute(authUser, staffUserId);
  }
}
