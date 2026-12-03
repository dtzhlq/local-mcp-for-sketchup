import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Persist installation paths outside the SKP so that an independently opened
// document can regenerate from Entity Info with the MCP service stopped.
export async function registerTimberRuntime(stateDir, node = process.execPath,
  worker = fileURLToPath(new URL('./native-rule-worker.mjs', import.meta.url))) {
  const [executable, source] = await Promise.all([fs.realpath(node), fs.realpath(worker)]);
  const checksum = crypto.createHash('sha256').update(await fs.readFile(source)).digest('hex');
  const bytes = JSON.stringify({ version: 1, executable, worker: source, worker_sha256: checksum }) + '\n';
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  const target = path.join(stateDir, 'timber-rule-runtime.json');
  if ((await fs.readFile(target, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  })) === bytes) return;
  const temporary = target + '.' + crypto.randomUUID();
  try {
    await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}
