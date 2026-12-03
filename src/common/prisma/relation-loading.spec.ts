import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATION_TICKET_INCLUDE } from '../../modules/kitchen/application/station-ticket-mapper';
import { MODIFIER_GROUP_TREE_INCLUDE } from '../../modules/menus/application/modifier-group-include';
import { BILL_SPLIT_INCLUDE } from '../../modules/payments/application/bill-split-mapper';

describe('relation loading', () => {
  it('keeps the relationJoins preview enabled in the Prisma generator', () => {
    const schema = readFileSync(
      join(__dirname, '../../../prisma/schema.prisma'),
      'utf8',
    );
    const generator = /generator client \{[^}]*\}/.exec(schema)?.[0] ?? '';

    expect(generator).toMatch(/previewFeatures\s*=\s*\[[^\]]*"relationJoins"/);
  });

  it('breaks ties of ordered nested relations with the row id so joined loads stay deterministic', () => {
    const lastKey = (orderBy: unknown) => {
      const list = Array.isArray(orderBy) ? orderBy : [orderBy];

      return Object.keys(list[list.length - 1] as object)[0];
    };

    expect(lastKey(STATION_TICKET_INCLUDE.stationTicketItems.orderBy)).toBe(
      'id',
    );
    expect(lastKey(BILL_SPLIT_INCLUDE.participants.orderBy)).toBe('id');
    expect(lastKey(MODIFIER_GROUP_TREE_INCLUDE.options.orderBy)).toBe('id');
    expect(
      lastKey(
        MODIFIER_GROUP_TREE_INCLUDE.options.include.childGroups.include.options
          .orderBy,
      ),
    ).toBe('id');
  });
});
