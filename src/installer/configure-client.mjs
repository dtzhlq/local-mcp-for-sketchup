#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SERVER_ID,
  mergeCodexToml,
  mergeJsonMcpConfig,
  renderManualMcpSnippet,
  stdioServerSpec
} from './agent-config.mjs';
import { mergeAgentConfigFile } from './config-writer.mjs';
import { registerTimberRuntime } from '../traditional-timber/native-rule-runtime.mjs';

const scriptPath = fileURLToPath(import.meta.url);

export function knownClientTarget(clientId, {
  homeDir = os.homedir(),
  platform = process.platform
} = {}) {
  if (clientId === 'codex') {
    return Object.freeze({
      id: clientId,
      mode: 'safe-merge',
      format: 'toml',
      configPath: path.join(homeDir, '.codex', 'config.toml'),
      allowedRoot: path.join(homeDir, '.codex')
    });
  }
  if (clientId === 'cursor') {
    return Object.freeze({
      id: clientId,
      mode: 'safe-merge',
      format: 'json',
      configPath: path.join(homeDir, '.cursor', 'mcp.json'),
      allowedRoot: path.join(homeDir, '.cursor')
    });
  }
  if (clientId === 'claude-desktop') {
    return Object.freeze({
      id: clientId,
      mode: 'manual-or-dxt',
      format: null,
      configPath: null,
      allowedRoot: null,
      reason: 'Use a reviewed Claude Desktop Extension (DXT), or follow manual instructions.'
    });
  }
  return Object.freeze({
    id: clientId || 'unknown',
    mode: 'manual',
    format: null,
    configPath: null,
    allowedRoot: null,
    reason: `No automatic configuration policy is defined for ${clientId || 'this client'}.`
  });
}

export async function configureInstalledBundle({
  bundleRoot,
  clientId,
  configPath = null,
  allowedConfigRoot = null,
  dryRun = false,
  releaseManifestPath = null,
  sketchUpYear = 2026,
  homeDir = os.homedir(),
  platform = process.platform,
  arch = process.arch
}) {
  const root = path.resolve(String(bundleRoot || ''));
  const bundle = await readAndValidateBundle(root, { platform, arch });
  const command = path.join(root, ...bundle.entrypoint.command_relative.split('/'));
  const serverPath = path.join(root, ...bundle.entrypoint.args_relative[0].split('/'));
  await assertRegularNoSymlink(command, 'bundled Node executable');
  await assertRegularNoSymlink(serverPath, 'MCP server entrypoint');
  const supportedYears = bundle.sketchup_majors ?? [bundle.sketchup_major ?? 2026];
  if (!Array.isArray(supportedYears) || !supportedYears.every(Number.isInteger) ||
      ![2026, 2027].includes(sketchUpYear) || !supportedYears.includes(sketchUpYear)) {
    throw codedError('SERVICE_BUNDLE_HOST_MISMATCH', `This bundle does not target SketchUp ${sketchUpYear}.`);
  }
  const serverId = sketchUpYear === 2026 ? SERVER_ID : `${SERVER_ID}-${sketchUpYear}`;
  const spec = stdioServerSpec({ nodePath: command, serverPath, sketchUpYear });
  const target = knownClientTarget(clientId, { homeDir, platform });

  const selection = {
    bundle_target: bundle.target,
    sketchup_year: sketchUpYear,
    server_id: serverId,
    manual_snippet: renderManualMcpSnippet(spec, { serverId })
  };
  if (releaseManifestPath !== null) {
    const manifest = JSON.parse(await fs.readFile(releaseManifestPath, 'utf8'));
    selection.release_channel = matchReleaseTarget(manifest, bundle, { platform, arch, sketchUpYear });
  }

  if (target.mode !== 'safe-merge') {
    return Object.freeze({
      changed: false,
      client: target.id,
      mode: target.mode,
      reason: target.reason,
      ...selection
    });
  }

  const resolvedConfig = path.resolve(configPath || target.configPath);
  const resolvedAllowedRoot = path.resolve(allowedConfigRoot || target.allowedRoot);
  const merge = target.format === 'toml'
    ? (text) => mergeCodexToml(text, spec, { serverId })
    : (text) => mergeJsonMcpConfig(text, spec, { serverId });
  if (dryRun) {
    return Object.freeze({
      changed: false,
      dry_run: true,
      client: target.id,
      mode: target.mode,
      format: target.format,
      config_path: resolvedConfig,
      allowed_root: resolvedAllowedRoot,
      ...selection
    });
  }
  const worker = sketchUpYear === 2027 && bundle.timber_rule_worker
    ? path.join(root, 'app', 'src', 'traditional-timber', 'native-rule-worker.mjs')
    : null;
  if (worker) await assertRegularNoSymlink(worker, 'local timber rule compiler');
  const result = await mergeAgentConfigFile({
    configPath: resolvedConfig,
    expectedParent: resolvedAllowedRoot,
    merge
  });
  if (worker) {
    await registerTimberRuntime(path.join(homeDir, '.sketchup-mcp-replica', 'hosts', '2027'), command, worker);
  }
  return Object.freeze({
    ...result,
    client: target.id,
    mode: target.mode,
    ...selection
  });
}

