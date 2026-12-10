import type { EmailLocale } from '../mail.types';

export type RenderedEmail = {
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
};

export const EMAIL_TEMPLATE_UNKNOWN = 'EMAIL_TEMPLATE_UNKNOWN';
export const EMAIL_PAYLOAD_INVALID = 'EMAIL_PAYLOAD_INVALID';

export class EmailTemplateError extends Error {
  constructor(
    readonly code: typeof EMAIL_TEMPLATE_UNKNOWN | typeof EMAIL_PAYLOAD_INVALID,
    message: string,
  ) {
    super(message);
    this.name = 'EmailTemplateError';
  }
}

const BRAND = {
  primary: '#7a1f2b',
  onPrimary: '#ffffff',
  page: '#faf6f1',
  card: '#ffffff',
  border: '#e8dfd3',
  text: '#2b2118',
  muted: '#6b5d52',
} as const;

const FONT = 'font-family:Arial,Helvetica,sans-serif;';
const MAX_SUBJECT_LENGTH = 150;
const MAX_LEAD_MESSAGE_LENGTH = 1000;
const MAX_FIELD_LENGTH = 300;
const RESET_URL_PATTERN = /^https?:\/\/[^\s"'<>]+#token=[A-Za-z0-9_-]{43}$/;
const PUBLIC_URL_PATTERN = /^https?:\/\/[^\s"'<>]+$/;
const REPLY_TO_PATTERN = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const LINE_BREAKS = /[\r\n\u2028\u2029]+/g;

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

export function stripLineBreaks(value: string): string {
  return value.replace(LINE_BREAKS, ' ').trim();
}

function invalid(field: string): EmailTemplateError {
  return new EmailTemplateError(
    EMAIL_PAYLOAD_INVALID,
    `Falta o es inválido el dato ${field}.`,
  );
}

function requiredString(
  payload: Record<string, unknown>,
  field: string,
): string {
  const value = payload[field];

  if (typeof value !== 'string' || value.trim() === '') {
    throw invalid(field);
  }

  return value;
}

function optionalString(
  payload: Record<string, unknown>,
  field: string,
): string | null {
  const value = payload[field];

  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function layout(input: {
  locale: EmailLocale;
  heading: string;
  bodyHtml: string;
  footer: string;
}): string {
  return `<!doctype html>
<html lang="${input.locale}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.heading)}</title></head>
<body style="margin:0;padding:0;background:${BRAND.page};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.page};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:${BRAND.card};border:1px solid ${BRAND.border};border-radius:16px;">
<tr><td style="padding:28px 32px 4px;${FONT}font-size:22px;font-weight:700;color:${BRAND.primary};">Sazono</td></tr>
<tr><td style="padding:8px 32px 28px;${FONT}font-size:15px;line-height:1.6;color:${BRAND.text};">
<h1 style="margin:0 0 16px;${FONT}font-size:20px;line-height:1.3;color:${BRAND.text};">${escapeHtml(input.heading)}</h1>
${input.bodyHtml}
</td></tr>
<tr><td style="padding:16px 32px 24px;border-top:1px solid ${BRAND.border};${FONT}font-size:12px;line-height:1.5;color:${BRAND.muted};">${escapeHtml(input.footer)}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function button(label: string, url: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:20px 0;"><tr><td style="background:${BRAND.primary};border-radius:999px;"><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 28px;${FONT}font-size:15px;font-weight:700;color:${BRAND.onPrimary};text-decoration:none;">${escapeHtml(label)}</a></td></tr></table>`;
}

function paragraph(value: string, muted = false): string {
  return `<p style="margin:0 0 12px;${muted ? `color:${BRAND.muted};font-size:13px;` : ''}">${escapeHtml(value)}</p>`;
}

const PASSWORD_RESET_COPY = {
  es: {
    subject: 'Restablece tu contraseña de Sazono',
    heading: 'Restablece tu contraseña',
    body: (minutes: number) =>
      `Recibimos una solicitud para restablecer tu contraseña. El enlace vence en ${minutes} minutos y solo se puede usar una vez. Si no fuiste tú, ignora este correo: tu contraseña no cambia.`,
    button: 'Elegir una contraseña nueva',
    fallback:
      'Si el botón no funciona, copia y pega este enlace en tu navegador:',
    footer:
      'Este correo se envió automáticamente. No respondas a este mensaje.',
  },
  en: {
    subject: 'Reset your Sazono password',
    heading: 'Reset your password',
    body: (minutes: number) =>
      `We received a request to reset your password. The link expires in ${minutes} minutes and can only be used once. If this was not you, ignore this email: your password will not change.`,
    button: 'Choose a new password',
    fallback:
      'If the button does not work, copy and paste this link into your browser:',
    footer: 'This email was sent automatically. Please do not reply to it.',
  },
} as const;

function renderPasswordReset(
  locale: EmailLocale,
  payload: Record<string, unknown>,
): RenderedEmail {
  const resetUrl = requiredString(payload, 'resetUrl');
  const minutes = payload.expiresMinutes;

  if (!RESET_URL_PATTERN.test(resetUrl)) {
    throw invalid('resetUrl');
  }

  if (
    typeof minutes !== 'number' ||
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > 1440
  ) {
    throw invalid('expiresMinutes');
  }

  const copy = PASSWORD_RESET_COPY[locale];
  const body = copy.body(minutes);

  return {
    subject: copy.subject,
    html: layout({
      locale,
      heading: copy.heading,
      footer: copy.footer,
      bodyHtml: `${paragraph(body)}${button(copy.button, resetUrl)}${paragraph(copy.fallback, true)}<p style="margin:0;word-break:break-all;font-size:13px;color:${BRAND.muted};">${escapeHtml(resetUrl)}</p>`,
    }),
    text: `${copy.heading}\n\n${body}\n\n${copy.button}:\n${resetUrl}\n\n${copy.footer}\n`,
  };
}

const PLATFORM_PASSWORD_RESET_NOTICE_COPY = {
  es: {
    subject: 'Tu contraseña de Sazono fue restablecida',
    heading: 'Tu contraseña fue restablecida',
    body: 'El equipo de Sazono restableció la contraseña de tu cuenta después de verificar tu identidad. Tu contraseña anterior ya no sirve y se cerraron tus sesiones abiertas. Entra con la contraseña temporal que te entregó el equipo y cámbiala de inmediato desde tu perfil.',
    warning:
      'Si no reconoces este cambio, escríbenos de inmediato por los canales de contacto de Sazono.',
    footer:
      'Este correo se envió automáticamente. No respondas a este mensaje.',
  },
  en: {
    subject: 'Your Sazono password was reset',
    heading: 'Your password was reset',
    body: 'The Sazono team reset the password of your account after verifying your identity. Your previous password no longer works and your open sessions were closed. Sign in with the temporary password the team gave you and change it right away from your profile.',
    warning:
      'If you do not recognize this change, contact us right away through the Sazono contact channels.',
    footer: 'This email was sent automatically. Please do not reply to it.',
  },
} as const;

function renderPlatformPasswordResetNotice(locale: EmailLocale): RenderedEmail {
  const copy = PLATFORM_PASSWORD_RESET_NOTICE_COPY[locale];

  return {
    subject: copy.subject,
    html: layout({
      locale,
      heading: copy.heading,
      footer: copy.footer,
      bodyHtml: `${paragraph(copy.body)}${paragraph(copy.warning, true)}`,
    }),
    text: `${copy.heading}\n\n${copy.body}\n\n${copy.warning}\n\n${copy.footer}\n`,
  };
}

function leadRows(payload: Record<string, unknown>) {
  const message = optionalString(payload, 'message');

  return {
    kind:
      requiredString(payload, 'intent') === 'DEMO_REQUEST'
        ? 'Demo'
        : 'Consulta',
    name: clip(requiredString(payload, 'name'), MAX_FIELD_LENGTH),
    email: clip(requiredString(payload, 'email'), MAX_FIELD_LENGTH),
    phone: clip(optionalString(payload, 'phone') ?? '', MAX_FIELD_LENGTH),
    business: clip(
      optionalString(payload, 'businessName') ?? '',
      MAX_FIELD_LENGTH,
    ),
    message: message ? clip(message.trim(), MAX_LEAD_MESSAGE_LENGTH) : '',
  };
}

function renderLeadNotification(
  payload: Record<string, unknown>,
): RenderedEmail {
  const adminUrl = requiredString(payload, 'adminUrl');

  if (!PUBLIC_URL_PATTERN.test(adminUrl)) {
    throw invalid('adminUrl');
  }

  requiredString(payload, 'leadId');

  const lead = leadRows(payload);
  const who = stripLineBreaks(lead.business || lead.name);
  const subject = clip(
    stripLineBreaks(`Nuevo contacto en Sazono: ${lead.kind} de ${who}`),
    MAX_SUBJECT_LENGTH,
  );
  const rows: Array<[string, string]> = [
    ['Tipo', lead.kind],
    ['Nombre', lead.name],
    ['Correo', lead.email],
    ['Teléfono', lead.phone],
    ['Negocio', lead.business],
    ['Mensaje', lead.message],
  ];
  const visible = rows.filter(([, value]) => value !== '');
  const table = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${BRAND.border};border-radius:12px;">${visible
    .map(
      ([label, value]) =>
        `<tr><td valign="top" style="padding:10px 14px;width:110px;border-bottom:1px solid ${BRAND.border};${FONT}font-size:13px;color:${BRAND.muted};">${escapeHtml(label)}</td><td style="padding:10px 14px;border-bottom:1px solid ${BRAND.border};${FONT}font-size:14px;color:${BRAND.text};white-space:pre-wrap;word-break:break-word;">${escapeHtml(value)}</td></tr>`,
    )
    .join('')}</table>`;
  const intro = 'Alguien llenó el formulario de contacto de la landing.';
  const hint =
    'Puedes responder este correo para escribirle directamente a la persona.';
  const email = lead.email.trim();

  return {
    subject,
    html: layout({
      locale: 'es',
      heading: 'Nuevo contacto en Sazono',
      footer:
        'Aviso automático de Sazono. Los datos los escribió una persona desconocida: revisa antes de abrir enlaces.',
      bodyHtml: `${paragraph(intro)}${table}${paragraph(hint, true)}${button('Abrir leads', adminUrl)}`,
    }),
    text: `Nuevo contacto en Sazono\n\n${intro}\n\n${visible
      .map(([label, value]) => `${label}: ${value}`)
      .join('\n')}\n\n${hint}\nAbrir leads: ${adminUrl}\n`,
    ...(REPLY_TO_PATTERN.test(email) ? { replyTo: email } : {}),
  };
}

export function renderEmail(
  template: string,
  locale: EmailLocale,
  payload: Record<string, unknown>,
): RenderedEmail {
  if (template === 'PASSWORD_RESET') {
    return renderPasswordReset(locale === 'en' ? 'en' : 'es', payload);
  }

  if (template === 'LEAD_NOTIFICATION') {
    return renderLeadNotification(payload);
  }

  if (template === 'PLATFORM_PASSWORD_RESET_NOTICE') {
    return renderPlatformPasswordResetNotice(locale === 'en' ? 'en' : 'es');
  }

  throw new EmailTemplateError(
    EMAIL_TEMPLATE_UNKNOWN,
    'La plantilla de correo no existe.',
  );
}
