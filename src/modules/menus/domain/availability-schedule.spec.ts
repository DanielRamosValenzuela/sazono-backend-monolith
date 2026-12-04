import {
  evaluateQrOrdering,
  firstOutOfScheduleAncestor,
  isWithinWindows,
  nextStartAfter,
  normalizeCategoryAvailability,
  normalizeOpeningHours,
  parseStoredAvailability,
  parseStoredOpeningHours,
  parseTimeOfDay,
  partitionCategoriesBySchedule,
  windowsFromAvailability,
  windowsFromOpeningHours,
  type OpeningWindow,
  type ScheduleCategory,
} from './availability-schedule';

const SANTIAGO = 'America/Santiago';

const summer = (day: string, time: string) =>
  new Date(`2026-12-${day}T${time}:00-03:00`);
const winter = (day: string, time: string) =>
  new Date(`2026-07-${day}T${time}:00-04:00`);

const window = (day: number, open: string, close: string): OpeningWindow => ({
  day,
  open,
  close,
});

describe('parseTimeOfDay', () => {
  it.each([
    ['00:00', 0],
    ['07:30', 450],
    ['23:59', 1439],
  ])('parses %s', (text, minutes) => {
    expect(parseTimeOfDay(text)).toBe(minutes);
  });

  it.each(['24:00', '7:00', '07:5', '07:60', '', 'ab:cd', ' 07:00'])(
    'rejects %p',
    (text) => {
      expect(parseTimeOfDay(text)).toBeNull();
    },
  );

  it('rejects non strings', () => {
    expect(parseTimeOfDay(700)).toBeNull();
    expect(parseTimeOfDay(null)).toBeNull();
  });
});

describe('normalizeOpeningHours', () => {
  it('sorts by day and opening time and strips extra keys', () => {
    const result = normalizeOpeningHours([
      { day: 3, open: '18:00', close: '23:00', extra: 'x' },
      { day: 1, open: '12:00', close: '16:00' },
      { day: 1, open: '08:00', close: '11:00' },
    ]);

    expect(result).toEqual({
      ok: true,
      value: [
        window(1, '08:00', '11:00'),
        window(1, '12:00', '16:00'),
        window(3, '18:00', '23:00'),
      ],
    });
  });

  it('accepts adjacent windows and a window that closes at 00:00', () => {
    expect(
      normalizeOpeningHours([
        window(1, '08:00', '12:00'),
        window(1, '12:00', '16:00'),
        window(2, '20:00', '00:00'),
      ]).ok,
    ).toBe(true);
  });

  it.each([
    ['not an array', { day: 1 }, 'FORMAT'],
    ['null', null, 'FORMAT'],
    ['entry that is not an object', ['x'], 'FORMAT'],
    ['day 0', [window(0, '08:00', '12:00')], 'FORMAT'],
    ['day 8', [window(8, '08:00', '12:00')], 'FORMAT'],
    ['fractional day', [{ day: 1.5, open: '08:00', close: '12:00' }], 'FORMAT'],
    ['hour 24:00', [window(1, '08:00', '24:00')], 'FORMAT'],
    ['hour without padding', [window(1, '7:00', '12:00')], 'FORMAT'],
    ['missing close', [{ day: 1, open: '08:00' }], 'FORMAT'],
    ['empty list', [], 'EMPTY'],
    ['open equal to close', [window(1, '08:00', '08:00')], 'SAME_TIME'],
    [
      'five windows on one day',
      [
        window(1, '01:00', '02:00'),
        window(1, '03:00', '04:00'),
        window(1, '05:00', '06:00'),
        window(1, '07:00', '08:00'),
        window(1, '09:00', '10:00'),
      ],
      'TOO_MANY_PER_DAY',
    ],
    [
      'overlap on the same day',
      [window(1, '08:00', '12:00'), window(1, '11:00', '15:00')],
      'OVERLAP',
    ],
    [
      'identical windows',
      [window(1, '08:00', '12:00'), window(1, '08:00', '12:00')],
      'OVERLAP',
    ],
    [
      'overlap through midnight',
      [window(1, '22:00', '02:00'), window(2, '01:00', '05:00')],
      'OVERLAP',
    ],
    [
      'overlap from Sunday to Monday',
      [window(7, '22:00', '02:00'), window(1, '01:00', '05:00')],
      'OVERLAP',
    ],
    [
      'overlap that follows an adjacent close at 00:00',
      [
        window(1, '20:00', '00:00'),
        window(2, '00:00', '05:00'),
        window(2, '04:00', '06:00'),
      ],
      'OVERLAP',
    ],
  ])('rejects %s', (_label, raw, reason) => {
    expect(normalizeOpeningHours(raw)).toEqual({ ok: false, reason });
  });

  it('accepts windows that touch through midnight and across Sunday to Monday', () => {
    expect(
      normalizeOpeningHours([
        window(1, '22:00', '02:00'),
        window(2, '02:00', '05:00'),
      ]).ok,
    ).toBe(true);
    expect(
      normalizeOpeningHours([
        window(7, '22:00', '02:00'),
        window(1, '02:00', '05:00'),
      ]).ok,
    ).toBe(true);
  });

  it('accepts exactly four windows per day and seven days', () => {
    const day = (value: number) => [
      window(value, '01:00', '02:00'),
      window(value, '03:00', '04:00'),
      window(value, '05:00', '06:00'),
      window(value, '07:00', '08:00'),
    ];

    expect(normalizeOpeningHours([1, 2, 3, 4, 5, 6, 7].flatMap(day)).ok).toBe(
      true,
    );
  });

  it('rejects 29 windows because some day has more than four', () => {
    const many = Array.from({ length: 29 }, (_unused, index) =>
      window((index % 7) + 1, '01:00', '02:00'),
    );

    expect(normalizeOpeningHours(many)).toEqual({
      ok: false,
      reason: 'TOO_MANY_PER_DAY',
    });
  });
});

