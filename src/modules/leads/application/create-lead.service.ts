import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { LeadStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type {
  CreateLeadDto,
  LeadResponseDto,
} from '../presentation/http/dto/leads.dto';

const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class CreateLeadService {
  private readonly logger = new Logger(CreateLeadService.name);

  constructor(private readonly prisma: PrismaService) {}

  async execute(dto: CreateLeadDto): Promise<LeadResponseDto> {
    const submitted = {
      name: dto.name.trim(),
      email: dto.email.trim().toLowerCase(),
      phone: dto.phone?.trim() || null,
      businessName: dto.businessName?.trim() || null,
      intent: dto.intent,
      message: dto.message?.trim() || null,
    };

    if (dto.website?.trim()) {
      return this.acknowledge(randomUUID(), submitted);
    }

    const duplicate = await this.prisma.lead.findFirst({
      where: {
        email: submitted.email,
        intent: submitted.intent,
        createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
      },
      select: { id: true },
    });
    if (duplicate) {
      return this.acknowledge(duplicate.id, submitted);
    }

    const lead = await this.prisma.lead.create({ data: submitted });
    this.logger.log(`Nuevo lead ${lead.id} (${lead.intent}) recibido.`);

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
      phone: string | null;
      businessName: string | null;
      intent: LeadResponseDto['intent'];
      message: string | null;
    },
  ): LeadResponseDto {
    return {
      leadId,
      ...submitted,
      status: LeadStatus.NEW,
      createdAt: new Date().toISOString(),
    };
  }
}
