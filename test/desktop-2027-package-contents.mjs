import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { exportPublicSource } from '../scripts/export-public-source.mjs';
import { PLUGIN_FILES } from '../scripts/package-sketchup-plugin.mjs';
import { copyRuntimeSource, serviceBundleExampleFiles, serviceBundleQaFiles, serviceBundleRuntimeDirectories } from '../scripts/package-service-bundle.mjs';

const run = promisify(execFile);
const source = fileURLToPath(new URL('../',import.meta.url));
const temp = await fs.mkdtemp(path.join(os.tmpdir(),'SketchUp 2027 staging '));
const publicRoot = path.join(temp,'source');
const bundleRoot = path.join(temp,'bundle');
const app = path.join(bundleRoot,'app');
const checksum = async file => crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
try {
  await exportPublicSource({sourceRoot:source,outputDir:publicRoot});
  await copyRuntimeSource(publicRoot,bundleRoot);
  const moduleFiles = (await fs.readdir(path.join(source,'sketchup_plugin/alma_sketchup_mcp')))
    .filter(file=>file.endsWith('.rb')).map(file=>'alma_sketchup_mcp/'+file);
  assert.deepEqual(PLUGIN_FILES.map(f=>f.target).sort(), ['alma_sketchup_mcp.rb',...moduleFiles].sort());
  const inventory = [];
  for (const directory of serviceBundleRuntimeDirectories) {
    const files = async base => (await fs.readdir(path.join(base,directory),{recursive:true,withFileTypes:true}))
      .filter(item=>item.isFile()).map(item=>path.relative(base,path.join(item.parentPath,item.name))).sort();
    const expected = await files(source);
    assert.deepEqual(await files(app),expected,directory);
    for (const relative of expected) {
      const hash = await checksum(path.join(source,relative));
      assert.equal(await checksum(path.join(app,relative)),hash,relative);
      inventory.push(relative.split(path.sep).join('/') + ' ' + hash);
    }
  }
  const sample = 'examples/native-procedures/external_square.rb';
  assert(serviceBundleExampleFiles.includes(sample));
  for (const file of [...serviceBundleExampleFiles, ...serviceBundleQaFiles,
    'bin/local-mcp-for-sketchup.mjs',
    'scripts/prepare-single-image-pbr.mjs',
    'docs/staged-pbr-package.md',
    'docs/examples/photo-pbr-hdri.md'
  ]) {
    assert.equal(await checksum(path.join(app,file)),await checksum(path.join(source,file)),file);
  }
  const packageMetadata = JSON.parse(await fs.readFile(path.join(app,'package.json'),'utf8'));
  assert(packageMetadata.files.includes('examples/native-procedures/'));
  // The service packager installs production packages with npm ci. Stage only the
  // worker's locked JS dependencies so this check also works without a network.
  const lock = JSON.parse(await fs.readFile(path.join(app,'package-lock.json'),'utf8'));
  const needed = new Set(['ajv']);
  for (const name of needed) {
    const relative = 'node_modules/'+name;
    const expected = lock.packages[relative];
    assert(expected, name+' missing from the public dependency lock');
    const installed = JSON.parse(await fs.readFile(path.join(source,relative,'package.json'),'utf8'));
    assert.equal(installed.version,expected.version,name);
    await fs.cp(path.join(source,relative),path.join(app,relative),{recursive:true});
    for (const dependency of Object.keys(expected.dependencies || {})) needed.add(dependency);
  }
  const hallDriver = new URL('./scripts/traditional-timber/qa-native-yf.mjs', pathToFileURL(app + path.sep));
  for (const [,dependency] of (await fs.readFile(hallDriver,'utf8')).matchAll(/from ['"](\.[^'"]+)['"]/g)) {
    await fs.access(new URL(dependency,hallDriver));
  }
  const worker = path.join(app,'src/traditional-timber/native-rule-worker.mjs');
  const descriptor = path.join(temp,'state');
  const smoke = `
    const {YF_NATIVE_FAMILIES} = await import('./src/traditional-timber/native-yf-dian.mjs');
    const {registerTimberRuntime} = await import('./src/traditional-timber/native-rule-runtime.mjs');
    const {calculateTimberRecipe} = await import('./src/traditional-timber/native-rule-worker.mjs');
    const {straightCorridorTask} = await import('./src/traditional-timber/examples.mjs');
    await registerTimberRuntime(process.argv[1]);
    const hall = calculateTimberRecipe({kind:'traditional_timber',id:'staged-dian',parameters:{chi_mm:300,tile_detail:'surface'}});
    const {kind,id,assembly,parameters} = straightCorridorTask('staged-corridor');
    const corridor = calculateTimberRecipe({kind,id,assembly,parameters});
    console.log(JSON.stringify([hall.parts.at(-1).assembly.children.length, corridor.root_id, hall.provenance.rule_hash, YF_NATIVE_FAMILIES]));
  `;
  const {stdout} = await run(process.execPath,['--input-type=module','--eval',smoke,descriptor],{cwd:app});
  const [assemblies, corridor, rulesHash, requiredFamilies] = JSON.parse(stdout);
  const registryProbe = `
    module Sketchup
      class Procedure
        def initialize(**options); end
      end
      def self.register_procedure(procedure); true; end
    end
    require 'sketchup_plugin/alma_sketchup_mcp/yf_dian_procedures'
    require 'examples/native-procedures/external_square'
    puts JSON.generate(AlmaSketchupMCP.native_procedure_family_catalog.keys)
  `;
  const {stdout: catalog} = await run('ruby', ['-I', '.', '-e', registryProbe], {cwd:app});
  assert.equal(requiredFamilies.length,19);
  assert.deepEqual(JSON.parse(catalog).sort(), [...requiredFamilies, 'example.geometry.square'].sort());
  assert.equal(assemblies,7);
  assert.equal(corridor,'staged-corridor');
  assert.equal(rulesHash,'sha256:'+await checksum(path.join(source,'data/traditional-timber/yf-dian-5bay-10rafter-v1.json')));
  const registered = JSON.parse(await fs.readFile(path.join(descriptor,'timber-rule-runtime.json'),'utf8'));
  assert.equal(registered.worker,await fs.realpath(worker));
  assert.equal(registered.executable,await fs.realpath(process.execPath));
  assert.equal(registered.worker_sha256,await checksum(worker));
  console.log(JSON.stringify({ruby_files:PLUGIN_FILES.length,timber_rule_sets:2,yf_registered_families:requiredFamilies.length,hall_assemblies:assemblies,
    runtime_files:inventory.length,runtime_tree_sha256:crypto.createHash('sha256').update(inventory.sort().join('\n')).digest('hex'),
    yf_rule_sha256:rulesHash,external_extension:sample,worker_sha256:registered.worker_sha256,source_bound:true,final_archives_created:false}));
} finally {
  await fs.rm(temp,{recursive:true,force:true});
}