describe('normalizeCategoryAvailability', () => {
  it('sorts and de-duplicates days and fills missing keys with null', () => {
    expect(normalizeCategoryAvailability({ days: [5, 1, 5, 3] })).toEqual({
      ok: true,
      value: { days: [1, 3, 5], from: null, until: null },
    });
    expect(
      normalizeCategoryAvailability({ from: '07:00', until: '12:00' }),
    ).toEqual({
      ok: true,
      value: { days: null, from: '07:00', until: '12:00' },
    });
    expect(
      normalizeCategoryAvailability({
        days: null,
        from: '07:00',
        until: '12:00',
      }).ok,
    ).toBe(true);
  });

  it('accepts all seven days when hours restrict and a single day without hours', () => {
    expect(
      normalizeCategoryAvailability({
        days: [1, 2, 3, 4, 5, 6, 7],
        from: '07:00',
        until: '12:00',
      }).ok,
    ).toBe(true);
    expect(normalizeCategoryAvailability({ days: [3] }).ok).toBe(true);
  });

  it.each([
    ['only from', { from: '07:00' }, 'ONLY_ONE_TIME'],
    ['only until', { until: '07:00' }, 'ONLY_ONE_TIME'],
    [
      'days and only from',
      { days: [1], from: '07:00', until: null },
      'ONLY_ONE_TIME',
    ],
    ['from equal to until', { from: '07:00', until: '07:00' }, 'SAME_TIME'],
    ['empty object', {}, 'NO_RESTRICTION'],
    ['all nulls', { days: null, from: null, until: null }, 'NO_RESTRICTION'],
    [
      'seven days without hours',
      { days: [1, 2, 3, 4, 5, 6, 7] },
      'NO_RESTRICTION',
    ],
    [
      'seven days with repeats without hours',
      { days: [1, 2, 3, 4, 5, 6, 7, 7] },
      'NO_RESTRICTION',
    ],
    ['null', null, 'FORMAT'],
    ['string', 'x', 'FORMAT'],
    ['array', [], 'FORMAT'],
    ['empty days', { days: [] }, 'FORMAT'],
    ['day 0', { days: [0] }, 'FORMAT'],
    ['day 8', { days: [8] }, 'FORMAT'],
    ['days as a string', { days: 'x' }, 'FORMAT'],
    ['hour 24:00', { from: '07:00', until: '24:00' }, 'FORMAT'],
    ['hour 7:00', { from: '7:00', until: '12:00' }, 'FORMAT'],
  ])('rejects %s', (_label, raw, reason) => {
    expect(normalizeCategoryAvailability(raw)).toEqual({ ok: false, reason });
  });

  it('keeps a window that crosses midnight', () => {
    expect(
      normalizeCategoryAvailability({
        days: [5],
        from: '20:00',
        until: '02:00',
      }).ok,
    ).toBe(true);
  });
});

