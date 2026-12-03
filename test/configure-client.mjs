import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { configureInstalledBundle, knownClientTarget } from '../src/installer/configure-client.mjs';

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'local-mcp-configure-client-')));
const bundleRoot = path.join(root, 'bundle');
const fakeHome = path.join(root, 'home');
await fs.mkdir(path.join(bundleRoot, 'node', 'bin'), { recursive: true });
await fs.mkdir(path.join(bundleRoot, 'app', 'src'), { recursive: true });
await fs.writeFile(path.join(bundleRoot, 'node', 'bin', 'node'), 'fixture');
await fs.writeFile(path.join(bundleRoot, 'app', 'src', 'mcp-server.mjs'), 'fixture');
await fs.writeFile(path.join(bundleRoot, 'bundle.json'), `${JSON.stringify({
  schema_version: 'local-mcp-service-bundle.v1',
  product: 'local-mcp-for-sketchup',
  version: '0.1.0-rc.4',
  target: 'darwin-arm64',
  entrypoint: {
    command_relative: 'node/bin/node',
    args_relative: ['app/src/mcp-server.mjs']
  }
})}\n`);

assert.equal(
  knownClientTarget('cursor', { homeDir: fakeHome }).configPath,
  path.join(fakeHome, '.cursor', 'mcp.json')
);

const codex = await configureInstalledBundle({
  bundleRoot,
  clientId: 'codex',
  homeDir: fakeHome,
  platform: 'darwin',
  arch: 'arm64'
});
assert.equal(codex.changed, true);
assert.equal(codex.config_path, path.join(fakeHome, '.codex', 'config.toml'));
assert.ok((await fs.readFile(codex.config_path, 'utf8')).includes('[mcp_servers.local-mcp-for-sketchup]'));

const cursor = await configureInstalledBundle({
  bundleRoot,
  clientId: 'cursor',
  homeDir: fakeHome,
  platform: 'darwin',
  arch: 'arm64'
});
assert.equal(cursor.changed, true);
assert.equal(JSON.parse(await fs.readFile(cursor.config_path, 'utf8')).mcpServers['local-mcp-for-sketchup'].command,
  path.join(bundleRoot, 'node', 'bin', 'node'));

const claude = await configureInstalledBundle({
  bundleRoot,
  clientId: 'claude-desktop',
  homeDir: fakeHome,
  platform: 'darwin',
  arch: 'arm64'
});
assert.equal(claude.mode, 'manual-or-dxt');
assert.equal(claude.changed, false);

const unknown = await configureInstalledBundle({
  bundleRoot,
  clientId: 'domestic-agent-fixture',
  homeDir: fakeHome,
  platform: 'darwin',
  arch: 'arm64'
});
assert.equal(unknown.mode, 'manual');
assert.ok(unknown.manual_snippet.includes('local-mcp-for-sketchup'));

await assert.rejects(
  configureInstalledBundle({
    bundleRoot,
    clientId: 'codex',
    homeDir: fakeHome,
    platform: 'win32',
    arch: 'x64'
  }),
  (error) => error?.code === 'SERVICE_BUNDLE_PLATFORM_MISMATCH'
);

const metadataPath = path.join(bundleRoot, 'bundle.json');
const legacyMetadata = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
const host2027 = { bundleRoot, clientId: 'codex', homeDir: fakeHome, platform: 'darwin', arch: 'arm64', sketchUpYear: 2027 };
await assert.rejects(configureInstalledBundle(host2027), { code: 'SERVICE_BUNDLE_HOST_MISMATCH' });
await fs.writeFile(metadataPath, JSON.stringify({ ...legacyMetadata, version: '0.4.2', sketchup_majors: [2026, 2027] }));
const calculatorRelative = 'app/src/traditional-timber/native-rule-worker.mjs';
const dualBundle = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
await fs.writeFile(metadataPath, JSON.stringify({ ...dualBundle, timber_rule_worker: '../worker.mjs' }));
await assert.rejects(configureInstalledBundle(host2027), { code: 'SERVICE_BUNDLE_ENTRYPOINT_INVALID' });
const worker = path.join(bundleRoot, calculatorRelative);
await fs.mkdir(path.dirname(worker), { recursive: true });
await fs.writeFile(worker, 'export {};');
await fs.writeFile(metadataPath, JSON.stringify({ ...dualBundle, timber_rule_worker: calculatorRelative }));
const alongside = await configureInstalledBundle(host2027);
const descriptor = JSON.parse(await fs.readFile(path.join(fakeHome, '.sketchup-mcp-replica', 'hosts', '2027', 'timber-rule-runtime.json')));
assert.equal(descriptor.worker, await fs.realpath(worker));
assert.equal(descriptor.executable, await fs.realpath(path.join(bundleRoot, 'node', 'bin', 'node')));
assert.match(descriptor.worker_sha256, /^[0-9a-f]{64}$/);
const entries = await fs.readFile(alongside.config_path, 'utf8');
assert.ok(entries.includes('[mcp_servers.local-mcp-for-sketchup]'));
assert.ok(entries.includes('[mcp_servers.local-mcp-for-sketchup-2027]'));
assert.ok(entries.includes('env = { ALMA_SKETCHUP_HOST_YEAR = "2027" }'));
assert.equal((await configureInstalledBundle(host2027)).changed, false);
assert.equal((await configureInstalledBundle({ ...host2027, sketchUpYear: 2026 })).changed, false);

