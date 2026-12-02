import { buildYfRecipe } from './yf-recipe.mjs';
import { occurrenceIndex, previewYfBayChange, readYfBayActions } from './yf-bay-edit.mjs';
import { YF_PARAMETER_RULES, yfRuleBinding, assertYfRuleBinding, resolveYfParameters } from './yf-rules.mjs';
import { AgentContractError } from '../agent-contract.mjs';

export const YF_NATIVE_ROOT = 'alma.timber.yf_dian.hall';
export const YF_NATIVE_SECTIONS = Object.freeze({
  timber_frame: 'frame', door_window_enclosure: 'enclosure', main_roof: 'roof',
  subsidiary_roof_frame: 'subsidiary', roof_ridges: 'ridges', paired_chiwei: 'chiwei', eave_terminals: 'terminals'
});
export const YF_NATIVE_MEMBERS = ['column', 'beam', 'bracket', 'rafter', 'tile', 'ridge', 'tiled_ridge', 'joinery', 'lattice_window', 'ornament', 'member'];
export const YF_NATIVE_FAMILIES = [YF_NATIVE_ROOT, ...Object.values(YF_NATIVE_SECTIONS).map(id=>'alma.timber.yf_dian.assembly.'+id),
  ...YF_NATIVE_MEMBERS.map(id=>'alma.timber.yf_dian.member.'+id)];

export function nativeYfSupported(capabilities, task) {
  if (task?.kind !== 'traditional_timber' || capabilities?.native_procedures?.api_available !== true) return false;
  const installed = new Set((capabilities.native_procedures.registered_families || []).filter(f=>f.version===1).map(f=>f.id));
  return YF_NATIVE_FAMILIES.every(id=>installed.has(id));
}

export function attachYfSourceToCreation(compiled, task) {
  const renderingVersion = compiled.bundle.provenance?.rendering_version;
  if (renderingVersion === 'timber-render.v1') return;
  const document = JSON.parse(compiled.inputs.code);
  const root = document.operations.find(op => op.op === 'component_definition' && op.name === 'PG2_' + task.id);
  if (!root) throw new Error('Missing compiled YF hall root');
  root.native_yf_dian = { id:task.id, parameters:structuredClone(task.parameters), rule_binding:yfRuleBinding(),
    ...(renderingVersion ? {rendering_version:renderingVersion} : {}) };
  compiled.inputs.code = JSON.stringify(document);
  compiled.preflight.native_procedure = {family:YF_NATIVE_ROOT, assemblies:Object.keys(YF_NATIVE_SECTIONS),
    supported_member_families:YF_NATIVE_MEMBERS, semantic_definitions:compiled.bundle.part_graph.parts.filter(p=>p.assembly).length };
}

// The normal review binds this inventory to its existing document revision.
export function reviewYfBayParameters(native, patch) {
  if (native?.procedure_type !== YF_NATIVE_ROOT || !patch ||
      !['side_bay_pairs','bay_change_actions'].some(key=>Object.hasOwn(patch,key))) return null;
  const inventory=native.yf_bay_edit;
  if (!inventory) throw new AgentContractError('CAPABILITY_UNSUPPORTED','The hall needs a current extension with occurrence-bound bay review.');
  try {
    const values={...native.parameters,...patch};
    const parameters=Object.fromEntries(Object.entries(values).filter(([key])=>Object.hasOwn(YF_PARAMETER_RULES,key)));
    const rows=Object.hasOwn(patch,'member_overrides') ? [...inventory.implicit_rows,...JSON.parse(patch.member_overrides)] : inventory.rows;
    const actions=readYfBayActions(values.bay_change_actions);
    const recipe=rows.length || actions.length || inventory.applied_actions.length
      ? buildYfRecipe({id:inventory.source_id,parameters,memberEdits:{}})
      : {parts:[],root_id:inventory.source_id,parameters};
    const result=previewYfBayChange(recipe,{...inventory,rows,actions});
    if(result.conflicts.length)throw new AgentContractError('OPERATION_NOT_ALLOWED','请先处理删跨影响的已改构件。',
      {details:{execution_started:false,yf_bay_change:result}});
    return result;
  } catch(error) {
    if(error instanceof AgentContractError)throw error;
    throw new AgentContractError('INVALID_ARGUMENT',error.message);
  }
}