describe('stored value parsers', () => {
  it('return normalized values for valid rows and null for anything else', () => {
    expect(parseStoredOpeningHours([window(1, '08:00', '12:00')])).toEqual([
      window(1, '08:00', '12:00'),
    ]);
    expect(parseStoredOpeningHours(null)).toBeNull();
    expect(parseStoredOpeningHours(undefined)).toBeNull();
    expect(parseStoredOpeningHours('boom')).toBeNull();
    expect(parseStoredOpeningHours([])).toBeNull();
    expect(parseStoredOpeningHours([{ day: 9 }])).toBeNull();
    expect(
      parseStoredAvailability({ days: [1], from: null, until: null }),
    ).toEqual({
      days: [1],
      from: null,
      until: null,
    });
    expect(parseStoredAvailability(null)).toBeNull();
    expect(parseStoredAvailability('boom')).toBeNull();
    expect(parseStoredAvailability([])).toBeNull();
    expect(parseStoredAvailability({ foo: 1 })).toBeNull();
  });
});

describe('windows', () => {
  it('turns opening hours into minute windows and extends windows that cross midnight', () => {
    expect(
      windowsFromOpeningHours([
        window(1, '08:00', '20:00'),
        window(5, '20:00', '02:00'),
        window(6, '18:00', '00:00'),
      ]),
    ).toEqual([
      { day: 1, start: 480, end: 1200 },
      { day: 5, start: 1200, end: 1560 },
      { day: 6, start: 1080, end: 1440 },
    ]);
  });

  it('turns an availability into one window per day', () => {
    expect(
      windowsFromAvailability({ days: [1, 2], from: '07:00', until: '12:00' }),
    ).toEqual([
      { day: 1, start: 420, end: 720 },
      { day: 2, start: 420, end: 720 },
    ]);
    expect(
      windowsFromAvailability({ days: [3], from: null, until: null }),
    ).toEqual([{ day: 3, start: 0, end: 1440 }]);
    expect(
      windowsFromAvailability({ days: null, from: '20:00', until: '00:00' }),
    ).toHaveLength(7);
    expect(
      windowsFromAvailability({ days: [4], from: '20:00', until: '00:00' }),
    ).toEqual([{ day: 4, start: 1200, end: 1440 }]);
  });
});

