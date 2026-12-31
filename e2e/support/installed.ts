import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const repo = join(import.meta.dirname, '../..');

const version = process.env.E2E_PYTHON ?? '3.13';
const bin = join(import.meta.dirname, '../.venvs', version, 'bin');
if (!existsSync(join(bin, 'notamify'))) {
  throw new Error(`the wheels are not installed for Python ${version}. Run \`make e2e PYTHON=${version}\` from the repository root`);
}

/** The clean environment that install.sh put the built wheels in. */
export const python = { version, executable: join(bin, 'python'), notamify: join(bin, 'notamify') };

/** The version in pyproject.toml, which the wheels must carry. */
export const releaseVersion = /^version = "([^"]+)"$/m.exec(readFileSync(join(repo, 'pyproject.toml'), 'utf8'))?.[1] ?? '';
if (releaseVersion === '') throw new Error('no version in pyproject.toml');
