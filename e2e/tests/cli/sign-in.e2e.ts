import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'e2e';
import { python } from '../../support/installed.ts';
import { notam, page } from '../../support/notams.ts';
import { start, type Running } from '../../support/process.ts';
import { test } from './fixtures.ts';

const KEY = 'nmf_0123456789_secret_key';

/** The sign-in and MCP server, with the result of each tool. */
const accountServer = (results: Record<string, unknown>, cwd: string): Running =>
  start(python.executable, [join(import.meta.dirname, '../../support/account-server.py'), JSON.stringify(results)], { cwd });

test.describe('signing in', () => {
  test('with a Notamify account: approve in the browser, read NOTAMs, sign out', async ({ notamify, startNotamify, workdir }) => {
    const found = { ...(page(notam('n-1')).json as object), mcp_billing: { credits_used: 1, pricing_mode: 'promotion' } };
    const server = accountServer({ search_active_notams: found }, workdir);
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

  test('with a Notamify account: an answer without its NOTAMs is an error, never an empty list', async ({ notamify, startNotamify, workdir }) => {
    const server = accountServer(
      {
        search_active_notams: {},
        search_nearby_notams: { error: 'quota' },
        search_archived_notams: { total_count: 45, page: 1, per_page: 30 },
        search_recently_expired_notams: { notams: [], page: 1, per_page: 30 },
        generate_airport_briefing: { location: 'EPWA' },
      },
      workdir,
    );
    try {
      await expect.poll(server.stdout).toContain('\n');
      const env = { NOTAMIFY_TOKEN: undefined, NOTAMIFY_MCP_URL: `${server.stdout().trim()}/mcp` };
      const login = startNotamify(['auth', 'login', '--no-browser'], { env });
      await expect.poll(login.stderr).toContain('\n');
      await fetch(JSON.parse(login.stderr()).url);
      expect((await login.result).code).toBe(0);

      const commands: { args: string[]; missing: string }[] = [
        { args: ['notams', 'active', 'EPWA'], missing: 'notams, total_count' },
        { args: ['affected', 'EPWA'], missing: 'notams, total_count' },
        { args: ['notams', 'nearby', '--lat', '52.1', '--lon', '20.9'], missing: 'notams, total_count' },
        { args: ['notams', 'archive', 'EPWA', '--date', '2026-02-20'], missing: 'notams' },
        { args: ['notams', 'expired', 'EPWA'], missing: 'total_count' },
        { args: ['briefing', 'airport', 'EPWA', '--yes'], missing: 'summary' },
      ];
      const json = await Promise.all(commands.map(({ args }) => notamify(args, { env })));
      const text = await Promise.all(commands.map(({ args }) => notamify([...args, '--output', 'text'], { env })));

      expect(json.map(({ code, stdout, stderr }) => ({ code, stdout, error: JSON.parse(stderr).error }))).toMatchObject(
        commands.map(({ missing }) => ({ code: 1, stdout: '', error: { code: 'invalid_response', message: `unexpected response from Notamify: missing fields: ${missing}` } })),
      );
      expect(text.map(({ code, stdout, stderr }) => ({ code, stdout, stderr: stderr.split('\n')[0] }))).toEqual(
        commands.map(({ missing }) => ({ code: 1, stdout: '', stderr: `error: unexpected response from Notamify: missing fields: ${missing}` })),
      );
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
