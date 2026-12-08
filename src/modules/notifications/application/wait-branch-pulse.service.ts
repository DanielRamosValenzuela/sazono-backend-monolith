import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Role } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { PlatformSettingsService } from '../../platform-settings/application/platform-settings.service';
import {
  PULSE_DEFAULT_WAIT_SECONDS,
  PULSE_MAX_WAIT_SECONDS,
} from '../domain/branch-pulse';
import type { BranchPulseResponseDto } from '../presentation/http/dto/branch-pulse.dto';
import { BranchPulseHub } from './branch-pulse.hub';

const PULSE_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.CASHIER,
  Role.WAITER,
  Role.KITCHEN,
  Role.BAR,
];

@Injectable()
export class WaitBranchPulseService implements OnModuleInit {
  private readonly logger = new Logger(WaitBranchPulseService.name);

  constructor(
    private readonly hub: BranchPulseHub,
    private readonly branchAccessService: BranchAccessService,
    private readonly settings: PlatformSettingsService,
  ) {}

  onModuleInit(): void {
    this.logger.log(
      this.isEnabled()
        ? 'Canal en vivo de sucursal habilitado.'
        : 'Canal en vivo de sucursal deshabilitado: las pantallas usan solo el sondeo.',
    );
  }

  async execute(
    authUser: JwtPayload,
    query: { branchId: string; cursor?: number; wait?: number },
    signal?: AbortSignal,
  ): Promise<BranchPulseResponseDto> {
    await this.branchAccessService.ensureAccess(
      authUser,
      query.branchId,
      PULSE_ROLES,
    );

    if (!this.isEnabled()) {
      return { enabled: false, cursor: 0, changed: [] };
    }

    const waitSeconds = Math.min(
      query.wait ?? PULSE_DEFAULT_WAIT_SECONDS,
      PULSE_MAX_WAIT_SECONDS,
    );
    const result = await this.hub.wait(
      query.branchId,
      query.cursor,
      waitSeconds * 1000,
      signal,
    );

    return { enabled: true, ...result };
  }

  private isEnabled(): boolean {
    return this.settings.get('realtime.branchPulseEnabled');
  }
}
