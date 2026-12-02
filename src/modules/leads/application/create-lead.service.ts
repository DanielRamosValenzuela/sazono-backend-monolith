import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type {
  CreateLeadDto,
  LeadResponseDto,
} from '../presentation/http/dto/leads.dto';

const DUPLICATE_WINDOW_MS = 60_000;

@Injectable()
export class CreateLeadService {
  private readonly recentLeads = new Map<
    string,
    { at: number; lead: Promise<LeadResponseDto> }
  >();

  constructor(private readonly prisma: PrismaService) {}

  execute(dto: CreateLeadDto): Promise<LeadResponseDto> {
    const data = {
      name: dto.name.trim(),
      email: dto.email.trim().toLowerCase(),
      phone: dto.phone?.trim() || null,
      businessName: dto.businessName?.trim() || null,
      intent: dto.intent,
      message: dto.message?.trim() || null,
    };
    const key = JSON.stringify(data);
    const now = Date.now();

    for (const [recentKey, recent] of this.recentLeads) {
      if (now - recent.at > DUPLICATE_WINDOW_MS) {
        this.recentLeads.delete(recentKey);
      }
    }

    const duplicate = this.recentLeads.get(key);

    if (duplicate) {
      return duplicate.lead;
    }

    const lead = this.persist(data);
    this.recentLeads.set(key, { at: now, lead });
    lead.catch(() => this.recentLeads.delete(key));

    return lead;
  }

  private async persist(
    data: Prisma.LeadUncheckedCreateInput,
  ): Promise<LeadResponseDto> {
    const lead = await this.prisma.lead.create({ data });

    return {
      leadId: lead.id,
      name: lead.name,
      email: lead.email,
      phone: lead.phone,
      businessName: lead.businessName,
      intent: lead.intent,
      message: lead.message,
      status: lead.status,
      createdAt: lead.createdAt.toISOString(),
    };
  }
}
