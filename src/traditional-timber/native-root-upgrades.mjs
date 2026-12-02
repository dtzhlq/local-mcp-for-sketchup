import { AgentContractError } from '../agent-contract.mjs';
import { assertTraditionalAssemblyRuleBinding, TRADITIONAL_RENDER_VERSION } from './assembly-plan.mjs';
import { assertYfRuleBinding, resolveYfParameters } from './yf-rules.mjs';
import { GENERIC_NATIVE_ROOT, genericNativeId, nativeRootAliases } from './native-generic.mjs';
import { buildTraditionalAssemblyRecipe } from './assembly-compiler.mjs';
import { buildYfRecipe } from './yf-recipe.mjs';
import { YF_NATIVE_ROOT, YF_NATIVE_SECTIONS, YF_NATIVE_FAMILIES } from './native-yf-dian.mjs';

const authorized = new WeakSet();
export const isPlannedNativeTimberRootOperation = operation => authorized.has(operation);

const fail = message => { throw new AgentContractError('MODEL_REVISION_MISMATCH',message); };
const digest = value => /^sha256:[0-9a-f]{64}$/.test(value || '');
function genericRootParameters(task) {
  const aliases=nativeRootAliases(task), fields={};
  for(const [name,key] of Object.entries(aliases)) {
    const value=task.parameters[key], scale=task.assembly.parameter_units?.[key]==='fen' ? task.parameters.fen_mm : 1;
    fields[name]=Array.isArray(value) ? JSON.stringify(value.map(x=>x*scale)) : value*scale;
  }
  const used = new Set(Object.values(aliases));
  const extra=Object.fromEntries(Object.entries(task.parameters).filter(([key])=>!used.has(key)));
  if(Object.keys(extra).length) fields.project_parameters=JSON.stringify(extra);
  fields.member_overrides='{}';
  if(Object.hasOwn(aliases,'bay_lengths')) fields.topology_changes='[]';
  return fields;
}

function rootUpgrade({source,record,entry,partId,graph}, generic) {
  if(partId!=='@root') return null;
  const task=source.task, kind=task.kind, type=generic ? GENERIC_NATIVE_ROOT : YF_NATIVE_ROOT;
  if(source.part_id_aliases && Object.keys(source.part_id_aliases).length) fail('The stored part IDs were migrated and no exact native root mapping is available.');
  if(generic) {
    assertTraditionalAssemblyRuleBinding(source.rule_binding);
    if(source.rendering_version!==TRADITIONAL_RENDER_VERSION) fail('The stored assembly rendering version differs.');
  } else {
    try {assertYfRuleBinding(source.rule_binding);} catch(error) {fail(error.message);}
    if(source.rendering_version && !['timber-render.v1','timber-render.v2'].includes(source.rendering_version)) fail('The stored YF rendering version is unavailable.');
  }
  const rows=graph.nodes.filter(n=>n.node_type==='occurrence' && n.entity_path===entry.target.entity_path);
  const target=rows[0], expectedReference=entry.identity_map?.[entry.logical_instance_id];
  if(task.id!==entry.root_part_id || rows.length!==1 || target.parent_entity_path || target.entity_type!=='component_instance' || !expectedReference ||
    target.reference!==expectedReference || target.entity_definition_name!==entry.source_definition ||
    !digest(target.geometry_summary?.subtree_digest) || !digest(graph.model_revision) || !digest(record.source_record_hash)) {
    fail('The complete original root geometry, definition and instance reference must match the captured source.');
  }
  const materials=record.material_map;
  if(!materials || !Object.keys(materials).length || Object.values(materials).some(v=>typeof v!=='string'||!v)) fail('The original root material mapping is unavailable.');
  const legacy=!generic && (!source.rendering_version || source.rendering_version==='timber-render.v1');
  const design=legacy ? {...task.parameters,tile_detail:'detailed'} : task.parameters;
  const nativeParameters=generic ? genericRootParameters(task) : {...resolveYfParameters(design),member_overrides:'[]'};
  const required=generic ? [type,...new Set(task.assembly.assemblies.map(p=>genericNativeId(p.family)))] : YF_NATIVE_FAMILIES;
  const timberSource={
    task:{kind,id:task.id,parameters:structuredClone(design),...(generic?{assembly:structuredClone(task.assembly)}:{})},
    rendering_version:legacy ? 'timber-render.v1' : source.rendering_version, rule_binding:source.rule_binding,
    materials, root_reference:expectedReference, definition_name:entry.source_definition,
    subtree_digest:target.geometry_summary.subtree_digest, model_revision:graph.model_revision, source_record_hash:record.source_record_hash
  };
  const operation = {op:'native_procedure_attach',entity_path:target.entity_path,instance_policy:'single',
    procedure_type:type,parameters:nativeParameters,timber_source:timberSource};
  authorized.add(operation);
  return {operation,
    member:{part_id:partId,logical_id:entry.root_part_id,entity_path:target.entity_path,previous_definition:entry.source_definition,
      rule_binding:source.rule_binding,conversion:{source_family:kind,native_family:type,native_version:1,instance_policy:'single',
        required_families:required,input_geometry:'isolated_original_definition_tree',generated_output:'native_timber_assembly',
        material_bindings:materials,parameter_sources:Object.entries(design).map(([parameter,value])=>({parameter,value,source:'captured_creation_parameters'}))}}};
}
// The saved creation maps bind both placement and definition. One definition may
// occur many times; identify its occurrence by the ordered placement names.
const rowsByGraph=new WeakMap();
const namesByEntry=new WeakMap();

