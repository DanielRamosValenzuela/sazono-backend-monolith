import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { highestRole } from '../../../common/audit/actor-role';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  STAFF_ALERT_CREATED_EVENT,
  type StaffAlertCreatedEvent,
} from '../domain/staff-alert-events';
import type {
  CreateStaffAlertDto,
  StaffAlertResponseDto,
} from '../presentation/http/dto/staff-alert.dto';
import {
  STAFF_ALERT_ROLES,
  formatStaffName,
  mapStaffAlert,
} from './staff-alert-mapper';
import { StaffAlertsAvailabilityService } from './staff-alerts-availability.service';

@Injectable()
export class CreateStaffAlertService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly availability: StaffAlertsAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async execute(
    authUser: JwtPayload,
    dto: CreateStaffAlertDto,
  ): Promise<StaffAlertResponseDto> {
    const [context, sender] = await Promise.all([
      this.branchAccessService.ensureAccess(
        authUser,
        dto.branchId,
        STAFF_ALERT_ROLES,
      ),
      this.prisma.staffUser.findUnique({
        where: { id: authUser.profileId },
        select: { firstName: true, lastName: true },
      }),
    ]);

    await this.availability.ensureAvailable();

    const createdByRole = highestRole(context.roles) ?? context.roles[0];
    const alert = await this.prisma.staffAlert.create({
      data: {
        branchId: context.branchId,
        createdByStaffUserId: context.staffUserId,
        createdByRole,
        targetRoles: dto.targetRoles,
        message: dto.message,
      },
    });
    const senderName = sender ? formatStaffName(sender) : '';
    const event: StaffAlertCreatedEvent = {
      alertId: alert.id,
      branchId: alert.branchId,
      targetRoles: dto.targetRoles,
      senderStaffUserId: context.staffUserId,
      senderName,
      senderRole: createdByRole,
      message: alert.message,
    };

    this.eventEmitter.emit(STAFF_ALERT_CREATED_EVENT, event);

    return mapStaffAlert(alert, senderName, context.staffUserId);
  }
}
