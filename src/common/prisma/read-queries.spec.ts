import { readQueries } from './read-queries';

describe('readQueries', () => {
  function tracked() {
    const state = { running: 0, max: 0 };
    const read =
      <T>(value: T) =>
      async () => {
        state.running += 1;
        state.max = Math.max(state.max, state.running);
        await new Promise((resolve) => setTimeout(resolve, 2));
        state.running -= 1;

        return value;
      };

    return { state, read };
  }

  it('starts every read at once when concurrent', async () => {
    const { state, read } = tracked();

    const [a, b, c] = await readQueries<[number, string, boolean]>(true, [
      read(1),
      read('two'),
      read(true),
    ]);

    expect([a, b, c]).toEqual([1, 'two', true]);
    expect(state.max).toBe(3);
  });

  it('runs one read at a time, in order, when not concurrent', async () => {
    const { state, read } = tracked();

    const [a, b] = await readQueries<[number, string]>(false, [
      read(1),
      read('two'),
    ]);

    expect([a, b]).toEqual([1, 'two']);
    expect(state.max).toBe(1);
  });

  it('stops at the first failure when not concurrent', async () => {
    const second = jest.fn().mockResolvedValue(2);

    await expect(
      readQueries<[number, number]>(false, [
        () => Promise.reject(new Error('boom')),
        second,
      ]),
    ).rejects.toThrow('boom');
    expect(second).not.toHaveBeenCalled();
  });
});
