import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import {
  COUNTER_BOARD_DEFAULT_DONE_LIMIT,
  COUNTER_BOARD_DEFAULT_LIMIT,
  buildCounterBoard,
} from '../domain/counter-board';
import { COUNTER_SESSION_ROLES } from '../domain/counter-table';
import type {
  CounterBoardResponseDto,
  ListCounterBoardQueryDto,
} from '../presentation/http/dto/floor.dto';
import { loadCounterSessionItems } from './load-counter-session-items';

@Injectable()
export class GetCounterBoardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    query: ListCounterBoardQueryDto,
  ): Promise<CounterBoardResponseDto> {
    const context = await this.branchAccessService.ensureAccess(
      authUser,
      query.branchId,
      COUNTER_SESSION_ROLES,
    );

    const items = await loadCounterSessionItems(this.prisma, {
      branchId: query.branchId,
      openedByStaffUserId: query.mine ? context.staffUserId : undefined,
    });

    return buildCounterBoard(items, {
      q: query.q,
      section: query.section,
      limit: query.limit ?? COUNTER_BOARD_DEFAULT_LIMIT,
      doneLimit: query.doneLimit ?? COUNTER_BOARD_DEFAULT_DONE_LIMIT,
    });
  }
}
