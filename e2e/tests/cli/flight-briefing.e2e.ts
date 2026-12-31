import { expect } from 'e2e';
import type { Reply } from '../../support/fake-api.ts';
import { DISCLAIMER } from '../../support/notams.ts';
import { test } from './fixtures.ts';

const JOB = '22222222-2222-2222-2222-222222222222';
const CREATE = [
  'briefing', 'flight', 'create',
  '--origin', 'EPWA@2026-11-09T08:00Z/2026-11-09T10:00Z',
  '--destination', 'EGLL@2026-11-09T10:30Z/2026-11-09T13:00Z',
  '--aircraft', 'b738',
  '--route', 'N0480F360 SOXER DCT OBOKA DCT LAM',
];
const CONFIRMED = [...CREATE, '--yes', '--interval', '0.5'];

const accepted: Reply = { status: 201, json: { uuid: JOB, status: 'pending', status_url: `/api/v2/notams/briefing/${JOB}` } };
const job = (status: string, response?: unknown) => ({ uuid: JOB, status, created_at: '2026-11-08T10:00:00Z', updated_at: '2026-11-08T10:01:00Z', response });

test.describe('notamify briefing flight create', () => {
  test('asks before it spends credits', async ({ api, notamify }) => {
    const run = await notamify(CREATE);

    expect({ code: run.code, stdout: run.stdout }).toEqual({ code: 4, stdout: '' });
    expect(JSON.parse(run.stderr).error).toMatchObject({ code: 'confirmation_required', credits_estimate: '5 credits' });
    expect(api.requests()).toEqual([]);
  });

  test('sends the flight once, waits for the briefing and prints it', async ({ api, notamify }) => {
    const states = [job('processing'), job('completed', { locations: [], briefing: { text: 'RWY 11/29 is closed.', critical_operational_restrictions: [] } })];
    api.on('POST /api/notams/briefing', accepted);
    api.on(`GET /api/notams/briefing/${JOB}`, () => ({ json: states.shift() }));

    const run = await notamify(CONFIRMED);

    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ job: { uuid: JOB, status: 'completed', response: { briefing: { text: 'RWY 11/29 is closed.' } } }, credits_estimate: 5 });
    expect(JSON.parse(run.stderr)).toEqual({ event: 'briefing_accepted', uuid: JOB, auth: 'api_key', credits_estimate: 5, next: `notamify briefing flight wait ${JOB}` });
    expect(api.requests('POST /api/notams/briefing').map(({ body }) => body)).toEqual([
      {
        locations: [
          { location: 'EPWA', type: 'origin', starts_at: '2026-11-09T08:00:00Z', ends_at: '2026-11-09T10:00:00Z', always_include_est: true },
          { location: 'EGLL', type: 'destination', starts_at: '2026-11-09T10:30:00Z', ends_at: '2026-11-09T13:00:00Z', always_include_est: true },
        ],
        aircraft_type: 'B738',
        filed_route: 'N0480F360 SOXER DCT OBOKA DCT LAM',
      },
    ]);
    expect(states).toEqual([]);
  });

  test('orders the briefing for every alternate and FIR, and for the runways and the procedure', async ({ api, notamify }) => {
    api.on('POST /api/notams/briefing', accepted);
    const window = (from: string, to: string) => ({ starts_at: `2026-11-09T${from}:00Z`, ends_at: `2026-11-09T${to}:00Z`, always_include_est: true });

    const run = await notamify([
      ...CREATE,
      '--alternate', 'EGKK@2026-11-09T11:00Z/2026-11-09T14:00Z',
      '--alternate', 'EGSS@2026-11-09T11:30Z/2026-11-09T14:30Z',
      '--fir', 'EDWW@2026-11-09T08:30Z/2026-11-09T10:15Z',
      '--fir', 'EGTT@2026-11-09T09:30Z/2026-11-09T13:15Z',
      '--origin-runway', 'RWY11',
      '--destination-runway', 'RWY27L',
      '--destination-procedure', 'ILS27L',
      '--yes', '--no-wait',
    ]);

    expect({ code: run.code, stderr: run.stderr }).toEqual({ code: 0, stderr: '' });
    expect(api.requests('POST /api/notams/briefing').map(({ body }) => body)).toEqual([
      {
        locations: [
          { location: 'EPWA', type: 'origin', ...window('08:00', '10:00') },
          { location: 'EGLL', type: 'destination', ...window('10:30', '13:00') },
          { location: 'EGKK', type: 'alternate', ...window('11:00', '14:00') },
          { location: 'EGSS', type: 'alternate', ...window('11:30', '14:30') },
          { location: 'EDWW', type: 'fir', ...window('08:30', '10:15') },
          { location: 'EGTT', type: 'fir', ...window('09:30', '13:15') },
        ],
        aircraft_type: 'B738',
        origin_runway: 'RWY11',
        destination_runway: 'RWY27L',
        destination_procedure: 'ILS27L',
        filed_route: 'N0480F360 SOXER DCT OBOKA DCT LAM',
      },
    ]);
  });

  test('reports a failed briefing as failed', async ({ api, notamify }) => {
    api.on('POST /api/notams/briefing', accepted);
    // The API answers 500 for a failed job, with the job as the body.
    api.on(`GET /api/notams/briefing/${JOB}`, { status: 500, json: job('failed') });

    const run = await notamify(CONFIRMED);

    expect({ code: run.code, stdout: run.stdout }).toEqual({ code: 1, stdout: '' });
    expect(JSON.parse(run.stderr.trimEnd().split('\n')[1] ?? '').error).toMatchObject({ code: 'briefing_failed', uuid: JOB });
  });

  test('keeps the paid job, and does not order it again, when the API goes down', async ({ api, notamify }) => {
    api.on('POST /api/notams/briefing', accepted);
    api.on(`GET /api/notams/briefing/${JOB}`, { status: 503, json: { error: 'unavailable' } });

    const run = await notamify(CONFIRMED);

    expect({ code: run.code, stdout: run.stdout }).toEqual({ code: 7, stdout: '' });
    expect(JSON.parse(run.stderr.trimEnd().split('\n')[1] ?? '').error).toMatchObject({
      code: 'server_error',
      uuid: JOB,
      remediation: `Retry later. The job exists; do not create it again. Check it with \`notamify briefing flight wait ${JOB}\`.`,
    });
    expect(api.requests('POST /api/notams/briefing')).toHaveLength(1);
  });
});

