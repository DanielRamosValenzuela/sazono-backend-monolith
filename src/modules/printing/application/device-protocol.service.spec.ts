import type { EventEmitter } from 'node:events';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrintDeviceKind, PrinterTransport } from '@prisma/client';
import {
  hashPairingCode,
  hashSecret,
  transportsServedBy,
} from '../domain/device-security';
import {
  DeviceAuthThrottledException,
  DeviceProtocolService,
  PairingThrottledException,
  type DeviceContext,
} from './device-protocol.service';
import type { PrintQueueService } from './print-queue.service';
import { PrintWakeService } from './print-wake.service';
import type { PrintingConfigService } from './printing-config.service';

type Mocks = Record<string, jest.Mock>;
type FakeDb = Record<string, Mocks> & { $transaction: jest.Mock };

const config = {
  deviceLeaseSeconds: 45,
  lateMinutes: 10,
  longPollMaxSeconds: 25,
  devicePollFallbackMs: 20000,
  wakePushEnabled: false,
  tcpAllowLocal: false,
  pairingSecret: 'test-pairing-secret-0123456789abcdef',
} as unknown as PrintingConfigService;

const ctx: DeviceContext = {
  deviceId: 'dev-1',
  branchId: 'br-1',
  restaurantId: 'rest-1',
  kind: PrintDeviceKind.BROWSER,
};

const doc = {
  v: 1,
  kind: 'COMANDA',
  copies: 1,
  header: { station: 'pizza', number: '#01-023' },
  meta: {
    printedAtLabel: '25/11/2026 14:32',
    createdAtIso: new Date().toISOString(),
    placeLabel: 'MESA 7',
    staffLabel: 'CAJERO, JUANITA',
    customerLabel: null,
    orderNotes: null,
  },
  banners: [],
  lines: [{ qty: 1, name: 'Pizza 3 quesos', options: [], note: null }],
  footer: { qrPayload: null },
};

const printer = {
  id: 'pr-1',
  name: 'Cocina',
  transport: PrinterTransport.BROWSER,
  connection: {},
  paperWidthMm: 58,
  columns: 32,
  codepage: 'cp858',
  escTCodepageId: null,
  copies: 1,
  autoCut: true,
  cashDrawer: false,
  status: 'ONLINE',
};

function claimed(id: string, retryUncertain = false) {
  return {
    job: {
      id,
      kind: 'COMANDA',
      document: doc,
      attempts: 1,
      leaseUntil: new Date('2026-11-25T15:00:00Z'),
    },
    printer,
    retryUncertain,
  };
}

function setup() {
  const prisma = {
    printDevice: {
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    printDevicePrinter: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn(),
    },
    printer: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn(),
    },
    printJob: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: jest.fn(),
  } as unknown as FakeDb;
  prisma.$transaction.mockImplementation((fn: (t: unknown) => unknown) =>
    fn(prisma),
  );
  const queue = {
    claim: jest.fn().mockResolvedValue([]),
    ack: jest.fn(),
    fail: jest.fn(),
    extend: jest.fn(),
    release: jest.fn().mockResolvedValue(0),
  };
  const audit = { record: jest.fn() };
  const wake = { waitFor: jest.fn().mockResolvedValue(true) };
  const service = new DeviceProtocolService(
    prisma as never,
    queue as unknown as PrintQueueService,
    audit as never,
    config,
    wake as unknown as PrintWakeService,
  );

  return { prisma, queue, audit, wake, service };
}

