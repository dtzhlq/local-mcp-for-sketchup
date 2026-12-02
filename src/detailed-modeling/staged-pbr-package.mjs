import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { AgentContractError } from '../agent-contract.mjs';

const maxMapBytes = 32 * 1024 * 1024;
const maxPixels = 4096 * 4096;
const invalid = message => { throw new AgentContractError('INVALID_ARGUMENT', message); };

export function normalizedPbrPackageId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value)) {
    invalid('pbr_package must be a staged package ID, using letters, numbers, underscores or hyphens.');
  }
  return value;
}

async function stagedFile(directory, name, limit) {
  const filename = path.join(directory, name);
  const stat = await fs.lstat(filename);
  if (!stat.isFile() || stat.size === 0 || stat.size > limit || await fs.realpath(filename) !== filename) {
    invalid(`Invalid staged package file: ${name}.`);
  }
  const bytes = await fs.readFile(filename);
  if (bytes.length !== stat.size) invalid(`Staged package file changed during read: ${name}.`);
  return { bytes, record: { path: filename, role: `staged_pbr_${name}`, size_bytes: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex') } };
}

export async function loadStagedPbrPackage(configuredRoot, id) {
  if (!configuredRoot || !path.isAbsolute(configuredRoot)) {
    throw new AgentContractError('CAPABILITY_UNSUPPORTED', 'The host must configure an absolute staged PBR package root.');
  }
  const packageId = normalizedPbrPackageId(id);
  try {
    const root = await fs.realpath(configuredRoot);
    const directory = path.join(root, packageId);
    if (await fs.realpath(directory) !== directory) invalid('The staged PBR package directory must be directly inside the configured root.');
    const manifest = await stagedFile(directory, 'package.json', 8192);
    const { version, source, color, ...unknown } = JSON.parse(manifest.bytes);
    if (version !== 1 || typeof source !== 'string' || !source.trim() || source.length > 400 ||
        typeof color !== 'string' || !/^#[a-f0-9]{6}$/i.test(color) || Object.keys(unknown).length) {
      invalid('Staged package.json requires version 1, a short source description and an RGB color.');
    }
    const files = await Promise.all(['basecolor.png', 'roughness.png', 'normal.png'].map(name => stagedFile(directory, name, maxMapBytes)));
    const sizes = await Promise.all(files.map(async ({ bytes }) => {
      const image = sharp(bytes, { limitInputPixels: maxPixels });
      const metadata = await image.metadata();
      if (metadata.format !== 'png' || metadata.hasAlpha || metadata.channels !== 3 || metadata.depth !== 'uchar' ||
          metadata.width > 4096 || metadata.height > 4096 || metadata.width < 2 || metadata.height < 2) {
        invalid('Staged PBR maps must be RGB 8-bit PNGs between 2 and 4096 pixels per axis.');
      }
      await image.raw().toBuffer();
      return [metadata.width, metadata.height];
    }));
    if (sizes.some(([w, h]) => w !== sizes[0][0] || h !== sizes[0][1])) invalid('Staged PBR maps must use the same pixel dimensions.');
    const [baseColor, roughness, normal] = files.map(({ record }) => record.path);
    return {
      catalog_path: manifest.record.path, catalog_sha256: manifest.record.sha256,
      license: source, asset_manifest: files.map(({ record }) => record), map_size: sizes[0],
      material: { color: color.toLowerCase(), alpha: 1, texture: { path: baseColor }, pbr: {
        roughness_factor: 1, normal_scale: 0.65, normal_style: 'opengl', roughness_enabled: true,
        normal_enabled: true, textures: { roughness, normal }
      } }
    };
  } catch (error) {
    if (error instanceof AgentContractError) throw error;
    invalid('The staged PBR package is missing or contains unreadable maps or manifest.');
  }
}
