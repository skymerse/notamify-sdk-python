import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'e2e';
import { python } from '../../support/installed.ts';
import { notam, page } from '../../support/notams.ts';
import { start } from '../../support/process.ts';
import { test } from './fixtures.ts';

const KEY = 'nmf_0123456789_secret_key';

test.describe('signing in', () => {
  test('with a Notamify account: approve in the browser, read NOTAMs, sign out', async ({ notamify, startNotamify, workdir }) => {
    const found = { ...(page(notam('n-1')).json as object), mcp_billing: { credits_used: 1, pricing_mode: 'promotion' } };
    const server = start(python.executable, [join(import.meta.dirname, '../../support/account-server.py'), JSON.stringify({ search_active_notams: found })], { cwd: workdir });
    try {
      await expect.poll(server.stdout).toContain('\n');
      const base = server.stdout().trim();
      const env = { NOTAMIFY_TOKEN: undefined, NOTAMIFY_MCP_URL: `${base}/mcp` };

      const login = startNotamify(['auth', 'login', '--no-browser'], { env });
      await expect.poll(login.stderr).toContain('\n');
      const browser = await fetch(JSON.parse(login.stderr()).url); // follows the approval back to the command
      const signedIn = await login.result;
      const notams = await notamify(['notams', 'active', 'EPWA'], { env });
      const logout = await notamify(['auth', 'logout'], { env });
      const after = await notamify(['notams', 'active', 'EPWA'], { env });

      expect(browser.status).toBe(200);
      expect({ code: signedIn.code, ...JSON.parse(signedIn.stdout) }).toMatchObject({ code: 0, signed_in: true, verified: true, scopes: ['notams:read', 'briefings:write'] });
      expect({ code: notams.code, ...JSON.parse(notams.stdout) }).toMatchObject({ code: 0, notams: [{ id: 'n-1' }], complete: true, auth: 'account', credits_charged: 1 });
      expect(await (await fetch(`${base}/calls`)).json()).toEqual([['search_active_notams', { locations: ['EPWA'], page: 1, per_page: 30 }]]);
      expect({ code: logout.code, ...JSON.parse(logout.stdout) }).toMatchObject({ code: 0, account_signed_out: true, account_revoked: true });
      expect(await (await fetch(`${base}/revoked`)).json()).toBe(1);
      expect({ code: after.code, stdout: after.stdout }).toEqual({ code: 3, stdout: '' });
      expect(JSON.parse(after.stderr).error.code).toBe('auth_missing');
    } finally {
      server.stop();
    }
  });

  test('with an API key: store it, use it, remove it, and never show it', async ({ api, notamify, workdir }) => {
    api.on('GET /api/notams', page());
    const env = { NOTAMIFY_TOKEN: undefined };
    const file = join(workdir, '.config/notamify/config.json');

    const login = await notamify(['auth', 'login', '--token-stdin'], { env, stdin: `${KEY}\n` });
    const mode = (await stat(file)).mode & 0o777;
    const stored = JSON.parse(await readFile(file, 'utf8')).token;
    const status = await notamify(['auth', 'status'], { env });
    const notams = await notamify(['notams', 'active', 'EPWA'], { env });
    const logout = await notamify(['auth', 'logout', '--api-key'], { env });
    const after = await notamify(['notams', 'active', 'EPWA'], { env });

    expect([login, status, notams, logout, after].map(({ code }) => code)).toEqual([0, 0, 0, 0, 3]);
    expect({ stored, mode }).toEqual({ stored: KEY, mode: 0o600 });
    expect(api.requests().map(({ headers }) => headers.authorization)).toEqual([`Bearer ${KEY}`]);
    expect([login, status, notams, logout, after].map(({ stdout, stderr }) => stdout + stderr).join('')).not.toContain(KEY);
    expect(JSON.parse(await readFile(file, 'utf8')).token).toBe('');
  });
});
