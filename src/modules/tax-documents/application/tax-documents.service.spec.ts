import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  Role,
  TaxDocumentStatus,
  TaxDocumentType,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { TaxDocumentProviderPort } from './ports/tax-document-provider.port';
import {
  TAX_DOCUMENT_LIST_SELECT,
  TAX_DOCUMENT_ROW_SELECT,
} from './tax-document-mapper';
import { TaxDocumentsService, nextReissueKey } from './tax-documents.service';
import type { TaxProviderAccountService } from './tax-provider-account.service';

const authUser = { profileId: 'staff-1' } as unknown as JwtPayload;
const meta = { ip: '1.1.1.1', userAgent: 'jest' };
const d = (value: number) => new Prisma.Decimal(value);

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'td-1',
    restaurantId: 'rest-1',
    branchId: 'br-1',
    billId: 'bill-1',
    refundId: null,
    paymentId: null,
    type: TaxDocumentType.BOLETA_AFECTA,
    status: TaxDocumentStatus.PENDING,
    folio: null,
    issuedAt: null,
    netAmount: d(8403),
    exemptAmount: d(0),
    vatAmount: d(1597),
    tipAmount: d(0),
    totalAmount: d(10000),
    referenceDocumentId: null,
    referenceCode: null,
    reason: null,
    provider: 'openfactura',
    providerDocId: null,
    providerStatus: null,
    attempts: 8,
    nextAttemptAt: null,
    lastAttemptAt: new Date('2026-11-19T15:00:00Z'),
    lastError: '[NETWORK] timeout',
    createdAt: new Date(),
    idempotencyKey: 'boleta:bill-1',
    receiverRut: null,
    receiverName: null,
    requestSnapshot: {},
    bill: {
      tableSession: {
        isCounter: false,
        ticketNumber: null,
        table: { name: 'Mesa M01' },
      },
    },
    ...overrides,
  };
}