// The installer has already verified the release asset checksums. Match the
// selected manifest's channel and target again before writing client settings.
function matchReleaseTarget(manifest, bundle, { platform, arch, sketchUpYear }) {
  const id = `${platform}-${arch}-sketchup-${sketchUpYear}`;
  const matchesHost = row => row?.id === id && row.os === platform &&
    row.arch === arch && row.sketchup_major === sketchUpYear;
  const tag = `v${bundle.version}`;
  // Labeled development builds can share a version and host year with a
  // promoted archive. Only release-candidate builds can enter that channel.
  if (bundle.release_candidate !== false && manifest?.product?.version === bundle.version) {
    if (manifest.schema_version === 'agent-install.v1' && manifest.status === 'release' &&
        manifest.product.channel === 'stable' && manifest.source?.tag === tag &&
        manifest.acceptance?.release_acceptance === true && Array.isArray(manifest.platforms) &&
        Array.isArray(manifest.acceptance.platforms)) {
      const rows = manifest.platforms.filter(row => row?.id === id);
      const evidence = manifest.acceptance.platforms.filter(row => row?.id === id);
      if (rows.length === 1 && matchesHost(rows[0]) && rows[0].rbz?.sketchup_officially_signed === true &&
          evidence.length === 1 && evidence[0].signed_rbz_loaded === true &&
          evidence[0][`live_sketchup_${sketchUpYear}`] === true) {
        return 'stable';
      }
    }
    if (manifest.schema_version === 'windows-preview-install.v1' && manifest.status === 'preview' &&
        manifest.product.channel === 'windows-install-preview' && manifest.release_acceptance === false &&
        id === 'win32-x64-sketchup-2026' && matchesHost(manifest.platform) &&
        manifest.source?.runtime_baseline_tag === tag && manifest.release_tag === manifest.source.tag &&
        typeof manifest.release_tag === 'string' && manifest.release_tag.startsWith(`${tag}-windows-preview.`) &&
        /^\d+$/.test(manifest.release_tag.slice(`${tag}-windows-preview.`.length)) &&
        manifest.entrypoint?.command_relative === bundle.entrypoint.command_relative &&
        manifest.entrypoint.args_relative?.length === 1 &&
        manifest.entrypoint.args_relative[0] === bundle.entrypoint.args_relative[0] &&
        manifest.rbz?.sketchup_officially_signed === true && manifest.verification?.installed_server === true &&
        manifest.verification.live_sketchup_verified === false) {
      return 'windows-install-preview';
    }
  }
  throw codedError('RELEASE_MANIFEST_TARGET_MISMATCH', `The selected release manifest does not authorize ${bundle.version} on ${id}.`);
}

