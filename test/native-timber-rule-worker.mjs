import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildYfRecipe } from '../src/traditional-timber/yf-recipe.mjs';
import { buildTraditionalAssemblyRecipe } from '../src/traditional-timber/assembly-compiler.mjs';
import { squarePavilionTask } from '../src/traditional-timber/examples.mjs';
import { calculateTimberRecipe } from '../src/traditional-timber/native-rule-worker.mjs';
import { registerTimberRuntime } from '../src/traditional-timber/native-rule-runtime.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'timber-rules-'));
const ruby = promisify(execFile);
try {
  const { id, parameters, assembly } = squarePavilionTask();
  const request = { kind: 'traditional_assembly', id, parameters, assembly };
  const expected = buildTraditionalAssemblyRecipe({ id, parameters, assembly });
  assert.deepEqual(calculateTimberRecipe(request), expected);
  const hall = { kind: 'traditional_timber', id: 'native-hall', parameters: { chi_mm: 312, tile_detail: 'surface' } };
  const seven = calculateTimberRecipe(hall);
  assert.equal(seven.parts.at(-1).assembly.children.length, 7);
  assert.deepEqual(seven.measurements, buildYfRecipe(hall).measurements);
  const earlier = calculateTimberRecipe({...hall,rendering_version:'timber-render.v1'});
  assert.equal(earlier.provenance.rendering_version,'timber-render.v1');
  const shaft = recipe => recipe.parts.find(part=>part.role==='shuttle_column' && part.shape).shape.parameters;
  assert.ok(shaft(seven).cad_faces.length, 'the current column shaft uses CAD smoothing groups');
  assert.equal(shaft(earlier).cad_faces,undefined,'the earlier column shaft retains its original face treatment');
  assert.throws(()=>calculateTimberRecipe({...hall,rendering_version:'unknown'}));
  assert.throws(() => calculateTimberRecipe({ ...request, worker: '/other' }));
  await registerTimberRuntime(root);
  const file = path.join(root, 'request.json');
  await fs.writeFile(file, JSON.stringify(request));
  const script = `
    module AlmaSketchupMCP; STATE_DIR = ARGV.fetch(0); end
    input = JSON.parse(File.read(ARGV.fetch(1)))
    rules = AlmaSketchupMCP::TimberRuleCompiler
    result = rules.compile(input)
    raise 'unstable cache' unless rules.compile(input).equal?(result)
    raise 'mutable cache' unless result.fetch('parts').frozen?
    puts JSON.generate([result.fetch('root_id'), result.fetch('parts').size])
  `;
  const args = ['-r./sketchup_plugin/alma_sketchup_mcp/timber_rule_compiler', '-e', script, root, file];
  const { stdout } = await ruby('ruby', args);
  assert.deepEqual(JSON.parse(stdout), [id, expected.parts.length]);
  const configPath = path.join(root, 'timber-rule-runtime.json');
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  await fs.writeFile(configPath, JSON.stringify({ ...config, worker_sha256: '0'.repeat(64) }));
  await assert.rejects(ruby('ruby', args), /configured timber rules changed/);
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
console.log('Both native timber rule sets and the standalone Ruby compiler use the source-bound recipes.');
