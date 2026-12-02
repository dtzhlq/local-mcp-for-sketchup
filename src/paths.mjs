import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const sessionDir = path.join(projectRoot, '.session');
export const mockSessionPath = path.join(sessionDir, 'mock-model.json');
const hostYear = process.env.ALMA_SKETCHUP_HOST_YEAR;
if (hostYear && !/^202[4-7]$/.test(hostYear)) throw new Error('ALMA_SKETCHUP_HOST_YEAR must be 2024, 2025, 2026 or 2027.');
const legacyStateDir = path.join(os.homedir(), '.sketchup-mcp-replica');
export const defaultStateDir = path.resolve(process.env.ALMA_SKETCHUP_STATE_DIR ||
  (hostYear === '2027' ? path.join(legacyStateDir, 'hosts', hostYear) : legacyStateDir));
export const defaultQueueDir = path.resolve(process.env.ALMA_SKETCHUP_QUEUE_DIR || path.join(defaultStateDir, 'queue'));
export const defaultResponseDir = path.resolve(process.env.ALMA_SKETCHUP_RESPONSE_DIR || path.join(defaultStateDir, 'responses'));