describe('isWithinWindows', () => {
  const friday = windowsFromOpeningHours([window(5, '20:00', '02:00')]);

  it('includes the start and excludes the end', () => {
    const day = windowsFromOpeningHours([window(1, '08:00', '12:00')]);

    expect(isWithinWindows(day, { isoDay: 1, minute: 479 })).toBe(false);
    expect(isWithinWindows(day, { isoDay: 1, minute: 480 })).toBe(true);
    expect(isWithinWindows(day, { isoDay: 1, minute: 719 })).toBe(true);
    expect(isWithinWindows(day, { isoDay: 1, minute: 720 })).toBe(false);
    expect(isWithinWindows(day, { isoDay: 2, minute: 600 })).toBe(false);
  });

  it('keeps Friday 20:00 to 02:00 open at 01:59 on Saturday and closed at 02:00', () => {
    expect(isWithinWindows(friday, { isoDay: 5, minute: 1199 })).toBe(false);
    expect(isWithinWindows(friday, { isoDay: 5, minute: 1200 })).toBe(true);
    expect(isWithinWindows(friday, { isoDay: 5, minute: 1439 })).toBe(true);
    expect(isWithinWindows(friday, { isoDay: 6, minute: 0 })).toBe(true);
    expect(isWithinWindows(friday, { isoDay: 6, minute: 119 })).toBe(true);
    expect(isWithinWindows(friday, { isoDay: 6, minute: 120 })).toBe(false);
    expect(isWithinWindows(friday, { isoDay: 4, minute: 60 })).toBe(false);
  });

  it('opens Monday 00:30 for a Sunday 22:00 to 01:00 window', () => {
    const sunday = windowsFromOpeningHours([window(7, '22:00', '01:00')]);

    expect(isWithinWindows(sunday, { isoDay: 1, minute: 30 })).toBe(true);
    expect(isWithinWindows(sunday, { isoDay: 1, minute: 60 })).toBe(false);
    expect(isWithinWindows(sunday, { isoDay: 7, minute: 1380 })).toBe(true);
  });

  it('ends a close at 00:00 window at the end of the day', () => {
    const evening = windowsFromOpeningHours([window(2, '20:00', '00:00')]);

    expect(isWithinWindows(evening, { isoDay: 2, minute: 1439 })).toBe(true);
    expect(isWithinWindows(evening, { isoDay: 3, minute: 0 })).toBe(false);
  });
});

describe('nextStartAfter', () => {
  const weekdays = windowsFromOpeningHours(
    [1, 2, 3, 4, 5].map((day) => window(day, '08:00', '20:00')),
  );

  it('finds a later start the same day', () => {
    expect(
      nextStartAfter(weekdays, summer('07', '06:30'), SANTIAGO)?.toISOString(),
    ).toBe(summer('07', '08:00').toISOString());
  });

  it('skips to the next opening day after closing time', () => {
    expect(
      nextStartAfter(weekdays, summer('07', '21:00'), SANTIAGO)?.toISOString(),
    ).toBe(summer('08', '08:00').toISOString());
  });

  it('skips the weekend and lands on Monday', () => {
    expect(
      nextStartAfter(weekdays, summer('11', '21:00'), SANTIAGO)?.toISOString(),
    ).toBe(summer('14', '08:00').toISOString());
    expect(
      nextStartAfter(weekdays, summer('13', '12:00'), SANTIAGO)?.toISOString(),
    ).toBe(summer('14', '08:00').toISOString());
  });

  it('wraps to the same weekday of the next week when only one window exists', () => {
    const monday = windowsFromOpeningHours([window(1, '08:00', '12:00')]);

    expect(
      nextStartAfter(monday, summer('07', '15:00'), SANTIAGO)?.toISOString(),
    ).toBe(summer('14', '08:00').toISOString());
  });

  it('picks the earliest start of the day when there are several', () => {
    const split = windowsFromOpeningHours([
      window(1, '18:00', '23:00'),
      window(1, '08:00', '12:00'),
    ]);

    expect(
      nextStartAfter(split, summer('07', '07:00'), SANTIAGO)?.toISOString(),
    ).toBe(summer('07', '08:00').toISOString());
    expect(
      nextStartAfter(split, summer('07', '13:00'), SANTIAGO)?.toISOString(),
    ).toBe(summer('07', '18:00').toISOString());
  });

  it('returns null without windows', () => {
    expect(nextStartAfter([], summer('07', '13:00'), SANTIAGO)).toBeNull();
  });

  it('uses the winter offset in July and the summer offset in December', () => {
    const monday = windowsFromOpeningHours([window(1, '08:00', '12:00')]);

    expect(
      nextStartAfter(monday, winter('13', '15:00'), SANTIAGO)?.toISOString(),
    ).toBe('2026-07-20T12:00:00.000Z');
    expect(
      nextStartAfter(monday, summer('07', '15:00'), SANTIAGO)?.toISOString(),
    ).toBe('2026-12-14T11:00:00.000Z');
  });

  it('moves a start that does not exist in the spring jump to the first valid hour', () => {
    const sunday = windowsFromOpeningHours([window(7, '00:30', '04:00')]);
    const saturdayNoon = new Date('2026-09-05T12:00:00-04:00');

    expect(nextStartAfter(sunday, saturdayNoon, SANTIAGO)?.toISOString()).toBe(
      '2026-09-06T04:30:00.000Z',
    );
  });

  it('keeps wall clock hours across the autumn jump', () => {
    const sunday = windowsFromOpeningHours([window(7, '10:00', '14:00')]);
    const saturdayNoon = new Date('2026-04-04T12:00:00-03:00');

    expect(nextStartAfter(sunday, saturdayNoon, SANTIAGO)?.toISOString()).toBe(
      '2026-04-05T14:00:00.000Z',
    );
  });
});

