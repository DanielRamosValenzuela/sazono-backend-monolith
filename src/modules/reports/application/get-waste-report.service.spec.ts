import { ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { GetWasteReportService } from './get-waste-report.service';
import type { ReportScopeService } from './report-scope.service';

const authUser = { sub: 'auth-1' } as JwtPayload;
const BRANCH = '11111111-1111-4111-8111-111111111111';

async function collect(stream: AsyncIterable<unknown>): Promise<string> {
  let text = '';

  for await (const chunk of stream) {
    text += String(chunk);
  }

  return text;
}

describe('GetWasteReportService', () => {
  const queryRaw = jest.fn();
  const resolve = jest.fn();
  const service = new GetWasteReportService(
    { resolve } as unknown as ReportScopeService,
    { $queryRaw: queryRaw } as unknown as PrismaService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    resolve.mockResolvedValue({
      from: '2026-11-01',
      to: '2026-11-30',
      timeZone: 'America/Santiago',
      start: new Date('2026-11-01T03:00:00.000Z'),
      end: new Date('2026-12-01T03:00:00.000Z'),
    });
    queryRaw.mockResolvedValue([
      {
        item_name: 'Lomo saltado',
        station_name: 'Cocina',
        quantity: 2,
        amount: '18000',
        refunds: 1,
      },
      {
        item_name: 'Pisco sour',
        station_name: '-',
        quantity: 1,
        amount: '5500.5',
        refunds: 1,
      },
    ]);
  });

  it('keeps the JSON totals and the unassigned station', async () => {
    const result = await service.execute(authUser, BRANCH, {});

    expect(resolve).toHaveBeenCalledWith(
      authUser,
      BRANCH,
      {},
      { forCsv: false, fullAccessOnly: true },
    );
    expect(result.totals).toEqual({ quantity: 3, amount: '23501' });
    expect(result.byStation.map((entry) => entry.station)).toEqual([
      'Cocina',
      '-',
    ]);
  });

  it('exports the Spanish CSV with a TOTAL row', async () => {
    const download = await service.executeCsv(authUser, BRANCH, {});
    const lines = (await collect(download.stream)).split('\r\n');

    expect(download.filename).toBe(`merma_${BRANCH}_2026-11-01_2026-11-30.csv`);
    expect(lines[0]).toBe('\uFEFFProducto;Estación;Cantidad;Monto;Reembolsos');
    expect(lines[1]).toBe('Lomo saltado;Cocina;2;18000;1');
    expect(lines[2]).toBe('Pisco sour;;1;5501;1');
    expect(lines[3]).toBe('TOTAL;;3;23501;');
    expect(resolve).toHaveBeenCalledWith(
      authUser,
      BRANCH,
      {},
      { forCsv: true, fullAccessOnly: true },
    );
  });

  it('exports the English headers', async () => {
    const download = await service.executeCsv(authUser, BRANCH, {
      locale: 'en',
    });

    expect((await collect(download.stream)).split('\r\n')[0]).toBe(
      '\uFEFFProduct;Station;Quantity;Amount;Refunds',
    );
  });

  it('rejects roles without full access', async () => {
    resolve.mockRejectedValue(new ForbiddenException());

    await expect(
      service.executeCsv(authUser, BRANCH, {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