describe('DeviceProtocolService', () => {
  describe('authenticate', () => {
    it('rejects missing or malformed headers without touching the database', async () => {
      const { prisma, service } = setup();

      await expect(service.authenticate(undefined)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(service.authenticate('Bearer abc')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(service.authenticate('Device short')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(prisma.printDevice.findUnique).not.toHaveBeenCalled();
    });

    it('looks the token up by its hash, never by the raw value', async () => {
      const { prisma, service } = setup();
      const token = 'a'.repeat(43);

      prisma.printDevice.findUnique.mockResolvedValue({
        id: 'dev-1',
        branchId: 'br-1',
        kind: PrintDeviceKind.BROWSER,
        active: true,
        branch: { restaurantId: 'rest-1' },
      });

      await expect(service.authenticate(`Device ${token}`)).resolves.toEqual(
        ctx,
      );
      expect(prisma.printDevice.findUnique).toHaveBeenCalledTimes(1);
      expect(prisma.printDevice.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tokenHash: hashSecret(token) },
          relationLoadStrategy: 'join',
        }),
      );
      expect(
        JSON.stringify(prisma.printDevice.findUnique.mock.calls),
      ).not.toContain(token);
    });

    it('rejects unknown, revoked and deactivated tokens', async () => {
      const { prisma, service } = setup();
      const header = `Device ${'b'.repeat(43)}`;

      prisma.printDevice.findUnique.mockResolvedValueOnce(null);
      await expect(service.authenticate(header)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      prisma.printDevice.findUnique.mockResolvedValueOnce({
        id: 'dev-1',
        branchId: 'br-1',
        kind: PrintDeviceKind.BROWSER,
        active: false,
        branch: { restaurantId: 'rest-1' },
      });
      await expect(service.authenticate(header)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    describe('failed token limiter', () => {
      const randomHeader = (i: number) =>
        `Device ${String(i).padStart(20, 'r')}`;
      const activeDevice = {
        id: 'dev-1',
        branchId: 'br-1',
        kind: PrintDeviceKind.BROWSER,
        active: true,
        branch: { restaurantId: 'rest-1' },
      };

      it('answers 429 after 30 invalid tokens from one ip without touching the database', async () => {
        const { prisma, service } = setup();

        prisma.printDevice.findUnique.mockResolvedValue(null);

        for (let i = 0; i < 30; i += 1) {
          await expect(
            service.authenticate(randomHeader(i), '7.7.7.7'),
          ).rejects.toBeInstanceOf(UnauthorizedException);
        }

        prisma.printDevice.findUnique.mockClear();

        const blocked = await service
          .authenticate(randomHeader(99), '7.7.7.7')
          .catch((error: unknown) => error);

        expect(blocked).toBeInstanceOf(DeviceAuthThrottledException);
        expect(blocked).toMatchObject({
          status: 429,
          retryAfterSeconds: 60,
        });
        expect(prisma.printDevice.findUnique).not.toHaveBeenCalled();
      });

      it('counts missing and malformed headers as failures too', async () => {
        const { service } = setup();

        for (let i = 0; i < 30; i += 1) {
          await service.authenticate(undefined, '7.7.7.7').catch(() => null);
        }

        await expect(
          service.authenticate(undefined, '7.7.7.7'),
        ).rejects.toBeInstanceOf(DeviceAuthThrottledException);
      });

      it('does not lock other ips out and does not count successful tokens', async () => {
        const { prisma, service } = setup();
        const header = `Device ${'c'.repeat(43)}`;

        prisma.printDevice.findUnique.mockResolvedValue(activeDevice);

        for (let i = 0; i < 100; i += 1) {
          await expect(
            service.authenticate(header, '7.7.7.7'),
          ).resolves.toEqual(ctx);
        }

        prisma.printDevice.findUnique.mockResolvedValue(null);

        for (let i = 0; i < 30; i += 1) {
          await service
            .authenticate(randomHeader(i), '8.8.8.8')
            .catch(() => null);
        }

        prisma.printDevice.findUnique.mockResolvedValue(activeDevice);
        await expect(service.authenticate(header, '9.9.9.9')).resolves.toEqual(
          ctx,
        );
        await expect(service.authenticate(header, '7.7.7.7')).resolves.toEqual(
          ctx,
        );
        await expect(
          service.authenticate(header, '8.8.8.8'),
        ).rejects.toBeInstanceOf(DeviceAuthThrottledException);
      });

      it('lifts the block after a minute and reports the remaining time', async () => {
        const { prisma, service } = setup();
        const now = jest.spyOn(Date, 'now');

        prisma.printDevice.findUnique.mockResolvedValue(null);
        now.mockReturnValue(2_000_000);

        for (let i = 0; i < 30; i += 1) {
          await service
            .authenticate(randomHeader(i), '7.7.7.7')
            .catch(() => null);
        }

        now.mockReturnValue(2_000_000 + 20_000);
        await expect(
          service.authenticate(randomHeader(50), '7.7.7.7'),
        ).rejects.toMatchObject({ status: 429, retryAfterSeconds: 40 });

        now.mockReturnValue(2_000_000 + 60_001);
        await expect(
          service.authenticate(randomHeader(51), '7.7.7.7'),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        now.mockRestore();
      });
    });
  });

  describe('pair', () => {
    const dto = {
      code: '123456',
      name: 'Tablet cocina',
      kind: PrintDeviceKind.ANDROID_APP,
      appVersion: '1.0.0',
    };

    it('exchanges a valid code for a token stored only as a hash and is single use', async () => {
      const { prisma, audit, service } = setup();

      prisma.printDevice.findFirst.mockResolvedValue({
        id: 'dev-1',
        branchId: 'br-1',
        branch: { restaurantId: 'rest-1' },
      });

      const result = await service.pair(dto, { ip: '1.2.3.4' });
      const update = prisma.printDevice.updateMany.mock.calls[0][0] as {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      };

      expect(result.token).toHaveLength(43);
      expect(update.data.tokenHash).toBe(hashSecret(result.token));
      expect(update.data.tokenHash).not.toBe(result.token);
      expect(update.data.pairingCodeHash).toBeNull();
      expect(update.where).toEqual({
        id: 'dev-1',
        tokenHash: null,
        pairingCodeHash: hashPairingCode('123456', config.pairingSecret),
      });
      expect(prisma.printDevice.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            pairingCodeHash: hashPairingCode('123456', config.pairingSecret),
            tokenHash: null,
            pairingExpiresAt: { gt: expect.any(Date) },
          }),
        }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        null,
        expect.objectContaining({ action: 'PRINT_DEVICE_PAIRED' }),
      );
      expect(JSON.stringify(audit.record.mock.calls)).not.toContain(
        result.token,
      );
    });

    describe('device kind', () => {
      const adminDevice = {
        id: 'dev-1',
        branchId: 'br-1',
        name: 'Tablet barra',
        kind: PrintDeviceKind.ANDROID_APP,
        branch: { restaurantId: 'rest-1' },
      };

      it('refuses a browser claiming a device that has app printers and keeps everything intact', async () => {
        const { prisma, audit, service } = setup();

        prisma.printDevice.findFirst.mockResolvedValue(adminDevice);
        prisma.printDevicePrinter.findFirst.mockResolvedValue({
          printerId: 'pr-app',
        });

        const error = await service
          .pair({ ...dto, kind: PrintDeviceKind.BROWSER }, { ip: '1.2.3.4' })
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({
          code: 'DEVICE_KIND_MISMATCH',
        });
        expect(prisma.printDevicePrinter.findFirst).toHaveBeenCalledWith({
          where: {
            deviceId: 'dev-1',
            printer: {
              transport: { notIn: transportsServedBy(PrintDeviceKind.BROWSER) },
            },
          },
          select: { printerId: true },
        });
        expect(prisma.printDevice.updateMany).not.toHaveBeenCalled();
        expect(prisma.printDevicePrinter.deleteMany).not.toHaveBeenCalled();
        expect(audit.record).not.toHaveBeenCalled();
      });

      it('does not count a kind mismatch as a pairing failure', async () => {
        const { prisma, service } = setup();

        prisma.printDevice.findFirst.mockResolvedValue(adminDevice);
        prisma.printDevicePrinter.findFirst.mockResolvedValue({
          printerId: 'pr-app',
        });

        for (let i = 0; i < 12; i += 1) {
          await expect(
            service.pair(
              { ...dto, kind: PrintDeviceKind.BROWSER },
              { ip: '1.2.3.4' },
            ),
          ).rejects.toBeInstanceOf(ConflictException);
        }

        prisma.printDevicePrinter.findFirst.mockResolvedValue(null);
        await expect(
          service.pair(dto, { ip: '1.2.3.4' }),
        ).resolves.toMatchObject({ deviceId: 'dev-1' });
      });

      it('lets a device created with the default browser kind pair from the app and stores the new kind', async () => {
        const { prisma, service } = setup();

        prisma.printDevice.findFirst.mockResolvedValue({
          ...adminDevice,
          kind: PrintDeviceKind.BROWSER,
        });

        await service.pair(dto, { ip: '1.2.3.4' });

        expect(prisma.printDevice.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              kind: PrintDeviceKind.ANDROID_APP,
            }),
          }),
        );
      });

      it('keeps the name chosen by the admin when the client sends none or a blank one', async () => {
        const { prisma, service } = setup();

        prisma.printDevice.findFirst.mockResolvedValue(adminDevice);

        await service.pair(
          { code: '123456', kind: PrintDeviceKind.ANDROID_APP },
          { ip: '1.2.3.4' },
        );
        await service.pair({ ...dto, name: '   ' }, { ip: '1.2.3.4' });

        for (const [call] of prisma.printDevice.updateMany.mock.calls as [
          { data: { name: string } },
        ][]) {
          expect(call.data.name).toBe('Tablet barra');
        }
      });

      it('uses the trimmed name sent by the client', async () => {
        const { prisma, audit, service } = setup();

        prisma.printDevice.findFirst.mockResolvedValue(adminDevice);

        await service.pair({ ...dto, name: '  Cocina 2  ' }, { ip: '1.2.3.4' });

        expect(prisma.printDevice.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ name: 'Cocina 2' }),
          }),
        );
        expect(audit.record).toHaveBeenCalledWith(
          null,
          expect.objectContaining({
            after: { kind: PrintDeviceKind.ANDROID_APP, name: 'Cocina 2' },
          }),
        );
      });
    });

    it('rejects an unknown or expired code', async () => {
      const { prisma, service } = setup();

      prisma.printDevice.findFirst.mockResolvedValue(null);

      await expect(service.pair(dto, { ip: null })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.printDevice.updateMany).not.toHaveBeenCalled();
    });

    it('loses the race when another request already consumed the code', async () => {
      const { prisma, service } = setup();

      prisma.printDevice.findFirst.mockResolvedValue({
        id: 'dev-1',
        branchId: 'br-1',
        branch: { restaurantId: 'rest-1' },
      });
      prisma.printDevice.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.pair(dto, { ip: null })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('blocks repeated failures of the same code', async () => {
      const { prisma, service } = setup();

      prisma.printDevice.findFirst.mockResolvedValue(null);

      for (let i = 0; i < 5; i += 1) {
        await expect(
          service.pair(dto, { ip: `9.9.9.${i}` }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }

      const blocked = await service
        .pair(dto, { ip: '9.9.9.99' })
        .catch((error: unknown) => error);

      expect(blocked).toMatchObject({ status: 429, retryAfterSeconds: 300 });
      expect(blocked).toBeInstanceOf(PairingThrottledException);
    });

    it('lifts the lockout after 5 minutes and reports the remaining time', async () => {
      const { prisma, service } = setup();
      const now = jest.spyOn(Date, 'now');

      prisma.printDevice.findFirst.mockResolvedValue(null);
      now.mockReturnValue(1_000_000);

      for (let i = 0; i < 5; i += 1) {
        await service.pair(dto, { ip: `9.9.9.${i}` }).catch(() => undefined);
      }

      now.mockReturnValue(1_000_000 + 120_000);
      await expect(service.pair(dto, { ip: '9.9.9.99' })).rejects.toMatchObject(
        { status: 429, retryAfterSeconds: 180 },
      );

      now.mockReturnValue(1_000_000 + 300_001);
      await expect(
        service.pair(dto, { ip: '9.9.9.99' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      now.mockRestore();
    });

    it('blocks one ip after too many failures without locking other ips out', async () => {
      const { prisma, service } = setup();

      prisma.printDevice.findFirst.mockResolvedValue(null);

      for (let i = 0; i < 10; i += 1) {
        await expect(
          service.pair({ ...dto, code: String(100000 + i) }, { ip: '1.1.1.1' }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }

      await expect(
        service.pair({ ...dto, code: '555555' }, { ip: '1.1.1.1' }),
      ).rejects.toMatchObject({ status: 429 });
      await expect(
        service.pair({ ...dto, code: '555555' }, { ip: '2.2.2.2' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('throttles distributed guessing across many ips and even a valid code', async () => {
      const { prisma, service } = setup();

      prisma.printDevice.findFirst.mockResolvedValue(null);

      for (let i = 0; i < 200; i += 1) {
        await expect(
          service.pair(
            { ...dto, code: String(100000 + i) },
            { ip: `10.0.0.${Math.floor(i / 10)}` },
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
      }

      prisma.printDevice.findFirst.mockClear();
      prisma.printDevice.findFirst.mockResolvedValue({
        id: 'dev-1',
        branchId: 'br-1',
        name: 'Tablet',
        branch: { restaurantId: 'rest-1' },
      });

      const blocked = await service
        .pair(dto, { ip: '44.44.44.44' })
        .catch((error: unknown) => error);

      expect(blocked).toBeInstanceOf(PairingThrottledException);
      expect(blocked).toMatchObject({ status: 429 });
      expect(
        (blocked as PairingThrottledException).retryAfterSeconds,
      ).toBeGreaterThanOrEqual(1);
      expect(prisma.printDevice.findFirst).not.toHaveBeenCalled();
    });

    it('does not throttle other ips below the global failure limit', async () => {
      const { prisma, service } = setup();

      prisma.printDevice.findFirst.mockResolvedValue(null);

      for (let i = 0; i < 199; i += 1) {
        await service
          .pair(
            { ...dto, code: String(100000 + i) },
            { ip: `10.0.0.${Math.floor(i / 10)}` },
          )
          .catch(() => null);
      }

      await expect(
        service.pair({ ...dto, code: '555555' }, { ip: '44.44.44.44' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('resets the global failure window after 5 minutes', async () => {
      const { prisma, service } = setup();
      const now = jest.spyOn(Date, 'now');

      prisma.printDevice.findFirst.mockResolvedValue(null);
      now.mockReturnValue(3_000_000);

      for (let i = 0; i < 200; i += 1) {
        await service
          .pair(
            { ...dto, code: String(100000 + i) },
            { ip: `10.0.0.${Math.floor(i / 10)}` },
          )
          .catch(() => null);
      }

      await expect(
        service.pair(dto, { ip: '44.44.44.44' }),
      ).rejects.toBeInstanceOf(PairingThrottledException);

      now.mockReturnValue(3_000_000 + 300_001);
      await expect(
        service.pair(dto, { ip: '44.44.44.44' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      now.mockRestore();
    });

    it('does not accept a plain sha256 of the code', async () => {
      const { prisma, service } = setup();

      prisma.printDevice.findFirst.mockResolvedValue(null);
      await expect(service.pair(dto, { ip: null })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      const where = prisma.printDevice.findFirst.mock.calls[0][0].where;

      expect(where.pairingCodeHash).not.toBe(hashSecret('123456'));
    });
  });

  describe('claimNext', () => {
    it('claims scoped to the device and its branch with the device lease', async () => {
      const { queue, service } = setup();

      queue.claim.mockResolvedValue([claimed('j1', true)]);

      const jobs = await service.claimNext(ctx, 0);

      expect(queue.claim).toHaveBeenCalledWith({
        deviceId: 'dev-1',
        branchId: 'br-1',
        transports: [PrinterTransport.BROWSER],
        limit: 5,
        leaseSeconds: 45,
        claimedBy: null,
      });
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        jobId: 'j1',
        printerId: 'pr-1',
        displayNumber: '#01-023',
        attempt: 1,
        copies: 1,
        cut: true,
        retryUncertain: true,
      });
      expect(jobs[0].html).toContain('#01-023');
      expect(Buffer.from(jobs[0].escposBase64, 'base64')[0]).toBe(0x1b);
    });

    it('serves tablets both their app printers and browser printers', async () => {
      const { queue, service } = setup();

      await service.claimNext({ ...ctx, kind: PrintDeviceKind.ANDROID_APP }, 0);

      expect(queue.claim).toHaveBeenCalledWith(
        expect.objectContaining({
          transports: [PrinterTransport.APP_BRIDGE, PrinterTransport.BROWSER],
        }),
      );
    });

    it('times out with an empty list when nothing is due', async () => {
      const { queue, wake, service } = setup();

      await expect(service.claimNext(ctx, 0)).resolves.toEqual([]);
      expect(queue.claim).toHaveBeenCalledTimes(1);
      expect(wake.waitFor).not.toHaveBeenCalled();
    });

    it('waits on the branch wake signal and returns the job that arrives', async () => {
      const { queue, wake, service } = setup();

      queue.claim
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([claimed('j2')]);

      const jobs = await service.claimNext(ctx, 10);

      expect(wake.waitFor).toHaveBeenCalledTimes(2);
      expect(wake.waitFor).toHaveBeenCalledWith(
        'br-1',
        10000,
        expect.any(AbortSignal),
      );
      expect(jobs.map((j) => j.jobId)).toEqual(['j2']);
    });

    describe('with the real wake service', () => {
      const flush = async () => {
        for (let i = 0; i < 20; i += 1) {
          await Promise.resolve();
        }
      };

      function realWakeSetup() {
        const { prisma, queue, audit } = setup();
        const wake = new PrintWakeService(prisma as never, {} as never, config);
        const service = new DeviceProtocolService(
          prisma as never,
          queue as unknown as PrintQueueService,
          audit as never,
          config,
          wake,
        );
        const listeners = () =>
          (wake as unknown as { emitter: EventEmitter }).emitter.listenerCount(
            'br-1',
          );

        return { queue, wake, service, listeners };
      }

      beforeEach(() => {
        jest.useFakeTimers();
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it('claims once on entry and sleeps until woken instead of polling every 2 seconds', async () => {
        const { queue, wake, service, listeners } = realWakeSetup();

        queue.claim
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([claimed('j2')]);

        const pending = service.claimNext(ctx, 25);

        await flush();
        await jest.advanceTimersByTimeAsync(9000);

        expect(queue.claim).toHaveBeenCalledTimes(1);
        expect(listeners()).toBe(1);

        wake.notifyBranch('br-1');

        const jobs = await pending;

        expect(queue.claim).toHaveBeenCalledTimes(2);
        expect(jobs.map((j) => j.jobId)).toEqual(['j2']);
        expect(listeners()).toBe(0);
      });

      it('retries once on the 20 second fallback and makes no extra claim when the 25 second deadline passes by time', async () => {
        const { queue, service, listeners } = realWakeSetup();

        queue.claim.mockResolvedValue([]);

        const pending = service.claimNext(ctx, 25);

        await flush();
        await jest.advanceTimersByTimeAsync(19999);
        expect(queue.claim).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(1);
        expect(queue.claim).toHaveBeenCalledTimes(2);

        await jest.advanceTimersByTimeAsync(5000);

        await expect(pending).resolves.toEqual([]);
        expect(queue.claim).toHaveBeenCalledTimes(2);
        expect(listeners()).toBe(0);
      });

      it('claims immediately on a notification in the middle of the wait', async () => {
        const { queue, wake, service } = realWakeSetup();

        queue.claim
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([claimed('j9')]);

        const pending = service.claimNext(ctx, 25);

        await flush();
        await jest.advanceTimersByTimeAsync(12000);
        wake.notifyBranch('br-1');

        const jobs = await pending;

        expect(queue.claim).toHaveBeenCalledTimes(2);
        expect(jobs.map((j) => j.jobId)).toEqual(['j9']);
      });

      it('claims once more after a notification that lands at the very end of the wait', async () => {
        const { queue, wake, service, listeners } = realWakeSetup();

        queue.claim
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([claimed('j10')]);

        const pending = service.claimNext(ctx, 25);

        await flush();
        await jest.advanceTimersByTimeAsync(20000);
        await jest.advanceTimersByTimeAsync(4999);
        wake.notifyBranch('br-1');

        const jobs = await pending;

        expect(jobs.map((j) => j.jobId)).toEqual(['j10']);
        expect(listeners()).toBe(0);
      });

      it('does not lose a notification that lands while the first claim is in flight', async () => {
        const { queue, wake, service, listeners } = realWakeSetup();
        let finishFirst: (jobs: unknown[]) => void = () => undefined;

        queue.claim
          .mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                finishFirst = resolve;
              }),
          )
          .mockResolvedValueOnce([claimed('j3')]);

        const pending = service.claimNext(ctx, 25);

        await flush();
        wake.notifyBranch('br-1');
        finishFirst([]);

        const jobs = await pending;

        expect(queue.claim).toHaveBeenCalledTimes(2);
        expect(jobs.map((j) => j.jobId)).toEqual(['j3']);
        expect(listeners()).toBe(0);
      });

      it('frees the wake listener when the client aborts mid-wait', async () => {
        const { queue, service, listeners } = realWakeSetup();
        const abort = new AbortController();

        queue.claim.mockResolvedValue([]);

        const pending = service.claimNext(ctx, 25, abort.signal);

        await flush();

        expect(listeners()).toBe(1);

        abort.abort();

        await expect(pending).resolves.toEqual([]);
        expect(listeners()).toBe(0);
      });

      it('frees the wake listener when the claim throws', async () => {
        const { queue, service, listeners } = realWakeSetup();

        queue.claim.mockRejectedValue(new Error('db down'));

        await expect(service.claimNext(ctx, 25)).rejects.toThrow('db down');
        expect(listeners()).toBe(0);
      });
    });

    it('stops waiting when the client aborts', async () => {
      const { queue, service } = setup();
      const abort = new AbortController();

      abort.abort();

      await expect(service.claimNext(ctx, 20, abort.signal)).resolves.toEqual(
        [],
      );
      expect(queue.claim).not.toHaveBeenCalled();
    });

    it('releases the claim when the client aborts while claiming', async () => {
      const { queue, service } = setup();
      const abort = new AbortController();

      queue.claim.mockImplementation(() => {
        abort.abort();

        return Promise.resolve([claimed('j1')]);
      });

      await expect(service.claimNext(ctx, 20, abort.signal)).resolves.toEqual(
        [],
      );
      expect(queue.release).toHaveBeenCalledWith(['j1'], 'dev-1');
    });

    it('never hands a device an app bridge printer with a disallowed host', async () => {
      const { queue, service } = setup();
      const bad = claimed('j7');

      bad.printer = {
        ...printer,
        transport: PrinterTransport.APP_BRIDGE,
        connection: { via: 'tcp', host: '169.254.169.254', port: 9100 },
      } as never;
      queue.claim.mockResolvedValue([bad]);

      await expect(
        service.claimNext({ ...ctx, kind: PrintDeviceKind.ANDROID_APP }, 0),
      ).resolves.toEqual([]);
      expect(queue.fail).toHaveBeenCalledWith(
        'j7',
        expect.objectContaining({
          code: 'INVALID_CONNECTION',
          retryable: false,
        }),
      );
    });

    it('delivers an app bridge printer on a private lan address', async () => {
      const { queue, service } = setup();
      const ok = claimed('j8');

      ok.printer = {
        ...printer,
        transport: PrinterTransport.APP_BRIDGE,
        connection: { via: 'tcp', host: '192.168.1.50', port: 9100 },
      } as never;
      queue.claim.mockResolvedValue([ok]);

      const jobs = await service.claimNext(
        { ...ctx, kind: PrintDeviceKind.ANDROID_APP },
        0,
      );

      expect(jobs[0].connection).toEqual({
        via: 'tcp',
        host: '192.168.1.50',
        port: 9100,
      });
    });

    it('does not hand the same job to two devices claiming at once', async () => {
      const { queue, service } = setup();
      const pool = ['j1', 'j2', 'j3'];

      queue.claim.mockImplementation(({ limit }: { limit: number }) =>
        Promise.resolve(pool.splice(0, limit).map((id) => claimed(id))),
      );

      const [a, b] = await Promise.all([
        service.claimNext({ ...ctx, deviceId: 'dev-a' }, 0),
        service.claimNext({ ...ctx, deviceId: 'dev-b' }, 0),
      ]);
      const ids = [...a, ...b].map((j) => j.jobId);

      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.sort()).toEqual(['j1', 'j2', 'j3']);
    });

    it('fails a job without a valid document instead of delivering it', async () => {
      const { queue, service } = setup();
      const bad = claimed('j9');

      bad.job.document = {} as never;
      queue.claim.mockResolvedValue([bad]);

      await expect(service.claimNext(ctx, 0)).resolves.toEqual([]);
      expect(queue.fail).toHaveBeenCalledWith(
        'j9',
        expect.objectContaining({ code: 'INVALID_DOCUMENT', retryable: false }),
      );
    });
  });

  describe('ack, fail and extend', () => {
    it('only lets a device ack jobs of its branch on printers it serves', async () => {
      const { prisma, queue, service } = setup();
      const jobId = '11111111-1111-1111-1111-111111111111';

      prisma.printJob.findFirst.mockResolvedValue(null);

      await expect(service.ack(ctx, jobId, {})).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.printJob.findFirst).toHaveBeenCalledWith({
        where: {
          id: jobId,
          branchId: 'br-1',
          printer: { devices: { some: { deviceId: 'dev-1' } } },
        },
        select: { id: true },
      });
      expect(queue.ack).not.toHaveBeenCalled();
    });

    it('acks scoped to the branch and reports duplicates', async () => {
      const { prisma, queue, service } = setup();

      prisma.printJob.findFirst.mockResolvedValue({ id: 'j1' });
      queue.ack.mockResolvedValue('DUPLICATE');

      await expect(service.ack(ctx, 'j1', {})).resolves.toEqual({
        result: 'DUPLICATE',
      });
      expect(queue.ack).toHaveBeenCalledWith(
        'j1',
        expect.objectContaining({ branchId: 'br-1' }),
      );
    });

    it('clamps a printedAt far in the future', async () => {
      const { prisma, queue, service } = setup();

      prisma.printJob.findFirst.mockResolvedValue({ id: 'j1' });
      queue.ack.mockResolvedValue('PRINTED');

      await service.ack(ctx, 'j1', { printedAt: '2999-01-01T00:00:00Z' });

      const printedAt = (queue.ack.mock.calls[0][1] as { printedAt: Date })
        .printedAt;

      expect(printedAt.getTime()).toBeLessThan(Date.now() + 5000);
    });

    it('only lets the claiming device fail or extend a job', async () => {
      const { prisma, queue, service } = setup();

      prisma.printJob.findFirst.mockResolvedValue(null);

      await expect(
        service.fail(ctx, 'j1', { code: 'X', message: 'm', retryable: true }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.extend(ctx, 'j1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.printJob.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'j1', branchId: 'br-1', claimedByDeviceId: 'dev-1' },
        }),
      );
      expect(queue.fail).not.toHaveBeenCalled();
      expect(queue.extend).not.toHaveBeenCalled();
    });

    it('passes the retryable flag and marks the printer in error', async () => {
      const { prisma, queue, service } = setup();

      prisma.printJob.findFirst.mockResolvedValue({ printerId: 'pr-1' });
      queue.fail.mockResolvedValue('PENDING');

      await expect(
        service.fail(ctx, 'j1', {
          code: 'BT_OFF',
          message: 'sin bluetooth',
          retryable: true,
        }),
      ).resolves.toEqual({ result: 'PENDING' });
      expect(queue.fail).toHaveBeenCalledWith('j1', {
        code: 'BT_OFF',
        message: 'sin bluetooth',
        retryable: true,
        branchId: 'br-1',
      });
      expect(prisma.printer.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'pr-1', branchId: 'br-1' },
        }),
      );
    });

    it('extends the lease of its own claim', async () => {
      const { prisma, queue, service } = setup();
      const lease = new Date('2026-11-25T15:00:00Z');

      prisma.printJob.findFirst.mockResolvedValue({ printerId: 'pr-1' });
      prisma.printJob.findUnique.mockResolvedValue({ leaseUntil: lease });
      queue.extend.mockResolvedValue(true);

      await expect(service.extend(ctx, 'j1')).resolves.toEqual({
        extended: true,
        leaseUntil: lease.toISOString(),
      });
      expect(queue.extend).toHaveBeenCalledWith('j1', 'br-1');
    });
  });

  describe('heartbeat', () => {
    it('ignores reports for printers the device does not serve', async () => {
      const { prisma, service } = setup();

      prisma.printDevicePrinter.findMany.mockResolvedValue([
        { printerId: 'pr-1' },
      ]);

      await service.heartbeat(ctx, {
        printers: [
          { printerId: 'pr-1', ok: false, detail: 'sin papel' },
          { printerId: 'foreign', ok: true },
        ],
      });

      const targets = prisma.printer.updateMany.mock.calls.map(
        (c) => (c[0] as { where: { id: unknown } }).where.id,
      );

      expect(targets).toEqual(['pr-1']);
      expect(prisma.printer.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'ERROR',
            lastError: 'sin papel',
          }),
        }),
      );
    });
  });

  describe('removeSelf', () => {
    it('deactivates the device and drops its token', async () => {
      const { prisma, audit, service } = setup();

      await service.removeSelf(ctx);

      expect(prisma.printDevice.update).toHaveBeenCalledWith({
        where: { id: 'dev-1' },
        data: { active: false, tokenHash: null },
      });
      expect(prisma.printJob.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            claimedByDeviceId: 'dev-1',
            status: 'CLAIMED',
          }),
          data: expect.objectContaining({
            status: 'PENDING',
            leaseUntil: null,
            lastError: 'DEVICE_REVOKED',
          }),
        }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        null,
        expect.objectContaining({ action: 'PRINT_DEVICE_REVOKED' }),
      );
    });
  });
});
