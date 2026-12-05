import { NotFoundException } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { Role, TableSessionStatus, TableStatus } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { InMemoryCacheStore } from '../../../common/cache/in-memory-cache.store';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  TABLE_ASSISTANCE_ACKNOWLEDGED_EVENT,
  TABLE_ASSISTANCE_REQUESTED_EVENT,
} from '../domain/table-assistance';
import type { TableResponseDto } from '../presentation/http/dto/floor.dto';
import {
  ASSISTANCE_COOLDOWN_MS,
  TableAssistanceService,
} from './table-assistance.service';

describe('TableAssistanceService', () => {
  const tableFindUniqueMock = jest.fn();
  const sessionFindFirstMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const emitMock = jest.fn();
  const authUser = {} as JwtPayload;
  let service: TableAssistanceService;

  const table = {
    id: 'table-1',
    branchId: 'branch-1',
    name: 'Mesa 4',
    isVirtual: false,
    status: TableStatus.AVAILABLE,
  };

  const listedTable = (sessionId: string | null): TableResponseDto =>
    ({
      tableId: 'table-1',
      currentSession: sessionId ? { tableSessionId: sessionId } : null,
    }) as unknown as TableResponseDto;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-12-01T20:00:00.000Z'));
    service = new TableAssistanceService(
      {
        table: { findUnique: tableFindUniqueMock },
        tableSession: { findFirst: sessionFindFirstMock },
      } as unknown as PrismaService,
      { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
      new InMemoryCacheStore(),
      { emit: emitMock } as unknown as EventEmitter2,
    );
    tableFindUniqueMock.mockResolvedValue(table);
    sessionFindFirstMock.mockResolvedValue({
      id: 'session-1',
      assignedStaffUserId: 'staff-1',
    });
    ensureAccessMock.mockResolvedValue({});
  });

  afterEach(() => jest.useRealTimers());

  describe('request', () => {
    it('stores the request, emits the event and reports it as new', async () => {
      const result = await service.request('qr-1', 'WAITER');

      expect(result).toEqual({
        type: 'WAITER',
        requestedAt: '2026-12-01T20:00:00.000Z',
        alreadyRequested: false,
      });
      expect(emitMock).toHaveBeenCalledWith(TABLE_ASSISTANCE_REQUESTED_EVENT, {
        branchId: 'branch-1',
        tableId: 'table-1',
        tableName: 'Mesa 4',
        tableSessionId: 'session-1',
        assignedStaffUserId: 'staff-1',
        type: 'WAITER',
      });
      const [listed] = await service.withRequests([listedTable('session-1')]);
      expect(listed.assistanceRequests).toEqual([
        { type: 'WAITER', requestedAt: '2026-12-01T20:00:00.000Z' },
      ]);
    });

    it('does not notify again inside the cooldown but does afterwards', async () => {
      await service.request('qr-1', 'BILL');
      jest.setSystemTime(Date.now() + ASSISTANCE_COOLDOWN_MS - 1);

      const repeated = await service.request('qr-1', 'BILL');

      expect(repeated.alreadyRequested).toBe(true);
      expect(emitMock).toHaveBeenCalledTimes(1);

      jest.setSystemTime(Date.now() + 2);
      const reminder = await service.request('qr-1', 'BILL');

      expect(reminder.alreadyRequested).toBe(false);
      expect(emitMock).toHaveBeenCalledTimes(2);
    });

    it('keeps both request types for the same session', async () => {
      await service.request('qr-1', 'WAITER');
      await service.request('qr-1', 'BILL');

      const [listed] = await service.withRequests([listedTable('session-1')]);

      expect(listed.assistanceRequests?.map((item) => item.type)).toEqual([
        'WAITER',
        'BILL',
      ]);
    });

    it('works without an active session and hides the request once a session exists', async () => {
      sessionFindFirstMock.mockResolvedValue(null);

      await service.request('qr-1', 'WAITER');

      expect(emitMock).toHaveBeenCalledWith(
        TABLE_ASSISTANCE_REQUESTED_EVENT,
        expect.objectContaining({
          tableSessionId: null,
          assignedStaffUserId: null,
        }),
      );
      const [free] = await service.withRequests([listedTable(null)]);
      expect(free.assistanceRequests).toHaveLength(1);
      const [opened] = await service.withRequests([listedTable('session-2')]);
      expect(opened.assistanceRequests).toEqual([]);
    });

    it('hides a request that belongs to a session that already closed', async () => {
      await service.request('qr-1', 'BILL');

      const [afterClose] = await service.withRequests([listedTable(null)]);

      expect(afterClose.assistanceRequests).toEqual([]);
    });

    it.each([
      ['an unknown token', null],
      ['a virtual table', { ...table, isVirtual: true }],
      ['a disabled table', { ...table, status: TableStatus.DISABLED }],
    ])('rejects %s with 404', async (_label, found) => {
      tableFindUniqueMock.mockResolvedValue(found);

      await expect(service.request('qr-x', 'WAITER')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(emitMock).not.toHaveBeenCalled();
    });

    it('looks for the active session of the table only', async () => {
      await service.request('qr-1', 'WAITER');

      expect(sessionFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            tableId: 'table-1',
            status: {
              in: [
                TableSessionStatus.OPEN,
                TableSessionStatus.PAYMENT_COMPLETED,
              ],
            },
          },
        }),
      );
    });
  });

  describe('acknowledge', () => {
    it('requires a floor role on the branch of the table', async () => {
      await service.acknowledge(authUser, 'table-1');

      expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
        Role.ADMIN,
        Role.SUPERVISOR,
        Role.WAITER,
        Role.CASHIER,
      ]);
    });

    it('clears one type and returns what stays pending', async () => {
      await service.request('qr-1', 'WAITER');
      await service.request('qr-1', 'BILL');

      const remaining = await service.acknowledge(
        authUser,
        'table-1',
        'WAITER',
      );

      expect(remaining.map((item) => item.type)).toEqual(['BILL']);
    });

    it('clears everything when no type is sent', async () => {
      await service.request('qr-1', 'WAITER');
      await service.request('qr-1', 'BILL');

      const remaining = await service.acknowledge(authUser, 'table-1');
      const [listed] = await service.withRequests([listedTable('session-1')]);

      expect(remaining).toEqual([]);
      expect(listed.assistanceRequests).toEqual([]);
    });

    it('is a no-op when nothing is pending', async () => {
      await expect(service.acknowledge(authUser, 'table-1')).resolves.toEqual(
        [],
      );
    });

    describe('table-assistance.acknowledged event', () => {
      const acknowledgedEmits = () =>
        emitMock.mock.calls.filter(
          ([name]) => name === TABLE_ASSISTANCE_ACKNOWLEDGED_EVENT,
        );

      it('emits once when a typed acknowledge clears a pending request', async () => {
        await service.request('qr-1', 'WAITER');
        await service.request('qr-1', 'BILL');

        await service.acknowledge(authUser, 'table-1', 'WAITER');

        expect(acknowledgedEmits()).toEqual([
          [
            TABLE_ASSISTANCE_ACKNOWLEDGED_EVENT,
            { branchId: 'branch-1', tableId: 'table-1' },
          ],
        ]);
      });

      it('emits once when an untyped acknowledge clears everything', async () => {
        await service.request('qr-1', 'WAITER');
        await service.request('qr-1', 'BILL');

        await service.acknowledge(authUser, 'table-1');

        expect(acknowledgedEmits()).toHaveLength(1);
      });

      it('emits when the only pending type is cleared', async () => {
        await service.request('qr-1', 'BILL');

        await service.acknowledge(authUser, 'table-1', 'BILL');

        expect(acknowledgedEmits()).toHaveLength(1);
      });

      it('does not emit when the typed request was not pending', async () => {
        await service.request('qr-1', 'WAITER');

        await service.acknowledge(authUser, 'table-1', 'BILL');

        expect(acknowledgedEmits()).toHaveLength(0);
      });

      it('does not emit a second time for the same acknowledge', async () => {
        await service.request('qr-1', 'WAITER');

        await service.acknowledge(authUser, 'table-1');
        await service.acknowledge(authUser, 'table-1');

        expect(acknowledgedEmits()).toHaveLength(1);
      });

      it('does not emit when the table had no entry', async () => {
        await service.acknowledge(authUser, 'table-1');

        expect(acknowledgedEmits()).toHaveLength(0);
      });

      it('does not emit when the caller has no access', async () => {
        await service.request('qr-1', 'WAITER');
        ensureAccessMock.mockRejectedValue(new Error('forbidden'));

        await expect(service.acknowledge(authUser, 'table-1')).rejects.toThrow(
          'forbidden',
        );
        expect(acknowledgedEmits()).toHaveLength(0);
      });
    });

    it('answers 404 for an unknown table', async () => {
      tableFindUniqueMock.mockResolvedValue(null);

      await expect(
        service.acknowledge(authUser, 'table-x'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(ensureAccessMock).not.toHaveBeenCalled();
    });
  });

  describe('relocate and discard', () => {
    const request = async () => {
      await service.request('qr-1', 'WAITER');
    };
    const cacheOf = (tableId: string) =>
      service.withRequests([
        {
          ...listedTable('session-1'),
          tableId,
        },
      ]);

    it('moves the notice of the session to the new table and clears the old key', async () => {
      await request();

      await service.relocate('table-1', 'table-2', 'session-1');

      const [onNew] = await cacheOf('table-2');
      const [onOld] = await cacheOf('table-1');

      expect(onNew.assistanceRequests).toEqual([
        { type: 'WAITER', requestedAt: '2026-12-01T20:00:00.000Z' },
      ]);
      expect(onOld.assistanceRequests).toEqual([]);
    });

    it('leaves the notice alone when it belongs to another session', async () => {
      await request();

      await service.relocate('table-1', 'table-2', 'session-other');

      const [onNew] = await cacheOf('table-2');
      const [onOld] = await cacheOf('table-1');

      expect(onNew.assistanceRequests).toEqual([]);
      expect(onOld.assistanceRequests).toHaveLength(1);
    });

    it('does nothing when there is no notice', async () => {
      await expect(
        service.relocate('table-1', 'table-2', 'session-1'),
      ).resolves.toBeUndefined();

      const [onNew] = await cacheOf('table-2');

      expect(onNew.assistanceRequests).toEqual([]);
    });

    it('discards the notice only when the session matches', async () => {
      await request();

      await service.discard('table-1', 'session-other');
      expect((await cacheOf('table-1'))[0].assistanceRequests).toHaveLength(1);

      await service.discard('table-1', 'session-1');
      expect((await cacheOf('table-1'))[0].assistanceRequests).toEqual([]);
    });
  });
});
