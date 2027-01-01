import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';

/** Variables for a program. `undefined` leaves one out. */
export type Env = Record<string, string | undefined>;

/**
 * The environment a program under test gets. Nothing is inherited except PATH
 * and the locale, so a developer's or CI job's secrets never reach it and a
 * missing variable fails the same way on every machine.
 */
function cleanEnv(home: string, extra: Env = {}): Env {
  return { PATH: process.env.PATH ?? '', LANG: 'C.UTF-8', TZ: 'UTC', HOME: home, TMPDIR: home, ...extra };
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal); // negative pid: the whole process group
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

export async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const address = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  if (address === null || typeof address === 'string') throw new Error('no TCP port');
  return address.port;
}

export interface Result {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunOptions {
  /** The program's working and home directory. */
  readonly cwd: string;
  readonly env?: Env;
  readonly stdin?: string;
  /** A program still running after this is killed, and waiting for it rejects. */
  readonly timeoutMs?: number;
}

/** A started program: read what it printed so far, or wait for its end. */
export interface Running {
  readonly stdout: () => string;
  readonly stderr: () => string;
  /** Sends a signal to the program only, as Ctrl-C or a supervisor would. */
  readonly kill: (signal: NodeJS.Signals) => void;
  /** Never rejects on a non-zero exit: assert on `code`. */
  readonly result: Promise<Result>;
  /** Kills the program and everything it started. */
  readonly stop: () => void;
}

export function start(command: string, args: readonly string[], options: RunOptions): Running {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: cleanEnv(options.cwd, options.env),
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => { stdout += text; });
  child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr += text; });
  child.stdin.on('error', () => {}); // the program may exit without reading its input
  child.stdin.end(options.stdin ?? '');
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killGroup(child, 'SIGKILL'); }, timeoutMs);
  const result = new Promise<Result>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (timedOut) reject(new Error(`${command} did not finish in ${timeoutMs} ms\nstdout: ${stdout}\nstderr: ${stderr}`));
      else resolve({ code, signal, stdout, stderr });
    });
  }).finally(() => clearTimeout(timer));
  result.catch(() => {}); // a test that stops the program early does not wait for it
  return {
    stdout: () => stdout,
    stderr: () => stderr,
    kill: (signal) => { child.kill(signal); },
    result,
    stop: () => killGroup(child, 'SIGKILL'),
  };
}
