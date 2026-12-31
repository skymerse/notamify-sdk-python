import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test as base } from 'e2e';
import { startFakeApi, type FakeApi } from '../../support/fake-api.ts';
import { python } from '../../support/installed.ts';
import { start, type Result, type RunOptions, type Running } from '../../support/process.ts';

type Options = Omit<RunOptions, 'cwd'>;

export const test = base.extend<{
  /** An empty folder of this test's own. It is also the program's HOME. */
  workdir: string;
  /** The Notamify API at /api and the Watcher API at /watcher. */
  api: FakeApi;
  /** What the programs get by default: a key, and every address on `api`. */
  env: Record<string, string>;
  /** Runs the installed `notamify` command to its end. */
  notamify: (args: readonly string[], options?: Options) => Promise<Result>;
  /** Starts the installed `notamify` command and leaves it running. */
  startNotamify: (args: readonly string[], options?: Options) => Running;
  /** Runs a customer's program: Python code that imports the installed package. */
  program: (code: string, options?: Options) => Promise<Result>;
}>({
  workdir: async ({}, use) => {
    const dir = await mkdtemp(join(tmpdir(), 'notamify-e2e-'));
    try {
      await use(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  api: async ({}, use) => {
    const api = await startFakeApi();
    try {
      await use(api);
      expect(api.unexpected(), 'requests the test gave no answer for').toEqual([]);
      expect(api.takeBlockedHosts(), 'outside hosts the program tried to reach').toEqual([]);
    } finally {
      await api.close();
    }
  },
  env: async ({ api }, use) => {
    await use({
      NOTAMIFY_TOKEN: 'test-key',
      NOTAMIFY_API_BASE_URL: `${api.url}/api`,
      NOTAMIFY_WATCHER_BASE_URL: `${api.url}/watcher`,
      NOTAMIFY_MCP_URL: `${api.url}/mcp`,
      HTTP_PROXY: api.url,
      HTTPS_PROXY: api.url,
      NO_PROXY: '127.0.0.1,localhost',
    });
  },
  startNotamify: async ({ workdir, env }, use) => {
    const started: Running[] = [];
    try {
      await use((args, options = {}) => {
        const running = start(python.notamify, args, { cwd: workdir, ...options, env: { ...env, ...options.env } });
        started.push(running);
        return running;
      });
    } finally {
      for (const running of started) running.stop();
    }
  },
  notamify: async ({ startNotamify }, use) => {
    await use((args, options) => base.step(`notamify ${args.join(' ')}`, () => startNotamify(args, options).result));
  },
  program: async ({ workdir, env }, use) => {
    await use(async (code, options = {}) => {
      const file = join(workdir, 'program.py');
      await writeFile(file, code);
      return base.step('python program.py', () =>
        start(python.executable, [file], { cwd: workdir, ...options, env: { ...env, ...options.env } }).result);
    });
  },
});
