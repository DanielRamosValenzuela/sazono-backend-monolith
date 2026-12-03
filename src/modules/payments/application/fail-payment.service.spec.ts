import { ConflictException } from '@nestjs/common';
import { PaymentAttemptStatus } from '@prisma/client';
import { FailPaymentService } from './fail-payment.service';

function setup(count: number) {
  const updateMany = jest.fn().mockResolvedValue({ count });
  const tx = { paymentAttempt: { updateMany } };

  return { service: new FailPaymentService(), tx, updateMany };
}

describe('FailPaymentService', () => {
  it('marca como FAILED solo un intento que sigue PENDING', async () => {
    const { service, tx, updateMany } = setup(1);

    await service.execute(tx as never, {
      attemptId: 'attempt-1',
      providerReference: 'prov-1',
      failureReason: 'Tarjeta rechazada',
    });

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
      data: {
        status: PaymentAttemptStatus.FAILED,
        providerReference: 'prov-1',
        failureReason: 'Tarjeta rechazada',
      },
    });
  });

  it('guarda la referencia como null si no se informa', async () => {
    const { service, tx, updateMany } = setup(1);

    await service.execute(tx as never, {
      attemptId: 'attempt-1',
      failureReason: 'Sin fondos',
    });

    expect(updateMany.mock.calls[0][0].data.providerReference).toBeNull();
  });

  it('un intento ya resuelto responde 409 y no se vuelve a tocar', async () => {
    const { service, tx } = setup(0);

    await expect(
      service.execute(tx as never, {
        attemptId: 'attempt-1',
        failureReason: 'Sin fondos',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