describe('evaluateQrOrdering', () => {
  const weekdays = [1, 2, 3, 4, 5].map((day) => window(day, '08:00', '20:00'));

  it('closes manually before looking at the schedule', () => {
    expect(
      evaluateQrOrdering({
        manualEnabled: false,
        openingHours: weekdays,
        now: summer('07', '10:00'),
        timeZone: SANTIAGO,
      }),
    ).toEqual({
      open: false,
      closedReason: 'MANUAL',
      nextOpenAt: null,
      hasHours: true,
    });
    expect(
      evaluateQrOrdering({
        manualEnabled: false,
        openingHours: null,
        now: summer('07', '10:00'),
        timeZone: SANTIAGO,
      }).hasHours,
    ).toBe(false);
  });

  it('is open without a schedule', () => {
    expect(
      evaluateQrOrdering({
        manualEnabled: true,
        openingHours: null,
        now: summer('07', '03:00'),
        timeZone: SANTIAGO,
      }),
    ).toEqual({
      open: true,
      closedReason: null,
      nextOpenAt: null,
      hasHours: false,
    });
  });

  it('treats a corrupt schedule as no schedule', () => {
    for (const corrupt of ['x', [], [{ day: 12 }], { day: 1 }, 5]) {
      expect(
        evaluateQrOrdering({
          manualEnabled: true,
          openingHours: corrupt,
          now: summer('07', '03:00'),
          timeZone: SANTIAGO,
        }),
      ).toMatchObject({ open: true, hasHours: false });
    }
  });

  it('is open inside the schedule', () => {
    expect(
      evaluateQrOrdering({
        manualEnabled: true,
        openingHours: weekdays,
        now: summer('07', '08:00'),
        timeZone: SANTIAGO,
      }),
    ).toMatchObject({ open: true, closedReason: null, hasHours: true });
  });

  it('reports the next Monday opening on a Friday night', () => {
    const state = evaluateQrOrdering({
      manualEnabled: true,
      openingHours: weekdays,
      now: summer('11', '20:00'),
      timeZone: SANTIAGO,
    });

    expect(state.open).toBe(false);
    expect(state.closedReason).toBe('OUTSIDE_HOURS');
    expect(state.nextOpenAt?.toISOString()).toBe(
      summer('14', '08:00').toISOString(),
    );
  });

  it('uses the zone of the branch, not UTC', () => {
    const instant = new Date('2026-12-07T10:30:00.000Z');

    expect(
      evaluateQrOrdering({
        manualEnabled: true,
        openingHours: weekdays,
        now: instant,
        timeZone: SANTIAGO,
      }).open,
    ).toBe(false);
    expect(
      evaluateQrOrdering({
        manualEnabled: true,
        openingHours: weekdays,
        now: instant,
        timeZone: 'Asia/Tokyo',
      }).open,
    ).toBe(true);
  });

  it('keeps a Friday night schedule open past midnight and then closes', () => {
    const night = [window(5, '20:00', '02:00')];
    const at = (time: string) =>
      evaluateQrOrdering({
        manualEnabled: true,
        openingHours: night,
        now: summer('12', time),
        timeZone: SANTIAGO,
      });

    expect(at('01:59').open).toBe(true);
    expect(at('02:00').open).toBe(false);
    expect(at('02:00').nextOpenAt?.toISOString()).toBe(
      summer('18', '20:00').toISOString(),
    );
  });

  it('works on the spring daylight saving night', () => {
    const night = [window(6, '22:00', '03:00')];
    const state = evaluateQrOrdering({
      manualEnabled: true,
      openingHours: night,
      now: new Date('2026-09-06T04:00:00.000Z'),
      timeZone: SANTIAGO,
    });

    expect(state.open).toBe(true);
  });
});

