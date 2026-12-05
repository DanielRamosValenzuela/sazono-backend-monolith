import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  GetDiscountsReportService,
  MAX_DISCOUNT_CSV_ROWS,
  MAX_DISCOUNT_ROWS,
} from './get-discounts-report.service';
import type { ReportScopeService } from './report-scope.service';

const authUser = { sub: 'auth-1' } as JwtPayload;
const BRANCH = '11111111-1111-4111-8111-111111111111';
const CASHIER = '22222222-2222-4222-8222-222222222222';

function scope(overrides: Record<string, unknown> = {}) {
  return {
    from: '2026-11-01',
    to: '2026-11-30',
    timeZone: 'America/Santiago',
    cashierScoped: false,
    cashierId: null,
    start: new Date('2026-11-01T03:00:00.000Z'),
    end: new Date('2026-12-01T03:00:00.000Z'),
    ...overrides,
  };
}

function record(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `d-${index}`,
    bill_id: `b-${index}`,
    created_at: new Date('2026-11-18T21:30:00.000Z'),
    ticket_number: index,
    table_name: 'M1',
    bill_item_name: null,
    type: 'PERCENT',
    value: '10',
    amount: '1500.5',
    reason_code: 'COURTESY',
    reason_text: 'Cliente frecuente',
    applied_by_id: CASHIER,
    applied_by_name: 'Ana Pérez',
    approved_by_id: null,
    approved_by_name: null,
    voided_at: null,
    void_reason: null,
    bill_subtotal: '10000',
    ...overrides,
  };
}

function aggregate(overrides: Record<string, unknown> = {}) {
  return {
    reason_code: 'COURTESY',
    applied_by_id: CASHIER,
    applied_by_name: 'Ana Pérez',
    approved_by_id: null,
    approved_by_name: null,
    voided: false,
    n: 1,
    amount: '1500',
    ...overrides,
  };
}

async function collect(stream: AsyncIterable<unknown>): Promise<string> {
  let text = '';

  for await (const chunk of stream) {
    text += String(chunk);
  }

  return text;
}

