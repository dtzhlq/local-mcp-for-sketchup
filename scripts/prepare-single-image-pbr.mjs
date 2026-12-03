import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';

export async function prepareSingleImagePbr(imagePath, materialName, outputDir) {
  if (!materialName?.trim()) throw new Error('An exact in-model material name is required.');
  const source = sharp(imagePath, { limitInputPixels: 40_000_000 });
  const metadata = await source.metadata();
  if ((metadata.pages ?? 1) !== 1) throw new Error('Use a single-frame reference image.');
  const base = await source.autoOrient().resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').removeAlpha().png().toBuffer();
  const { data: heights, info: { width, height } } = await sharp(base)
    .greyscale().blur(1.2).raw().toBuffer({ resolveWithObject: true });
  const roughness = Buffer.alloc(width * height);
  const normal = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      // Candidate for this ceramic sample: dark regions are rougher and recessed.
      roughness[i] = Math.round(209 - 140 * heights[i] / 255);
      const left = heights[y * width + (x + width - 1) % width];
      const right = heights[y * width + (x + 1) % width];
      const above = heights[((y + height - 1) % height) * width + x];
      const below = heights[((y + 1) % height) * width + x];
      const nx = (left - right) * 3 / 255;
      // PNG rows go down while the OpenGL tangent-space V axis goes up.
      const ny = (below - above) * 3 / 255;
      const length = Math.hypot(nx, ny, 1);
      normal[3 * i] = Math.round((1 + nx / length) * 127.5);
      normal[3 * i + 1] = Math.round((1 + ny / length) * 127.5);
      normal[3 * i + 2] = Math.round((1 + 1 / length) * 127.5);
    }
  }

  const root = path.resolve(outputDir);
  const texture = path.join(root, 'basecolor.png');
  const textures = { roughness: path.join(root, 'roughness.png'), normal: path.join(root, 'normal.png') };
  const operation = {
    op: 'update_pbr_material',
    name: materialName,
    texture,
    pbr: { textures, roughness_factor: 1, normal_scale: 0.65 }
  };
  const [roughnessPng, normalPng] = await Promise.all([
    sharp(roughness, { raw: { width, height, channels: 1 } }).toColourspace('srgb').png().toBuffer(),
    sharp(normal, { raw: { width, height, channels: 3 } }).png().toBuffer()
  ]);
  await fs.mkdir(root);
  await Promise.all([
    fs.writeFile(texture, base),
    fs.writeFile(textures.roughness, roughnessPng),
    fs.writeFile(textures.normal, normalPng)
  ]);
  const filename = path.join(root, 'update.dsl.json');
  await fs.writeFile(filename, JSON.stringify({ version: 1, units: 'mm', operations: [operation] }, null, 2) + '\n');
  return filename;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 3) {
    console.error('Usage: node scripts/prepare-single-image-pbr.mjs IMAGE MATERIAL_NAME NEW_OUTPUT_DIRECTORY');
    process.exitCode = 1;
  } else {
    console.log(await prepareSingleImagePbr(...args));
  }
}
