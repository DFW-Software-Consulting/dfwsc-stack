import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Spool output rather than buffering it in spawnSync (whose default limit is small).
// Return the final 64 KiB per stream, with an explicit truncation marker.
export function runCheck(root, command) {
  const scratch = mkdtempSync(join(tmpdir(), 'dfwsc-check-'));
  const files = ['stdout', 'stderr'].map(name => join(scratch, name));
  const fds = files.map(path => openSync(path, 'w+'));
  try {
    const structured = typeof command === 'object';
    const options = { cwd: root, stdio: ['ignore', ...fds], timeout: structured ? command.timeoutMs : 1800000, windowsHide: true };
    const execution = structured
      ? spawnSync(command.executable, command.args, options)
      : spawnSync(command, { ...options, shell: true });
    const check = { command, ok: execution.status === 0 && !execution.error, status: execution.status, signal: execution.signal, timedOut: execution.error?.code === 'ETIMEDOUT' };
    if (execution.error) check.error = `${execution.error.code}: ${execution.error.message}`;
    files.forEach((path, i) => {
      const size = statSync(path).size, length = Math.min(size, 65536);
      const buffer = Buffer.alloc(length);
      readSync(fds[i], buffer, 0, length, size - length);
      if (length) check[i === 0 ? 'stdout' : 'stderr'] = (size > length ? '[truncated; final 64 KiB]\n' : '') + buffer.toString('utf8');
    });
    return check;
  } finally {
    fds.forEach(fd => closeSync(fd));
    rmSync(scratch, { recursive: true, force: true });
  }
}
