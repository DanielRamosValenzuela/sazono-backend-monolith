import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { ImportMenuDto } from '../presentation/http/dto/menu-transfer.dto';
import {
  parseImportFile,
  invalidImportFile,
} from './menu-transfer/parse-menu-import-file';
import {
  loadImportContext,
  runImportPlan,
  type ImportApplied,
  type RunImportInput,
} from './run-import-plan';
import type { ImportReport } from '../domain/menu-transfer';

export const IMPORT_NAME_SUFFIX = ' (importada)';

export type UploadedImportFile = { buffer: Buffer; size: number };

@Injectable()
export class ImportMenuService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
    private readonly configService: ConfigService,
  ) {}

  async preview(
    authUser: JwtPayload,
    file: UploadedImportFile | undefined,
    dto: ImportMenuDto,
  ): Promise<ImportReport> {
    return runImportPlan(await this.prepare(authUser, file, dto), 'preview');
  }

  async apply(
    authUser: JwtPayload,
    file: UploadedImportFile | undefined,
    dto: ImportMenuDto,
  ): Promise<ImportApplied> {
    return runImportPlan(await this.prepare(authUser, file, dto), 'apply');
  }

  private async prepare(
    authUser: JwtPayload,
    file: UploadedImportFile | undefined,
    dto: ImportMenuDto,
  ): Promise<RunImportInput> {
    const access = await this.branchAccessService.ensureAccess(
      authUser,
      dto.branchId,
      [Role.ADMIN],
    );

    if (!file || file.size === 0) {
      throw invalidImportFile('EMPTY');
    }

    const parsed = parseImportFile(file.buffer);
    const loaded = await loadImportContext(
      this.prisma,
      dto.branchId,
      this.configService.get<string>('SUPABASE_URL')?.trim() || null,
    );

    return {
      prisma: this.prisma,
      auditService: this.auditService,
      access,
      loaded,
      document: parsed.document,
      source: parsed.source,
      options: {
        name: dto.name ?? null,
        nameSuffix: IMPORT_NAME_SUFFIX,
        createMissingStations: dto.createMissingStations === 'true',
        defaultStationId: dto.defaultStationId ?? null,
      },
      audit: {
        action: 'MENU_IMPORTED',
        extraAfter: { format: parsed.format, fileBytes: file.size },
      },
    };
  }
}
