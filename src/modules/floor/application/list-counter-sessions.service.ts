import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { COUNTER_SESSION_ROLES } from '../domain/counter-table';
import type {
  CounterSessionListItemDto,
  ListCounterSessionsQueryDto,
} from '../presentation/http/dto/floor.dto';
import { loadCounterSessionItems } from './load-counter-session-items';

@Injectable()
export class ListCounterSessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    query: ListCounterSessionsQueryDto,
  ): Promise<CounterSessionListItemDto[]> {
    const context = await this.branchAccessService.ensureAccess(
      authUser,
      query.branchId,
      COUNTER_SESSION_ROLES,
    );

    return loadCounterSessionItems(this.prisma, {
      branchId: query.branchId,
      openedByStaffUserId: query.mine ? context.staffUserId : undefined,
    });
  }
}
