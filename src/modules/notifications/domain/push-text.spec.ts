import {
  assistance,
  normalizePushLocale,
  orderCreated,
  orderCreatedGeneric,
  printJobFailed,
  printerOffline,
  printerOnline,
  paymentNeedsReconciliation,
  taxDocumentStuck,
  ticketReady,
  ticketReported,
} from './push-text';

describe('normalizePushLocale', () => {
  it('keeps en and falls back to es for anything else', () => {
    expect(normalizePushLocale('en')).toBe('en');
    expect(normalizePushLocale('es')).toBe('es');
    expect(normalizePushLocale('fr')).toBe('es');
    expect(normalizePushLocale('EN')).toBe('es');
    expect(normalizePushLocale(null)).toBe('es');
    expect(normalizePushLocale(undefined)).toBe('es');
  });
});

describe('push texts', () => {
  it('writes the new order text in both languages with singular and plural items', () => {
    const info = {
      label: 'M03',
      itemCount: 2,
      stationNames: ['Cocina', 'Barra'],
    };

    expect(orderCreated('es', info)).toEqual({
      title: 'Nueva orden',
      body: 'M03: 2 ítems para Cocina, Barra.',
    });
    expect(orderCreated('en', info)).toEqual({
      title: 'New order',
      body: 'M03: 2 items for Cocina, Barra.',
    });
    expect(orderCreated('es', { ...info, itemCount: 1 }).body).toBe(
      'M03: 1 ítem para Cocina, Barra.',
    );
    expect(orderCreated('en', { ...info, itemCount: 1 }).body).toBe(
      'M03: 1 item for Cocina, Barra.',
    );
    expect(orderCreatedGeneric('es')).toEqual({
      title: 'Nueva orden',
      body: 'Hay una nueva orden en el salón.',
    });
    expect(orderCreatedGeneric('en')).toEqual({
      title: 'New order',
      body: 'There is a new order in the dining room.',
    });
  });

  it('writes the four ready-to-serve variants in both languages', () => {
    expect(
      ticketReady('es', { label: 'M01', stationName: 'Barra', partial: true }),
    ).toEqual({ title: 'Pedido listo', body: 'M01: Barra listo para servir.' });
    expect(
      ticketReady('en', { label: 'M01', stationName: 'Barra', partial: true }),
    ).toEqual({ title: 'Order ready', body: 'M01: Barra ready to serve.' });
    expect(
      ticketReady('es', { stationName: 'Barra', partial: true }).body,
    ).toBe('Barra listo para servir.');
    expect(
      ticketReady('en', { stationName: 'Barra', partial: true }).body,
    ).toBe('Barra ready to serve.');
    expect(ticketReady('es', { label: 'M01' }).body).toBe(
      'M01: tu pedido está listo para servir.',
    );
    expect(ticketReady('en', { label: 'M01' }).body).toBe(
      'M01: your order is ready to serve.',
    );
    expect(ticketReady('es', {}).body).toBe(
      'Tu pedido está listo para servir.',
    );
    expect(ticketReady('en', {}).body).toBe('Your order is ready to serve.');
    expect(
      ticketReady('es', { label: 'M01', stationName: 'Barra', partial: false })
        .body,
    ).toBe('M01: tu pedido está listo para servir.');
  });

  it('keeps the reason and label untranslated in the reported ticket text', () => {
    const info = {
      label: 'M01',
      stationName: 'Cocina',
      reason: 'Pedido duplicado',
    };

    expect(ticketReported('es', info)).toEqual({
      title: 'Ticket reportado',
      body: 'M01 (Cocina): Pedido duplicado',
    });
    expect(ticketReported('en', info)).toEqual({
      title: 'Ticket reported',
      body: 'M01 (Cocina): Pedido duplicado',
    });
  });

  it('writes both assistance requests in both languages', () => {
    expect(assistance('es', 'BILL', 'Mesa 4')).toEqual({
      title: 'Piden la cuenta',
      body: 'Mesa 4: el comensal pide la cuenta.',
    });
    expect(assistance('en', 'BILL', 'Mesa 4')).toEqual({
      title: 'Bill requested',
      body: 'Mesa 4: the guest is asking for the bill.',
    });
    expect(assistance('es', 'WAITER', 'Mesa 4')).toEqual({
      title: 'Llaman al mesero',
      body: 'Mesa 4: el comensal necesita al mesero.',
    });
    expect(assistance('en', 'WAITER', 'Mesa 4')).toEqual({
      title: 'Waiter called',
      body: 'Mesa 4: the guest needs a waiter.',
    });
  });

  it('writes the printing and invoicing alerts in both languages', () => {
    expect(printJobFailed('es', { printerName: 'Cocina 1' })).toEqual({
      title: 'Comanda sin imprimir',
      body: 'Comanda no se pudo imprimir en Cocina 1.',
    });
    expect(
      printJobFailed('en', { displayNumber: '#12', printerName: 'Cocina 1' }),
    ).toEqual({
      title: 'Ticket not printed',
      body: '#12 could not be printed on Cocina 1.',
    });
    expect(printJobFailed('en', { printerName: 'Cocina 1' }).body).toBe(
      'Ticket could not be printed on Cocina 1.',
    );
    expect(printerOffline('es', { printerName: 'Barra' })).toEqual({
      title: 'Impresora sin conexión',
      body: 'Barra sin conexión. Las comandas siguen en pantalla.',
    });
    expect(printerOffline('en', { printerName: 'Barra' })).toEqual({
      title: 'Printer offline',
      body: 'Barra is offline. Tickets stay on screen.',
    });
    expect(printerOnline('es', { printerName: 'Barra' })).toEqual({
      title: 'Impresora de nuevo en línea',
      body: 'Barra volvió a estar en línea.',
    });
    expect(printerOnline('en', { printerName: 'Barra' })).toEqual({
      title: 'Printer back online',
      body: 'Barra is back online.',
    });
    expect(taxDocumentStuck('es')).toEqual({
      title: 'Boleta sin emitir',
      body: 'Una boleta no se pudo emitir. Revisa Facturación.',
    });
    expect(taxDocumentStuck('en')).toEqual({
      title: 'Receipt not issued',
      body: 'A receipt could not be issued. Check Invoicing.',
    });
    expect(paymentNeedsReconciliation('es')).toEqual({
      title: 'Cobro por conciliar',
      body: 'Un cobro aprobado no se pudo registrar ni devolver. Revísalo con el proveedor de pagos.',
    });
    expect(paymentNeedsReconciliation('en')).toEqual({
      title: 'Charge to reconcile',
      body: 'An approved charge could not be recorded or refunded. Check it with the payment provider.',
    });
  });
});
