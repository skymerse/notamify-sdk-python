import { defineConfig } from 'e2e';
import { python } from './support/installed.ts';

export default defineConfig({
  projectId: 'notamify-sdk-python',
  tests: 'tests/cli/**/*.e2e.ts',
  output: `.e2e/python-${python.version}`,
  targets: [{ name: 'cli', platform: 'cli' }], // no engine, no browser
  timeout: 30_000,
  retries: 0,
  fullyParallel: true,
  reporters: ['list', 'junit'],
});