function build(
  document: ReturnType<typeof row> | null,
  options: { restaurantId?: string; forbidden?: boolean } = {},
) {
  const prisma = {
    taxDocument: {
      findMany: jest.fn().mockResolvedValue(document ? [document] : []),
      findUnique: jest.fn().mockResolvedValue(document),
      findUniqueOrThrow: jest.fn().mockResolvedValue(document),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(0),
    },
  };
  const branchAccess = {
    ensureAccess: jest.fn(() =>
      options.forbidden
        ? Promise.reject(new ForbiddenException('sin permisos'))
        : Promise.resolve({
            staffUserId: 'staff-1',
            restaurantId: options.restaurantId ?? 'rest-1',
          }),
    ),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const accounts = {
    resolveCredentials: jest.fn().mockResolvedValue({
      accountId: 'acc-1',
      credentials: { apiKey: 'key-123456', environment: 'SANDBOX' },
    }),
  };
  const provider = {
    fetchPdf: jest
      .fn()
      .mockResolvedValue({ kind: 'PDF', data: Buffer.from('%PDF') }),
  };
  const service = new TaxDocumentsService(
    prisma as unknown as PrismaService,
    branchAccess as unknown as BranchAccessService,
    audit as unknown as AuditService,
    accounts as unknown as TaxProviderAccountService,
    provider as unknown as TaxDocumentProviderPort,
  );

  return { service, prisma, branchAccess, audit, accounts, provider };
}

describe('TaxDocumentsService.list', () => {
  it('lets admins, supervisors and cashiers read and scopes the query to the branch', async () => {
    const ctx = build(row());

    const result = await ctx.service.list(authUser, 'br-1', {
      billId: 'bill-1',
      status: TaxDocumentStatus.PENDING,
    });

    expect(ctx.branchAccess.ensureAccess).toHaveBeenCalledWith(
      authUser,
      'br-1',
      [Role.ADMIN, Role.SUPERVISOR, Role.CASHIER],
    );
    expect(ctx.prisma.taxDocument.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          restaurantId: 'rest-1',
          branchId: 'br-1',
          billId: 'bill-1',
          status: TaxDocumentStatus.PENDING,
        },
        take: 50,
      }),
    );
    expect(result[0]).toMatchObject({
      id: 'td-1',
      status: 'PENDING',
      needsManualRetry: true,
      canRetry: true,
      hasPdf: false,
      pdfUrl: null,
      netAmount: '8403',
      lastError: '[NETWORK] timeout',
    });
  });

  it('orders newest first with the id as tie-break and keeps the old defaults when no filter is sent', async () => {
    const ctx = build(row());

    await ctx.service.list(authUser, 'br-1', {});

    expect(ctx.prisma.taxDocument.findMany).toHaveBeenCalledWith({
      where: { restaurantId: 'rest-1', branchId: 'br-1' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
      relationLoadStrategy: 'join',
      select: TAX_DOCUMENT_LIST_SELECT,
    });
  });

  it('never selects the heavy columns the response does not use', () => {
    const selected = Object.keys(TAX_DOCUMENT_LIST_SELECT);

    for (const heavy of [
      'timbre',
      'requestSnapshot',
      'rawResponse',
      'xmlUrl',
      'pdfUrl',
      'idempotencyKey',
    ]) {
      expect(selected).not.toContain(heavy);
    }

    expect(Object.keys(TAX_DOCUMENT_ROW_SELECT)).toEqual(
      expect.arrayContaining(['providerDocId', 'nextAttemptAt', 'lastError']),
    );
  });

  it.each([
    [
      'the table name for a regular table',
      { isCounter: false, ticketNumber: null, table: { name: 'Mesa M01' } },
      'Mesa M01',
    ],
    [
      'the ticket number for a counter session',
      { isCounter: true, ticketNumber: 12, table: { name: 'Mesa virtual' } },
      'Ticket #12',
    ],
    [
      'a generic counter label without ticket number',
      { isCounter: true, ticketNumber: null, table: { name: 'Mesa virtual' } },
      'Mesa virtual',
    ],
    ['null without a table session', null, null],
  ])('labels the bill with %s', async (_label, tableSession, expected) => {
    const ctx = build(row({ bill: { tableSession } }));

    const result = await ctx.service.list(authUser, 'br-1', {});

    expect(result[0].billLabel).toBe(expected);
  });

  it('filters by type, folio and creation range and honours the page size', async () => {
    const ctx = build(row());

    await ctx.service.list(authUser, 'br-1', {
      type: TaxDocumentType.NOTA_CREDITO,
      folio: 734085,
      from: '2026-11-01T03:00:00.000Z',
      to: '2026-12-01T02:59:59.999Z',
      limit: 25,
    });

    expect(ctx.prisma.taxDocument.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          restaurantId: 'rest-1',
          branchId: 'br-1',
          type: TaxDocumentType.NOTA_CREDITO,
          folio: 734085,
          createdAt: {
            gte: new Date('2026-11-01T03:00:00.000Z'),
            lte: new Date('2026-12-01T02:59:59.999Z'),
          },
        },
        take: 25,
      }),
    );
  });

  it('pages with a (createdAt, id) keyset so documents created in the same instant are not skipped', async () => {
    const ctx = build(row());
    const before = '2026-11-19T15:00:00.000Z';

    await ctx.service.list(authUser, 'br-1', { before, limit: 25 });
    await ctx.service.list(authUser, 'br-1', {
      before,
      beforeId: '11111111-1111-1111-1111-111111111111',
      limit: 25,
    });

    const [plain, keyset] = ctx.prisma.taxDocument.findMany.mock
      .calls as unknown as [{ where: Record<string, unknown> }][];

    expect(plain[0].where.AND).toEqual([
      { createdAt: { lt: new Date(before) } },
    ]);
    expect(keyset[0].where.AND).toEqual([
      {
        OR: [
          { createdAt: { lt: new Date(before) } },
          {
            createdAt: new Date(before),
            id: { lt: '11111111-1111-1111-1111-111111111111' },
          },
        ],
      },
    ]);
  });

  it('rejects staff without access to the branch', async () => {
    const ctx = build(row(), { forbidden: true });

    await expect(ctx.service.list(authUser, 'br-1', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(ctx.prisma.taxDocument.findMany).not.toHaveBeenCalled();
  });

  it('exposes the pdf path only for issued documents', async () => {
    const ctx = build(
      row({
        status: TaxDocumentStatus.ISSUED,
        folio: 734085,
        providerDocId: 'tok1',
        nextAttemptAt: null,
      }),
    );

    const [issued] = await ctx.service.listForBill(authUser, 'br-1', 'bill-1');

    expect(issued).toMatchObject({
      hasPdf: true,
      pdfUrl: '/v1/tax-documents/td-1/pdf',
      folio: 734085,
      canRetry: false,
      needsManualRetry: false,
    });
  });
});

