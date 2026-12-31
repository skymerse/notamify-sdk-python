import { expect } from 'e2e';
import type { Reply } from '../../support/fake-api.ts';
import { DISCLAIMER, notam, page, paged } from '../../support/notams.ts';
import { test } from './fixtures.ts';

const MANY = Array.from({ length: 45 }, (_, index) => notam(`n-${index}`));

test.describe('notamify notams active', () => {
  test('gives one page and says that there is more', async ({ api, notamify }) => {
    api.on('GET /api/notams', paged(MANY));

    const run = await notamify(['notams', 'active', 'epwa', '--effect', 'closed:runway']);
    const result = JSON.parse(run.stdout);

    expect({ code: run.code, stderr: run.stderr }).toEqual({ code: 0, stderr: '' });
    expect(result.notams.map((entry: { id: string }) => entry.id)).toEqual(MANY.slice(0, 30).map(({ id }) => id));
    expect(result).toMatchObject({ complete: false, next_page: 2, total_count: 45, pages_fetched: 1, credits_estimate: 1 });
    expect(api.requests().map(({ query }) => query)).toEqual([
      { location: ['EPWA'], affected_element: ['effect:CLOSED,type:RUNWAY'], page: ['1'], per_page: ['30'] },
    ]);
  });

  test('says in text too that there is more', async ({ api, notamify }) => {
    api.on('GET /api/notams', paged(MANY));

    const first = await notamify(['notams', 'active', 'EPWA', '--output', 'text']);
    const last = await notamify(['notams', 'active', 'EPWA', '--page', '2', '--output', 'text']);

    expect(first.stdout.trimEnd().split('\n').at(-1)).toBe('30 of 45 NOTAMs shown; 1 page(s), ~1 credit(s). More: --page 2 or --all.');
    expect(last.stdout.trimEnd().split('\n').at(-1)).toBe('15 of 45 NOTAMs shown; 1 page(s), ~1 credit(s).');
  });

  test('marks an estimated end and a permanent NOTAM', async ({ api, notamify }) => {
    api.on(
      'GET /api/notams',
      page(
        notam('n-firm'),
        notam('n-estimated', { notam_number: 'A1235/26', is_estimated: true }),
        // A permanent NOTAM has an end in the API too, far in the future.
        notam('n-permanent', { notam_number: 'A1236/26', ends_at: '2222-02-02T02:02:00Z', is_permanent: true }),
      ),
    );

    const text = await notamify(['notams', 'active', 'EPWA', '--output', 'text']);
    const json = await notamify(['notams', 'active', 'EPWA', '--fields', 'id,is_estimated,is_permanent']);

    expect(text.stdout).toBe(
      [
        'A1234/26  EPWA  2026-11-08 10:00Z → 2026-11-09 10:00Z  [AERODROME/RUNWAY]',
        '  RWY 11/29 closed',
        '  id n-firm',
        'A1235/26  EPWA  2026-11-08 10:00Z → 2026-11-09 10:00Z EST  [AERODROME/RUNWAY]',
        '  RWY 11/29 closed',
        '  id n-estimated',
        'A1236/26  EPWA  2026-11-08 10:00Z → 2222-02-02 02:02Z PERM  [AERODROME/RUNWAY]',
        '  RWY 11/29 closed',
        '  id n-permanent',
        '',
        '3 of 3 NOTAMs shown; 1 page(s), ~1 credit(s).',
        '',
      ].join('\n'),
    );
    expect(JSON.parse(json.stdout).notams).toEqual([
      { id: 'n-firm', is_estimated: false, is_permanent: false },
      { id: 'n-estimated', is_estimated: true, is_permanent: false },
      { id: 'n-permanent', is_estimated: false, is_permanent: true },
    ]);
  });

  test('asks before it spends credits on every page', async ({ api, notamify }) => {
    const run = await notamify(['notams', 'active', 'EPWA', '--all']);

    expect({ code: run.code, stdout: run.stdout }).toEqual({ code: 4, stdout: '' });
    expect(JSON.parse(run.stderr).error).toMatchObject({
      code: 'confirmation_required',
      credits_estimate: 'up to 20 credits (1 per page)',
      confirm_command: 'notamify notams active EPWA --all --yes',
    });
    expect(api.requests()).toEqual([]);
  });

  test('reads every page, past one that a filter left empty', async ({ api, notamify }) => {
    // The API filters by category after paging, and total_count is the count before that.
    api.on('GET /api/notams', ({ query }) => {
      const number = Number(query.page?.[0]);
      return { json: { notams: number === 2 ? [] : [notam(`n-${number}`)], total_count: 75, page: number, per_page: 30 } };
    });

    const command = ['notams', 'active', 'EGLL', '--category', 'aerodrome', '--all', '--yes'];
    const run = await notamify(command);
    const text = await notamify([...command, '--output', 'text']);
    const result = JSON.parse(run.stdout);

    expect(run.code).toBe(0);
    expect(result.notams.map((entry: { id: string }) => entry.id)).toEqual(['n-1', 'n-3']);
    expect(result).toMatchObject({ complete: true, next_page: null, pages_fetched: 3, filtered_after_paging: true });
    expect(text.stdout.trimEnd().split('\n').at(-1)).toBe('2 of 75 (before filters) NOTAMs shown; 3 page(s), ~3 credit(s).');
  });

  test('prints nothing but the error when a later page fails', async ({ api, notamify }) => {
    api.on('GET /api/notams', (request) => (request.query.page?.[0] === '2' ? { status: 503, json: { error: 'unavailable' } } : paged(MANY)(request)));

    const run = await notamify(['notams', 'active', 'EPWA', '--all', '--yes']);

    expect({ code: run.code, stdout: run.stdout }).toEqual({ code: 7, stdout: '' });
    expect(JSON.parse(run.stderr).error).toMatchObject({ code: 'server_error', http_status: 503 });
  });

  const failures: { name: string; reply: Reply; code: number; error: string }[] = [
    { name: 'is down', reply: { status: 503, json: { error: 'unavailable' } }, code: 7, error: 'server_error' },
    { name: 'does not answer in time', reply: { delayMs: 5_000, ...page() }, code: 7, error: 'network_error' },
    { name: 'drops the connection half way', reply: { cutOff: true, body: '{"notams": []' }, code: 7, error: 'network_error' },
    { name: 'answers with a web page', reply: { body: '<html>proxy</html>' }, code: 7, error: 'invalid_response' },
    { name: 'answers without a NOTAM list', reply: { json: { total_count: 45, page: 1, per_page: 30 } }, code: 1, error: 'invalid_response' },
    { name: 'refuses the key', reply: { status: 401, json: { error: 'Invalid API key' } }, code: 3, error: 'auth_invalid' },
  ];
  for (const mode of ['json', 'text']) {
    test.for(failures)(`fails and lists nothing (${mode}) when the API $name`, async ({ reply, code, error }, { api, notamify }) => {
      api.on('GET /api/notams', reply);

      const run = await notamify(['notams', 'active', 'EPWA', '--timeout', '1', '--output', mode]);

      expect({ code: run.code, stdout: run.stdout }).toEqual({ code, stdout: '' });
      expect(run.stderr).toMatch(mode === 'json' ? new RegExp(`^\\{"error": \\{"code": "${error}", `) : /^error: \S/);
    });
  }
});