test.describe('notamify briefing flight status', () => {
  const states: { state: string; reply: Reply }[] = [
    { state: 'processing', reply: { json: job('processing') } },
    { state: 'failed', reply: { status: 500, json: job('failed') } },
  ];
  test.for(states)('says in text that a job is $state, not completed', async ({ state, reply }, { api, notamify }) => {
    api.on(`GET /api/notams/briefing/${JOB}`, reply);

    const run = await notamify(['briefing', 'flight', 'status', JOB, '--output', 'text']);

    expect(run.stdout).toBe(`Briefing ${JOB}: ${state} (updated 2026-11-08 10:01Z)\n`);
  });
});

test.describe('a finished flight briefing', () => {
  test('gives every critical restriction under its airport', async ({ api, notamify }) => {
    const restrictions = [
      { location_code: 'EPWA', location_role: 'origin', items: ['RWY 11/29 closed until 2026-11-09 10:00Z', 'ILS RWY 33 unserviceable'] },
      { location_code: 'EGLL', location_role: 'destination', items: ['RWY 09L/27R closed 11:00Z-12:00Z'] },
    ];
    api.on(`GET /api/notams/briefing/${JOB}`, {
      json: job('completed', { locations: [], briefing: { text: 'Expect delays at both airports.', critical_operational_restrictions: restrictions } }),
    });

    const waited = await notamify(['briefing', 'flight', 'wait', JOB, '--output', 'text']);
    const status = await notamify(['briefing', 'flight', 'status', JOB, '--output', 'text']);
    const json = await notamify(['briefing', 'flight', 'wait', JOB]);

    const text = [
      `Briefing ${JOB}: completed (updated 2026-11-08 10:01Z)`,
      '',
      'Expect delays at both airports.',
      '',
      'Critical restrictions — EPWA (origin):',
      '  • RWY 11/29 closed until 2026-11-09 10:00Z',
      '  • ILS RWY 33 unserviceable',
      '',
      'Critical restrictions — EGLL (destination):',
      '  • RWY 09L/27R closed 11:00Z-12:00Z',
      '',
      DISCLAIMER,
      '',
    ].join('\n');
    expect(waited.stdout).toBe(text);
    expect(status.stdout).toBe(text);
    expect(JSON.parse(json.stdout).job.response.briefing.critical_operational_restrictions).toEqual(restrictions);
  });
});
