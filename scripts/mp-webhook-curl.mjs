import { createHmac, randomUUID } from 'node:crypto';

const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET;

if (!secret) {
  console.error('Falta MERCADOPAGO_WEBHOOK_SECRET en el entorno.');
  process.exit(1);
}

const isOrder = process.argv[4] === 'order';
const eventType = isOrder ? 'order' : 'payment';
const dataId =
  process.argv[2] ?? (isOrder ? 'ORD00000000000000000000000000' : '999999999');
const baseUrl = process.argv[3] ?? 'http://localhost:5000';
const requestId = randomUUID();
const ts = Math.floor(Date.now() / 1000);
const normalizedDataId = /^[a-zA-Z0-9]+$/.test(dataId)
  ? dataId.toLowerCase()
  : dataId;
const manifest = `id:${normalizedDataId};request-id:${requestId};ts:${ts};`;
const v1 = createHmac('sha256', secret).update(manifest).digest('hex');

const body = JSON.stringify({
  id: Date.now(),
  live_mode: false,
  type: eventType,
  action: isOrder ? 'order.processed' : 'payment.updated',
  api_version: 'v1',
  user_id: 44444,
  data: { id: dataId },
});

const url = `${baseUrl}/api/v1/webhooks/payments/mercado-pago?data.id=${encodeURIComponent(dataId)}&type=${eventType}`;

const command = [
  'curl -i -X POST',
  `"${url}"`,
  '-H "Content-Type: application/json"',
  `-H "x-request-id: ${requestId}"`,
  `-H "x-signature: ts=${ts},v1=${v1}"`,
  `-d '${body}'`,
].join(' \\\n  ');

console.log(command);
