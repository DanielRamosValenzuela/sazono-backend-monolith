import { BadRequestException } from '@nestjs/common';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import type { CancelBillSplitService } from '../../application/cancel-bill-split.service';
import type { CheckPaymentIntegrityService } from '../../application/check-payment-integrity.service';
import type { CreateBillSplitService } from '../../application/create-bill-split.service';
import type { GetCurrentBillSplitService } from '../../application/get-current-bill-split.service';
import type { ListBillPaymentsService } from '../../application/list-bill-payments.service';
import type { PayBillService } from '../../application/pay-bill.service';
import type { PayStaffBillDto } from './dto/payments.dto';
import { PaymentsController } from './payments.controller';

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};

const BILL = '33333333-3333-4333-8333-333333333333';

describe('PaymentsController payBill', () => {
  const execute = jest.fn().mockResolvedValue({ paymentId: 'payment-1' });
  const controller = new PaymentsController(
    { execute } as unknown as PayBillService,
    {} as ListBillPaymentsService,
    {} as CreateBillSplitService,
    {} as GetCurrentBillSplitService,
    {} as CancelBillSplitService,
    {} as CheckPaymentIntegrityService,
  );
  const dto = { amount: '1000' } as PayStaffBillDto;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('accepts a request without Idempotency-Key', async () => {
    await controller.payBill(authUser, BILL, dto);

    expect(execute).toHaveBeenCalledWith(authUser, BILL, dto, undefined);
  });

  it('forwards a valid Idempotency-Key', async () => {
    await controller.payBill(authUser, BILL, dto, 'pay-0123456789');

    expect(execute).toHaveBeenCalledWith(authUser, BILL, dto, 'pay-0123456789');
  });

  it.each(['short', 'has spaces in it', 'x'.repeat(101), ''])(
    'rejects the malformed Idempotency-Key "%s"',
    (key) => {
      let thrown: unknown;

      try {
        void controller.payBill(authUser, BILL, dto, key);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(BadRequestException);
      expect(
        (thrown as BadRequestException).getResponse() as { code: string },
      ).toMatchObject({ code: 'PAYMENT_IDEMPOTENCY_KEY_INVALID' });
      expect(execute).not.toHaveBeenCalled();
    },
  );
});
