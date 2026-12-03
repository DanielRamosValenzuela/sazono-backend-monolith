import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateLeadDto } from './leads.dto';

const valid = {
  name: 'Ana Diaz',
  email: 'ana@mirestaurante.cl',
  intent: 'DEMO_REQUEST',
};

async function check(body: Record<string, unknown>) {
  const instance = plainToInstance(CreateLeadDto, body);
  const errors = await validate(instance);

  return { instance, fields: errors.map((error) => error.property) };
}

describe('CreateLeadDto', () => {
  it('accepts a payload without phone and trims the name', async () => {
    const { instance, fields } = await check({ ...valid, name: '  Ana Diaz ' });

    expect(fields).toEqual([]);
    expect(instance.name).toBe('Ana Diaz');
  });

  it('rejects a whitespace-only name', async () => {
    expect((await check({ ...valid, name: '   ' })).fields).toEqual(['name']);
  });

  it('trims the email, the business name and the message', async () => {
    const { instance, fields } = await check({
      ...valid,
      email: '  ana@mirestaurante.cl ',
      businessName: '  Mi Restaurante ',
      message: '  Hola  ',
    });

    expect(fields).toEqual([]);
    expect(instance.email).toBe('ana@mirestaurante.cl');
    expect(instance.businessName).toBe('Mi Restaurante');
    expect(instance.message).toBe('Hola');
  });

  it('accepts blank optional text and enforces the maximum lengths', async () => {
    expect(
      (await check({ ...valid, businessName: '   ', message: '' })).fields,
    ).toEqual([]);
    expect((await check({ ...valid, name: 'a'.repeat(121) })).fields).toEqual([
      'name',
    ]);
    expect(
      (await check({ ...valid, businessName: 'a'.repeat(161) })).fields,
    ).toEqual(['businessName']);
    expect(
      (await check({ ...valid, message: 'a'.repeat(2001) })).fields,
    ).toEqual(['message']);
    expect(
      (await check({ ...valid, email: `${'a'.repeat(250)}@x.cl` })).fields,
    ).toEqual(['email']);
  });

  it('accepts real phone numbers and blank phones', async () => {
    for (const phone of [
      '+56912345678',
      '+56 9 1234 5678',
      '(2) 2345-6789',
      '   ',
    ]) {
      expect((await check({ ...valid, phone })).fields).toEqual([]);
    }
  });

  it('rejects phones with letters or markup', async () => {
    for (const phone of ['not-a-phone <b>', '12345', '+56'.padEnd(40, '1')]) {
      expect((await check({ ...valid, phone })).fields).toEqual(['phone']);
    }
  });
});
