import type { PrismaService } from '../../../common/prisma/prisma.service';
import {
  BranchTipConfigService,
  DEFAULT_TIP_PERCENT,
  DEFAULT_TIP_PRESETS,
} from './branch-tip-config.service';

describe('BranchTipConfigService', () => {
  const queryRawMock = jest.fn();
  const executeRawMock = jest.fn();
  const prisma = { $queryRaw: queryRawMock } as unknown as PrismaService;
  const columns = [
    { column_name: 'tip_default_percent' },
    { column_name: 'tip_presets' },
  ];
  let service: BranchTipConfigService;

  beforeEach(() => {
    jest.resetAllMocks();
    service = new BranchTipConfigService(prisma);
  });

  it('reports unavailable and reads nothing while the columns are missing', async () => {
    queryRawMock.mockResolvedValue([]);

    await expect(service.readMany(['b1'])).resolves.toBeNull();
    await expect(service.readOne('b1')).resolves.toBeNull();
    await expect(service.ensureWritable()).rejects.toMatchObject({
      response: { code: 'TIP_CONFIG_UNAVAILABLE' },
    });
    expect(queryRawMock).toHaveBeenCalledTimes(1);
  });

  it('checks the columns once and then reads the stored configuration', async () => {
    queryRawMock.mockResolvedValueOnce(columns).mockResolvedValue([
      {
        branch_id: 'b1',
        tip_default_percent: 10,
        tip_presets: ['0', '10', '15'],
      },
    ]);

    const configs = await service.readMany(['b1']);
    await service.readMany(['b1']);

    expect(configs?.get('b1')).toEqual({
      tipDefaultPercent: 10,
      tipPresets: [0, 10, 15],
    });
    expect(queryRawMock).toHaveBeenCalledTimes(3);
  });

  it('falls back to the defaults for a branch without a settings row', async () => {
    queryRawMock.mockResolvedValueOnce(columns).mockResolvedValue([]);

    await expect(service.readOne('b9')).resolves.toEqual({
      tipDefaultPercent: DEFAULT_TIP_PERCENT,
      tipPresets: DEFAULT_TIP_PRESETS,
    });
  });

  it('writes only the sent fields with sorted unique presets', async () => {
    await service.write({ $executeRaw: executeRawMock }, 'b1', {
      tipPresets: [15, 0, 10, 10],
    });

    expect(executeRawMock).toHaveBeenCalledTimes(1);
    const statement = executeRawMock.mock.calls[0][0] as {
      sql: string;
      values: unknown[];
    };
    expect(statement.sql).toContain('tip_presets = ARRAY[');
    expect(statement.sql).not.toContain('tip_default_percent');
    expect(statement.values).toEqual([0, 10, 15, 'b1']);
  });

  it('skips the statement when there is nothing to write', async () => {
    await service.write({ $executeRaw: executeRawMock }, 'b1', {});

    expect(executeRawMock).not.toHaveBeenCalled();
  });
});
