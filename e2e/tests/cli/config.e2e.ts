import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect } from 'e2e';
import { page } from '../../support/notams.ts';
import { test } from './fixtures.ts';

/** Leaves out the key and the addresses, so that only a config file can give them. */
const NOTHING_SET = { NOTAMIFY_TOKEN: undefined, NOTAMIFY_API_BASE_URL: undefined, NOTAMIFY_WATCHER_BASE_URL: undefined };

async function writeConfig(file: string, config: Record<string, string>): Promise<string> {
  const text = JSON.stringify(config);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
  return text;
}

test.describe('the key and the server addresses', () => {
  test("are Notamify's own addresses, and no key, when nothing is set", async ({ api, notamify }) => {
    const env = { ...NOTHING_SET, NOTAMIFY_MCP_URL: undefined };

    // A dry run prints the request and sends nothing.
    const notams = await notamify(['notams', 'active', 'EPWA', '--dry-run'], { env });
    const listeners = await notamify(['watcher', 'listeners', 'list', '--dry-run'], { env });
    const status = await notamify(['auth', 'status'], { env });

    expect([notams.code, listeners.code, status.code]).toEqual([0, 0, 3]);
    expect(JSON.parse(notams.stdout)).toMatchObject({
      authenticated: false,
      request: { method: 'GET', url: 'https://api.notamify.com/api/v2/notams?location=EPWA&page=1&per_page=30' },
    });
    expect(JSON.parse(listeners.stdout).request).toEqual({ method: 'GET', url: 'https://watcher.notamify.com/listeners' });
    expect(JSON.parse(status.stdout)).toMatchObject({ authenticated: false, api_key: null, mcp_url: 'https://mcp.notamify.com/mcp' });
    expect(api.requests()).toEqual([]);
  });

  test('come from the config file when the environment has none', async ({ api, notamify, workdir }) => {
    const file = join(workdir, '.config/notamify/config.json');
    await writeConfig(file, { api_base_url: `${api.url}/file-api`, watcher_base_url: `${api.url}/file-watcher`, token: 'key-from-the-file' });
    api.on('GET /file-api/notams', page());
    api.on('GET /file-watcher/listeners', { json: { listeners: [] } });

    const notams = await notamify(['notams', 'active', 'EPWA'], { env: NOTHING_SET });
    const listeners = await notamify(['watcher', 'listeners', 'list'], { env: NOTHING_SET });
    const status = await notamify(['auth', 'status'], { env: NOTHING_SET });

    expect([notams.code, listeners.code, status.code]).toEqual([0, 0, 0]);
    expect(api.requests().map(({ path, headers }) => [path, headers.authorization])).toEqual([
      ['/file-api/notams', 'Bearer key-from-the-file'],
      ['/file-watcher/listeners', 'Bearer key-from-the-file'],
    ]);
    expect(JSON.parse(status.stdout)).toMatchObject({
      authenticated: true,
      api_key: { source: 'config', token: 'key-fro…file' },
      config_path: file,
      api_base_url: `${api.url}/file-api`,
      watcher_base_url: `${api.url}/file-watcher`,
    });
  });

  test('come from the environment first, which leaves the file as it was', async ({ api, notamify, workdir }) => {
    const file = join(workdir, 'my-config.json');
    const before = await writeConfig(file, { api_base_url: `${api.url}/file-api`, watcher_base_url: `${api.url}/file-watcher`, token: 'key-from-the-file' });
    api.on('GET /env-api/notams', page());
    api.on('GET /env-watcher/listeners', { json: { listeners: [] } });
    const env = {
      NOTAMIFY_CONFIG_FILE: file,
      NOTAMIFY_TOKEN: 'key-from-the-environment',
      NOTAMIFY_API_BASE_URL: `${api.url}/env-api`,
      NOTAMIFY_WATCHER_BASE_URL: `${api.url}/env-watcher`,
    };

    const notams = await notamify(['notams', 'active', 'EPWA'], { env });
    const listeners = await notamify(['watcher', 'listeners', 'list'], { env });

    expect([notams.code, listeners.code]).toEqual([0, 0]);
    expect(api.requests().map(({ path, headers }) => [path, headers.authorization])).toEqual([
      ['/env-api/notams', 'Bearer key-from-the-environment'],
      ['/env-watcher/listeners', 'Bearer key-from-the-environment'],
    ]);
    expect(await readFile(file, 'utf8')).toBe(before);
  });

  test('can be saved and loaded by a program, in a file older versions can read', async ({ api, program, workdir }) => {
    const file = join(workdir, 'saved/config.json');
    const saved = await program(
      `
import json, os
from pathlib import Path
from notamify_sdk import ConfigStore, SDKConfig

store = ConfigStore(Path(os.environ["CONFIG"]))
store.save(SDKConfig(api_base_url="https://api.example.test/v2", watcher_base_url="https://watcher.example.test", token="saved-key"))
loaded = store.load()
print(json.dumps([loaded.api_base_url, loaded.watcher_base_url, loaded.token]))
`,
      { env: { ...NOTHING_SET, CONFIG: file } },
    );

    expect(JSON.parse(saved.stdout)).toEqual(['https://api.example.test/v2', 'https://watcher.example.test', 'saved-key']);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      api_base_url: 'https://api.example.test/v2',
      watcher_base_url: 'https://watcher.example.test',
      base_url: 'https://watcher.example.test',
      token: 'saved-key',
    });
    expect(api.requests()).toEqual([]);
  });
});

test.describe('the older variable and file names', () => {
  test('still work: the config file variable, base_url in it and the key variable', async ({ api, notamify, program, workdir }) => {
    const file = join(workdir, 'watcher.json');
    await writeConfig(file, { base_url: `${api.url}/old-watcher`, token: 'old-file-key' });
    api.on('GET /old-watcher/listeners', { json: { listeners: [] } });
    const env = { ...NOTHING_SET, NOTAMIFY_WATCHER_CONFIG_FILE: file };

    const fromFile = await notamify(['watcher', 'listeners', 'list'], { env });
    const fromEnvironment = await notamify(['watcher', 'listeners', 'list'], { env: { ...env, NOTAMIFY_WATCHER_TOKEN: 'old-environment-key' } });
    const loaded = await program('from notamify_sdk import ConfigStore\nprint(ConfigStore().path)\nprint(ConfigStore().load().base_url)\n', { env });

    expect([fromFile.code, fromEnvironment.code]).toEqual([0, 0]);
    expect(api.requests().map(({ path, headers }) => [path, headers.authorization])).toEqual([
      ['/old-watcher/listeners', 'Bearer old-file-key'],
      ['/old-watcher/listeners', 'Bearer old-environment-key'],
    ]);
    expect(loaded.stdout).toBe(`${file}\n${api.url}/old-watcher\n`);
  });

  test('still work: the config file in the old folder', async ({ api, notamify, workdir }) => {
    await writeConfig(join(workdir, '.config/notamify-watcher/config.json'), { base_url: `${api.url}/old-watcher`, token: 'old-file-key' });
    api.on('GET /old-watcher/listeners', { json: { listeners: [] } });

    const listeners = await notamify(['watcher', 'listeners', 'list'], { env: NOTHING_SET });

    expect(listeners.code).toBe(0);
    expect(api.requests().map(({ headers }) => headers.authorization)).toEqual(['Bearer old-file-key']);
  });
});