describe('GetDiscountsReportService', () => {
  const queryRaw = jest.fn();
  const resolve = jest.fn();
  const service = new GetDiscountsReportService(
    { resolve } as unknown as ReportScopeService,
    { $queryRaw: queryRaw } as unknown as PrismaService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    resolve.mockResolvedValue(scope());
  });

  describe('execute', () => {
    it('computes totals over the whole filter when rows are truncated', async () => {
      const rows = Array.from({ length: MAX_DISCOUNT_ROWS + 1 }, (_, index) =>
        record(index),
      );

      queryRaw
        .mockResolvedValueOnce(rows)
        .mockResolvedValueOnce([
          aggregate({ n: 700, amount: '1050000' }),
          aggregate({ n: 3, amount: '4000', voided: true }),
        ]);

      const result = await service.execute(authUser, BRANCH, {});

      expect(resolve).toHaveBeenCalledWith(
        authUser,
        BRANCH,
        {},
        { forCsv: false },
      );
      expect(result.truncated).toBe(true);
      expect(result.rows).toHaveLength(MAX_DISCOUNT_ROWS);
      expect(result.totals).toEqual({
        count: 700,
        amount: '1050000',
        voidedCount: 3,
      });
      expect(result.totalRows).toBe(703);
      expect(result.byCashier[0]).toMatchObject({
        key: CASHIER,
        count: 700,
        alert: true,
      });
      expect(result.byReason[0]).toMatchObject({
        key: 'COURTESY',
        label: 'Cortesía',
        count: 700,
      });
    });

    it('matches the row data when nothing is truncated and ignores voided in groups', async () => {
      queryRaw.mockResolvedValueOnce([
        record(1),
        record(2, { voided_at: new Date(), amount: '500' }),
      ]);
      queryRaw.mockResolvedValueOnce([
        aggregate({ amount: '1501' }),
        aggregate({ voided: true, amount: '500' }),
      ]);

      const result = await service.execute(authUser, BRANCH, {});

      expect(result.truncated).toBe(false);
      expect(result.totals).toEqual({
        count: 1,
        amount: '1501',
        voidedCount: 1,
      });
      expect(result.totalRows).toBe(2);
      expect(result.byReason).toHaveLength(1);
      expect(result.byCashier[0].alert).toBe(false);
      expect(result.rows.map((row) => row.voided)).toEqual([false, true]);
    });

    it('groups approvers only for approved active discounts', async () => {
      queryRaw.mockResolvedValueOnce([]);
      queryRaw.mockResolvedValueOnce([
        aggregate({ approved_by_id: 'ap-1', approved_by_name: 'Luis' }),
        aggregate({ approved_by_id: null }),
        aggregate({
          approved_by_id: 'ap-2',
          approved_by_name: 'Eva',
          voided: true,
        }),
      ]);

      const result = await service.execute(authUser, BRANCH, {});

      expect(result.byApprover).toEqual([
        { key: 'ap-1', label: 'Luis', count: 1, amount: '1500', alert: false },
      ]);
    });

    it('flags highPercent only for active rows with 80% or more of the subtotal', async () => {
      queryRaw.mockResolvedValueOnce([
        record(1, { amount: '8000' }),
        record(2, { amount: '7999' }),
        record(3, { amount: '9000', voided_at: new Date() }),
        record(4, { amount: '9000', bill_subtotal: '0' }),
      ]);
      queryRaw.mockResolvedValueOnce([]);

      const result = await service.execute(authUser, BRANCH, {});

      expect(result.rows.map((row) => row.highPercent)).toEqual([
        true,
        false,
        false,
        false,
      ]);
    });

    it('runs the row query first and the aggregate second with the same cashier scope', async () => {
      resolve.mockResolvedValue(
        scope({ cashierScoped: true, cashierId: CASHIER }),
      );
      queryRaw.mockResolvedValue([]);

      await service.execute(authUser, BRANCH, { cashierId: 'other' });

      expect(queryRaw).toHaveBeenCalledTimes(2);

      const [rowsSql, aggregateSql] = queryRaw.mock.calls.map(
        ([sql]: [Prisma.Sql]) => sql,
      );

      expect(rowsSql.sql).toContain('LIMIT');
      expect(rowsSql.sql).not.toContain('GROUP BY');
      expect(aggregateSql.sql).toContain('GROUP BY');
      expect(rowsSql.values).toContain(CASHIER);
      expect(aggregateSql.values).toContain(CASHIER);
      expect(rowsSql.values).toContain(MAX_DISCOUNT_ROWS + 1);
      expect(aggregateSql.values).not.toContain('other');
    });
  });

  describe('executeCsv', () => {
    const HEADERS_ES =
      'Fecha;Comanda;Mesa;Línea;Tipo;Valor;Monto;Motivo;Detalle del motivo;Aplicado por;Aprobado por;Estado;Motivo de anulación;Alerta';
    const HEADERS_EN =
      'Date;Order;Table;Line;Type;Value;Amount;Reason;Reason detail;Applied by;Approved by;Status;Void reason;Alert';

    it('builds the Spanish CSV with BOM, CRLF and decimal comma', async () => {
      queryRaw.mockResolvedValueOnce([
        record(7),
        record(8, {
          type: 'AMOUNT',
          bill_item_name: 'Pisco sour',
          voided_at: new Date(),
          void_reason: 'Error',
          amount: '9000',
          bill_subtotal: '10000',
        }),
      ]);

      const download = await service.executeCsv(authUser, BRANCH, {});
      const text = await collect(download.stream);
      const lines = text.split('\r\n');

      expect(download.filename).toBe(
        `descuentos_${BRANCH}_2026-11-01_2026-11-30.csv`,
      );
      expect(text.startsWith('\uFEFF')).toBe(true);
      expect(lines[0]).toBe(`\uFEFF${HEADERS_ES}`);
      expect(lines[1]).toBe(
        '18-11-2026 18:30;7;M1;;Porcentaje;10;1500,5;Cortesía;Cliente frecuente;Ana Pérez;;Vigente;;No',
      );
      expect(lines[2]).toContain(';Pisco sour;Monto fijo;10;9000;');
      expect(lines[2]).toContain(';Anulado;Error;No');
      expect(lines[3]).toBe('');
    });

    it('builds the English CSV with the same rows', async () => {
      queryRaw.mockResolvedValueOnce([
        record(1, { reason_code: 'STAFF_MEAL', amount: '9000' }),
      ]);

      const download = await service.executeCsv(authUser, BRANCH, {
        locale: 'en',
      });
      const lines = (await collect(download.stream)).split('\r\n');

      expect(lines[0]).toBe(`\uFEFF${HEADERS_EN}`);
      expect(lines[1]).toContain(';Percent;10;9000;Staff meal;');
      expect(lines[1].endsWith(';Active;;Yes')).toBe(true);
    });

    it('falls back to Spanish for an unknown locale', async () => {
      queryRaw.mockResolvedValueOnce([]);

      const download = await service.executeCsv(authUser, BRANCH, {
        locale: 'fr',
      });

      expect((await collect(download.stream)).split('\r\n')[0]).toBe(
        `\uFEFF${HEADERS_ES}`,
      );
    });

    it('neutralizes formulas in the reason detail', async () => {
      queryRaw.mockResolvedValueOnce([record(1, { reason_text: '=1+1' })]);

      const download = await service.executeCsv(authUser, BRANCH, {});

      expect(await collect(download.stream)).toContain(";'=1+1;");
    });

    it('adds the truncation row only above 10000 rows', async () => {
      const make = (count: number) =>
        Array.from({ length: count }, (_, index) => record(index));

      queryRaw.mockResolvedValueOnce(make(MAX_DISCOUNT_CSV_ROWS));
      const exact = (
        await collect((await service.executeCsv(authUser, BRANCH, {})).stream)
      ).split('\r\n');

      queryRaw.mockResolvedValueOnce(make(MAX_DISCOUNT_CSV_ROWS + 1));
      const over = (
        await collect((await service.executeCsv(authUser, BRANCH, {})).stream)
      ).split('\r\n');

      expect(exact).toHaveLength(MAX_DISCOUNT_CSV_ROWS + 2);
      expect(over).toHaveLength(MAX_DISCOUNT_CSV_ROWS + 3);
      expect(
        over[MAX_DISCOUNT_CSV_ROWS + 1].startsWith(
          'RESULTADO TRUNCADO: refina el rango o los filtros;',
        ),
      ).toBe(true);
    });

    it('skips the aggregate query and resolves the scope for CSV', async () => {
      queryRaw.mockResolvedValueOnce([]);

      await service.executeCsv(authUser, BRANCH, { locale: 'en' });

      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(resolve).toHaveBeenCalledWith(
        authUser,
        BRANCH,
        { locale: 'en' },
        { forCsv: true },
      );
      expect(queryRaw.mock.calls[0][0].values).toContain(
        MAX_DISCOUNT_CSV_ROWS + 1,
      );
    });
  });
});
