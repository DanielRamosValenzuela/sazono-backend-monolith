import { BadRequestException, ValidationPipe } from '@nestjs/common';
import {
  THROTTLER_LIMIT,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import { validationExceptionFactory } from '../../../../common/http/validation-exception.factory';
import { BillPrintController } from './bill-print.controller';
import { PrintBillDocumentDto, PrintZReportDto } from './dto/printing.dto';

const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
  exceptionFactory: validationExceptionFactory,
  transformOptions: { enableImplicitConversion: true },
});

const PRINTER = '3f1c0d0a-5b1e-4f86-9d57-1f7a1c6d2a10';

function run<T>(metatype: new () => T, value: unknown): Promise<T> {
  return pipe.transform(value, { type: 'body', metatype }) as Promise<T>;
}

async function failureOf(
  metatype: new () => object,
  value: unknown,
): Promise<{ status: number; code: unknown }> {
  const error: unknown = await run(metatype, value).then(
    () => null,
    (caught: unknown) => caught,
  );

  expect(error).toBeInstanceOf(BadRequestException);

  const exception = error as BadRequestException;
  const body = exception.getResponse() as { code?: unknown };

  return { status: exception.getStatus(), code: body.code };
}

describe('PrintBillDocumentDto', () => {
  it('accepts an empty body and a valid printer id', async () => {
    await expect(run(PrintBillDocumentDto, {})).resolves.toEqual({});
    await expect(
      run(PrintBillDocumentDto, { printerId: PRINTER }),
    ).resolves.toMatchObject({ printerId: PRINTER });
  });

  it('rejects a printer id that is not a uuid with VALIDATION_FAILED', async () => {
    await expect(
      failureOf(PrintBillDocumentDto, { printerId: 'caja' }),
    ).resolves.toEqual({ status: 400, code: 'VALIDATION_FAILED' });
  });

  it('rejects undeclared properties with VALIDATION_FAILED', async () => {
    await expect(
      failureOf(PrintBillDocumentDto, { printerId: PRINTER, copies: 3 }),
    ).resolves.toEqual({ status: 400, code: 'VALIDATION_FAILED' });
  });
});

describe('PrintZReportDto', () => {
  it('accepts an empty body, a date and a printer id', async () => {
    await expect(run(PrintZReportDto, {})).resolves.toEqual({});
    await expect(
      run(PrintZReportDto, { date: '2026-12-05', printerId: PRINTER }),
    ).resolves.toMatchObject({ date: '2026-12-05', printerId: PRINTER });
  });

  it.each(['2026-12-5', '05-12-2026', '2026/12/05', 'hoy', ''])(
    'rejects the malformed date "%s" with VALIDATION_FAILED',
    async (date) => {
      await expect(failureOf(PrintZReportDto, { date })).resolves.toEqual({
        status: 400,
        code: 'VALIDATION_FAILED',
      });
    },
  );

  it('rejects a printer id that is not a uuid and undeclared properties', async () => {
    await expect(
      failureOf(PrintZReportDto, { printerId: '1' }),
    ).resolves.toEqual({ status: 400, code: 'VALIDATION_FAILED' });
    await expect(
      failureOf(PrintZReportDto, { cashierId: PRINTER }),
    ).resolves.toEqual({ status: 400, code: 'VALIDATION_FAILED' });
  });
});

describe('BillPrintController throttling', () => {
  it.each([
    ['listReceiptPrinters', 60],
    ['printPreBill', 30],
    ['printPaymentReceipt', 30],
    ['printRefundSlip', 30],
    ['printZReport', 10],
  ] as const)('limits %s to %s requests per minute', (handlerName, limit) => {
    const handler = Reflect.get(
      BillPrintController.prototype,
      handlerName,
    ) as object;

    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(
      limit,
    );
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(
      60_000,
    );
  });

  it('answers 202 on the four documents and keeps the printer list at 200', () => {
    const status = (handlerName: keyof BillPrintController): unknown =>
      Reflect.getMetadata(
        '__httpCode__',
        Reflect.get(BillPrintController.prototype, handlerName),
      );

    expect(status('printPreBill')).toBe(202);
    expect(status('printPaymentReceipt')).toBe(202);
    expect(status('printRefundSlip')).toBe(202);
    expect(status('printZReport')).toBe(202);
    expect(status('listReceiptPrinters')).toBeUndefined();
  });
});
