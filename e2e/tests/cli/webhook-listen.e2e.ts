import { createHmac } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'e2e';
import { notam } from '../../support/notams.ts';
import { freePort } from '../../support/process.ts';
import { test } from './fixtures.ts';

const SECRET = 'nmf_wh_test_secret';
const DELIVERY = JSON.stringify({ listener_id: 'l1', kind: 'interpretation', event_id: 'e1', sent_at: '2026-11-08T10:00:00Z', notam: notam('n1') });

/** Signs a delivery the way the Watcher API documents it: HMAC-SHA256 of "<seconds>.<body>". */
function signature(body: string, { secret = SECRET, age = 0 } = {}): string {
  const at = Math.floor(Date.now() / 1000) - age;
  return `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`;
}

async function deliver(url: string, body: string, header?: string): Promise<number> {
  const response = await fetch(url, { method: 'POST', body, headers: header === undefined ? {} : { 'x-notamify-signature': header } });
  return response.status;
}

/** Puts a cloudflared in PATH that prints `lines` and then does what `then` says. */
async function fakeCloudflared(workdir: string, lines: readonly string[], then: string): Promise<{ env: Record<string, string>; file: (name: string) => string }> {
  const bin = join(workdir, 'bin');
  await mkdir(bin);
  // Written like the real program's output, which goes to stderr.
  const output = lines.map((line) => `echo '2026-11-08T10:00:00Z INF ${line}' >&2`).join('\n');
  await writeFile(join(bin, 'cloudflared'), `#!/bin/sh\necho "$@" > '${workdir}/arguments'\n${output}\n${then}\n`);
  await chmod(join(bin, 'cloudflared'), 0o755);
  return { env: { PATH: bin, NOTAMIFY_WEBHOOK_SECRET: SECRET }, file: (name) => join(workdir, name) };
}
const untilStopped = (workdir: string) => `trap "echo yes > '${workdir}/stopped'; exit 0" TERM\nwhile :; do /bin/sleep 0.05; done`;

