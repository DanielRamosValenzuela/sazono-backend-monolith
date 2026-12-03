import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const ORDER_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;

export function parseOrderIdempotencyKey(
  raw: string | undefined,
): string | undefined {
  if (raw !== undefined && !ORDER_IDEMPOTENCY_KEY_PATTERN.test(raw)) {
    throw new BadRequestException({
      message:
        'Idempotency-Key debe tener entre 8 y 100 caracteres: letras, números, punto, guion, guion bajo o dos puntos.',
      code: 'ORDER_IDEMPOTENCY_KEY_INVALID',
    });
  }

  return raw;
}

type SignatureItem = {
  menuItemId: string | null;
  quantity: number;
  notes?: string | null;
  modifierOptionIds: string[];
};

const signatureOf = (
  notes: string | null | undefined,
  items: SignatureItem[],
) =>
  JSON.stringify({
    notes: notes?.trim() || null,
    items: items
      .map((item) =>
        JSON.stringify([
          item.menuItemId,
          item.quantity,
          item.notes?.trim() || null,
          [...item.modifierOptionIds].sort(),
        ]),
      )
      .sort(),
  });

type RequestedOrder = {
  notes?: string;
  items: Array<{
    menuItemId: string;
    quantity: number;
    notes?: string;
    modifierOptionIds?: string[];
  }>;
};

export type StoredOrderPayload = {
  notes: string | null;
  orderItems: Array<{
    menuItemId: string | null;
    quantity: number;
    notes: string | null;
    modifiers: Array<{ modifierOptionId: string | null }>;
  }>;
};

export function requestedOrderSignature(dto: RequestedOrder): string {
  return signatureOf(
    dto.notes,
    dto.items.map((item) => ({
      ...item,
      modifierOptionIds: item.modifierOptionIds ?? [],
    })),
  );
}

export function storedOrderSignature(order: StoredOrderPayload): string {
  return signatureOf(
    order.notes,
    order.orderItems.map((item) => ({
      ...item,
      modifierOptionIds: item.modifiers.map(
        (modifier) => modifier.modifierOptionId ?? '',
      ),
    })),
  );
}

export function idempotencyKeyReused(): ConflictException {
  return new ConflictException({
    message:
      'La Idempotency-Key ya se usó con un pedido distinto. Genera una nueva clave para este pedido.',
    code: 'IDEMPOTENCY_KEY_REUSED',
  });
}

export function assertSameOrderPayload(
  stored: StoredOrderPayload,
  requested: RequestedOrder,
): void {
  if (storedOrderSignature(stored) !== requestedOrderSignature(requested)) {
    throw idempotencyKeyReused();
  }
}

export const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === 'P2002';
