import { ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { RestaurantPaymentAccount } from '@prisma/client';
import type { PaymentAccountStatusResponseDto } from '../presentation/http/dto/payment-accounts.dto';

const SUPPORT_ERROR_MESSAGE_MAX = 200;

const PAYMENT_ACCOUNT_READER_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.CASHIER,
];

export function assertCanReadPaymentAccountStatus(context: {
  roles: Set<Role>;
}): void {
  if (!PAYMENT_ACCOUNT_READER_ROLES.some((role) => context.roles.has(role))) {
    throw new ForbiddenException(
      'No tienes permisos para ver el estado de las pasarelas de pago.',
    );
  }
}

export function mapPaymentAccountToStatusResponse(
  account: RestaurantPaymentAccount,
  options: { redactIdentifiers?: boolean; showError?: boolean } = {},
): PaymentAccountStatusResponseDto {
  const redact = options.redactIdentifiers === true;
  const lastErrorMessage = redact
    ? options.showError === true
      ? (account.lastErrorMessage?.slice(0, SUPPORT_ERROR_MESSAGE_MAX) ?? null)
      : null
    : account.lastErrorMessage;

  return {
    provider: account.provider,
    status: account.status,
    environment: account.environment,
    displayPriority: account.displayPriority,
    externalAccountId: redact ? null : account.externalAccountId,
    publicKey: redact ? null : account.publicKey,
    childCommerceCode: redact ? null : account.childCommerceCode,
    liveMode: account.liveMode,
    scope: account.scope,
    connectedAt: account.connectedAt?.toISOString() ?? null,
    accessTokenExpiresAt: account.accessTokenExpiresAt?.toISOString() ?? null,
    lastErrorMessage,
  };
}