test.describe('notamify affected', () => {
  test('shows what is closed, where and until when', async ({ api, notamify }) => {
    api.on('GET /api/notams', page(notam('n-1')));

    const text = await notamify(['affected', 'EPWA', '--output', 'text']);
    const json = await notamify(['affected', 'EPWA']);

    expect(text.stdout).toBe(
      [
        'LOCATION  TYPE    IDENTIFIER  EFFECT  NOTAM     VALID',
        'EPWA      RUNWAY  11/29       CLOSED  A1234/26  2026-11-08 10:00Z → 2026-11-09 10:00Z',
        '1 affected elements in 1 of 1 NOTAMs; ~1 credit(s).',
        '',
      ].join('\n'),
    );
    expect(JSON.parse(json.stdout).elements).toEqual([
      {
        location: 'EPWA',
        type: 'RUNWAY',
        identifier: '11/29',
        effect: 'CLOSED',
        details: 'Daily 20:00-04:00',
        notam_id: 'n-1',
        notam_number: 'A1234/26',
        starts_at: '2026-11-08T10:00:00Z',
        ends_at: '2026-11-09T10:00:00Z',
        is_estimated: false,
        schedule: 'Daily 20:00-04:00 UTC',
      },
    ]);
  });

  test('says when it has not looked at every NOTAM', async ({ api, notamify }) => {
    api.on('GET /api/notams', paged(MANY));

    const text = await notamify(['affected', 'EPWA', '--output', 'text']);
    const json = await notamify(['affected', 'EPWA']);

    expect(text.stdout.trimEnd().split('\n').at(-1)).toBe(
      '30 affected elements in 30 of 45 NOTAMs; ~1 credit(s). Incomplete: more NOTAMs on --page 2, or use --all.',
    );
    expect(JSON.parse(json.stdout)).toMatchObject({ notams_scanned: 30, total_count: 45, complete: false, next_page: 2 });
  });
});

test.describe('notamify notams get', () => {
  test('shows the whole NOTAM, with the mark of its estimated end', async ({ api, notamify }) => {
    api.on('GET /api/notams/n-1', { json: notam('n-1', { is_estimated: true }) });

    const run = await notamify(['notams', 'get', 'n-1', '--output', 'text']);

    expect(run.stdout).toBe(
      [
        'A1234/26  EPWA  2026-11-08 10:00Z → 2026-11-09 10:00Z EST  [AERODROME/RUNWAY]',
        '  RWY 11/29 closed',
        '  id n-1',
        '',
        'RWY 11/29 CLSD',
        '',
        'Interpretation (informational):',
        '  Runway 11/29 is closed.',
        '  • CLOSED RUNWAY 11/29 — Daily 20:00-04:00',
        '  Schedule: Daily 20:00-04:00 UTC',
        '',
      ].join('\n'),
    );
  });
});

test.describe('notamify prioritize', () => {
  test('puts the priority in front of the NOTAM', async ({ api, notamify }) => {
    const rated = { priority: 'HIGH', explanation: 'The departure runway is closed.', considerations: ['Closed for the whole departure window'] };
    api.on('POST /api/notams/prioritisation', { json: { notams: [{ notam: notam('n-1'), ...rated }], total_count: 1, page: 1, per_page: 30 } });

    const command = ['prioritize', 'n-1', '--origin', 'EPWA@2026-11-09T08:00Z/2026-11-09T10:00Z', '--yes'];
    const text = await notamify([...command, '--output', 'text']);
    const json = await notamify(command);

    expect(text.stdout).toBe(
      ['HIGH  A1234/26  EPWA', '  The departure runway is closed.', '  • Closed for the whole departure window', '', DISCLAIMER, ''].join('\n'),
    );
    expect(JSON.parse(json.stdout).result.notams).toMatchObject([{ notam: { id: 'n-1' }, ...rated }]);
  });
});