async function readAndValidateBundle(root, { platform, arch }) {
  await assertDirectoryNoSymlink(root, 'service bundle root');
  const metadataPath = path.join(root, 'bundle.json');
  await assertRegularNoSymlink(metadataPath, 'service bundle metadata');
  const metadata = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
  if (metadata?.schema_version !== 'local-mcp-service-bundle.v1' ||
      metadata?.product !== 'local-mcp-for-sketchup') {
    throw codedError('SERVICE_BUNDLE_METADATA_INVALID', 'The service bundle metadata is not recognized.');
  }
  const expectedTarget = `${platform}-${arch}`;
  if (metadata.target !== expectedTarget) {
    throw codedError(
      'SERVICE_BUNDLE_PLATFORM_MISMATCH',
      `Bundle target ${metadata.target} cannot be configured on ${expectedTarget}.`
    );
  }
  if (!/^(\d+\.\d+\.\d+|0\.1\.0-rc\.\d+)$/.test(String(metadata.version || ''))) {
    throw codedError('SERVICE_BUNDLE_VERSION_INVALID', 'The service bundle version is invalid.');
  }
  const nodeExecutable = { 'darwin-arm64': 'node/bin/node', 'win32-x64': 'node/node.exe' }[expectedTarget];
  if (!nodeExecutable || metadata.entrypoint?.command_relative !== nodeExecutable ||
      metadata.entrypoint?.args_relative?.length !== 1 || metadata.entrypoint.args_relative[0] !== 'app/src/mcp-server.mjs') {
    throw codedError('SERVICE_BUNDLE_ENTRYPOINT_INVALID', 'The service bundle entrypoint is invalid.');
  }
  if (metadata.timber_rule_worker !== undefined && metadata.timber_rule_worker !== 'app/src/traditional-timber/native-rule-worker.mjs') {
    throw codedError('SERVICE_BUNDLE_ENTRYPOINT_INVALID', 'The timber rule calculator has an invalid bundle path.');
  }
  return metadata;
}

async function assertDirectoryNoSymlink(filePath, label) {
  const stat = await fs.lstat(filePath);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw codedError('SERVICE_BUNDLE_PATH_REJECTED', `${label} must be a non-symlink directory.`);
  }
}

async function assertRegularNoSymlink(filePath, label) {
  const stat = await fs.lstat(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw codedError('SERVICE_BUNDLE_PATH_REJECTED', `${label} must be a regular non-symlink file.`);
  }
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--bundle-root') options.bundleRoot = argv[++index];
    else if (argv[index] === '--client') options.clientId = argv[++index];
    else if (argv[index] === '--config-path') options.configPath = argv[++index];
    else if (argv[index] === '--allowed-config-root') options.allowedConfigRoot = argv[++index];
    else if (argv[index] === '--release-manifest') {
      const value = argv[++index];
      if (!value || value.startsWith('--')) throw codedError('AGENT_CONFIG_ARGUMENT_MISSING', '--release-manifest requires a file path.');
      options.releaseManifestPath = value;
    } else if (argv[index] === '--sketchup-year') options.sketchUpYear = Number(argv[++index]);
    else if (argv[index] === '--dry-run') options.dryRun = true;
    else if (argv[index] === '--help') {
      process.stdout.write(
        'Usage: node src/installer/configure-client.mjs --bundle-root PATH '
        + '--client codex|cursor|claude-desktop|CLIENT [--sketchup-year 2026|2027] [--release-manifest PATH] [--dry-run]\n'
      );
      process.exit(0);
    } else throw codedError('AGENT_CONFIG_ARGUMENT_UNKNOWN', `Unknown argument: ${argv[index]}`);
  }
  return options;
}

if (import.meta.main || path.resolve(process.argv[1] || '') === scriptPath) {
  const result = await configureInstalledBundle(parseArgs(process.argv.slice(2)));
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
