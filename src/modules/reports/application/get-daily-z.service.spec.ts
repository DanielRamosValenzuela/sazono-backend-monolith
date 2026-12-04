import { Prisma } from '@prisma/client';
import { LoginProfileType } from '../../auth/dto/login.dto';
import {
  GetDailyZService,
  allocateCollectedLines,
  buildDailyZAfterRefunds,
  buildDailyZCash,
  buildDailyZCategories,
  buildDailyZItems,
  buildDailyZRefunds,
  buildDailyZSales,
  buildCollectedHierarchyLines,
  reconcileRefundVat,
  withUnallocatedRemainder,
  DAILY_Z_MAX_ITEMS,
  DAILY_Z_OTHER_ITEMS_LABEL,
} from './get-daily-z.service';
import { EMPTY_FILTERS, type ReportScope } from './report-types';

const methods = [
  {
    method: 'CASH',
    payments: 2,
    bills: 2,
    amount: 11900,
    tip: 1000,
    refunded: 0,
  },
  {
    method: 'CREDIT_CARD',
    payments: 1,
    bills: 1,
    amount: 23800,
    tip: 2380,
    refunded: 0,
  },
];
const range = { first_number: 10, last_number: 12, bills: 3 };

describe('daily Z builders', () => {
  it('reports the money collected on bills that are not closed apart from the document count', () => {
    const sales = buildDailyZSales(methods, {
      ...range,
      partial_bills: 2,
      partial_amount: 7000,
    });

    expect(sales.documents.count).toBe(3);
    expect(sales.total).toBe('35700');
    expect(sales.partialCollections).toEqual({ bills: 2, amount: '7000' });
    expect(buildDailyZSales(methods, range).partialCollections).toEqual({
      bills: 0,
      amount: '0',
    });
  });

  it('splits consumption into net and vat and keeps tips apart', () => {
    const sales = buildDailyZSales(methods, range);

    expect(sales.total).toBe('35700');
    expect(sales.netAmount).toBe('30000');
    expect(sales.vatAmount).toBe('5700');
    expect(sales.exemptAmount).toBe('0');
    expect(sales.tipAmount).toBe('3380');
    expect(sales.documents).toEqual({
      count: 3,
      firstNumber: 10,
      lastNumber: 12,
    });
  });

  it('satisfies net + exempt + vat + tips = collected', () => {
    const sales = buildDailyZSales(methods, range);
    const rebuilt = new Prisma.Decimal(sales.netAmount)
      .add(sales.exemptAmount)
      .add(sales.vatAmount)
      .add(sales.tipAmount);

    expect(rebuilt.toString()).toBe(sales.collected);
    expect(sales.collected).toBe('39080');
  });

  it('subtracts credit note net, vat and tip after refunds', () => {
    const sales = buildDailyZSales(methods, range);
    const refunds = buildDailyZRefunds({
      refunds: 1,
      amount: 5950,
      tip: 0,
      net: 5000,
      vat: 950,
      pending_credit_notes: 1,
    });
    const after = buildDailyZAfterRefunds(sales, refunds);

    expect(after.netAmount).toBe('25000');
    expect(after.vatAmount).toBe('4750');
    expect(refunds.pendingCreditNotes).toBe(1);
  });

  it('derives net and vat after refunds from the integer total so the Z matches the sales report', () => {
    const sales = buildDailyZSales(methods, range);
    const refunds = buildDailyZRefunds({
      refunds: 2,
      amount: 2000,
      tip: 0,
      net: 1680,
      vat: 320,
      pending_credit_notes: 0,
    });
    const after = buildDailyZAfterRefunds(sales, refunds);
    const reconciled = reconcileRefundVat(sales, refunds, after);

    expect(after.netAmount).toBe('28319');
    expect(after.vatAmount).toBe('5381');
    expect(
      new Prisma.Decimal(after.netAmount).add(after.vatAmount).toString(),
    ).toBe('33700');
    expect(reconciled.netAmount).toBe('1681');
    expect(reconciled.vatAmount).toBe('319');
    expect(
      new Prisma.Decimal(sales.netAmount).sub(reconciled.netAmount).toString(),
    ).toBe(after.netAmount);
    expect(
      new Prisma.Decimal(sales.vatAmount).sub(reconciled.vatAmount).toString(),
    ).toBe(after.vatAmount);
    expect(reconciled.consumption).toBe('2000');
  });

  it('groups categories by their top level', () => {
    const rows = buildDailyZCategories([
      {
        category_path: ['Cafe', 'Calientes'],
        item_name: 'a',
        station_name: 's',
        amount: 3000,
        quantity: 2,
        cancelled_quantity: 0,
      },
      {
        category_path: ['Cafe', 'Frios'],
        item_name: 'b',
        station_name: 's',
        amount: 1000,
        quantity: 1,
        cancelled_quantity: 0,
      },
      {
        category_path: null,
        item_name: 'c',
        station_name: 's',
        amount: 1000,
        quantity: 1,
        cancelled_quantity: 0,
      },
    ]);

    expect(rows[0]).toMatchObject({
      category: 'Cafe',
      amount: '4000',
      quantity: 3,
      share: 80,
    });
    expect(rows).toHaveLength(2);
  });

  it('reconciles categories with collected sales across paid, partial and abandoned bills', () => {
    const line = (
      bill_id: string,
      collected: number,
      category: string,
      amount: number,
    ) => ({
      bill_id,
      collected,
      category_path: [category],
      item_name: category,
      station_name: 's',
      amount,
      quantity: 1,
      cancelled_quantity: 0,
    });
    const rows = buildDailyZCategories(
      allocateCollectedLines([
        line('paid', 10000, 'Cafe', 6000),
        line('paid', 10000, 'Postres', 4000),
        line('partial', 5000, 'Cafe', 10000),
        line('partial', 5000, 'Postres', 10000),
        line('abandoned', 3333, 'Cafe', 5000),
        line('abandoned', 3333, 'Postres', 5000),
        line('abandoned', 3333, 'Otros', 5000),
        line('unpaid', 0, 'Cafe', 9000),
      ]),
    );
    const total = rows.reduce((acc, row) => acc + Number(row.amount), 0);
    const sales = buildDailyZSales(
      [{ ...methods[0], amount: 18333, tip: 0 }],
      range,
    );

    expect(total).toBe(Number(sales.total));
    expect(rows.find((row) => row.category === 'Cafe')?.amount).toBe('9611');
  });

  describe('buildDailyZItems', () => {
    const line = (item_name: string, amount: number, quantity: number) => ({
      category_path: ['Cafe'],
      item_name,
      station_name: 's',
      amount,
      quantity,
      cancelled_quantity: 0,
    });

    it('groups by item name, sorts by amount desc then name asc and computes the share', () => {
      const rows = buildDailyZItems([
        line('Te', 1000, 1),
        line('Cafe', 2000, 2),
        line('Te', 1000, 1),
        line('Agua', 2000, 1),
      ]);

      expect(rows).toEqual([
        { name: 'Agua', quantity: 1, amount: '2000', share: 33.33 },
        { name: 'Cafe', quantity: 2, amount: '2000', share: 33.33 },
        { name: 'Te', quantity: 2, amount: '2000', share: 33.33 },
      ]);
    });

    it('returns an empty list without lines', () => {
      expect(buildDailyZItems([])).toEqual([]);
    });

    it('keeps the row for money no product explains', () => {
      const rows = buildDailyZItems(
        withUnallocatedRemainder([line('Cafe', 3000, 1)], 3500),
      );

      expect(rows).toEqual([
        { name: 'Cafe', quantity: 1, amount: '3000', share: 85.71 },
        {
          name: '(Sin detalle de productos)',
          quantity: 0,
          amount: '500',
          share: 14.29,
        },
      ]);
    });

    it('caps the list and adds one row with the sum of the rest', () => {
      const lines = Array.from({ length: DAILY_Z_MAX_ITEMS + 25 }, (_, i) =>
        line(`P${String(i).padStart(3, '0')}`, 1000 + i, 1),
      );
      const rows = buildDailyZItems(lines);
      const total = lines.reduce((acc, row) => acc + Number(row.amount), 0);

      expect(rows).toHaveLength(DAILY_Z_MAX_ITEMS + 1);
      expect(rows[0].name).toBe(
        `P${String(DAILY_Z_MAX_ITEMS + 24).padStart(3, '0')}`,
      );
      expect(rows[DAILY_Z_MAX_ITEMS]).toMatchObject({
        name: DAILY_Z_OTHER_ITEMS_LABEL,
        quantity: 25,
      });
      expect(rows.reduce((acc, row) => acc + Number(row.amount), 0)).toBe(
        total,
      );
    });
  });

  describe('withUnallocatedRemainder', () => {
    const allocated = [
      {
        category_path: ['Cafe'],
        item_name: 'a',
        station_name: 's',
        amount: 10000,
        quantity: 2,
        cancelled_quantity: 0,
      },
    ];

    it('returns the lines unchanged when they already add up to the collected total', () => {
      expect(withUnallocatedRemainder(allocated, 10000)).toBe(allocated);
    });

    it('appends one row with the collected money no product line explains', () => {
      const lines = withUnallocatedRemainder(allocated, 71200);

      expect(lines).toHaveLength(2);
      expect(lines[1]).toMatchObject({
        category_path: ['(Sin detalle de productos)'],
        item_name: '(Sin detalle de productos)',
        amount: new Prisma.Decimal(61200),
        quantity: 0,
      });
    });

    it('keeps the categories of the Z equal to the total sales when a paid bill had every item cancelled', () => {
      const rows = buildDailyZCategories(
        withUnallocatedRemainder(
          allocateCollectedLines([
            {
              bill_id: 'ok',
              collected: 10000,
              category_path: ['Cafe'],
              item_name: 'a',
              station_name: 's',
              amount: 10000,
              quantity: 2,
              cancelled_quantity: 0,
            },
          ]),
          28000,
        ),
      );

      expect(rows.map((row) => [row.category, row.amount])).toEqual([
        ['(Sin detalle de productos)', '18000'],
        ['Cafe', '10000'],
      ]);
      expect(rows.reduce((total, row) => total + Number(row.amount), 0)).toBe(
        28000,
      );
    });

    it('catches the money of a bill whose sold lines add up to zero', () => {
      const lines = withUnallocatedRemainder(
        allocateCollectedLines([
          {
            bill_id: 'free',
            collected: 5000,
            category_path: ['Cafe'],
            item_name: 'a',
            station_name: 's',
            amount: 0,
            quantity: 1,
            cancelled_quantity: 0,
          },
        ]),
        5000,
      );

      expect(lines).toHaveLength(1);
      expect(lines[0].amount).toEqual(new Prisma.Decimal(5000));
    });
  });

  describe('buildCollectedHierarchyLines', () => {
    const line = (
      amount: number,
      modifiers: number,
      path = ['Cafe'],
      billId = 'b1',
    ) => ({
      bill_id: billId,
      collected: 9000,
      category_path: path,
      item_name: path[0],
      station_name: 's',
      amount,
      quantity: 1,
      cancelled_quantity: 0,
      modifiers_amount: modifiers,
    });
    const total = (lines: { amount: Prisma.Decimal.Value }[]) =>
      lines.reduce((sum, item) => sum.add(item.amount), new Prisma.Decimal(0));

    it('reconciles to the collected total when modifiers are included', () => {
      const lines = buildCollectedHierarchyLines(
        [line(6000, 1000), line(3000, 0, ['Postres'])],
        10000,
        true,
      );

      expect(total(lines).toString()).toBe('10000');
    });

    it('removes only the modifier share of each line when modifiers are excluded', () => {
      const lines = buildCollectedHierarchyLines(
        [line(6000, 1000), line(3000, 0, ['Postres'])],
        9000,
        false,
      );

      expect(total(lines).toString()).toBe('8000');
    });

    it('allocates a partially paid bill by its collected share', () => {
      const lines = buildCollectedHierarchyLines(
        [
          { ...line(6000, 0), collected: 4000 },
          { ...line(4000, 0, ['Postres']), collected: 4000 },
        ],
        4000,
        true,
      );

      expect(lines.map((item) => item.amount.toString())).toEqual([
        '2400',
        '1600',
      ]);
    });
  });

  it('computes expected cash per cashier with signed movements', () => {
    const cash = buildDailyZCash(
      [{ staff_id: 's1', name: 'Ana', amount: 20000, tip: 1000 }],
      [
        { staff_id: 's1', name: 'Ana', type: 'CASH_IN', amount: 5000 },
        { staff_id: 's1', name: 'Ana', type: 'CASH_OUT', amount: -2000 },
        { staff_id: 's1', name: 'Ana', type: 'REFUND_OUT', amount: -3000 },
        { staff_id: 's2', name: 'Beto', type: 'CASH_IN', amount: 1000 },
      ],
    );

    expect(cash.rows[0]).toMatchObject({ name: 'Ana', expectedCash: '20000' });
    expect(cash.rows[1]).toMatchObject({ name: 'Beto', expectedCash: '1000' });
    expect(cash.expectedCash).toBe('21000');
  });

  it('always returns a row for the scoped cashier', () => {
    const cash = buildDailyZCash([], [], 's9');

    expect(cash.rows).toHaveLength(1);
    expect(cash.rows[0].expectedCash).toBe('0');
  });
});

