import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { sha256Canonical } from '../src/agent-contract.mjs';
import { assertAppearanceAssetsUnchanged } from '../src/detailed-modeling/appearance-presets.mjs';
import { loadStagedPbrPackage } from '../src/detailed-modeling/staged-pbr-package.mjs';
import { captureAndSaveNativeAppearance, normalizeNativeAppearanceInput } from '../src/model-accessibility-appearance.mjs';
import { getModelAccessibilityWorkflowGuide } from '../src/model-accessibility-workflows.mjs';

const guide = getModelAccessibilityWorkflowGuide({ task: 'native_pbr' });
assert.equal(guide.call_template.arguments.inputs.appearance.preset, 'wood');
assert.match(guide.limits, /pbr_package/);
assert.match(guide.limits, /pid:/);

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'staged-pbr-'));
try {
  const dir = path.join(root, 'stone');
  const request = { kind: 'native_pbr', target: 'pid:42', pbr_package: 'stone', texture_size_mm: [600, 500], rotation: 15 };
  assert.equal(normalizeNativeAppearanceInput(request).pbr_package, 'stone');
  assert.throws(() => normalizeNativeAppearanceInput({ ...request, preset: 'stone' }), /exactly one/);
  assert.throws(() => normalizeNativeAppearanceInput({ ...request, target: 'pid:42.3' }), /root pid/);
  await assert.rejects(loadStagedPbrPackage(root, '../stone'), /package ID/);
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: 1, source: 'Authored test', color: '#aabbcc' }));
  const image = (w, r) => sharp({ create: { width: w, height: 3, channels: 3, background: { r, g: 128, b: 255 } } }).png().toBuffer();
  const map = await image(4, 127);
  for (const name of ['basecolor', 'roughness', 'normal']) await fs.writeFile(path.join(dir, name + '.png'), map);
  const packageRecord = await loadStagedPbrPackage(root, 'stone');
  const { catalog_path, catalog_sha256, asset_manifest } = packageRecord;
  const reviewed = { input: request, catalog_path, catalog_sha256, asset_manifest };
  const plan = { ...reviewed, appearance_plan_hash: sha256Canonical(reviewed) };
  const digest = crypto.createHash('sha256').update(map).digest('hex');
  assert.ok(asset_manifest.every(item => item.sha256 === digest));
  assert.equal((await assertAppearanceAssetsUnchanged(plan)).ok, true);
  const normal = path.join(dir, 'normal.png');
  await fs.writeFile(normal, await image(6, 126));
  await assert.rejects(loadStagedPbrPackage(root, 'stone'), /same pixel dimensions/);
  await assert.rejects(assertAppearanceAssetsUnchanged(plan), /hash mismatch/);
  await fs.unlink(normal);
  const outside = path.join(root, 'other.png');
  await fs.writeFile(outside, map);
  await fs.symlink(outside, normal);
  await assert.rejects(loadStagedPbrPackage(root, 'stone'), /Invalid staged package file/);
  await assert.rejects(assertAppearanceAssetsUnchanged(plan), /staged path/);
  // A staged package saves the verified working view, even on a model with
  // nested billboards that cannot safely be reframed for a closeup.
  const output = await fs.mkdtemp(path.join(root, 'capture-policy-'));
  const source = { session_id: 'session', document_id: 'document' };
  const revision = { ok: true, model_revision: 'revision' };
  let savedFile;
  const host = {
    async save_model({ path: file }) {
      savedFile = file;
      await fs.writeFile(file, 'fixture file');
      return { file_path: file };
    },
    selectRuntime() {
      return { getSessionState: async () => ({ ...source, model_revision_complete: true,
        model_revision: revision.model_revision, model_identity: { source_path: savedFile } }) };
    }
  };
  const result = await captureAndSaveNativeAppearance(host, { input: request }, revision, output, source, 1000);
  assert.equal(result.capture, null);
  assert.equal(result.file.path, savedFile);
  await assert.rejects(captureAndSaveNativeAppearance(host, { input: request }, revision, output, source, 1000), /will not be overwritten/);
  console.log('Staged package validation, reviewed bytes, exact scope, and symlink containment passed.');
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