// The native string is an explicit replacement list. Turn a member delta into
// a replacement using the live root read for this revision-bound Agent plan.
function patchYfMembers(native, source, design, patches) {
  if (!Array.isArray(patches) || !patches.length) throw Error('member_patches must be a nonempty list of occurrence paths and parameters.');
  const current = JSON.parse(native.parameters.member_overrides);
  if (!Array.isArray(current)) throw Error('Cannot read the existing hall member_overrides list.');
  const recipe = buildYfRecipe({id:source.task.id, parameters:design, memberEdits:{}, legacyRendering:source.rendering_version==='timber-render.v1'});
  const resolve = occurrenceIndex(recipe);
  const merged = new Map();
  function mergeRow(row) {
    if (!row || Object.keys(row).sort().join(',') !== 'parameters,path' ||
        !Array.isArray(row.path) || !row.path.length || !row.path.every(step => typeof step==='string' && step.length) ||
        !row.parameters || typeof row.parameters!=='object' || Array.isArray(row.parameters) || !Object.keys(row.parameters).length) {
      throw Error('Each member edit requires a placement path and a nonempty parameters object.');
    }
    const key = JSON.stringify(row.path);
    merged.set(key, {path:row.path, parameters:{...merged.get(key)?.parameters,...row.parameters}});
    return key;
  }
  for (const row of current) mergeRow(row);
  const touched = new Set(patches.map(mergeRow));
  const observed = new Map(native.yf_bay_edit.rows.map(row => [JSON.stringify(row.path),row.parameters]));
  for (const key of touched) {
    const row = merged.get(key), part = resolve(row.path);
    if (!part) throw Error('Unknown hall member placement: '+row.path.join(' / '));
    const dimensions = recipe.native_member_fields[part.id] || {};
    const localDesign = {...design};
    for (const [field,value] of Object.entries({...observed.get(key),...row.parameters})) {
      if (field!=='side_bay_pairs' && Object.hasOwn(YF_PARAMETER_RULES,field) && value!=null) {
        localDesign[field] = value;
      } else if (!Object.hasOwn(dimensions,field) || !Number.isFinite(value) ||
          (field==='bars' ? !Number.isInteger(value) || value<1 || value>128 : value<0.001)) {
        throw Error('Invalid member parameter '+field+' at '+row.path.join(' / '));
      }
    }
    resolveYfParameters(localDesign);
  }
  return JSON.stringify([...merged.values()]);
}

export function yfNativeRootChange(source,native,request) {
  const current=native.parameters, inventory=native.yf_bay_edit;
  if(!inventory || source.task?.id!==inventory.source_id || source.task.kind!=='traditional_timber')
    throw new AgentContractError('MODEL_REVISION_MISMATCH','The selected hall does not match this creation source.');
  assertYfRuleBinding(source.rule_binding);
  assertYfRuleBinding(inventory.rule_binding);
  const fail=message=>{throw new AgentContractError('INVALID_ARGUMENT',message);};
  if(!!request.changes===!!request.structure_change)fail('Provide hall dimension changes or a symmetric bay change.');
  let patch=request.changes;
  if(request.structure_change) {
    const action=request.structure_change;
    if(!['insert_bay_pair','remove_bay_pair'].includes(action.operation) ||
        Object.keys(action).some(k=>!['operation','member_actions'].includes(k)))fail('The hall supports insert_bay_pair or remove_bay_pair at the two outer ends.');
    patch={side_bay_pairs:inventory.from_pairs+(action.operation==='insert_bay_pair'?1:-1)};
    if(Object.hasOwn(action,'member_actions'))patch.bay_change_actions=JSON.stringify(action.member_actions);
  } else if(!patch || typeof patch!=='object' || Array.isArray(patch) || !Object.keys(patch).length ||
    Object.keys(patch).some(k=>k!=='member_patches' && !Object.hasOwn(YF_PARAMETER_RULES,k)))fail('Use the original hall design parameter names or occurrence-bound member_patches.');
  try {
    const design = resolveYfParameters(Object.fromEntries(Object.entries({...current,...patch}).filter(([key])=>Object.hasOwn(YF_PARAMETER_RULES,key))));
    if (Object.hasOwn(patch,'member_patches')) {
      const {member_patches,...rootPatch} = patch;
      patch = {...rootPatch,member_overrides:patchYfMembers(native,source,design,member_patches)};
    }
  }
  catch(err){fail(err.message);}
  return {patch,migration:reviewYfBayParameters(native,patch)};
}

export function yfDianCreationExample() {
  return { tool:'start_agent_task', arguments:{intent:'create_model', instruction:'建立五间十架椽殿堂，保留整殿和单件的规则参数。',
    idempotency_key:'replace-with-a-stable-creation-key', inputs:{runtime:'queue', connection_task_id:'<connect task ID>',
      task:{version:1,kind:'traditional_timber',id:'dian',units:'mm',parameters:{chi_mm:300,tile_detail:'light'},placement:{origin_mm:[0,0,0]}}}} };
}
