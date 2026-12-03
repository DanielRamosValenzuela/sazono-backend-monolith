import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type {
  LeadResponseDto,
  LeadSummaryResponseDto,
  ListLeadsQueryDto,
} from '../presentation/http/dto/leads.dto';

export const DEFAULT_LEADS_PAGE_SIZE = 200;

@Injectable()
export class ListLeadsService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(query: ListLeadsQueryDto = {}): Promise<LeadResponseDto[]> {
    const leads = await this.prisma.lead.findMany({
      where: query.status ? { status: query.status } : undefined,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.take ?? DEFAULT_LEADS_PAGE_SIZE,
      skip: query.skip ?? 0,
    });

    return leads.map((lead) => ({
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
