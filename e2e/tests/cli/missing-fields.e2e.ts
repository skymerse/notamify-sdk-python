import { expect } from 'e2e';
import { notam } from '../../support/notams.ts';
import { test } from './fixtures.ts';

const JOB = '22222222-2222-2222-2222-222222222222';
const ORIGIN = ['--origin', 'EPWA@2026-11-09T08:00Z/2026-11-09T10:00Z'];
const PAGE = { page: 1, per_page: 30 };
const INTERPRETATION = notam('n-1').interpretation as object;
const completed = (response: unknown) => ({ uuid: JOB, status: 'completed', created_at: '2026-11-08T10:00:00Z', updated_at: '2026-11-08T10:01:00Z', response });

/** The fields named in "unexpected response from Notamify: total_count: Field required; page: Field required". */
const fieldsIn = (message?: string) => message?.split('unexpected response from Notamify: ')[1]?.split('; ').map((problem) => problem.split(':')[0]);

// Each answer is whole but for the missing fields, and without the error it would look like a finished
// result: a list with nothing more to read, an empty list, a blank briefing, an estimated end shown as firm.
const answers: { name: string; args: string[]; route: string; json: unknown; missing: string[] }[] = [
  {
    name: 'a NOTAM list without its count',
    args: ['notams', 'active', 'EPWA'],
    route: 'GET /api/notams',
    json: { notams: Array.from({ length: 30 }, (_, index) => notam(`n-${index}`)), ...PAGE },
    missing: ['total_count'],
  },
  {
    // With 30 taken for granted, a program that reads pages of 2 would stop after the first.
    name: 'a NOTAM list without its page number and size',
    args: ['notams', 'active', 'EPWA'],
    route: 'GET /api/notams',
    json: { notams: [notam('n-1')], total_count: 45 },
    missing: ['page', 'per_page'],
  },
  {
    name: 'a NOTAM without its id, number, location and text',
    args: ['notams', 'active', 'EPWA'],
    route: 'GET /api/notams',
    json: { notams: [notam('n-1', { id: undefined, notam_number: undefined, location: undefined, message: undefined })], total_count: 1, ...PAGE },
    missing: ['notams.0.id', 'notams.0.notam_number', 'notams.0.location', 'notams.0.message'],
  },
  {
    name: 'a NOTAM without its validity and time of issue',
    args: ['notams', 'active', 'EPWA'],
    route: 'GET /api/notams',
    json: { notams: [notam('n-1', { starts_at: undefined, ends_at: undefined, issued_at: undefined, is_estimated: undefined, is_permanent: undefined })], total_count: 1, ...PAGE },
    missing: ['notams.0.starts_at', 'notams.0.ends_at', 'notams.0.issued_at', 'notams.0.is_estimated', 'notams.0.is_permanent'],
  },
  {
    name: 'an interpretation without its text',
    args: ['notams', 'active', 'EPWA'],
    route: 'GET /api/notams',
    json: { notams: [notam('n-1', { interpretation: { ...INTERPRETATION, description: undefined, excerpt: undefined } })], total_count: 1, ...PAGE },
    missing: ['notams.0.interpretation.description', 'notams.0.interpretation.excerpt'],
  },
  {
    name: 'an affected element without its type, identifier and effect',
    args: ['affected', 'EPWA'],
    route: 'GET /api/notams',
    json: { notams: [notam('n-1', { interpretation: { ...INTERPRETATION, affected_elements: [{ details: 'Daily 20:00-04:00' }] } })], total_count: 1, ...PAGE },
    missing: ['type', 'identifier', 'effect'].map((field) => `notams.0.interpretation.affected_elements.0.${field}`),
  },
  {
    name: 'a count of expired NOTAMs without the list',
    args: ['notams', 'expired', 'EPWA'],
    route: 'GET /api/notams/recently-expired',
    json: { total_count: 45, ...PAGE },
    missing: ['notams'],
  },
  {
    name: 'an airport briefing without its summary',
    args: ['briefing', 'airport', 'EPWA', '--yes'],
    route: 'GET /api/notams/briefing/simple',
    json: { location: 'EPWA', notam_ids: ['n-1'] },
    missing: ['summary'],
  },
  {
    name: 'a flight briefing job without its status and times',
    args: ['briefing', 'flight', 'status', JOB],
    route: `GET /api/notams/briefing/${JOB}`,
    json: { uuid: JOB, response: { locations: [], briefing: { text: 'RWY 11/29 is closed.' } } },
    missing: ['status', 'created_at', 'updated_at'],
  },
  {
    name: 'a completed flight without its briefing',
    args: ['briefing', 'flight', 'wait', JOB],
    route: `GET /api/notams/briefing/${JOB}`,
    json: completed({ locations: [] }),
    missing: ['response.briefing'],
  },
  {
    name: 'a flight briefing without its text',
    args: ['briefing', 'flight', 'wait', JOB],
    route: `GET /api/notams/briefing/${JOB}`,
    json: completed({ locations: [], briefing: { critical_operational_restrictions: [] } }),
    missing: ['response.briefing.text'],
  },
  {
    name: 'a critical restriction without its airport',
    args: ['briefing', 'flight', 'wait', JOB],
    route: `GET /api/notams/briefing/${JOB}`,
    json: completed({ locations: [], briefing: { text: 'RWY 11/29 is closed.', critical_operational_restrictions: [{ items: ['RWY 11/29 closed'] }] } }),
    missing: ['response.briefing.critical_operational_restrictions.0.location_code'],
  },
  {
    name: 'a rating without its NOTAM',
    args: ['prioritize', 'n-1', ...ORIGIN, '--yes'],
    route: 'POST /api/notams/prioritisation',
    json: { total_count: 1, ...PAGE },
    missing: ['notams'],
  },
  {
    name: 'a rated NOTAM without its priority and the reason',
    args: ['prioritize', 'n-1', ...ORIGIN, '--yes'],
    route: 'POST /api/notams/prioritisation',
    json: { notams: [{ notam: notam('n-1') }], total_count: 1, ...PAGE },
    missing: ['notams.0.priority', 'notams.0.explanation'],
  },
];

test.describe('an answer that lacks what was asked for', () => {
  test.for(answers)('is an error, never a finished result: $name', async ({ args, route, json, missing }, { api, notamify }) => {
    api.on(route, { json });

    const [asJson, asText] = await Promise.all(['json', 'text'].map((mode) => notamify([...args, '--output', mode])));

    const error = JSON.parse(asJson?.stderr ?? '').error;
    expect({ code: asJson?.code, stdout: asJson?.stdout, error: error.code, fields: fieldsIn(error.message) }).toEqual({ code: 1, stdout: '', error: 'invalid_response', fields: missing });
    expect({ code: asText?.code, stdout: asText?.stdout, fields: fieldsIn(asText?.stderr.split('\n')[0]) }).toEqual({ code: 1, stdout: '', fields: missing });
  });
});