test.describe('notamify webhook listen', () => {
  test('prints a signed delivery', async ({ startNotamify }) => {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}/webhooks/notamify`;
    const listener = startNotamify(['webhook', 'listen', '--port', String(port), '--count', '1'], { env: { NOTAMIFY_WEBHOOK_SECRET: SECRET } });
    await expect.poll(listener.stdout).toContain('\n');

    const status = await deliver(url, DELIVERY, signature(DELIVERY));
    const ended = await listener.result;

    expect(status).toBe(202);
    expect({ code: ended.code, stderr: ended.stderr }).toEqual({ code: 0, stderr: '' });
    expect(ended.stdout.trimEnd().split('\n').map((line) => JSON.parse(line))).toEqual([
      { type: 'ready', local_url: url, public_url: null, signature_required: true },
      {
        type: 'delivery',
        signature_verified: true,
        kind: 'interpretation',
        event_id: 'e1',
        listener_id: 'l1',
        valid_payload: true,
        body: JSON.parse(DELIVERY),
      },
    ]);
  });

  test('says in text which delivery is signed, and which NOTAM a replacement changes', async ({ startNotamify }) => {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}/webhooks/notamify`;
    const args = ['webhook', 'listen', '--port', String(port), '--count', '2', '--allow-unsigned', '--output', 'text'];
    const listener = startNotamify(args, { env: { NOTAMIFY_WEBHOOK_SECRET: SECRET } });
    await expect.poll(listener.stdout).toContain('Press Ctrl-C to stop.\n');
    const replacement = JSON.stringify({ ...JSON.parse(DELIVERY), kind: 'lifecycle', change: { changed_notam_id: 'n0', notam_type: 'R' } });

    const statuses = [await deliver(url, DELIVERY), await deliver(url, replacement, signature(replacement))];
    const ended = await listener.result;

    expect(statuses).toEqual([202, 202]);
    expect(ended.stdout.replaceAll(/^\d{4}-\d\d-\d\d \d\d:\d\dZ/gm, '<now>').trimEnd().split('\n')).toEqual([
      `Listening on ${url}`,
      'Press Ctrl-C to stop.',
      '<now>  interpretation  A1234/26  EPWA  [UNSIGNED]',
      '<now>  lifecycle  A1234/26  EPWA  [verified]  changes n0',
    ]);
  });

  test('refuses deliveries that are unsigned, forged, changed or old, and does not print them', async ({ startNotamify }) => {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}/webhooks/notamify`;
    const listener = startNotamify(['webhook', 'listen', '--port', String(port), '--count', '1'], { env: { NOTAMIFY_WEBHOOK_SECRET: SECRET } });
    await expect.poll(listener.stdout).toContain('\n');

    const refused = [
      await deliver(url, DELIVERY),
      await deliver(url, DELIVERY, signature(DELIVERY, { secret: 'another secret' })),
      await deliver(url, DELIVERY.replace('CLSD', 'OPEN'), signature(DELIVERY)),
      await deliver(url, DELIVERY, signature(DELIVERY, { age: 700 })),
    ];
    const genuine = DELIVERY.replace('"e1"', '"e2"');
    const accepted = await deliver(url, genuine, signature(genuine));
    const ended = await listener.result;

    expect(refused).toEqual([401, 401, 401, 401]);
    expect(accepted).toBe(202);
    expect(ended.stdout.trimEnd().split('\n').map((line) => JSON.parse(line).event_id)).toEqual([undefined, 'e2']);
  });

  test('prints the public address of its tunnel, and stops the tunnel on Ctrl-C', async ({ startNotamify, workdir }) => {
    const port = await freePort();
    const cloudflared = await fakeCloudflared(
      workdir,
      [
        'Requesting new quick Tunnel on trycloudflare.com...',
        '|  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |',
        '|  https://brown-fox-9.trycloudflare.com                                                     |',
      ],
      untilStopped(workdir),
    );
    const listener = startNotamify(['webhook', 'listen', '--port', String(port), '--tunnel'], { env: cloudflared.env });
    await expect.poll(listener.stdout).toContain('\n');

    listener.kill('SIGINT');
    const ended = await listener.result;

    expect(JSON.parse(ended.stdout)).toEqual({
      type: 'ready',
      local_url: `http://127.0.0.1:${port}/webhooks/notamify`,
      public_url: 'https://brown-fox-9.trycloudflare.com/webhooks/notamify',
      signature_required: true,
    });
    expect({ code: ended.code, stderr: ended.stderr }).toEqual({ code: 130, stderr: '' });
    expect(await readFile(cloudflared.file('arguments'), 'utf8')).toBe(`tunnel --url http://127.0.0.1:${port}\n`);
    expect(await readFile(cloudflared.file('stopped'), 'utf8')).toBe('yes\n');
  });

  test('never takes an address that only looks like a tunnel for its own', async ({ startNotamify, workdir }) => {
    const cloudflared = await fakeCloudflared(
      workdir,
      ['Visit https://eviltrycloudflare.com', 'Visit https://brown-fox-9.trycloudflare.com'],
      untilStopped(workdir),
    );
    const listener = startNotamify(['webhook', 'listen', '--port', String(await freePort()), '--tunnel'], { env: cloudflared.env });

    await expect.poll(listener.stdout).toContain('\n');

    expect(JSON.parse(listener.stdout()).public_url).toBe('https://brown-fox-9.trycloudflare.com/webhooks/notamify');
  });

  test('says so when cloudflared is not installed', async ({ notamify, workdir }) => {
    const run = await notamify(['webhook', 'listen', '--port', String(await freePort()), '--tunnel'], {
      env: { PATH: join(workdir, 'empty'), NOTAMIFY_WEBHOOK_SECRET: SECRET },
    });

    expect({ code: run.code, stdout: run.stdout }).toEqual({ code: 1, stdout: '' });
    expect(JSON.parse(run.stderr).error).toMatchObject({ code: 'tunnel_failed', message: 'cloudflared executable not found in PATH' });
  });

  test('says so when cloudflared ends without an address', async ({ notamify, workdir }) => {
    const cloudflared = await fakeCloudflared(workdir, ['failed to request quick Tunnel'], 'exit 1');

    const run = await notamify(['webhook', 'listen', '--port', String(await freePort()), '--tunnel'], { env: cloudflared.env });

    expect({ code: run.code, stdout: run.stdout }).toEqual({ code: 1, stdout: '' });
    expect(JSON.parse(run.stderr).error).toMatchObject({
      code: 'tunnel_failed',
      message: 'cloudflared exited before tunnel URL became available',
    });
  });
});
