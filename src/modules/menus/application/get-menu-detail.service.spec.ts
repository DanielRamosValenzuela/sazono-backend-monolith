import { NotFoundException } from '@nestjs/common';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { GetMenuDetailService } from './get-menu-detail.service';

describe('GetMenuDetailService', () => {
  it('answers 404 when the menu does not exist', async () => {
    const ensureAccess = jest.fn();
    const service = new GetMenuDetailService(
      {
        menu: { findUnique: jest.fn().mockResolvedValue(null) },
      } as unknown as PrismaService,
      { ensureAccess } as unknown as BranchAccessService,
    );

    await expect(
      service.execute({ sub: 'auth-1' } as unknown as JwtPayload, 'menu-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(ensureAccess).not.toHaveBeenCalled();
  });
});