const previewSnippet = JSON.parse(alongside.manual_snippet).mcpServers;
assert.deepEqual(Object.keys(previewSnippet), [alongside.server_id]);
assert.deepEqual(previewSnippet[alongside.server_id].env, { ALMA_SKETCHUP_HOST_YEAR: '2027' });

const mac2026 = { id: 'darwin-arm64-sketchup-2026', os: 'darwin', arch: 'arm64', sketchup_major: 2026,
  rbz: { sketchup_officially_signed: true } };
const mac2027 = { ...mac2026, id: 'darwin-arm64-sketchup-2027', sketchup_major: 2027 };
const stable = {
  schema_version: 'agent-install.v1', status: 'release', product: { channel: 'stable', version: '0.4.2' },
  source: { tag: 'v0.4.2' }, platforms: [mac2026],
  acceptance: { release_acceptance: true, platforms: [{ id: mac2026.id, signed_rbz_loaded: true, live_sketchup_2026: true }] }
};
const releaseManifestPath = path.join(root, 'release-manifest.json');
const selection = { ...host2027, releaseManifestPath, dryRun: true };
const writeManifest = manifest => fs.writeFile(releaseManifestPath, JSON.stringify(manifest));
await writeManifest(stable);
await fs.writeFile(metadataPath, JSON.stringify({ ...dualBundle, release_candidate: false }));
await assert.rejects(configureInstalledBundle({ ...selection, sketchUpYear: 2026 }), { code: 'RELEASE_MANIFEST_TARGET_MISMATCH' });
assert.equal((await configureInstalledBundle({ ...selection, releaseManifestPath:null })).sketchup_year, 2027);
await fs.writeFile(metadataPath, JSON.stringify({ ...dualBundle, release_candidate: true }));
assert.equal((await configureInstalledBundle({ ...selection, sketchUpYear: 2026 })).release_channel, 'stable');
await assert.rejects(configureInstalledBundle(selection), { code: 'RELEASE_MANIFEST_TARGET_MISMATCH' });

// A future host can be selected only when its own signed target and evidence
// are present even if one archive can serve both years.
stable.platforms.push(mac2027);
await writeManifest(stable);
await assert.rejects(configureInstalledBundle(selection), { code: 'RELEASE_MANIFEST_TARGET_MISMATCH' });
stable.acceptance.platforms.push({ id: mac2027.id, signed_rbz_loaded: true, live_sketchup_2027: false });
await writeManifest(stable);
await assert.rejects(configureInstalledBundle(selection), { code: 'RELEASE_MANIFEST_TARGET_MISMATCH' });
stable.acceptance.platforms[1].live_sketchup_2027 = true;
await writeManifest(stable);
assert.equal((await configureInstalledBundle(selection)).sketchup_year, 2027);
await fs.writeFile(metadataPath, JSON.stringify({ ...legacyMetadata, version: '0.4.2', sketchup_majors: '2026,2027' }));
await assert.rejects(configureInstalledBundle(selection), { code: 'SERVICE_BUNDLE_HOST_MISMATCH' });

const windows = { ...host2027, homeDir: path.join(root, 'windows'), clientId: 'cursor', platform: 'win32', arch: 'x64',
  releaseManifestPath, sketchUpYear: 2026 };