export function timberMemberPath(entry, graph, target) {
  const root = entry.target.entity_path;
  if (!rowsByGraph.has(graph)) rowsByGraph.set(graph,new Map(graph.nodes.filter(n=>n.node_type==='occurrence').map(n=>[n.entity_path,n])));
  const rows=rowsByGraph.get(graph);
  if (!namesByEntry.has(entry)) namesByEntry.set(entry,new Map(Object.entries(entry.identity_map || {}).map(([name,reference])=>[reference,name])));
  const names=namesByEntry.get(entry);
  const steps = [];
  for (let row=target; row?.entity_path!==root; row=rows.get(row.parent_entity_path)) {
    if (!row || row.entity_type!=='component_instance' || !row.entity_path.startsWith(root+'.')) return null;
    const name = row.name || names.get(row.reference);
    if (!name || entry.identity_map?.[name]!==row.reference) return null;
    steps.unshift(name);
  }
  return steps;
}

const recipeCache = new WeakMap();
function sourceRecipe(graph, task, generic, design, legacy) {
  let requests = recipeCache.get(graph);
  if (!requests) { requests=new WeakMap(); recipeCache.set(graph,requests); }
  if (!requests.has(task)) {
    const recipe = generic ? buildTraditionalAssemblyRecipe(task) :
      buildYfRecipe({id:task.id,parameters:design,legacyRendering:legacy,memberEdits:{}});
    // Retain only semantic data for the current preview; geometry is generated
    // again by the registered Ruby callback in the destination model.
    const parts=new Map(recipe.parts.filter(p=>p.assembly).map(p=>[p.id,{role:p.role,children:p.assembly.children}]));
    requests.set(task,{parts,slots:recipe.native_slots,fields:recipe.native_member_fields,parameters:recipe.parameters});
  }
  return requests.get(task);
}

// This is the same source-role classification used by YfDianProcedures.family.
// The Ruby transaction also checks the regenerated family's ID before commit.
export function legacyYfMemberFamily(role, dimensions) {
  const prefix='alma.timber.yf_dian.';
  if (Object.hasOwn(YF_NATIVE_SECTIONS,role)) return prefix+'assembly.'+YF_NATIVE_SECTIONS[role];
  if (role==='po_zi_ling_window' && Object.hasOwn(dimensions,'bars')) return prefix+'member.lattice_window';
  if (role==='tiled_ridge' && Object.hasOwn(dimensions,'ridge_width_mm')) return prefix+'member.tiled_ridge';
  let kind='member';
  for (const [name, pattern] of [
    ['bracket',/bracket|^(dou|dou_ear|jiaohu|san|ludou|nidao|man|hua|guazi|ling|lower_ang|huatouzi|shuatou|corner_ludou|cross_ang|you_ang|diagonal_ang)$/],
    ['rafter',/rafter/], ['tile',/ridge_cap_tile|pan_tile|cover_tile|tile_end/],
    ['ridge',/ridge_course|ridge_white_mortar|tiled_ridge/], ['column',/column_stone|shuttle_column|^column$/],
    ['beam',/beam|purlin|fang|lane|mingfu|caofu|mojiao|liaoyan|post|brace|bearing/],
    ['joinery',/door|window|po_zi_ling|plain_infill/], ['ornament',/chiwei|beast|pinga|flame_pearl/]
  ]) if(pattern.test(role)){kind=name;break;}
  if (['column','beam','bracket'].includes(kind) && !Object.keys(dimensions).length) kind='member';
  if (kind!=='rafter' && Object.hasOwn(dimensions,'section_width_mm')) kind='beam';
  return prefix+'member.'+kind;
}

