import { Role } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PushNotificationService } from '../../notifications/application/push-notification.service';
import { PrintAlertsService } from './print-alerts.service';

describe('PrintAlertsService', () => {
  const recordMock = jest.fn();
  const notifyBranchRolesMock = jest.fn();
  const service = new PrintAlertsService(
    { record: recordMock } as unknown as AuditService,
    {
      notifyBranchRoles: notifyBranchRolesMock,
    } as unknown as PushNotificationService,
  );
  const target = {
    restaurantId: 'rest-1',
    branchId: 'branch-1',
    entityType: 'PrintJob' as const,
    entityId: 'job-1',
  };
  const render = (locale: 'es' | 'en') =>
    (
      notifyBranchRolesMock.mock.calls[0][2] as (l: 'es' | 'en') => {
        title: string;
        body: string;
        data: Record<string, string>;
      }
    )(locale);

  beforeEach(() => jest.clearAllMocks());

  it('renders the failed job alert per locale for admins and supervisors', async () => {
    await service.jobFailed(target, {
      printerName: 'Cocina 1',
      code: 'X',
      displayNumber: '#7',
    });

    expect(notifyBranchRolesMock).toHaveBeenCalledWith(
      'branch-1',
      [Role.ADMIN, Role.SUPERVISOR],
      expect.any(Function),
    );
    expect(render('es')).toEqual({
      title: 'Comanda sin imprimir',
      body: '#7 no se pudo imprimir en Cocina 1.',
      data: { type: 'PRINT_JOB_FAILED', jobId: 'job-1' },
    });
    expect(render('en')).toEqual({
      title: 'Ticket not printed',
      body: '#7 could not be printed on Cocina 1.',
      data: { type: 'PRINT_JOB_FAILED', jobId: 'job-1' },
    });
  });

  it('renders the offline and recovered printer alerts per locale', async () => {
    const printer = {
      ...target,
      entityType: 'Printer' as const,
      entityId: 'p-1',
    };

    await service.printerOffline(printer, {
      printerName: 'Barra',
      lastError: null,
    });
    expect(render('es').title).toBe('Impresora sin conexión');
    expect(render('en')).toEqual({
      title: 'Printer offline',
      body: 'Barra is offline. Tickets stay on screen.',
      data: { type: 'PRINTER_OFFLINE', printerId: 'p-1' },
    });

    notifyBranchRolesMock.mockClear();
    await service.printerRecovered(printer, { printerName: 'Barra' });
    expect(render('es').body).toBe('Barra volvió a estar en línea.');
    expect(render('en').title).toBe('Printer back online');
  });

  it('never throws when the push fails', async () => {
    notifyBranchRolesMock.mockRejectedValue(new Error('fcm down'));

    await expect(
      service.jobFailed(target, { printerName: 'Cocina 1', code: 'X' }),
    ).resolves.toBeUndefined();
  });
});
