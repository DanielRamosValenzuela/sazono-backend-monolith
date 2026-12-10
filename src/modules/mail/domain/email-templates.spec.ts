import type { EmailTemplateError } from './email-templates';
import {
  EMAIL_PAYLOAD_INVALID,
  EMAIL_TEMPLATE_UNKNOWN,
  escapeHtml,
  renderEmail,
  stripLineBreaks,
} from './email-templates';

const TOKEN = 'A'.repeat(43);
const resetPayload = {
  resetUrl: `https://app.sazono.test/es/restablecer#token=${TOKEN}`,
  expiresMinutes: 30,
};
const leadPayload = {
  leadId: 'lead-1',
  name: 'Ana Pérez',
  email: 'ana@example.com',
  phone: '+56 9 1234 5678',
  businessName: 'Café Central',
  intent: 'DEMO_REQUEST',
  message: 'Quiero una demo',
  adminUrl: 'https://app.sazono.test/es/admin/leads',
};

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return (error as EmailTemplateError).code;
  }

  return undefined;
}

describe('escapeHtml and stripLineBreaks', () => {
  it('escapes the five html metacharacters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    );
  });

  it('collapses every kind of line break', () => {
    expect(stripLineBreaks('a\r\nb\nc\u2028d')).toBe('a b c d');
  });
});

describe('renderEmail PASSWORD_RESET', () => {
  it.each(['es', 'en'] as const)(
    'renders %s with link, minutes and text part',
    (locale) => {
      const email = renderEmail('PASSWORD_RESET', locale, resetPayload);

      expect(email.subject).toBe(
        locale === 'es'
          ? 'Restablece tu contraseña de Sazono'
          : 'Reset your Sazono password',
      );
      expect(email.html).toContain(resetPayload.resetUrl);
      expect(email.text).toContain(resetPayload.resetUrl);
      expect(email.html).toContain('30 ');
      expect(email.text).toContain('30');
      expect(email.html).toContain(`lang="${locale}"`);
      expect(email.text.length).toBeGreaterThan(0);
      expect(email.replyTo).toBeUndefined();
    },
  );

  it('rejects links that are not http(s) with a 43 char fragment token', () => {
    const bad = [
      `javascript:alert(1)#token=${TOKEN}`,
      `https://app.sazono.test/es/restablecer?token=${TOKEN}`,
      'https://app.sazono.test/es/restablecer#token=short',
      `https://app.sazono.test/es/restablecer#token=${TOKEN}extra`,
      `https://app.sazono.test/"><script>#token=${TOKEN}`,
    ];

    for (const resetUrl of bad) {
      expect(
        codeOf(() =>
          renderEmail('PASSWORD_RESET', 'es', { ...resetPayload, resetUrl }),
        ),
      ).toBe(EMAIL_PAYLOAD_INVALID);
    }
  });

  it('rejects a missing or silly expiry', () => {
    for (const expiresMinutes of [undefined, 0, 1.5, 100000, '30']) {
      expect(
        codeOf(() =>
          renderEmail('PASSWORD_RESET', 'es', {
            ...resetPayload,
            expiresMinutes,
          }),
        ),
      ).toBe(EMAIL_PAYLOAD_INVALID);
    }
  });
});

describe('renderEmail PLATFORM_PASSWORD_RESET_NOTICE', () => {
  it.each(['es', 'en'] as const)(
    'renders %s without any credential or link',
    (locale) => {
      const email = renderEmail('PLATFORM_PASSWORD_RESET_NOTICE', locale, {});

      expect(email.subject).toBe(
        locale === 'es'
          ? 'Tu contraseña de Sazono fue restablecida'
          : 'Your Sazono password was reset',
      );
      expect(email.html).toContain(`lang="${locale}"`);
      expect(email.html).not.toContain('http');
      expect(email.text).not.toContain('http');
      expect(email.text.length).toBeGreaterThan(80);
    },
  );
});

describe('renderEmail LEAD_NOTIFICATION', () => {
  it('renders the data table, the subject and the reply address', () => {
    const email = renderEmail('LEAD_NOTIFICATION', 'es', leadPayload);

    expect(email.subject).toBe(
      'Nuevo contacto en Sazono: Demo de Café Central',
    );
    expect(email.replyTo).toBe('ana@example.com');
    expect(email.html).toContain('Ana Pérez');
    expect(email.html).toContain('Abrir leads');
    expect(email.text).toContain('Teléfono: +56 9 1234 5678');
    expect(email.text).toContain(leadPayload.adminUrl);
  });

  it('labels other intents as Consulta and falls back to the name', () => {
    const email = renderEmail('LEAD_NOTIFICATION', 'es', {
      ...leadPayload,
      intent: 'CONTACT',
      businessName: null,
    });

    expect(email.subject).toBe(
      'Nuevo contacto en Sazono: Consulta de Ana Pérez',
    );
    expect(email.html).not.toContain('Negocio');
  });

  it('escapes untrusted data and never links it', () => {
    const email = renderEmail('LEAD_NOTIFICATION', 'es', {
      ...leadPayload,
      name: '<script>alert(1)</script>',
      message: '"quoted" <img src=x onerror=alert(1)> https://evil.test',
    });

    expect(email.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(email.html).not.toContain('<script>');
    expect(email.html).not.toContain('<img');
    expect(email.html).not.toContain('href="https://evil.test');
    expect(email.html.match(/<a /g)).toHaveLength(1);
  });

  it('keeps the subject on one line within 150 characters', () => {
    const email = renderEmail('LEAD_NOTIFICATION', 'es', {
      ...leadPayload,
      businessName: `Cafe\r\nBcc: x@y.cl ${'z'.repeat(400)}`,
    });

    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.subject.length).toBeLessThanOrEqual(150);
  });

  it('clips the message to 1000 characters', () => {
    const email = renderEmail('LEAD_NOTIFICATION', 'es', {
      ...leadPayload,
      message: 'm'.repeat(5000),
    });

    expect(email.text).toContain('m'.repeat(900));
    expect(email.text).not.toContain('m'.repeat(1001));
  });

  it('drops a reply address that is not a plain address', () => {
    const email = renderEmail('LEAD_NOTIFICATION', 'es', {
      ...leadPayload,
      email: 'Ana <ana@example.com>, otro@example.com',
    });

    expect(email.replyTo).toBeUndefined();
  });

  it('requires the mandatory fields and a safe admin url', () => {
    for (const patch of [
      { name: '' },
      { email: undefined },
      { leadId: undefined },
      { intent: undefined },
      { adminUrl: 'javascript:alert(1)' },
    ]) {
      expect(
        codeOf(() =>
          renderEmail('LEAD_NOTIFICATION', 'es', { ...leadPayload, ...patch }),
        ),
      ).toBe(EMAIL_PAYLOAD_INVALID);
    }
  });
});

describe('renderEmail unknown template', () => {
  it('throws EMAIL_TEMPLATE_UNKNOWN', () => {
    expect(codeOf(() => renderEmail('NOPE', 'es', {}))).toBe(
      EMAIL_TEMPLATE_UNKNOWN,
    );
  });
});
