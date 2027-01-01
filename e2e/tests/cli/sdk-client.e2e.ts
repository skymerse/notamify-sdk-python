import { expect } from 'e2e';
import { releaseVersion } from '../../support/installed.ts';
import { notam, page } from '../../support/notams.ts';
import { test } from './fixtures.ts';

const LISTENER = {
  id: 'l1',
  name: 'listener-1',
  webhook_url: 'https://hooks.example.test/notamify',
  emails: ['ops@example.test'],
  filters: { notam_icao: ['KJFK'] },
  lifecycle: { enabled: false, types: [] },
  metadata: { notams_shipped: 7 },
  team: { owner: 'teammate-1' },
  active: true,
  mode: 'prod',
  created_at: '2026-02-25T09:00:00Z',
  updated_at: '2026-02-25T10:00:00Z',
};

const FLIGHT_LOCATION = { location: 'KJFK', type: 'origin', starts_at: '2026-02-25T10:00:00Z', ends_at: '2026-02-25T12:00:00Z' };

test.describe('a Python program that manages Watcher listeners', () => {
  test('lists them with every field the API sent', async ({ api, program }) => {
    api.on('GET /watcher/listeners', { json: { listeners: [LISTENER] } });

    const run = await program(`
from notamify_sdk import NotamifyClient

(listener,) = NotamifyClient().list_listeners()
assert listener.lifecycle_enabled is listener.lifecycle.enabled
print(listener.model_dump_json(exclude_none=True))
`);

    expect(run.stderr).toBe('');
    expect(JSON.parse(run.stdout)).toEqual(LISTENER);
  });

  test('identifies itself and signs in with its key', async ({ api, program }) => {
    api.on('GET /watcher/listeners', { json: { listeners: [] } });

    await program('from notamify_sdk import NotamifyClient\nNotamifyClient().list_listeners()\n');

    expect(api.requests()).toHaveLength(1);
    expect(api.requests()[0]?.headers).toMatchObject({
      authorization: 'Bearer test-key',
      'user-agent': `notamify-sdk-python/${releaseVersion}`,
    });
  });

  test('creates one, and gets its secret', async ({ api, program }) => {
    api.on('POST /watcher/listeners', ({ body }) => ({
      status: 201,
      json: { ...LISTENER, ...(body as object), id: 'new', webhook_secret: 'nmf_wh_new_listener' },
    }));

    const run = await program(`
import json
from notamify_sdk import NotamifyClient

created = NotamifyClient().create_listener(
    "https://hooks.example.test/new",
    emails=["created@example.test"],
    mode="sandbox",
    lifecycle={"enabled": True, "types": ["cancelled"]},
)
print(json.dumps([created.id, created.mode.value, created.webhook_secret, created.emails,
                  created.lifecycle.enabled, [t.value for t in created.lifecycle.types], created.lifecycle_enabled]))
`);

    expect(api.requests('POST /watcher/listeners')[0]?.body).toEqual({
      name: '',
      webhook_url: 'https://hooks.example.test/new',
      emails: ['created@example.test'],
      filters: {},
      lifecycle: { enabled: true, types: ['CANCELLED'] },
      mode: 'sandbox',
    });
    expect(JSON.parse(run.stdout)).toEqual(['new', 'sandbox', 'nmf_wh_new_listener', ['created@example.test'], true, ['CANCELLED'], true]);
  });

  test('refuses an unknown mode before sending anything', async ({ api, program }) => {
    const run = await program(`
from notamify_sdk import NotamifyClient

try:
    NotamifyClient().create_listener("https://hooks.example.test/new", mode="invalid")
except ValueError as error:
    print(error)
`);

    expect(run.stdout).toBe("listener mode must be 'prod' or 'sandbox'\n");
    expect(api.requests()).toEqual([]);
  });

  test('replaces one, sending the old lifecycle_enabled argument in its new place', async ({ api, program }) => {
    api.on('PUT /watcher/listeners/l1', ({ body }) => ({ json: { ...LISTENER, ...(body as object) } }));

    const run = await program(`
import json
from notamify_sdk import NotamifyClient

updated = NotamifyClient().update_listener("l1", "https://hooks.example.test/2", mode="prod", lifecycle_enabled=False)
print(json.dumps([updated.id, updated.webhook_url, updated.mode.value, updated.lifecycle.enabled, updated.lifecycle_enabled]))
`);

    expect(api.requests('PUT /watcher/listeners/l1')[0]?.body).toEqual({
      name: '',
      webhook_url: 'https://hooks.example.test/2',
      filters: {},
      lifecycle: { enabled: false },
      mode: 'prod',
    });
    expect(JSON.parse(run.stdout)).toEqual(['l1', 'https://hooks.example.test/2', 'prod', false, false]);
  });

  test('pauses one', async ({ api, program }) => {
    api.on('PUT /watcher/listeners/l1', ({ body }) => ({ json: { ...LISTENER, ...(body as object) } }));

    const run = await program(`
from notamify_sdk import NotamifyClient

print(NotamifyClient().update_listener("l1", "https://hooks.example.test/2", active=False).active)
`);

    expect(api.requests('PUT /watcher/listeners/l1')[0]?.body).toEqual({ name: '', webhook_url: 'https://hooks.example.test/2', filters: {}, active: false });
    expect(run.stdout).toBe('False\n');
  });

  test('clears the emails and the name when it sends them empty', async ({ api, program }) => {
    api.on('PUT /watcher/listeners/l1', { json: LISTENER });

    await program(`
from notamify_sdk import NotamifyClient

NotamifyClient().update_listener("l1", "https://hooks.example.test/2", emails=[], name="")
`);

    expect(api.requests('PUT /watcher/listeners/l1')[0]?.body).toEqual({
      name: '',
      webhook_url: 'https://hooks.example.test/2',
      emails: [],
      filters: {},
    });
  });

  test('deletes one, reads and rotates the secret, reads the logs and sends a test', async ({ api, program }) => {
    api.on('DELETE /watcher/listeners/l1', { status: 204 });
    api.on('GET /watcher/webhook-secret', { json: { webhook_secret_masked: 'nmf_wh_****' } });
    api.on('POST /watcher/webhook-secret:rotate', { json: { webhook_secret: 'nmf_wh_new' } });
    api.on('GET /watcher/webhook-logs', {
      json: { success: [], errors: [{ listener_id: 'l1', webhook_url: 'https://hooks.example.test', notam_id: 'n1', status: '500', error: 'refused', created_at: '2026-02-25T10:00:00Z' }] },
    });
    api.on('POST /watcher/listeners/l1/sandbox:send', ({ body }) => ({
      json: { listener_id: 'l1', mode: 'sandbox', sent_at: '2026-02-25T10:00:00Z', ...(body as object) },
    }));

    const run = await program(`
import json
from notamify_sdk import NotamifyClient

client = NotamifyClient()
client.delete_listener("l1")
logs = client.get_webhook_logs()
sent = client.send_sandbox_message("l1", "SBX-1")
print(json.dumps([client.get_webhook_secret_masked(), client.rotate_webhook_secret(),
                  logs.success, [log.error for log in logs.errors], sent.listener_id, sent.mode.value, sent.notam_id]))
`);

    expect(JSON.parse(run.stdout)).toEqual(['nmf_wh_****', 'nmf_wh_new', [], ['refused'], 'l1', 'sandbox', 'SBX-1']);
    expect(api.requests().map(({ method, path, body }) => [method, path, body])).toEqual([
      ['DELETE', '/watcher/listeners/l1', null],
      ['GET', '/watcher/webhook-logs', null],
      ['POST', '/watcher/listeners/l1/sandbox:send', { notam_id: 'SBX-1' }],
      ['GET', '/watcher/webhook-secret', null],
      ['POST', '/watcher/webhook-secret:rotate', null],
    ]);
  });

  test('gets an error, not silence, for a listener that does not exist', async ({ api, program }) => {
    api.on('DELETE /watcher/listeners/missing', { status: 404, json: { error: 'listener not found' } });

    const run = await program(`
from notamify_sdk import APIError, NotamifyClient

try:
    NotamifyClient().delete_listener("missing")
except APIError as error:
    print(error.status, error.message, error.payload)
`);

    expect(run.stdout).toBe("404 listener not found {'error': 'listener not found'}\n");
  });
});

