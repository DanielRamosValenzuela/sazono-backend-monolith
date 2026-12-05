import { StreamableFile } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Readable } from 'node:stream';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import type { GetDiscountsReportService } from '../../application/get-discounts-report.service';
import { DiscountsReportQueryDto } from './dto/reports-discounts.dto';
import { ReportsDiscountsController } from './reports-discounts.controller';

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};
const BRANCH = '11111111-1111-4111-8111-111111111111';

describe('ReportsDiscountsController', () => {
  const execute = jest.fn();
  const executeCsv = jest.fn();
  const controller = new ReportsDiscountsController({
    execute,
    executeCsv,
  } as unknown as GetDiscountsReportService);

  beforeEach(() => jest.resetAllMocks());

  it('returns the JSON report without a format', async () => {
    execute.mockResolvedValue({ rows: [] });

    await expect(
      controller.getDiscounts(authUser, BRANCH, {}),
    ).resolves.toEqual({ rows: [] });
    expect(executeCsv).not.toHaveBeenCalled();
  });

  it('returns a CSV file for format=csv', async () => {
    executeCsv.mockResolvedValue({
      filename: 'descuentos_x.csv',
      stream: Readable.from(['a']),
    });

    const result = await controller.getDiscounts(authUser, BRANCH, {
      format: 'csv',
      locale: 'en',
    });

    expect(result).toBeInstanceOf(StreamableFile);
    expect((result as StreamableFile).getHeaders()).toEqual({
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="descuentos_x.csv"',
      length: undefined,
    });
    expect(executeCsv).toHaveBeenCalledWith(authUser, BRANCH, {
      format: 'csv',
      locale: 'en',
    });
  });

  it('validates format and locale', () => {
    const check = (query: object) =>
      validateSync(plainToInstance(DiscountsReportQueryDto, query));

    expect(check({ format: 'csv', locale: 'en' })).toHaveLength(0);
    expect(check({ format: 'xml' }).length).toBeGreaterThan(0);
    expect(check({ locale: 'fr' }).length).toBeGreaterThan(0);
  });
});
