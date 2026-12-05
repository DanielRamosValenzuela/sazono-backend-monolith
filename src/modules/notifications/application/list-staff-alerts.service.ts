import { Injectable } from '@nestjs/common';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type {
  ListStaffAlertsQueryDto,
  StaffAlertResponseDto,
} from '../presentation/http/dto/staff-alert.dto';
import {
  STAFF_ALERT_ROLES,
  formatStaffName,
  mapStaffAlert,
} from './staff-alert-mapper';
import { StaffAlertsAvailabilityService } from './staff-alerts-availability.service';

export const STAFF_ALERTS_WINDOW_MS = 24 * 60 * 60 * 1000;
export const STAFF_ALERTS_LIST_LIMIT = 50;

@Injectable()
export class ListStaffAlertsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly availability: StaffAlertsAvailabilityService,
  ) {}

  async execute(
    authUser: JwtPayload,
    query: ListStaffAlertsQueryDto,
  ): Promise<StaffAlertResponseDto[]> {
    const context = await this.branchAccessService.ensureAccess(
      authUser,
      query.branchId,
      STAFF_ALERT_ROLES,
    );

    await this.availability.ensureAvailable();

    const alerts = await this.prisma.staffAlert.findMany({
      relationLoadStrategy: 'join',
      where: {
        branchId: context.branchId,
        createdAt: { gte: new Date(Date.now() - STAFF_ALERTS_WINDOW_MS) },
        OR: [
          { createdByStaffUserId: context.staffUserId },
          { targetRoles: { hasSome: context.roles } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: STAFF_ALERTS_LIST_LIMIT,
      include: { createdBy: { select: { firstName: true, lastName: true } } },
    });

    return alerts.map((alert) =>
      mapStaffAlert(
        alert,
        formatStaffName(alert.createdBy),
        context.staffUserId,
      ),
    );
  }
}
