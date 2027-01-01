import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect } from 'e2e';
import { python, releaseVersion, repo } from '../../support/installed.ts';
import { test } from './fixtures.ts';

test.describe('the installed packages', () => {
  test('are the built wheels, on the Python version under test', async ({ notamify, program }) => {
    const version = await notamify(['--version']);
    const run = await program(`
import json, sys
from importlib.metadata import version
import notamify_sdk, notamify_watcher_sdk

print(json.dumps({
    "python": f"{sys.version_info.major}.{sys.version_info.minor}",
    "versions": [version("notamify-sdk"), version("notamify")],
    "files": [notamify_sdk.__file__, notamify_watcher_sdk.__file__],
}))
`);

    expect(version).toEqual({ code: 0, signal: null, stdout: `notamify ${releaseVersion}\n`, stderr: '' });
    const site = join(dirname(python.executable), `../lib/python${python.version}/site-packages`);
    expect(JSON.parse(run.stdout)).toEqual({
      python: python.version,
      versions: [releaseVersion, releaseVersion],
      files: [join(site, 'notamify_sdk/__init__.py'), join(site, 'notamify_watcher_sdk/__init__.py')],
    });
  });

  test('include the agent skill, which is a data file', async ({ notamify, workdir }) => {
    const skill = await readFile(join(repo, 'notamify_sdk/cli/SKILL.md'), 'utf8');

    const installed = await notamify(['skill', 'install', '--dir', join(workdir, 'skills')]);

    expect(installed.code).toBe(0);
    expect(await readFile(join(workdir, 'skills/notamify/SKILL.md'), 'utf8')).toBe(skill);
  });

  test('cannot reach an outside host while under test', async ({ api, program }) => {
    const run = await program(`
from notamify_sdk import APIError, NotamifyClient

try:
    NotamifyClient(token="t", api_base_url="https://made-up.example.test").get_active_notams()
except APIError as error:
    print(error)
`);

    expect(run.stdout).toBe('APIError(status=0, message=Tunnel connection failed: 403 Forbidden)\n');
    expect(api.takeBlockedHosts()).toEqual(['made-up.example.test:443']);
  });
});
