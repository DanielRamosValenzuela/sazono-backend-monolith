import type { PrismaService } from '../../../common/prisma/prisma.service';
import { PurgePaymentWebhookEventsService } from './purge-payment-webhook-events.service';

describe('PurgePaymentWebhookEventsService', () => {
  const findManyMock = jest.fn();
  const deleteManyMock = jest.fn();
  const prisma = {
    paymentWebhookEvent: {
      findMany: findManyMock,
      deleteMany: deleteManyMock,
    },
  } as unknown as PrismaService;

  const service = new PurgePaymentWebhookEventsService(prisma);
  const now = new Date('2026-12-03T12:00:00.000Z');
  const ids = (count: number, from = 0) =>
    Array.from({ length: count }, (_, index) => ({ id: `e-${from + index}` }));

  beforeEach(() => {
    jest.clearAllMocks();
    deleteManyMock.mockImplementation(
      ({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve({ count: where.id.in.length }),
    );
  });

  it('keeps processed events 90 days and events with errors or never finished 180 days', async () => {
    findManyMock.mockResolvedValue([]);

    await expect(service.execute(now)).resolves.toBe(0);

    expect(findManyMock).toHaveBeenCalledWith({
      where: {
        OR: [
          {
            createdAt: { lt: new Date('2026-09-04T12:00:00.000Z') },
            processedAt: { not: null },
            processError: null,
          },
          { createdAt: { lt: new Date('2026-06-06T12:00:00.000Z') } },
        ],
      },
      select: { id: true },
      take: 1000,
    });
    expect(deleteManyMock).not.toHaveBeenCalled();
  });

  it('deletes by id in batches until a short batch ends the run', async () => {
    findManyMock
      .mockResolvedValueOnce(ids(1000))
      .mockResolvedValueOnce(ids(1000, 1000))
      .mockResolvedValueOnce(ids(40, 2000));

    await expect(service.execute(now)).resolves.toBe(2040);

    expect(findManyMock).toHaveBeenCalledTimes(3);
    expect(deleteManyMock).toHaveBeenCalledTimes(3);
    expect(deleteManyMock.mock.calls[2][0]).toEqual({
      where: { id: { in: ids(40, 2000).map((row) => row.id) } },
    });
  });

  it('caps the work of one run so a huge backlog is spread over several runs', async () => {
    findManyMock.mockResolvedValue(ids(1000));

    await expect(service.execute(now)).resolves.toBe(50_000);

    expect(findManyMock).toHaveBeenCalledTimes(50);
  });
});
