export async function readQueries<T extends unknown[]>(
  concurrent: boolean,
  reads: { [K in keyof T]: () => Promise<T[K]> },
): Promise<T> {
  const runners = reads as Array<() => Promise<unknown>>;

  if (concurrent) {
    return (await Promise.all(runners.map((read) => read()))) as T;
  }

  const results: unknown[] = [];

  for (const read of runners) {
    results.push(await read());
  }

  return results as T;
}
