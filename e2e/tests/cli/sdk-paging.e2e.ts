import { expect } from 'e2e';
import type { Reply } from '../../support/fake-api.ts';
import { notam, paged } from '../../support/notams.ts';
import { test } from './fixtures.ts';

const FIVE = ['n-1', 'n-2', 'n-3', 'n-4', 'n-5'].map((id) => notam(id));
const down: Reply = { status: 503, json: { error: 'unavailable' } };

/** Prints one line per NOTAM, then how the program ended. */
const READ_ALL = `
from pydantic import ValidationError
from notamify_sdk import APIError, NotamifyClient

client = NotamifyClient(timeout=1)
assert client.notams is client.notams
try:
    for notam in client.notams.active({"location": ["EGLL"]}, per_page=2):
        print(notam.id)
    print("complete")
except (APIError, ValidationError) as error:
    print("failed", type(error).__name__, getattr(error, "status", None))
`;

test.describe('a Python program that reads NOTAMs page by page', () => {
  test('gets every NOTAM of every page', async ({ api, program }) => {
    api.on('GET /api/notams', paged(FIVE));

    const run = await program(READ_ALL);

    expect(run).toEqual({ code: 0, signal: null, stdout: 'n-1\nn-2\nn-3\nn-4\nn-5\ncomplete\n', stderr: '' });
    expect(api.requests().map(({ query }) => query)).toEqual([
      { location: ['EGLL'], page: ['1'], per_page: ['2'] },
      { location: ['EGLL'], page: ['2'], per_page: ['2'] },
      { location: ['EGLL'], page: ['3'], per_page: ['2'] },
    ]);
  });

  test('does not stop at a page that a filter left empty', async ({ api, program }) => {
    // The API filters by category after paging, and total_count is the count before that.
    api.on('GET /api/notams', ({ query }) => {
      const page = Number(query.page?.[0]);
      return { json: { notams: page === 2 ? [] : [notam(`n-${page}`)], total_count: 75, page, per_page: 30 } };
    });

    const run = await program(`
from notamify_sdk import NotamifyClient

for notam in NotamifyClient().notams.active({"location": ["EGLL"], "category": ["AERODROME"]}, per_page=30):
    print(notam.id)
`);

    expect(run.stdout).toBe('n-1\nn-3\n');
  });

  test('gets each kind of list from its own address', async ({ api, program }) => {
    const addresses = ['notams', 'notams/raw', 'notams/nearby', 'notams/archive', 'notams/recently-expired'].map((name) => `/api/${name}`);
    for (const address of addresses) api.on(`GET ${address}`, paged([1, 2, 3].map((number) => notam(`${address} ${number}`))));

    const run = await program(`
from notamify_sdk import NotamifyClient

notams = NotamifyClient().notams
for pager in (
    notams.active({"location": ["EPWA"]}, per_page=2),
    notams.raw({"location": ["EPWA"]}, per_page=2),
    notams.nearby({"lat": 50.1, "lon": 20.2}, per_page=2),
    notams.historical({"valid_at": "2026-02-20"}, per_page=2),
    notams.recently_expired({"location": ["EPWA"]}, per_page=2),
):
    for notam in pager:
        print(notam.id)
`);

    expect({ code: run.code, stderr: run.stderr }).toEqual({ code: 0, stderr: '' });
    expect(run.stdout.trimEnd().split('\n')).toEqual(addresses.flatMap((address) => [1, 2, 3].map((number) => `${address} ${number}`)));
  });

  test('can stop after a number of pages and read the page details', async ({ api, program }) => {
    api.on('GET /api/notams', paged(FIVE));

    const run = await program(`
from notamify_sdk import NotamifyClient

for page in NotamifyClient().notams.active({"location": ["EGLL"]}, per_page=2, max_pages=2).pages:
    print(page.page, page.per_page, page.total_count, len(page.notams))
`);

    expect(run.stdout).toBe('1 2 5 2\n2 2 5 2\n');
    expect(api.requests()).toHaveLength(2);
  });

  test('starts at the page in its query, and keeps the query as it was', async ({ api, program }) => {
    api.on('GET /api/notams', paged(FIVE));

    const run = await program(`
from notamify_sdk import NotamifyClient

query = {"location": ["EGLL"], "page": 2, "per_page": 4}
print([n.id for n in NotamifyClient().notams.active(query, per_page=1, max_pages=2)])
print(query == {"location": ["EGLL"], "page": 2, "per_page": 4})
`);

    expect(run.stdout).toBe("['n-2', 'n-3']\nTrue\n");
    expect(api.requests().map(({ query }) => [query.page, query.per_page])).toEqual([[['2'], ['1']], [['3'], ['1']]]);
  });

  test('refuses page limits the API does not accept, before sending anything', async ({ api, program }) => {
    const run = await program(`
from pydantic import ValidationError
from notamify_sdk import NotamifyClient

client = NotamifyClient()
for call in (
    lambda: client.notams.active({"location": ["EGLL"]}, max_pages=0),
    lambda: client.notams.active({"location": ["EGLL"]}, per_page=0),
    lambda: client.notams.active({"location": ["EGLL"]}, per_page=31),
    lambda: client.get_active_notams({"location": ["EGLL"], "per_page": 31}),
):
    try:
        call()
        print("accepted")
    except ValidationError as error:
        print("ValidationError", error.errors()[0]["loc"])
    except ValueError as error:
        print("ValueError", error)
`);

    expect(run.stdout.trimEnd().split('\n')).toEqual([
      'ValueError max_pages must be >= 1',
      "ValidationError ('per_page',)",
      "ValidationError ('per_page',)",
      "ValidationError ('per_page',)",
    ]);
    expect(api.requests()).toEqual([]);
  });

  test('fails when a later page fails, instead of ending as if that was all', async ({ api, program }) => {
    api.on('GET /api/notams', (request) => (request.query.page?.[0] === '2' ? down : paged(FIVE)(request)));

    const run = await program(READ_ALL);

    expect(run.stdout).toBe('n-1\nn-2\nfailed APIError 503\n');
  });

  const failures: { name: string; reply: Reply; printed: string }[] = [
    { name: 'is down', reply: down, printed: 'failed APIError 503\n' },
    { name: 'does not answer in time', reply: { delayMs: 5_000, json: { notams: [], total_count: 0, page: 1, per_page: 2 } }, printed: 'failed APIError 0\n' },
    { name: 'drops the connection half way', reply: { cutOff: true, body: '{"notams": []' }, printed: 'failed APIError 0\n' },
    { name: 'answers with a web page', reply: { body: '<html>proxy</html>' }, printed: 'failed APIError 200\n' },
    { name: 'answers without a NOTAM list', reply: { json: { total_count: 45, page: 1, per_page: 30 } }, printed: 'failed ValidationError None\n' },
    { name: 'answers without a count', reply: { json: { notams: FIVE.slice(0, 2), page: 1, per_page: 2 } }, printed: 'failed ValidationError None\n' },
  ];
  test.for(failures)('gets an error, never a list that looks complete, when the API $name', async ({ reply, printed }, { api, program }) => {
    api.on('GET /api/notams', reply);

    const run = await program(READ_ALL);

    expect(run.stdout).toBe(printed);
  });
});
