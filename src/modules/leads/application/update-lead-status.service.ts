import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type {
  LeadResponseDto,
  UpdateLeadStatusDto,
} from '../presentation/http/dto/leads.dto';

@Injectable()
export class UpdateLeadStatusService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(
    leadId: string,
    dto: UpdateLeadStatusDto,
  ): Promise<LeadResponseDto> {
    try {
      const lead = await this.prisma.lead.update({
        where: { id: leadId },
        data: { status: dto.status },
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
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        throw new NotFoundException({
          message: 'El contacto no existe.',
          code: 'LEAD_NOT_FOUND',
        });
      }
      throw error;
    }
  }
}
