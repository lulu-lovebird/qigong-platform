import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { withRequestContext } from '../src/request-context.js';

const execute = withRequestContext<string>;
type Observer = NonNullable<Parameters<typeof execute>[4]>;

const transaction = (failure?: 'acquire' | 'setup' | 'statement' | 'commit') => {
  const secretError = Object.assign(Error('synthetic private statement'), { code: '57014' });
  const query = vi.fn(async (sql: string) => {
    const failingQuery = { setup: 'BEGIN', statement: 'SELECT $1', commit: 'COMMIT' } as const;
    if (failure && failure !== 'acquire' && sql === failingQuery[failure]) throw secretError;
    return sql;
  });
  const release = vi.fn();
  const pool = {
    connect: async () => {
      if (failure === 'acquire') throw secretError;
      return { query, release };
    }
  } as unknown as Pool;
  const run = (observe?: Observer) =>
    execute(
      pool,
      'qigong_api_runtime',
      { requestId: randomUUID() },
      (_, measure) => measure(() => query('SELECT $1')),
      observe
    );
  return { run, query, release, secretError };
};

describe('opt-in request context timings', () => {
  it('preserves SQL order, commits before returning and ignores observer failures', async () => {
    const { run, query, release } = transaction();
    const observe = vi.fn<Observer>(() => {
      throw Error('observer unavailable');
    });
    await expect(run(observe)).resolves.toBe('SELECT $1');
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      'BEGIN',
      'SET LOCAL ROLE qigong_api_runtime',
      "SELECT set_config('qigong.request_id', $1, TRUE)",
      "SELECT set_config('qigong.person_id', $1, TRUE)",
      "SELECT set_config('qigong.principal_id', $1, TRUE)",
      'SELECT $1',
      'COMMIT'
    ]);
    expect(observe.mock.calls.map(([event]) => event)).toEqual(
      ['acquire', 'setup', 'statement', 'commit'].map((phase) => ({
        phase,
        durationMs: expect.any(Number),
        ok: true
      }))
    );
    expect(release).toHaveBeenCalledOnce();
  });

  it.each(['acquire', 'setup', 'statement', 'commit'] as const)(
    'reports %s failures without changing rollback behavior',
    async (phase) => {
      const { run, query, release, secretError } = transaction(phase);
      const observe = vi.fn<Observer>();
      await expect(run(observe)).rejects.toBe(secretError);
      expect(observe.mock.lastCall?.[0]).toEqual({
        phase,
        durationMs: expect.any(Number),
        ok: false,
        error: secretError
      });
      if (phase === 'acquire') {
        expect(query).not.toHaveBeenCalled();
        expect(release).not.toHaveBeenCalled();
      } else {
        expect(query.mock.lastCall?.[0]).toBe('ROLLBACK');
        expect(release).toHaveBeenCalledOnce();
      }
    }
  );
});