describe('GetDailyZService', () => {
  const baseScope: ReportScope = {
    branchId: 'b1',
    timeZone: 'America/Santiago',
    businessDayStartHour: 0,
    from: '2026-11-17',
    to: '2026-11-17',
    start: new Date('2026-11-17T03:00:00.000Z'),
    end: new Date('2026-11-18T03:00:00.000Z'),
    cashierId: null,
    methods: [],
    cashierScoped: false,
    filters: EMPTY_FILTERS,
  };
  const authUser = {
    sub: 'a',
    profileType: LoginProfileType.STAFF,
    profileId: 's',
    restaurantId: 'r',
  };

  function build(scope: ReportScope) {
    const scopeService = {
      resolve: jest.fn().mockResolvedValue(scope),
      resolveAccess: jest.fn().mockResolvedValue({ timeZone: scope.timeZone }),
    };
    const dailyZ = {
      findDocumentRange: jest.fn().mockResolvedValue(range),
      findDiscountTotals: jest.fn().mockResolvedValue({
        amount: 0,
        count: 0,
        byReason: [],
        byApprover: [],
      }),
      findRefundTotals: jest.fn().mockResolvedValue({
        refunds: 0,
        amount: 0,
        tip: 0,
        net: 0,
        vat: 0,
        pending_credit_notes: 0,
      }),
      findCashSales: jest.fn().mockResolvedValue([]),
      findCashMovements: jest.fn().mockResolvedValue([]),
      findCashSessions: jest.fn().mockResolvedValue([]),
    };
    const insights = {
      findMethodBreakdown: jest.fn().mockResolvedValue(methods),
    };
    const reports = { findCollectedBillLines: jest.fn().mockResolvedValue([]) };
    const service = new GetDailyZService(
      scopeService as never,
      reports as never,
      insights as never,
      dailyZ as never,
    );

    return { service, dailyZ, insights, scopeService, reports };
  }

  it('returns the full report for managers', async () => {
    const { service, dailyZ } = build(baseScope);
    const result = await service.execute(authUser, 'b1', '2026-11-17');

    expect(result.sales?.collected).toBe('39080');
    expect(dailyZ.findCashSales).toHaveBeenCalledWith(
      'b1',
      baseScope.start,
      baseScope.end,
      null,
    );
  });

  it('lists the money no product line explains as its own category so categories add up to the total', async () => {
    const { service } = build(baseScope);
    const result = await service.execute(authUser, 'b1', '2026-11-17');
    const categories = result.byCategory.reduce(
      (total, row) => total + Number(row.amount),
      0,
    );

    expect(categories).toBe(Number(result.sales?.total));
    expect(result.byCategory).toEqual([
      {
        category: '(Sin detalle de productos)',
        amount: '35700',
        quantity: 0,
        share: 100,
      },
    ]);
  });

  it('lists the products of the collected lines with the same allocation as the categories', async () => {
    const { service, reports } = build(baseScope);

    reports.findCollectedBillLines.mockResolvedValue([
      {
        bill_id: 'x',
        collected: 35700,
        category_path: ['Cafe'],
        item_name: 'Latte',
        station_name: 's',
        amount: 20000,
        quantity: 2,
        cancelled_quantity: 0,
      },
      {
        bill_id: 'x',
        collected: 35700,
        category_path: ['Cafe'],
        item_name: 'Te',
        station_name: 's',
        amount: 10000,
        quantity: 1,
        cancelled_quantity: 0,
      },
    ]);

    const result = await service.execute(authUser, 'b1', '2026-11-17');
    const items = result.byItem.reduce(
      (total, row) => total + Number(row.amount),
      0,
    );

    expect(items).toBe(Number(result.sales?.total));
    expect(result.byItem.map((row) => row.name)).toEqual(['Latte', 'Te']);
    expect(result.byItem[0]).toMatchObject({ quantity: 2, amount: '23800' });
  });

  it('defaults a missing date to today in the branch timezone', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-18T01:30:00Z'));
    const { service, scopeService } = build(baseScope);

    await service.execute(authUser, 'b1', undefined);
    jest.useRealTimers();

    expect(scopeService.resolve).toHaveBeenCalledTimes(1);
    expect(scopeService.resolve).toHaveBeenCalledWith(
      authUser,
      'b1',
      {},
      {
        forCsv: false,
        defaultToToday: true,
      },
    );
    expect(scopeService.resolveAccess).not.toHaveBeenCalled();
  });

  it('passes an explicit date as a one-day range', async () => {
    const { service, scopeService } = build(baseScope);

    await service.execute(authUser, 'b1', '2026-11-10');

    expect(scopeService.resolve).toHaveBeenCalledWith(
      authUser,
      'b1',
      { from: '2026-11-10', to: '2026-11-10' },
      { forCsv: false, defaultToToday: true },
    );
  });

  it('starts the cash and the sales queries together instead of in two waves', async () => {
    const { service, dailyZ, insights } = build(baseScope);
    const release: Array<() => void> = [];
    const gate = () =>
      new Promise<never[]>((resolve) => {
        release.push(() => resolve([]));
      });

    dailyZ.findCashSales.mockImplementation(gate);

    const pending = service.execute(authUser, 'b1', '2026-11-17');

    await new Promise((resolve) => setImmediate(resolve));

    expect(dailyZ.findCashSales).toHaveBeenCalledTimes(1);
    expect(insights.findMethodBreakdown).toHaveBeenCalledTimes(1);
    expect(dailyZ.findDocumentRange).toHaveBeenCalledTimes(1);
    expect(dailyZ.findRefundTotals).toHaveBeenCalledTimes(1);
    expect(dailyZ.findDiscountTotals).toHaveBeenCalledTimes(1);

    release.forEach((run) => run());
    await expect(pending).resolves.toMatchObject({ date: '2026-11-17' });
  });

  it('rejects a date after today in the branch timezone before querying', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-18T01:30:00Z'));
    const { service, dailyZ } = build({
      ...baseScope,
      from: '2026-11-18',
      to: '2026-11-18',
    });

    const rejection = service.execute(authUser, 'b1', '2026-11-18');

    await expect(rejection).rejects.toThrow('La fecha no puede ser futura.');
    await expect(rejection).rejects.toMatchObject({
      response: {
        code: 'INVALID_DATE',
        message: 'La fecha no puede ser futura.',
      },
      status: 400,
    });
    jest.useRealTimers();

    expect(dailyZ.findCashSales).not.toHaveBeenCalled();
  });

  it('accepts today and a past date', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-18T01:30:00Z'));
    const { service } = build(baseScope);

    await expect(
      service.execute(authUser, 'b1', '2026-11-17'),
    ).resolves.toBeDefined();
    jest.useRealTimers();
  });

  it('limits a cashier to their own cash closing', async () => {
    const { service, dailyZ, insights } = build({
      ...baseScope,
      cashierScoped: true,
      cashierId: 's9',
    });
    const result = await service.execute(authUser, 'b1', undefined);

    expect(result.sales).toBeNull();
    expect(result.byItem).toEqual([]);
    expect(result.cashClosing.rows[0].staffUserId).toBe('s9');
    expect(insights.findMethodBreakdown).not.toHaveBeenCalled();
    expect(dailyZ.findCashSales).toHaveBeenCalledWith(
      'b1',
      baseScope.start,
      baseScope.end,
      's9',
    );
  });
});