test.describe('a Python program that reads NOTAMs', () => {
  test('sends lists, flags and affected-element filters the way the API reads them', async ({ api, program }) => {
    api.on('GET /api/notams', page(notam('n-active')));

    const run = await program(`
from notamify_sdk import NotamifyClient

result = NotamifyClient().get_active_notams({
    "location": ["KJFK", "KLAX"],
    "always_include_est": True,
    "affected_element": [{"effect": "closed", "type": "runway"}],
})
print([n.id for n in result.notams], result.total_count)
`);

    expect(run.stdout).toBe("['n-active'] 1\n");
    expect(api.requests('GET /api/notams')[0]?.query).toEqual({
      location: ['KJFK', 'KLAX'],
      always_include_est: ['true'],
      affected_element: ['effect:CLOSED,type:RUNWAY'],
    });
  });

  test('can give times as datetime objects', async ({ api, program }) => {
    api.on('GET /api/notams', page(notam('n-datetime')));

    const run = await program(`
from datetime import datetime, timezone
from notamify_sdk import NotamifyClient

result = NotamifyClient().get_active_notams({"starts_at": datetime(2026, 2, 25, 10, tzinfo=timezone.utc)})
print([n.id for n in result.notams])
`);

    expect(run.stdout).toBe("['n-datetime']\n");
    expect(api.requests('GET /api/notams')[0]?.query).toEqual({ starts_at: ['2026-02-25T10:00:00Z'] });
  });

  test('reads raw, nearby and archived NOTAMs from their own addresses', async ({ api, program }) => {
    api.on('GET /api/notams/raw', page(notam('n-raw')));
    api.on('GET /api/notams/nearby', page(notam('n-nearby')));
    api.on('GET /api/notams/archive', page(notam('n-archive')));

    const run = await program(`
from notamify_sdk import NotamifyClient

client = NotamifyClient()
for result in (
    client.get_raw_notams({"location": ["KJFK"]}),
    client.get_nearby_notams({"lat": 50.1, "lon": 20.2}),
    client.get_historical_notams({"valid_at": "2026-02-20"}),
):
    print(result.notams[0].id)
`);

    expect(run.stdout).toBe('n-raw\nn-nearby\nn-archive\n');
    expect(api.requests().map(({ path, query }) => [path, query])).toEqual([
      ['/api/notams/raw', { location: ['KJFK'] }],
      ['/api/notams/nearby', { lat: ['50.1'], lon: ['20.2'] }],
      ['/api/notams/archive', { valid_at: ['2026-02-20'] }],
    ]);
  });

  test('requests a flight briefing and reads its critical restrictions', async ({ api, program }) => {
    const times = { created_at: '2026-02-25T10:00:00Z', updated_at: '2026-02-25T10:01:00Z' };
    api.on('POST /api/notams/briefing', {
      status: 201,
      json: { uuid: 'job-1', status: 'pending', message: 'Briefing generation started', status_url: '/api/v2/notams/briefing/job-1', ...times },
    });
    api.on('GET /api/notams/briefing/job-1', {
      json: {
        uuid: 'job-1',
        status: 'completed',
        ...times,
        response: {
          locations: [{ ...FLIGHT_LOCATION, always_include_est: true }],
          briefing: {
            text: 'Briefing text',
            critical_operational_restrictions: [{ location_code: 'KJFK', location_role: 'origin', items: ['Runway 04L/22R unavailable'] }],
          },
        },
      },
    });

    const run = await program(`
import json
from notamify_sdk import NotamifyClient

client = NotamifyClient()
job = client.create_async_briefing({
    "locations": [{"location": "KJFK", "type": "origin", "starts_at": "2026-02-25T10:00:00Z", "ends_at": "2026-02-25T12:00:00Z"}],
    "aircraft_type": "A320",
})
print(json.dumps([job.uuid, job.status.value, job.message]))
done = client.get_async_briefing_status(job.uuid)
(restriction,) = done.response.briefing.critical_operational_restrictions
print(json.dumps([done.status.value, done.response.briefing.text, restriction.location_code, restriction.location_role.value, restriction.items]))
`);

    expect(run.stdout.trimEnd().split('\n').map((line) => JSON.parse(line))).toEqual([
      ['job-1', 'pending', 'Briefing generation started'],
      ['completed', 'Briefing text', 'KJFK', 'origin', ['Runway 04L/22R unavailable']],
    ]);
    expect(api.requests('POST /api/notams/briefing')[0]?.body).toEqual({
      locations: [{ ...FLIGHT_LOCATION, always_include_est: true }],
      aircraft_type: 'A320',
    });
  });

  test('gets one NOTAM rated for a flight', async ({ api, program }) => {
    api.on('POST /api/notams/prioritisation', {
      json: {
        notams: [{ notam: notam('n-priority'), priority: 'HIGH', explanation: 'Affects destination runway', considerations: ['Runway unavailable'] }],
        total_count: 1,
        page: 1,
        per_page: 30,
      },
    });

    const run = await program(`
import json
from notamify_sdk import NotamifyClient

(rated,) = NotamifyClient().prioritize_notam({
    "notam_id": "n-priority",
    "locations": [{"location": "KJFK", "type": "origin", "starts_at": "2026-02-25T10:00:00Z", "ends_at": "2026-02-25T12:00:00Z"}],
}).notams
print(json.dumps([rated.notam.id, rated.priority.value, rated.explanation, rated.considerations]))
`);

    expect(JSON.parse(run.stdout)).toEqual(['n-priority', 'HIGH', 'Affects destination runway', ['Runway unavailable']]);
    expect(api.requests('POST /api/notams/prioritisation')[0]?.body).toEqual({
      notam_id: 'n-priority',
      locations: [{ ...FLIGHT_LOCATION, always_include_est: true }],
    });
  });

  test('waits longer for an answer it pays for than for a list', async ({ api, program }) => {
    const delayMs = 1_500;
    api.on('GET /api/notams', { delayMs, ...page() });
    api.on('GET /api/notams/briefing/simple', { delayMs, json: { location: 'KJFK', summary: 'RWY 04L/22R is closed.', notam_ids: [] } });
    api.on('POST /api/notams/briefing', { delayMs, status: 201, json: { uuid: 'job-1', status: 'pending' } });
    api.on('POST /api/notams/prioritisation', { delayMs, ...page({ notam: notam('n-1'), priority: 'HIGH', explanation: 'Closed runway' }) });

    const run = await program(`
from concurrent.futures import ThreadPoolExecutor
from notamify_sdk import APIError, NotamifyClient

client = NotamifyClient(timeout=0.5)
flight = {"locations": [{"location": "KJFK", "type": "origin", "starts_at": "2026-02-25T10:00:00Z", "ends_at": "2026-02-25T12:00:00Z"}]}

def ends(call):
    try:
        return call() and "answered"
    except APIError as error:
        return f"failed {error.status}"

with ThreadPoolExecutor() as pool:
    print(*pool.map(ends, (
        lambda: client.get_active_notams({"location": ["KJFK"]}),
        lambda: client.generate_airport_briefing({"location": "KJFK"}),
        lambda: client.create_async_briefing(flight),
        lambda: client.prioritize_notam({**flight, "notam_id": "n-1"}),
    )), sep="\\n")
print(NotamifyClient().timeout, NotamifyClient().generation_timeout)
`);

    expect(run).toEqual({ code: 0, signal: null, stdout: 'failed 0\nanswered\nanswered\nanswered\n10.0 120.0\n', stderr: '' });
  });
});
