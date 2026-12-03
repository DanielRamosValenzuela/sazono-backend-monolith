import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BillSplitMode,
  BillSplitStatus,
  BillStatus,
  Prisma,
  Role,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { lockBill } from '../../billing/application/lock-bill';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BILL_SPLIT_INCLUDE, mapBillSplit } from './bill-split-mapper';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type {
  BillSplitResponseDto,
  CreateBillSplitDto,
} from '../presentation/http/dto/payments.dto';

const SPLITTABLE_BILL_STATUSES: BillStatus[] = [
  BillStatus.OPEN,
  BillStatus.PARTIALLY_PAID,
];

@Injectable()
export class CreateBillSplitService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}
  async executeForStaff(
    authUser: JwtPayload,
    billId: string,
    dto: CreateBillSplitDto,
  ): Promise<BillSplitResponseDto> {
    const bill = await this.loadSplittableBill(billId);

    await this.branchAccessService.ensureAccess(authUser, bill.branchId, [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.CASHIER,
    ]);

    return this.createSplit(bill, dto);
  }

  private async loadSplittableBill(billId: string) {
    const bill = await this.prisma.bill.findUnique({
      where: {
        id: billId,
      },
      include: {
        branch: {
          include: {
            settings: true,
          },
        },
      },
    });

    if (!bill) {
      throw new NotFoundException({
        message: 'La cuenta indicada no existe.',
        code: 'BILL_NOT_FOUND',
      });
    }

    return bill;
  }

  private async createSplit(
    bill: {
      id: string;
      branch: {
        settings: {
          splitBillEnabled: boolean;
        } | null;
      };
    },
    dto: CreateBillSplitDto,
  ): Promise<BillSplitResponseDto> {
    if (!bill.branch.settings?.splitBillEnabled) {
      throw new BadRequestException(
        'La sucursal no tiene habilitado el split bill.',
      );
    }

    const allocations = dto.participants.map((participant) => ({
      displayName: participant.displayName?.trim() || null,
      amount: new Prisma.Decimal(participant.amount),
    }));

    if (allocations.some((participant) => participant.amount.lte(0))) {
      throw new BadRequestException(
        'Cada participante debe tener una parte mayor a cero.',
      );
    }

    const totalAllocated = allocations.reduce(
      (total, participant) => total.add(participant.amount),
      new Prisma.Decimal(0),
    );

    const baseTime = Date.now();

    try {
      const split = await this.prisma.$transaction(async (tx) => {
        await lockBill(tx, bill.id);

        const fresh = await tx.bill.findUniqueOrThrow({
          where: { id: bill.id },
          select: { status: true, remainingAmount: true },
        });

        if (!SPLITTABLE_BILL_STATUSES.includes(fresh.status)) {
          throw new ConflictException(
            'La cuenta indicada no admite split en su estado actual.',
          );
        }

        if (fresh.remainingAmount.lte(0)) {
          throw new BadRequestException(
            'La cuenta no tiene saldo pendiente para dividir.',
          );
        }

        const existingOpenSplit = await tx.billSplit.findFirst({
          where: {
            billId: bill.id,
            status: {
              in: [BillSplitStatus.OPEN, BillSplitStatus.PARTIALLY_PAID],
            },
          },
          select: { id: true },
        });

        if (existingOpenSplit) {
          throw activeSplitConflict();
        }

        if (!totalAllocated.equals(fresh.remainingAmount)) {
          throw new BadRequestException(
            'La suma de las partes debe coincidir exactamente con el saldo pendiente de la cuenta.',
          );
        }

        return tx.billSplit.create({
          data: {
            billId: bill.id,
            splitMode: BillSplitMode.BY_AMOUNT,
            status: BillSplitStatus.OPEN,
            participants: {
              create: allocations.map((participant, index) => ({
                createdAt: new Date(baseTime + index),
                participantToken: randomUUID(),
                displayName: participant.displayName,
                allocatedAmount: participant.amount,
              })),
            },
          },
          include: BILL_SPLIT_INCLUDE,
        });
      });

      return mapBillSplit(split);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw activeSplitConflict();
      }

      throw error;
    }
  }
}

function activeSplitConflict(): ConflictException {
  return new ConflictException(
    'La cuenta ya tiene un split activo. Consulta el split actual o espera a que se complete.',
  );
}