const windowsBundle = { ...legacyMetadata, version: '0.4.2', target: 'win32-x64', sketchup_majors: [2026, 2027],
  entrypoint: { ...legacyMetadata.entrypoint, command_relative: 'node/node.exe' } };
await fs.writeFile(path.join(bundleRoot, 'node', 'node.exe'), 'fixture');
await fs.writeFile(metadataPath, JSON.stringify(windowsBundle));
await assert.rejects(configureInstalledBundle(windows), { code: 'RELEASE_MANIFEST_TARGET_MISMATCH' });

const preview = {
  schema_version: 'windows-preview-install.v1', status: 'preview', release_acceptance: false,
  product: { version: '0.4.2', channel: 'windows-install-preview' }, release_tag: 'v0.4.2-windows-preview.1',
  source: { tag: 'v0.4.2-windows-preview.1', runtime_baseline_tag: 'v0.4.2' },
  platform: { id: 'win32-x64-sketchup-2026', os: 'win32', arch: 'x64', sketchup_major: 2026 },
  entrypoint: windowsBundle.entrypoint,
  rbz: { sketchup_officially_signed: true }, verification: { installed_server: true, live_sketchup_verified: false }
};
await writeManifest(preview);
await fs.writeFile(metadataPath, JSON.stringify({ ...windowsBundle, release_candidate: false }));
await assert.rejects(configureInstalledBundle(windows), { code: 'RELEASE_MANIFEST_TARGET_MISMATCH' });
await fs.writeFile(metadataPath, JSON.stringify({ ...windowsBundle, release_candidate: true }));
const selectedPreview = await configureInstalledBundle(windows);
assert.equal(selectedPreview.release_channel, 'windows-install-preview');
const previewConfigText = await fs.readFile(selectedPreview.config_path, 'utf8');
assert.equal(JSON.parse(previewConfigText).mcpServers[selectedPreview.server_id].command, path.join(bundleRoot, 'node', 'node.exe'));
await assert.rejects(configureInstalledBundle({ ...windows, sketchUpYear: 2027 }), { code: 'RELEASE_MANIFEST_TARGET_MISMATCH' });
await writeManifest({ ...preview, entrypoint: legacyMetadata.entrypoint });
await assert.rejects(configureInstalledBundle(windows), { code: 'RELEASE_MANIFEST_TARGET_MISMATCH' });
await writeManifest({ ...preview, status: 'release' });
await assert.rejects(configureInstalledBundle(windows), { code: 'RELEASE_MANIFEST_TARGET_MISMATCH' });
assert.equal(await fs.readFile(selectedPreview.config_path, 'utf8'), previewConfigText);

if (['darwin-arm64', 'win32-x64'].includes(`${process.platform}-${process.arch}`)) {
  const isWindows = process.platform === 'win32';
  await writeManifest(isWindows ? preview : stable);
  if (!isWindows) await fs.writeFile(metadataPath, JSON.stringify({ ...legacyMetadata, version: '0.4.2', sketchup_majors: [2026, 2027] }));
  let helper = path.resolve('src/installer/configure-client.mjs');
  if (!isWindows) {
    const alias = path.join(root, 'installer-alias');
    await fs.symlink(path.dirname(helper), alias);
    helper = path.join(alias, path.basename(helper));
  }
  const cli = JSON.parse(execFileSync(process.execPath, [helper, '--bundle-root', bundleRoot,
    '--client', 'cursor', '--release-manifest', releaseManifestPath, '--sketchup-year', isWindows ? '2026' : '2027', '--dry-run'],
    { encoding: 'utf8' }));
  assert.equal(cli.server_id, isWindows ? 'local-mcp-for-sketchup' : 'local-mcp-for-sketchup-2027');
  assert.equal(cli.release_channel, isWindows ? 'windows-install-preview' : 'stable');
}
await fs.rm(root, { recursive: true, force: true });

process.stdout.write(`${JSON.stringify({
  ok: true,
  codex_safe_merge: true,
  cursor_safe_merge: true,
  claude_manual_or_dxt: true,
  unknown_client_manual_only: true,
  wrong_platform_blocked: true,
  manifest_channel_and_year_checked: true,
  side_by_side_server_ids_preserved: true
}, null, 2)}\n`);