describe('TaxDocumentsService.retry', () => {
  it('requires ADMIN on the branch of the document, resets the attempts and audits', async () => {
    const ctx = build(row());

    await ctx.service.retry(authUser, 'td-1', meta);

    expect(ctx.branchAccess.ensureAccess).toHaveBeenCalledWith(
      authUser,
      'br-1',
      [Role.ADMIN],
    );
    const call = ctx.prisma.taxDocument.updateMany.mock.calls[0] as [
      { data: Record<string, unknown> },
    ];
    expect(call[0].data).toMatchObject({
      status: TaxDocumentStatus.PENDING,
      attempts: 0,
      lastError: null,
    });
    expect(call[0].data.nextAttemptAt).toBeInstanceOf(Date);
    expect(ctx.audit.record).toHaveBeenCalledWith(
      null,
      expect.objectContaining({
        action: 'TAX_DOCUMENT_RETRY_REQUESTED',
        entityId: 'td-1',
        actorStaffUserId: 'staff-1',
        ip: '1.1.1.1',
      }),
    );
  });

  it('allows retrying a rejected document that never reached the provider', async () => {
    const ctx = build(row({ status: TaxDocumentStatus.REJECTED }));

    await expect(
      ctx.service.retry(authUser, 'td-1', meta),
    ).resolves.toBeDefined();
  });

  it('refuses a rejected document the provider already issued, a scheduled one and an issued one', async () => {
    for (const overrides of [
      { status: TaxDocumentStatus.REJECTED, providerDocId: 'tok1' },
      { nextAttemptAt: new Date() },
      { status: TaxDocumentStatus.ISSUED },
    ]) {
      const ctx = build(row(overrides));

      await expect(
        ctx.service.retry(authUser, 'td-1', meta),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(ctx.audit.record).not.toHaveBeenCalled();
    }
  });

  it('answers 409 when the document changed in the meantime', async () => {
    const ctx = build(row());
    ctx.prisma.taxDocument.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      ctx.service.retry(authUser, 'td-1', meta),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('answers 404 for an unknown document and 403 for another restaurant', async () => {
    await expect(
      build(null).service.retry(authUser, 'td-1', meta),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      build(row(), { restaurantId: 'rest-2' }).service.retry(
        authUser,
        'td-1',
        meta,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('propagates a role failure without touching the document', async () => {
    const ctx = build(row(), { forbidden: true });

    await expect(
      ctx.service.retry(authUser, 'td-1', meta),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ctx.prisma.taxDocument.updateMany).not.toHaveBeenCalled();
  });
});

describe('TaxDocumentsService.retryAll', () => {
  it('requires ADMIN and requeues only stuck PENDING documents of the restaurant inside the dedupe window', async () => {
    const ctx = build(row());
    ctx.prisma.taxDocument.updateMany.mockResolvedValue({ count: 4 });
    ctx.prisma.taxDocument.count.mockResolvedValue(2);

    const result = await ctx.service.retryAll(authUser, 'br-1', meta);

    expect(ctx.branchAccess.ensureAccess).toHaveBeenCalledWith(
      authUser,
      'br-1',
      [Role.ADMIN],
    );
    expect(result).toEqual({ requeued: 4, needsReissue: 2 });
    const call = ctx.prisma.taxDocument.updateMany.mock.calls[0] as [
      {
        where: {
          restaurantId: string;
          status: TaxDocumentStatus;
          nextAttemptAt: null;
          OR: Array<Record<string, unknown>>;
        };
        data: Record<string, unknown>;
      },
    ];
    expect(call[0].where).toMatchObject({
      restaurantId: 'rest-1',
      status: TaxDocumentStatus.PENDING,
      nextAttemptAt: null,
    });
    expect(call[0].where.OR).toEqual([
      { providerDocId: { not: null } },
      { createdAt: { gt: expect.any(Date) } },
    ]);
    expect(call[0].data).toMatchObject({ attempts: 0, lastError: null });
    expect(call[0].data.nextAttemptAt).toBeInstanceOf(Date);
    expect(ctx.audit.record).toHaveBeenCalledWith(
      null,
      expect.objectContaining({
        action: 'TAX_DOCUMENTS_RETRY_ALL',
        restaurantId: 'rest-1',
        actorStaffUserId: 'staff-1',
        after: { requeued: 4, needsReissue: 2 },
      }),
    );
  });

  it('propagates a role failure without touching documents', async () => {
    const ctx = build(row(), { forbidden: true });

    await expect(
      ctx.service.retryAll(authUser, 'br-1', meta),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ctx.prisma.taxDocument.updateMany).not.toHaveBeenCalled();
    expect(ctx.audit.record).not.toHaveBeenCalled();
  });
});

describe('TaxDocumentsService.getPdf', () => {
  const issued = {
    status: TaxDocumentStatus.ISSUED,
    folio: 734085,
    providerDocId: 'tok1',
  };

  it('proxies the pdf of an issued document', async () => {
    const ctx = build(row(issued));

    const pdf = await ctx.service.getPdf(authUser, 'td-1');

    expect(pdf.fileName).toBe('boleta_afecta-734085.pdf');
    expect(pdf.data.toString()).toBe('%PDF');
    expect(ctx.provider.fetchPdf).toHaveBeenCalledWith({
      credentials: { apiKey: 'key-123456', environment: 'SANDBOX' },
      token: 'tok1',
    });
  });

  it('refuses documents that are not issued yet', async () => {
    const ctx = build(row());

    await expect(ctx.service.getPdf(authUser, 'td-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('answers 502 when the provider cannot return the pdf', async () => {
    const ctx = build(row(issued));
    ctx.provider.fetchPdf.mockResolvedValue({
      kind: 'FAILED',
      retryable: true,
      code: 'NETWORK',
      message: 'x',
      auth: false,
      retryAfterMs: null,
    });

    await expect(ctx.service.getPdf(authUser, 'td-1')).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });

  it('answers 409 when the provider is not active anymore', async () => {
    const ctx = build(row(issued));
    ctx.accounts.resolveCredentials.mockResolvedValue(null);

    await expect(ctx.service.getPdf(authUser, 'td-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('reads the pdf with the environment of the document even if the provider was disconnected', async () => {
    const ctx = build(
      row({
        ...issued,
        requestSnapshot: {
          version: 1,
          kind: 'BOLETA',
          environment: 'SANDBOX',
        },
      }),
    );

    await ctx.service.getPdf(authUser, 'td-1');

    expect(ctx.accounts.resolveCredentials).toHaveBeenCalledWith(
      'rest-1',
      'SANDBOX',
      { includeDisabled: true },
    );
  });

  it('falls back to the active account for documents without a stored environment', async () => {
    const ctx = build(
      row({ ...issued, requestSnapshot: { version: 1, kind: 'BOLETA' } }),
    );

    await ctx.service.getPdf(authUser, 'td-1');

    expect(ctx.accounts.resolveCredentials).toHaveBeenCalledWith(
      'rest-1',
      undefined,
      { includeDisabled: false },
    );
  });
});

describe('TaxDocumentsService.retry edge cases', () => {
  it('refuses a token-less document outside the dedupe window', async () => {
    const ctx = build(
      row({ createdAt: new Date(Date.now() - 25 * 3_600_000) }),
    );

    await expect(
      ctx.service.retry(authUser, 'td-1', meta),
    ).rejects.toMatchObject({
      response: { code: 'TAX_DOCUMENT_REQUIRES_MANUAL_REVIEW' },
    });
    expect(ctx.prisma.taxDocument.updateMany).not.toHaveBeenCalled();
  });

  it('rebuilds the emitter from the restaurant after MISSING_FISCAL_DATA', async () => {
    const snapshot = {
      version: 1,
      kind: 'BOLETA',
      emitter: { rut: null },
      totals: { gross: 10000 },
    };
    const ctx = build(
      row({
        status: TaxDocumentStatus.REJECTED,
        lastError: '[MISSING_FISCAL_DATA] falta giro',
        requestSnapshot: snapshot,
      }),
    );
    (ctx.prisma as Record<string, unknown>).restaurant = {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        taxId: '76795561-8',
        legalName: null,
        name: 'Demo',
        businessActivity: 'Restaurantes',
        economicActivityCode: 561000,
        legalAddress: 'Calle 1',
        legalCommune: 'Santiago',
        legalCity: null,
      }),
    };

    await ctx.service.retry(authUser, 'td-1', meta);

    const call = ctx.prisma.taxDocument.updateMany.mock.calls[0] as [
      { data: { requestSnapshot: Record<string, unknown> } },
    ];
    expect(call[0].data.requestSnapshot).toMatchObject({
      totals: { gross: 10000 },
      emitter: {
        rut: '76795561-8',
        legalName: 'Demo',
        activity: 'Restaurantes',
      },
    });
  });
});

describe('nextReissueKey', () => {
  it('appends :2 and then increments', () => {
    expect(nextReissueKey('boleta:b1')).toBe('boleta:b1:2');
    expect(nextReissueKey('boleta:b1:2')).toBe('boleta:b1:3');
  });
});

describe('TaxDocumentsService.reissue', () => {
  const snapshot = {
    version: 1,
    kind: 'BOLETA',
    idempotencyKey: 'boleta:bill-1',
  };

  function buildReissue(overrides: Record<string, unknown>) {
    const ctx = build(row({ requestSnapshot: snapshot, ...overrides }));
    const tx = {
      restaurantTaxProviderAccount: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'acc-1', environment: 'PRODUCTION' }),
      },
      taxDocument: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue(row({ id: 'td-2' })),
      },
      restaurant: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          timezone: 'America/Santiago',
          taxId: '76795561-8',
          legalName: 'Demo SpA',
          name: 'Demo',
          businessActivity: 'Restaurantes',
          economicActivityCode: 561000,
          legalAddress: 'Calle 1',
          legalCommune: 'Santiago',
          legalCity: null,
        }),
      },
    };
    (ctx.prisma as Record<string, unknown>).$transaction = jest.fn(
      (cb: (client: typeof tx) => Promise<unknown>) => cb(tx),
    );

    return { ...ctx, tx };
  }

  it('voids a remotely rejected boleta and enqueues a new one with a new key', async () => {
    const ctx = buildReissue({
      status: TaxDocumentStatus.REJECTED,
      providerDocId: 'tok1',
      nextAttemptAt: null,
    });

    const result = await ctx.service.reissue(authUser, 'td-1', meta);

    expect(ctx.tx.taxDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'td-1', status: 'REJECTED', nextAttemptAt: null },
      data: { status: TaxDocumentStatus.VOIDED, nextAttemptAt: null },
    });
    const created = ctx.tx.taxDocument.create.mock.calls[0] as [
      { data: Record<string, unknown> },
    ];
    expect(created[0].data).toMatchObject({
      idempotencyKey: 'boleta:bill-1:2',
      status: 'PENDING',
      requestSnapshot: expect.objectContaining({
        environment: 'PRODUCTION',
        idempotencyKey: 'boleta:bill-1:2',
      }),
    });
    expect(ctx.audit.record).toHaveBeenCalledWith(
      ctx.tx,
      expect.objectContaining({ action: 'TAX_DOCUMENT_REISSUED' }),
    );
    expect(result.id).toBe('td-2');
  });

  it('moves the pending or reference-rejected credit notes of the voided boleta to the new one', async () => {
    const ctx = buildReissue({
      status: TaxDocumentStatus.REJECTED,
      providerDocId: 'tok1',
      nextAttemptAt: null,
    });

    await ctx.service.reissue(authUser, 'td-1', meta);

    const calls = ctx.tx.taxDocument.updateMany.mock.calls as unknown as [
      { where: Record<string, unknown>; data: Record<string, unknown> },
    ][];

    expect(calls).toHaveLength(2);
    expect(calls[1][0]).toEqual({
      where: {
        referenceDocumentId: 'td-1',
        type: TaxDocumentType.NOTA_CREDITO,
        providerDocId: null,
        OR: [
          { status: TaxDocumentStatus.PENDING },
          {
            status: TaxDocumentStatus.REJECTED,
            lastError: { startsWith: '[REFERENCE_NOT_ISSUED]' },
          },
        ],
      },
      data: {
        referenceDocumentId: 'td-2',
        status: TaxDocumentStatus.PENDING,
        attempts: 0,
        nextAttemptAt: expect.any(Date),
        lastError: null,
      },
    });
    expect(ctx.audit.record).toHaveBeenCalledWith(
      ctx.tx,
      expect.objectContaining({
        action: 'TAX_DOCUMENT_REISSUED',
        after: expect.objectContaining({ relinkedCreditNotes: 1 }),
      }),
    );
  });

  it('also allows documents parked for dedupe-window review', async () => {
    const ctx = buildReissue({
      lastError: 'REQUIRES_MANUAL_REVIEW_DEDUPE_WINDOW',
    });

    await expect(
      ctx.service.reissue(authUser, 'td-1', meta),
    ).resolves.toBeDefined();
  });

  it('allows a pending manual-review document older than the dedupe window', async () => {
    const ctx = buildReissue({
      createdAt: new Date(Date.now() - 21 * 60 * 60 * 1000),
    });

    await expect(
      ctx.service.reissue(authUser, 'td-1', meta),
    ).resolves.toBeDefined();
    expect(ctx.tx.taxDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'td-1', status: 'PENDING', nextAttemptAt: null },
      data: { status: TaxDocumentStatus.VOIDED, nextAttemptAt: null },
    });
  });

  it('refuses a pending manual-review document still inside the dedupe window', async () => {
    const ctx = buildReissue({
      createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    });

    await expect(
      ctx.service.reissue(authUser, 'td-1', meta),
    ).rejects.toMatchObject({
      response: { code: 'TAX_DOCUMENT_NOT_REISSUABLE' },
    });
  });

  it('refuses an old pending document that is still retrying automatically', async () => {
    const ctx = buildReissue({
      createdAt: new Date(Date.now() - 30 * 60 * 60 * 1000),
      nextAttemptAt: new Date(Date.now() + 60_000),
    });

    await expect(
      ctx.service.reissue(authUser, 'td-1', meta),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses an old pending document that already has a provider token', async () => {
    const ctx = buildReissue({
      createdAt: new Date(Date.now() - 30 * 60 * 60 * 1000),
      providerDocId: 'tok1',
    });

    await expect(
      ctx.service.reissue(authUser, 'td-1', meta),
    ).rejects.toMatchObject({
      response: { code: 'TAX_DOCUMENT_NOT_REISSUABLE' },
    });
  });

  it('refuses issued documents and credit notes', async () => {
    const issued = buildReissue({ status: TaxDocumentStatus.ISSUED });
    const note = buildReissue({
      status: TaxDocumentStatus.REJECTED,
      type: TaxDocumentType.NOTA_CREDITO,
    });

    await expect(
      issued.service.reissue(authUser, 'td-1', meta),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      note.service.reissue(authUser, 'td-1', meta),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
