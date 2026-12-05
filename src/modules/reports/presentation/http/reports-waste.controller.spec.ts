import { StreamableFile } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Readable } from 'node:stream';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import type { GetWasteReportService } from '../../application/get-waste-report.service';
import { WasteReportQueryDto } from './dto/reports-csv.dto';
import { ReportsWasteController } from './reports-waste.controller';

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};
const BRANCH = '11111111-1111-4111-8111-111111111111';

describe('ReportsWasteController', () => {
  const execute = jest.fn();
  const executeCsv = jest.fn();
  const controller = new ReportsWasteController({
    execute,
    executeCsv,
  } as unknown as GetWasteReportService);

  beforeEach(() => jest.resetAllMocks());

  it('returns the JSON report without a format', async () => {
    execute.mockResolvedValue({ rows: [] });

    await expect(controller.getWaste(authUser, BRANCH, {})).resolves.toEqual({
      rows: [],
    });
    expect(executeCsv).not.toHaveBeenCalled();
  });

  it('returns a CSV file for format=csv', async () => {
    executeCsv.mockResolvedValue({
      filename: 'merma_x.csv',
      stream: Readable.from(['a']),
    });

    const result = await controller.getWaste(authUser, BRANCH, {
      format: 'csv',
    });

    expect(result).toBeInstanceOf(StreamableFile);
    expect((result as StreamableFile).getHeaders()).toMatchObject({
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="merma_x.csv"',
    });
  });

  it('validates format and locale', () => {
    const check = (query: object) =>
      validateSync(plainToInstance(WasteReportQueryDto, query));

    expect(check({ format: 'csv', locale: 'en' })).toHaveLength(0);
    expect(check({ format: 'xml' }).length).toBeGreaterThan(0);
    expect(check({ locale: 'fr' }).length).toBeGreaterThan(0);
  });
});
