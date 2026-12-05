import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  ConnectTransbankAccountDto,
  TransbankReturnDto,
} from './payment-accounts.dto';

async function check(body: Record<string, unknown>) {
  const dto = plainToInstance(ConnectTransbankAccountDto, body);
  const errors = await validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  return {
    dto,
    messages: errors.flatMap((error) => Object.values(error.constraints ?? {})),
  };
}

describe('ConnectTransbankAccountDto', () => {
  it('accepts a 12 digit commerce code and trims surrounding spaces', async () => {
    const result = await check({ childCommerceCode: ' 597055555536 ' });

    expect(result.messages).toEqual([]);
    expect(result.dto.childCommerceCode).toBe('597055555536');
  });

  it.each([
    '123',
    '59705555553',
    '5970555555361',
    '59705555553a',
    '',
    '5970 555555 36',
  ])(
    'rejects %p with the Spanish format message',
    async (childCommerceCode) => {
      const result = await check({ childCommerceCode });

      expect(result.messages).toContain(
        'El código de comercio de Transbank debe tener 12 dígitos.',
      );
    },
  );

  it('rejects a non string code', async () => {
    expect(
      (await check({ childCommerceCode: 597055555536 })).messages.length,
    ).toBeGreaterThan(0);
  });

  it('still validates the optional environment', async () => {
    expect(
      (
        await check({
          childCommerceCode: '597055555536',
          environment: 'production',
        })
      ).messages,
    ).toEqual([]);
    expect(
      (await check({ childCommerceCode: '597055555536', environment: 'qa' }))
        .messages.length,
    ).toBeGreaterThan(0);
  });
});

describe('TransbankReturnDto', () => {
  const validateReturn = async (body: Record<string, unknown>) =>
    validate(plainToInstance(TransbankReturnDto, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

  it('accepts an empty body and a 64 character token', async () => {
    expect(await validateReturn({})).toEqual([]);
    expect(await validateReturn({ token_ws: 'a'.repeat(64) })).toEqual([]);
  });

  it.each(['token_ws', 'TBK_TOKEN', 'TBK_ORDEN_COMPRA', 'TBK_ID_SESION'])(
    'accepts 256 characters and rejects 257 in %s',
    async (field) => {
      expect(await validateReturn({ [field]: 'a'.repeat(256) })).toEqual([]);

      const errors = await validateReturn({ [field]: 'a'.repeat(257) });

      expect(errors).toHaveLength(1);
      expect(errors[0].property).toBe(field);
    },
  );

  it('rejects fields outside the whitelist', async () => {
    expect(await validateReturn({ foo: 1 })).toHaveLength(1);
  });
});
