import { expect } from 'e2e';
import { test } from './fixtures.ts';

const listener = (id: string, fields: object) => ({
  id,
  name: 'Dispatch desk',
  webhook_url: 'https://hooks.example.test/notamify',
  emails: [],
  filters: {},
  lifecycle: { enabled: true, types: [] },
  metadata: { notams_shipped: 7 },
  active: true,
  mode: 'prod',
  created_at: '2026-02-25T09:00:00Z',
  updated_at: '2026-02-25T10:00:00Z',
  ...fields,
});

test.describe('notamify watcher, in text', () => {
  test('says which listener is paused, what each one watches and where it delivers', async ({ api, notamify }) => {
    api.on('GET /watcher/listeners', {
      json: {
        listeners: [
          listener('l1', {}),
          listener('l2', { active: false, webhook_url: '', emails: ['ops@example.test'], filters: { notam_icao: ['EPKK'] }, lifecycle: { enabled: false, types: [] } }),
        ],
      },
    });

    const run = await notamify(['watcher', 'listeners', 'list', '--output', 'text']);

    expect(run.stdout).toBe(
      [
        'l1  Dispatch desk  [prod, active]',
        '  delivers to https://hooks.example.test/notamify',
        '  filters (all NOTAMs)',
        '  lifecycle on, 7 NOTAMs delivered',
        '',
        'l2  Dispatch desk  [prod, paused]',
        '  delivers to ops@example.test',
        '  filters {"notam_icao": ["EPKK"]}',
        '  lifecycle off, 7 NOTAMs delivered',
        '',
      ].join('\n'),
    );
  });

  test('says which delivery failed, and why', async ({ api, notamify }) => {
    const delivery = { listener_id: 'l1', webhook_url: 'https://hooks.example.test/notamify' };
    api.on('GET /watcher/webhook-logs', {
      json: {
        success: [{ ...delivery, notam_id: 'n-1', status: '200', created_at: '2026-02-25T10:00:00Z' }],
        errors: [{ ...delivery, notam_id: 'n-2', status: '500', error: 'connection refused', created_at: '2026-02-25T11:00:00Z' }],
      },
    });

    const run = await notamify(['watcher', 'logs', '--output', 'text']);

    expect(run.stdout).toBe(
      [
        '2026-02-25T11:00:00Z  error  500  listener l1  NOTAM n-2',
        '    connection refused',
        '2026-02-25T10:00:00Z  ok     200  listener l1  NOTAM n-1',
        '',
      ].join('\n'),
    );
  });
});
