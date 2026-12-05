import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { LeadStatus, type Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { LeadNotificationService } from './lead-notification.service';
import type {
  CreateLeadDto,
  LeadResponseDto,
} from '../presentation/http/dto/leads.dto';

const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;
const COALESCE_WINDOW_MS = 60_000;

@Injectable()
export class CreateLeadService {
  private readonly logger = new Logger(CreateLeadService.name);
  private readonly recentLeads = new Map<
    string,
    { at: number; lead: Promise<LeadResponseDto> }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly notification: LeadNotificationService,
  ) {}

  execute(dto: CreateLeadDto): Promise<LeadResponseDto> {
    const data = {
      name: dto.name.trim(),
      email: dto.email.trim().toLowerCase(),
      phone: dto.phone?.trim() || null,
      businessName: dto.businessName?.trim() || null,
      intent: dto.intent,
      message: dto.message?.trim() || null,
    };

    if (dto.website?.trim()) {
      return Promise.resolve(this.acknowledge(randomUUID(), data));
    }

    const key = JSON.stringify(data);
    const now = Date.now();

    for (const [recentKey, recent] of this.recentLeads) {
      if (now - recent.at > COALESCE_WINDOW_MS) {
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
    data: Prisma.LeadUncheckedCreateInput & {
      name: string;
      email: string;
      intent: LeadResponseDto['intent'];
    },
  ): Promise<LeadResponseDto> {
    const existing = await this.prisma.lead.findFirst({
      where: {
        email: data.email,
        intent: data.intent,
        createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
      },
      select: { id: true },
    });

    if (existing) {
      return this.acknowledge(existing.id, data);
    }

    const lead = await this.prisma.lead.create({ data });
    this.logger.log(`Nuevo lead ${lead.id} (${lead.intent}) recibido.`);
    void this.notification.notify(lead).catch(() => {
      this.logger.warn('No se pudo preparar el aviso del lead.');
    });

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

  private acknowledge(
    leadId: string,
    submitted: {
      name: string;
      email: string;
      phone?: string | null;
      businessName?: string | null;
      intent: LeadResponseDto['intent'];
      message?: string | null;
    },
  ): LeadResponseDto {
    return {
      leadId,
      name: submitted.name,
      email: submitted.email,
      phone: submitted.phone ?? null,
      businessName: submitted.businessName ?? null,
      intent: submitted.intent,
      message: submitted.message ?? null,
      status: LeadStatus.NEW,
      createdAt: new Date().toISOString(),
    };
  }
}