function memberUpgrade({source,record,entry,partId,graph}, generic) {
  const task=source.task;
  const declared=generic && task.assembly.assemblies.find(p=>p.id===partId);
  if (generic && (!declared || declared.family==='joinery_panel' && (declared.parameters?.type??'lattice')==='lattice')) return null;
  const path=partId.startsWith('@path/') ? partId.slice(6).split('/') : [task.id+'-'+partId];
  if (!path.length || path.some(n=>!n)) fail('Invalid selected placement path.');
  const rows=graph.nodes.filter(n=>n.node_type==='occurrence' && n.entity_type==='component_instance' &&
    n.entity_path.startsWith(entry.target.entity_path+'.') &&
    (n.name===path.at(-1) || !n.name && n.reference===entry.identity_map?.[path.at(-1)]) &&
    JSON.stringify(timberMemberPath(entry,graph,n))===JSON.stringify(path));
  if(rows.length!==1) fail('No native conversion can identify exactly one original member placement: '+partId);
  const target=rows[0];
  if(source.part_id_aliases && Object.keys(source.part_id_aliases).length) fail('Migrated member IDs cannot be matched to this original placement: '+partId);
  if(generic) {
    assertTraditionalAssemblyRuleBinding(source.rule_binding);
    if(source.rendering_version!==TRADITIONAL_RENDER_VERSION) fail('The stored assembly rendering version differs.');
  } else {
    assertYfRuleBinding(source.rule_binding);
    if(source.rendering_version && !['timber-render.v1','timber-render.v2'].includes(source.rendering_version)) fail('The authored YF renderer is unavailable.');
  }
  const legacy=!generic && (!source.rendering_version || source.rendering_version==='timber-render.v1');
  const design=legacy?{...task.parameters,tile_detail:'detailed'}:task.parameters;
  const recipe=sourceRecipe(graph,task,generic,design,legacy);
  let logical=task.id;
  for (const step of path) {
    const matches=recipe.parts.get(logical)?.children.filter(edge=>(edge.instance_id||edge.part_id)===step);
    if (matches?.length!==1) fail('The saved rule cannot identify placement '+step);
    logical=matches[0].part_id;
  }
  const part=recipe.parts.get(logical);
  if(!part || entry.definition_map?.['PG2_'+logical]!==target.entity_definition_name ||
      !digest(target.geometry_summary?.subtree_digest) || !digest(graph.model_revision) || !digest(record.source_record_hash)) {
    fail('The original definition or subtree binding is unavailable for '+partId);
  }
  const slot=generic && recipe.slots.find(s=>s.id===partId && s.part_id===logical);
  if(generic && !slot) fail('The saved rules have no geometry for '+partId);
  const dimensions=recipe.fields?.[logical]??{};
  const type=generic?genericNativeId(slot.family):legacyYfMemberFamily(part.role,dimensions);
  const materials=record.material_map;
  if(!materials || !Object.keys(materials).length || Object.values(materials).some(v=>typeof v!=='string'||!v)) fail('The original material binding is unavailable for '+partId);
  const selected={part_id:logical,placement_path:path,...(generic?{slot:partId}:{})};
  const parameters=generic?{}:{...recipe.parameters,...dimensions,member_overrides:'[]'};
  const captured = generic ? {...slot.parameters} : parameters;
  if (generic && slot.family==='eave_unit') {
    const roof=recipe.slots.find(item=>item.family==='roof_unit');
    for(const key of ['rafter_width_mm','rafter_height_mm','rafter_spacing_mm']) captured[key]=roof.parameters[key];
  }
  if (generic && slot.family==='explicit_geometry') captured.shape_json=JSON.stringify(declared.shape);
  if (generic && slot.family==='roof_unit') captured.tile_detail??=task.assembly.representation?.tile_detail??'surface';
  if (generic && ['enclosure_opening','joinery_panel'].includes(slot.family) && declared.parameters?.segment_id) delete captured.width_mm;

  const timberSource={task:{kind:task.kind,id:task.id,parameters:structuredClone(design),...(generic?{assembly:structuredClone(task.assembly)}:{})},
    rendering_version:legacy?'timber-render.v1':source.rendering_version,rule_binding:source.rule_binding,materials,
    root_reference:target.reference,definition_name:target.entity_definition_name,subtree_digest:target.geometry_summary.subtree_digest,
    model_revision:graph.model_revision,source_record_hash:record.source_record_hash,member:selected};
  const operation={op:'native_procedure_attach',entity_path:target.entity_path,instance_policy:'single',procedure_type:type,parameters,timber_source:timberSource};
  authorized.add(operation);
  return {operation,member:{part_id:partId,logical_id:logical,entity_path:target.entity_path,
    previous_definition:target.entity_definition_name,rule_binding:source.rule_binding,
    conversion:{source_family:generic?slot.family:part.role,native_family:type,native_version:1,instance_policy:'single',
      required_families:generic?[type]:YF_NATIVE_FAMILIES,input_geometry:'isolated_original_definition_tree',generated_output:'native_timber_member',
      material_bindings:materials,parameter_sources:Object.entries(captured).map(([parameter,value])=>({parameter,value,source:'captured_rule'}))}}};
}

export const genericRootUpgrade = args => args.partId==='@root' ? rootUpgrade(args,true) : memberUpgrade(args,true);
export const yfRootUpgrade = args => args.partId==='@root' ? rootUpgrade(args,false) : memberUpgrade(args,false);