describe('partitionCategoriesBySchedule', () => {
  const category = (
    id: string,
    parentId: string | null,
    availability: unknown,
    hasItems = true,
  ): ScheduleCategory => ({
    id,
    parentId,
    name: id,
    availability,
    hasItems,
  });
  const breakfast = { days: null, from: '07:00', until: '12:00' };

  it('shows everything when no category has a window', () => {
    const result = partitionCategoriesBySchedule(
      [category('a', null, null), category('b', 'a', null)],
      summer('07', '13:00'),
      SANTIAGO,
    );

    expect([...result.visibleIds]).toEqual(['a', 'b']);
    expect(result.hidden).toEqual([]);
    expect(result.hasSchedule).toBe(false);
  });

  it('hides breakfast at 13:00 and shows it at 09:00', () => {
    const categories = [
      category('desayuno', null, breakfast),
      category('bebidas', null, null),
    ];
    const late = partitionCategoriesBySchedule(
      categories,
      summer('07', '13:00'),
      SANTIAGO,
    );
    const early = partitionCategoriesBySchedule(
      categories,
      summer('07', '09:00'),
      SANTIAGO,
    );

    expect([...late.visibleIds]).toEqual(['bebidas']);
    expect(late.hasSchedule).toBe(true);
    expect(late.hidden).toEqual([
      {
        id: 'desayuno',
        name: 'desayuno',
        nextAvailableAt: summer('08', '07:00'),
      },
    ]);
    expect([...early.visibleIds]).toEqual(['desayuno', 'bebidas']);
    expect(early.hidden).toEqual([]);
  });

  it('hides the children of a hidden category and lists only the top one', () => {
    const result = partitionCategoriesBySchedule(
      [
        category('desayuno', null, breakfast, false),
        category('panes', 'desayuno', null),
        category('tostadas', 'panes', null),
      ],
      summer('07', '13:00'),
      SANTIAGO,
    );

    expect([...result.visibleIds]).toEqual([]);
    expect(result.hidden.map((entry) => entry.id)).toEqual(['desayuno']);
  });

  it('lists a child with its own window under a visible parent', () => {
    const result = partitionCategoriesBySchedule(
      [
        category('carta', null, null, false),
        category('postres', 'carta', { days: [3], from: null, until: null }),
      ],
      summer('07', '13:00'),
      SANTIAGO,
    );

    expect([...result.visibleIds]).toEqual(['carta']);
    expect(result.hidden).toEqual([
      {
        id: 'postres',
        name: 'postres',
        nextAvailableAt: summer('09', '00:00'),
      },
    ]);
  });

  it('does not list a hidden subtree without items', () => {
    const result = partitionCategoriesBySchedule(
      [
        category('desayuno', null, breakfast, false),
        category('panes', 'desayuno', null, false),
      ],
      summer('07', '13:00'),
      SANTIAGO,
    );

    expect(result.hidden).toEqual([]);
    expect([...result.visibleIds]).toEqual([]);
  });

  it('lists a hidden parent when only a descendant has items', () => {
    const result = partitionCategoriesBySchedule(
      [
        category('desayuno', null, breakfast, false),
        category('panes', 'desayuno', null, true),
      ],
      summer('07', '13:00'),
      SANTIAGO,
    );

    expect(result.hidden.map((entry) => entry.id)).toEqual(['desayuno']);
  });

  it('caps the hidden list at ten and orders it by next availability with nulls last', () => {
    const categories = Array.from({ length: 12 }, (_unused, index) =>
      category(`c${index}`, null, {
        days: [((index + 1) % 7) + 1],
        from: null,
        until: null,
      }),
    );
    const result = partitionCategoriesBySchedule(
      categories,
      summer('07', '10:00'),
      SANTIAGO,
    );
    const times = result.hidden.map((entry) =>
      entry.nextAvailableAt!.getTime(),
    );

    expect(result.hidden).toHaveLength(10);
    expect(times).toEqual([...times].sort((left, right) => left - right));
  });

  it('puts a category without a next start after the ones that have one', () => {
    const result = partitionCategoriesBySchedule(
      [
        category('a', null, { days: [3], from: null, until: null }),
        category('b', null, { days: [2], from: null, until: null }),
      ],
      summer('07', '10:00'),
      SANTIAGO,
    );

    expect(result.hidden.map((entry) => entry.id)).toEqual(['b', 'a']);
  });

  it('ignores corrupt availability and reports no schedule for it', () => {
    const result = partitionCategoriesBySchedule(
      [category('a', null, 'x'), category('b', null, {})],
      summer('07', '13:00'),
      SANTIAGO,
    );

    expect([...result.visibleIds]).toEqual(['a', 'b']);
    expect(result.hasSchedule).toBe(false);
  });

  it('keeps a category visible when its parent is not in the list', () => {
    const result = partitionCategoriesBySchedule(
      [category('orphan', 'gone', null)],
      summer('07', '13:00'),
      SANTIAGO,
    );

    expect([...result.visibleIds]).toEqual(['orphan']);
  });

  it('honors a window that crosses midnight', () => {
    const categories = [
      category('noche', null, { days: [5], from: '20:00', until: '02:00' }),
    ];

    expect(
      partitionCategoriesBySchedule(categories, summer('12', '01:00'), SANTIAGO)
        .visibleIds.size,
    ).toBe(1);
    expect(
      partitionCategoriesBySchedule(categories, summer('12', '03:00'), SANTIAGO)
        .visibleIds.size,
    ).toBe(0);
  });
});

