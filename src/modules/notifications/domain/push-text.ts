export type PushLocale = 'es' | 'en';

export interface PushText {
  title: string;
  body: string;
}

export function normalizePushLocale(
  value: string | null | undefined,
): PushLocale {
  return value === 'en' ? 'en' : 'es';
}

function pick(locale: PushLocale, es: PushText, en: PushText): PushText {
  return locale === 'en' ? en : es;
}

export function orderCreatedGeneric(locale: PushLocale): PushText {
  return pick(
    locale,
    { title: 'Nueva orden', body: 'Hay una nueva orden en el salón.' },
    { title: 'New order', body: 'There is a new order in the dining room.' },
  );
}

export function orderCreated(
  locale: PushLocale,
  info: { label: string; itemCount: number; stationNames: string[] },
): PushText {
  const stations = info.stationNames.join(', ');
  const plural = info.itemCount === 1;

  return pick(
    locale,
    {
      title: 'Nueva orden',
      body: `${info.label}: ${info.itemCount} ${plural ? 'ítem' : 'ítems'} para ${stations}.`,
    },
    {
      title: 'New order',
      body: `${info.label}: ${info.itemCount} ${plural ? 'item' : 'items'} for ${stations}.`,
    },
  );
}

export function ticketReady(
  locale: PushLocale,
  info: { label?: string; stationName?: string; partial?: boolean },
): PushText {
  const station = info.partial ? info.stationName : undefined;
  const label = info.label ? `${info.label}: ` : '';

  if (station) {
    return pick(
      locale,
      { title: 'Pedido listo', body: `${label}${station} listo para servir.` },
      { title: 'Order ready', body: `${label}${station} ready to serve.` },
    );
  }

  return pick(
    locale,
    {
      title: 'Pedido listo',
      body: `${label}${info.label ? 'tu' : 'Tu'} pedido está listo para servir.`,
    },
    {
      title: 'Order ready',
      body: `${label}${info.label ? 'your' : 'Your'} order is ready to serve.`,
    },
  );
}

export function ticketReported(
  locale: PushLocale,
  info: { label: string; stationName: string; reason: string },
): PushText {
  const body = `${info.label} (${info.stationName}): ${info.reason}`;

  return pick(
    locale,
    { title: 'Ticket reportado', body },
    { title: 'Ticket reported', body },
  );
}

export function assistance(
  locale: PushLocale,
  type: 'BILL' | 'WAITER',
  tableName: string,
): PushText {
  if (type === 'BILL') {
    return pick(
      locale,
      {
        title: 'Piden la cuenta',
        body: `${tableName}: el comensal pide la cuenta.`,
      },
      {
        title: 'Bill requested',
        body: `${tableName}: the guest is asking for the bill.`,
      },
    );
  }

  return pick(
    locale,
    {
      title: 'Llaman al mesero',
      body: `${tableName}: el comensal necesita al mesero.`,
    },
    {
      title: 'Waiter called',
      body: `${tableName}: the guest needs a waiter.`,
    },
  );
}

export function printJobFailed(
  locale: PushLocale,
  info: { displayNumber?: string; printerName: string },
): PushText {
  return pick(
    locale,
    {
      title: 'Comanda sin imprimir',
      body: `${info.displayNumber ?? 'Comanda'} no se pudo imprimir en ${info.printerName}.`,
    },
    {
      title: 'Ticket not printed',
      body: `${info.displayNumber ?? 'Ticket'} could not be printed on ${info.printerName}.`,
    },
  );
}

export function printerOffline(
  locale: PushLocale,
  info: { printerName: string },
): PushText {
  return pick(
    locale,
    {
      title: 'Impresora sin conexión',
      body: `${info.printerName} sin conexión. Las comandas siguen en pantalla.`,
    },
    {
      title: 'Printer offline',
      body: `${info.printerName} is offline. Tickets stay on screen.`,
    },
  );
}

export function printerOnline(
  locale: PushLocale,
  info: { printerName: string },
): PushText {
  return pick(
    locale,
    {
      title: 'Impresora de nuevo en línea',
      body: `${info.printerName} volvió a estar en línea.`,
    },
    {
      title: 'Printer back online',
      body: `${info.printerName} is back online.`,
    },
  );
}

export function paymentNeedsReconciliation(locale: PushLocale): PushText {
  return pick(
    locale,
    {
      title: 'Cobro por conciliar',
      body: 'Un cobro aprobado no se pudo registrar ni devolver. Revísalo con el proveedor de pagos.',
    },
    {
      title: 'Charge to reconcile',
      body: 'An approved charge could not be recorded or refunded. Check it with the payment provider.',
    },
  );
}

export function taxDocumentStuck(locale: PushLocale): PushText {
  return pick(
    locale,
    {
      title: 'Boleta sin emitir',
      body: 'Una boleta no se pudo emitir. Revisa Facturación.',
    },
    {
      title: 'Receipt not issued',
      body: 'A receipt could not be issued. Check Invoicing.',
    },
  );
}
