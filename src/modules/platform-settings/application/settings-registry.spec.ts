import {
  findSettingDefinition,
  LEAD_NOTIFY_MAX_EMAILS,
  SETTING_DEFINITIONS,
  SETTING_KEYS,
} from './settings-registry';

const KEY_FORMAT = /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$/;
const SECRET_NAME = /KEY|SECRET|TOKEN|PASSWORD|PRIVATE|DATABASE_URL/;

function parse(key: keyof typeof SETTING_DEFINITIONS, input: unknown) {
  return SETTING_DEFINITIONS[key].parse(input);
}

describe('settings registry', () => {
  it.each(SETTING_KEYS)('%s is well formed', (key) => {
    const definition = SETTING_DEFINITIONS[key];

    expect(definition.key).toBe(key);
    expect(key).toMatch(KEY_FORMAT);
    expect(key.length).toBeLessThanOrEqual(80);
    expect(definition.labelEs).not.toBe('');
    expect(definition.labelEn).not.toBe('');
    expect(definition.descriptionEs).not.toBe('');
    expect(definition.descriptionEn).not.toBe('');
    expect(definition.env).not.toMatch(SECRET_NAME);

    if (definition.defaultValue !== null) {
      expect(definition.parse(definition.defaultValue).ok).toBe(true);
    }
  });

  it('only exposes the staff app policy publicly', () => {
    expect(
      SETTING_KEYS.filter((key) => SETTING_DEFINITIONS[key].public),
    ).toEqual([
      'staffApp.minVersionCode',
      'staffApp.latestVersionName',
      'staffApp.downloadUrl',
    ]);
  });

  it('asks for a reason on the settings that can break mail, lock tablets or redirect the staff', () => {
    expect(
      SETTING_KEYS.filter(
        (key) => SETTING_DEFINITIONS[key].sensitivity === 'high',
      ),
    ).toEqual(['mail.from', 'staffApp.minVersionCode', 'staffApp.downloadUrl']);
  });

  it('only takes an https download link from the environment', () => {
    const { fromEnv } = SETTING_DEFINITIONS['staffApp.downloadUrl'];

    expect(fromEnv(' https://x.cl/app.apk ')).toBe('https://x.cl/app.apk');
    expect(fromEnv('http://x.cl/app.apk')).toBeNull();
    expect(fromEnv('javascript:alert(1)')).toBeNull();
    expect(fromEnv('https://u:p@x.cl/app.apk')).toBeNull();
    expect(fromEnv('')).toBeNull();
    expect(fromEnv(undefined)).toBeNull();
    expect(fromEnv(42)).toBeNull();
  });

  it('ignores prototype keys when looking a definition up', () => {
    expect(findSettingDefinition('toString')).toBeUndefined();
    expect(findSettingDefinition('mail.from')).toBe(
      SETTING_DEFINITIONS['mail.from'],
    );
  });

  it('accepts a bare or named sender and rejects header injection', () => {
    expect(parse('mail.from', ' Sazono <no-responder@sazono.cl> ')).toEqual({
      ok: true,
      value: 'Sazono <no-responder@sazono.cl>',
    });
    expect(parse('mail.from', 'hola@sazono.cl').ok).toBe(true);
    expect(parse('mail.from', 'x@sazono.cl\r\nBcc: a@b.cl')).toEqual({
      ok: false,
      rule: 'header_injection',
    });
    expect(parse('mail.from', 'roto')).toEqual({
      ok: false,
      rule: 'invalid_email',
    });
    expect(parse('mail.from', '   ')).toEqual({ ok: false, rule: 'blank' });
    expect(parse('mail.from', 7)).toEqual({ ok: false, rule: 'invalid_type' });
  });

  it('normalizes and caps the lead recipients', () => {
    expect(
      parse('mail.leadNotifyEmails', [' Hola@Sazono.cl ', 'hola@sazono.cl']),
    ).toEqual({ ok: true, value: ['hola@sazono.cl'] });
    expect(parse('mail.leadNotifyEmails', [])).toEqual({
      ok: true,
      value: [],
    });
    expect(
      parse(
        'mail.leadNotifyEmails',
        Array.from(
          { length: LEAD_NOTIFY_MAX_EMAILS + 1 },
          (_, index) => `a${index}@sazono.cl`,
        ),
      ),
    ).toEqual({ ok: false, rule: 'max_items' });
    expect(parse('mail.leadNotifyEmails', ['no-es-correo'])).toEqual({
      ok: false,
      rule: 'invalid_email',
    });
    expect(parse('mail.leadNotifyEmails', 'a@sazono.cl')).toEqual({
      ok: false,
      rule: 'invalid_type',
    });
  });

  it('reads the lead recipients from the comma separated env value', () => {
    const { fromEnv } = SETTING_DEFINITIONS['mail.leadNotifyEmails'];

    expect(fromEnv(' A@x.cl , b@x.cl,,a@x.cl ')).toEqual(['a@x.cl', 'b@x.cl']);
    expect(fromEnv('')).toBeNull();
    expect(fromEnv(undefined)).toBeNull();
  });

  it('requires a strict integer inside the version bounds', () => {
    expect(parse('staffApp.minVersionCode', 12)).toEqual({
      ok: true,
      value: 12,
    });
    expect(parse('staffApp.minVersionCode', '12')).toEqual({
      ok: false,
      rule: 'invalid_type',
    });
    expect(parse('staffApp.minVersionCode', 1.5)).toEqual({
      ok: false,
      rule: 'not_integer',
    });
    expect(parse('staffApp.minVersionCode', -1)).toEqual({
      ok: false,
      rule: 'out_of_range',
    });
    expect(parse('staffApp.minVersionCode', 1_000_001)).toEqual({
      ok: false,
      rule: 'out_of_range',
    });
  });

  it('accepts only clean https download links', () => {
    expect(
      parse('staffApp.downloadUrl', 'https://play.google.com/store/apps/x'),
    ).toEqual({ ok: true, value: 'https://play.google.com/store/apps/x' });
    expect(parse('staffApp.downloadUrl', 'http://x.cl/app.apk')).toEqual({
      ok: false,
      rule: 'https_required',
    });
    expect(parse('staffApp.downloadUrl', 'https://u:p@x.cl/app.apk')).toEqual({
      ok: false,
      rule: 'invalid_url',
    });
    expect(parse('staffApp.downloadUrl', 'https://localhost/app.apk')).toEqual({
      ok: false,
      rule: 'invalid_url',
    });
    expect(parse('staffApp.downloadUrl', 'https://x.cl/a b')).toEqual({
      ok: false,
      rule: 'invalid_url',
    });
    expect(parse('staffApp.downloadUrl', 'javascript:alert(1)')).toEqual({
      ok: false,
      rule: 'https_required',
    });
    expect(
      parse('staffApp.downloadUrl', `https://x.cl/${'a'.repeat(500)}`),
    ).toEqual({ ok: false, rule: 'too_long' });
  });

  it('limits the version name and takes only real booleans', () => {
    expect(parse('staffApp.latestVersionName', '1.4.2').ok).toBe(true);
    expect(parse('staffApp.latestVersionName', 'x'.repeat(21))).toEqual({
      ok: false,
      rule: 'too_long',
    });
    expect(parse('realtime.branchPulseEnabled', false)).toEqual({
      ok: true,
      value: false,
    });
    expect(parse('realtime.branchPulseEnabled', 'false')).toEqual({
      ok: false,
      rule: 'invalid_type',
    });
  });
});
