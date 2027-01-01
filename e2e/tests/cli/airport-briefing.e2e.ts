import { expect } from 'e2e';
import { DISCLAIMER } from '../../support/notams.ts';
import { test } from './fixtures.ts';

test.describe('notamify briefing airport', () => {
  test('prints the summary and the NOTAMs it is based on', async ({ api, notamify }) => {
    const briefing = { location: 'EPWA', summary: 'RWY 11/29 is closed.\nTWY A is open.', notam_ids: ['n-1', 'n-2'] };
    api.on('GET /api/notams/briefing/simple', { json: briefing });

    const text = await notamify(['briefing', 'airport', 'epwa', '--yes', '--output', 'text']);
    const json = await notamify(['briefing', 'airport', 'epwa', '--yes']);

    expect(text.stdout).toBe(['RWY 11/29 is closed.', 'TWY A is open.', '', 'NOTAMs: n-1, n-2', '~2 credit(s).', '', DISCLAIMER, ''].join('\n'));
    expect(JSON.parse(json.stdout).briefing).toEqual(briefing);
    expect(api.requests().map(({ query }) => query)).toEqual([{ location: ['EPWA'] }, { location: ['EPWA'] }]);
  });
});
