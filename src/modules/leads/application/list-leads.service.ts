import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type {
  LeadResponseDto,
  LeadSummaryResponseDto,
  ListLeadsQueryDto,
  PaginatedLeadsResponseDto,
} from '../presentation/http/dto/leads.dto';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

@Injectable()
export class ListLeadsService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(
    query: ListLeadsQueryDto = {},
  ): Promise<LeadResponseDto[] | PaginatedLeadsResponseDto> {
    const isPaginated =
      query.q !== undefined ||
      query.status !== undefined ||
      query.limit !== undefined ||
      query.offset !== undefined;
    const limit = isPaginated
      ? (query.limit ?? DEFAULT_PAGE_SIZE)
      : MAX_PAGE_SIZE;
    const offset = query.offset ?? 0;
    const where = this.buildWhere(query);

    const [leads, total] = await Promise.all([
      this.prisma.lead.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: limit,
        skip: offset,
      }),
      isPaginated ? this.prisma.lead.count({ where }) : 0,
    ]);

    const items = leads.map((lead) => ({
      leadId: lead.id,
      name: lead.name,
      email: lead.email,
      phone: lead.phone,
      businessName: lead.businessName,
      intent: lead.intent,
      message: lead.message,
      status: lead.status,
      createdAt: lead.createdAt.toISOString(),
    }));

    return isPaginated ? { items, total, limit, offset } : items;
  }

  private buildWhere(query: ListLeadsQueryDto): Prisma.LeadWhereInput {
    const where: Prisma.LeadWhereInput = {};

    if (query.status) {
      where.status = query.status;
    }

    if (query.q) {
      where.OR = [
        { name: { contains: query.q, mode: 'insensitive' } },
        { email: { contains: query.q, mode: 'insensitive' } },
        { businessName: { contains: query.q, mode: 'insensitive' } },
        { phone: { contains: query.q, mode: 'insensitive' } },
      ];
    }

    return where;
  }

  async summary(): Promise<LeadSummaryResponseDto> {
    const groups = await this.prisma.lead.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const counts = { NEW: 0, CONTACTED: 0, CLOSED: 0 };
    for (const group of groups) {
      counts[group.status] = group._count._all;
    }
    return {
      ...counts,
      total: counts.NEW + counts.CONTACTED + counts.CLOSED,
    };
  }
}
