// The Ruby procedure invokes this local rule calculator with JSON on stdin.
// It has no queue, MCP client or model-writing interface.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveNativeGenericInput } from './native-generic.mjs';
import { buildTraditionalAssemblyRecipe } from './assembly-compiler.mjs';
import { previewYfBayChange, readYfBayActions } from './yf-bay-edit.mjs';
import { buildYfRecipe } from './yf-recipe.mjs';

export function calculateTimberRecipe(request) {
  const { kind, id, parameters, assembly, generic_edits, yf_member_edits, yf_bay_edit, rendering_version, ...extra } = request;
  if (Object.keys(extra).length || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(id)) {
    throw new Error('Expected a timber rule request with a stable ID.');
  }
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
    throw new Error('Expected a timber parameter dictionary.');
  }
  if (rendering_version !== undefined && (kind !== 'traditional_timber' || !['timber-render.v1','timber-render.v2'].includes(rendering_version))) {
    throw new Error('Unsupported timber rendering version.');
  }
  if (kind === 'traditional_assembly') {
    if(yf_member_edits!==undefined || yf_bay_edit!==undefined) throw Error('YF member edits require a traditional_timber source');
    const source={kind,id,assembly,parameters};
    if(generic_edits===undefined)return buildTraditionalAssemblyRecipe(source);
    const resolved=resolveNativeGenericInput(source,generic_edits);
    return {...buildTraditionalAssemblyRecipe(resolved.task),native_migrations:resolved.migrations};
  }
  if(generic_edits!==undefined)throw Error('Generic assembly edits require a traditional_assembly source.');
  if (kind === 'traditional_timber' && assembly === undefined) {
    const recipe=buildYfRecipe({id,parameters,memberEdits:yf_member_edits,legacyRendering:rendering_version==='timber-render.v1'});
    if(yf_bay_edit)recipe.yf_bay_preview=previewYfBayChange(recipe,{...yf_bay_edit,actions:readYfBayActions(yf_bay_edit.actions)});
    return recipe;
  }
  throw new Error('Unknown timber rule set.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const input = fs.readFileSync(0, 'utf8');
    if (Buffer.byteLength(input) > 2 * 1024 * 1024) throw new Error('Timber rule input exceeds 2 MiB.');
    const result = JSON.stringify(calculateTimberRecipe(JSON.parse(input)));
    if (Buffer.byteLength(result) > 96 * 1024 * 1024) throw new Error('Timber recipe exceeds 96 MiB.');
    process.stdout.write(result);
  } catch (error) {
    process.stderr.write(String(error.message).slice(0, 4096));
    process.exitCode = 1;
  }
}
