import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Role, StationTicketStatus } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  STATION_TICKET_REPORTED_EVENT,
  type StationTicketReportedEvent,
} from '../domain/station-ticket-events';
import type {
  ReportStationTicketDto,
  ReportStationTicketResponseDto,
} from '../presentation/http/dto/kitchen.dto';
import { formatTicketLabel } from './station-ticket-mapper';

const REPORTABLE_STATUSES: StationTicketStatus[] = [
  StationTicketStatus.PENDING,
  StationTicketStatus.IN_PROGRESS,
];

@Injectable()
export class ReportStationTicketService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly eventEmitter: EventEmitter2,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    stationTicketId: string,
    dto: ReportStationTicketDto,
  ): Promise<ReportStationTicketResponseDto> {
    const ticket = await this.prisma.stationTicket.findUnique({
      where: { id: stationTicketId },
      select: {
        id: true,
        orderId: true,
        branchId: true,
        status: true,
        preparationStation: { select: { name: true } },
        order: {
          select: {
            tableSession: {
              select: {
                isCounter: true,
                ticketNumber: true,
                customerLabel: true,
                openedByStaffUserId: true,
                table: { select: { code: true } },
              },
            },
          },
        },
      },
    });

    if (!ticket) {
      throw new NotFoundException({
        message: 'El ticket indicado no existe.',
        code: 'STATION_TICKET_NOT_FOUND',
      });
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      ticket.branchId,
      [Role.ADMIN, Role.SUPERVISOR, Role.KITCHEN, Role.BAR],
    );

    if (!REPORTABLE_STATUSES.includes(ticket.status)) {
      throw new ConflictException(
        'Solo se puede reportar un ticket que sigue pendiente o en preparación.',
      );
    }

    const actorRole = [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.KITCHEN,
      Role.BAR,
    ].find((role) => context.roles.includes(role));

    await this.auditService.record(null, {
      restaurantId: context.restaurantId,
      branchId: ticket.branchId,
      actorStaffUserId: context.staffUserId,
      actorRole: actorRole ?? null,
      action: 'STATION_TICKET_REPORTED',
      entityType: 'StationTicket',
      entityId: ticket.id,
      after: { status: ticket.status },
      reason: dto.reason,
    });

    const event: StationTicketReportedEvent = {
      stationTicketId: ticket.id,
      orderId: ticket.orderId,
      branchId: ticket.branchId,
      label: formatTicketLabel(ticket.order.tableSession),
      stationName: ticket.preparationStation.name,
      reason: dto.reason,
      reportedByStaffUserId: context.staffUserId,
    };

    this.eventEmitter.emit(STATION_TICKET_REPORTED_EVENT, event);

    return { reported: true };
  }
}
