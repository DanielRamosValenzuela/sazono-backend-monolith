import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';

export const DEFAULT_TIP_PERCENT = 0;
export const DEFAULT_TIP_PRESETS = [0, 5, 10];
const MISSING_COLUMNS_RETRY_MS = 30_000;

export type TipConfig = {
  tipDefaultPercent: number;
  tipPresets: number[];
};

export type TipConfigPatch = {
  tipDefaultPercent?: number;
  tipPresets?: number[];
};

type TipConfigRow = {
  branch_id: string;
  tip_default_percent: number;
  tip_presets: number[];
};

@Injectable()
export class BranchTipConfigService {
  private columnsReadyAt: number | null = null;
  private columnsMissingUntil = 0;

  constructor(private readonly prisma: PrismaService) {}

  async isAvailable(): Promise<boolean> {
    if (this.columnsReadyAt !== null) {
      return true;
    }

    if (Date.now() < this.columnsMissingUntil) {
      return false;
    }

    const rows = await this.prisma.$queryRaw<{ column_name: string }[]>(
      Prisma.sql`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'branch_settings' AND column_name IN ('tip_default_percent', 'tip_presets')`,
    );

    if (rows.length === 2) {
      this.columnsReadyAt = Date.now();
      return true;
    }

    this.columnsMissingUntil = Date.now() + MISSING_COLUMNS_RETRY_MS;
    return false;
  }

  async readMany(branchIds: string[]): Promise<Map<string, TipConfig> | null> {
    if (branchIds.length === 0 || !(await this.isAvailable())) {
      return null;
    }

    const rows = await this.prisma.$queryRaw<TipConfigRow[]>(
      Prisma.sql`SELECT branch_id::text AS branch_id, tip_default_percent::int AS tip_default_percent, tip_presets::int[] AS tip_presets FROM branch_settings WHERE branch_id IN (${Prisma.join(branchIds.map((id) => Prisma.sql`${id}::uuid`))})`,
    );

    return new Map(
      rows.map((row) => [
        row.branch_id,
        {
          tipDefaultPercent: row.tip_default_percent,
          tipPresets: row.tip_presets.map(Number),
        },
      ]),
    );
  }

  async readOne(branchId: string): Promise<TipConfig | null> {
    const configs = await this.readMany([branchId]);

    if (configs === null) {
      return null;
    }

    return (
      configs.get(branchId) ?? {
        tipDefaultPercent: DEFAULT_TIP_PERCENT,
        tipPresets: DEFAULT_TIP_PRESETS,
      }
    );
  }

  async ensureWritable(): Promise<void> {
    if (!(await this.isAvailable())) {
      throw new ServiceUnavailableException({
        message:
          'La propina sugerida todavía no está disponible en este servidor.',
        code: 'TIP_CONFIG_UNAVAILABLE',
      });
    }
  }

  async write(
    tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
    branchId: string,
    patch: TipConfigPatch,
  ): Promise<void> {
    const assignments: Prisma.Sql[] = [];

    if (patch.tipDefaultPercent !== undefined) {
      assignments.push(
        Prisma.sql`tip_default_percent = ${patch.tipDefaultPercent}::smallint`,
      );
    }

    if (patch.tipPresets !== undefined) {
      const presets = [...new Set(patch.tipPresets)].sort(
        (left, right) => left - right,
      );
      assignments.push(
        Prisma.sql`tip_presets = ARRAY[${Prisma.join(presets.map((percent) => Prisma.sql`${percent}::smallint`))}]::smallint[]`,
      );
    }

    if (assignments.length === 0) {
      return;
    }

    await tx.$executeRaw(
      Prisma.sql`UPDATE branch_settings SET ${Prisma.join(assignments)}, updated_at = now() WHERE branch_id = ${branchId}::uuid`,
    );
  }
}