describe('firstOutOfScheduleAncestor', () => {
  const breakfast = { days: null, from: '07:00', until: '12:00' };

  it('returns null when nothing in the chain has a window or all are active', () => {
    expect(
      firstOutOfScheduleAncestor(
        [
          { id: 'a', name: 'A', availability: null },
          { id: 'b', name: 'B', availability: null },
        ],
        summer('07', '13:00'),
        SANTIAGO,
      ),
    ).toBeNull();
    expect(
      firstOutOfScheduleAncestor(
        [{ id: 'a', name: 'A', availability: breakfast }],
        summer('07', '09:00'),
        SANTIAGO,
      ),
    ).toBeNull();
  });

  it('returns the category with the excluding window and its next start', () => {
    expect(
      firstOutOfScheduleAncestor(
        [{ id: 'a', name: 'Desayuno', availability: breakfast }],
        summer('07', '13:00'),
        SANTIAGO,
      ),
    ).toEqual({
      categoryName: 'Desayuno',
      nextAvailableAt: summer('08', '07:00'),
    });
  });

  it('finds the window in an ancestor and prefers the closest category', () => {
    const chain = [
      { id: 'panes', name: 'Panes', availability: null },
      { id: 'desayuno', name: 'Desayuno', availability: breakfast },
      {
        id: 'carta',
        name: 'Carta',
        availability: { days: [3], from: null, until: null },
      },
    ];

    expect(
      firstOutOfScheduleAncestor(chain, summer('07', '13:00'), SANTIAGO)
        ?.categoryName,
    ).toBe('Desayuno');
  });

  it('ignores corrupt availability', () => {
    expect(
      firstOutOfScheduleAncestor(
        [{ id: 'a', name: 'A', availability: 'x' }],
        summer('07', '13:00'),
        SANTIAGO,
      ),
    ).toBeNull();
  });
});
