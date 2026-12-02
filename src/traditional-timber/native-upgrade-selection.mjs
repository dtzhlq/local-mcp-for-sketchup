import { timberMemberPath } from './native-root-upgrades.mjs';
import { AgentContractError } from '../agent-contract.mjs';
import { modelIdentityForAdoption, modelKeyForIdentity } from '../model-identity.mjs';
import { parameterSourceDocumentBinding, parameterSourcesForSelectedRoots } from '../model-accessibility-parameter-discovery.mjs';
import { verifiedUpgradeGeometry, explicitMemberProposal, timberUpgradeTimeout } from './native-upgrade.mjs';

const blocked = (code, reason, details = {}) => ({convertible:false, code, reason, ...details});
const selectionLimit = 32;
const rootPath = value => value.split('.')[0];
const inside = (path, parent) => path === parent || path.startsWith(parent + '.');

export function nativeUpgradeMembers(entry, graph) {
  const task = entry.source.task;
  const root = entry.target.entity_path;
  const members = [{part_id:'@root', entity_path:root, scope:'root'}];
  if (!['traditional_timber','traditional_assembly'].includes(task?.kind)) return members;
  const children = graph.nodes.filter(node => node.node_type === 'occurrence' && node.parent_entity_path === root);
  const definitions = new Map(Object.entries(entry.definition_map || {}).map(([logical, actual])=>[actual,logical]));
  const declared = new Map((task.assembly?.assemblies || []).map(part=>[part.id,{part_id:part.id, family:part.family, scope:'member'}]));
  for (const node of children) {
    const key = definitions.get(node.entity_definition_name);
    if (!key?.startsWith('PG2_' + task.id + '-')) continue;
    const logical = key.slice(4);
    if (entry.identity_map?.[logical] !== node.reference) continue;
    const partId = logical.slice(task.id.length+1);
    if (task.kind === 'traditional_assembly' && !declared.has(partId)) continue;
    const previous = declared.get(partId);
    if (previous?.entity_path || previous?.ambiguous) {
      declared.set(partId, {...previous,entity_path:null,ambiguous:true});
    } else {
      declared.set(partId, {...previous, part_id:partId, scope:'member',entity_path:node.entity_path});
    }
  }
  if (task.kind==='traditional_timber') {
    for (const node of graph.nodes) {
      if (node.node_type!=='occurrence' || node.entity_type!=='component_instance' || node.parent_entity_path===root ||
          !node.entity_path.startsWith(root+'.') || !definitions.has(node.entity_definition_name)) continue;
      const path=timberMemberPath(entry, graph, node);
      if (path?.length>1) declared.set('@path/'+path.join('/'),{
        part_id:'@path/'+path.join('/'), scope:'member', entity_path:node.entity_path, placement_path:path
      });
    }
  }
  return [...members,...declared.values()];
}

export async function previewNativeTimberSelection(gateway, inputs) {
  if (inputs.runtime !== 'queue' || Object.keys(inputs.timber_upgrade || {}).join() !== 'selection' ||
      inputs.timber_upgrade.selection !== 'current') {
    throw new AgentContractError('INVALID_ARGUMENT','Use timber_upgrade: {selection:"current"} for read-only selection discovery.');
  }
  const timeoutMs = timberUpgradeTimeout(inputs);
  const adoption = await gateway.bridge.adopt_open_model({runtime:'queue', read_only:true, recursive:false,
    assembly_projection:true, include_selection_paths:true, timeoutMs});
  if (adoption.read_only !== true || adoption.runtime !== 'queue' || adoption.model_revision_complete !== true ||
      !/^sha256:[a-f0-9]{64}$/.test(adoption.model_revision || '')) {
    throw new AgentContractError('MODEL_REVISION_INCOMPLETE','Selection lookup requires a complete read-only native revision.');
  }
  const selected = adoption.selected_occurrences, count = adoption.selection_count;
  if (!Array.isArray(selected) || !Number.isInteger(count) || count < 0 || selected.length !== Math.min(selectionLimit,count) ||
      selected.some(item=>!/^pid:[1-9]\d*(?:\.[1-9]\d*)*$/.test(item?.entity_path))) {
    throw new AgentContractError('CAPABILITY_UNSUPPORTED','The current plug-in must report document-bound selection occurrence paths.');
  }
  if (count > selectionLimit) throw new AgentContractError('INVALID_ARGUMENT','Select at most 32 occurrences per preview.');
  const document = parameterSourceDocumentBinding(adoption);
  const roots = [...new Set(selected.map(row=>rootPath(row.entity_path)))];
  const modelKey = modelKeyForIdentity(modelIdentityForAdoption(adoption));
  const result = {kind:'native_timber_selection_preview', model_key:modelKey, model_revision:adoption.model_revision,
    selection_count:count, selections:[], convertible_count:0, execution_started:false};
  if (!count) return {...result,next_step:'Select a building root or a member in SketchUp and run this preview again.'};
  const sources = await parameterSourcesForSelectedRoots(gateway.taskStore, adoption, roots);
  const caps = (await gateway.bridge.get_capabilities({runtime:'queue',timeoutMs})).runtime;
  const contexts = new Map();
  for (const selectedRow of selected) {
    const path = selectedRow.entity_path, root = rootPath(path), matches = sources.get(root);
    const row = {...selectedRow, candidates:[]};
    result.selections.push(row);
    if (matches.length !== 1) {
      Object.assign(row, matches.length ? blocked('SOURCE_AMBIGUOUS','Multiple creation sources claim this root.') :
        blocked('SOURCE_NOT_RECORDED','No trusted creation baseline or signed delivery covers this selected root.'));
      continue;
    }
    const source = {...matches[0], documentBinding:document};
    row.creation_task_id = source.record.creation_task_id;
    row.source_kind = source.entry.source.task?.kind || source.entry.source.kind;
    row.source_evidence = source.receipt ? 'verified_saved_delivery' : 'document_creation_index';
    row.root_path = root;
    if (!contexts.has(root)) {
      try {
        const checked = await verifiedUpgradeGeometry(gateway,source,timeoutMs,adoption.model_revision,caps,
          selected.map(item=>item.entity_path).filter(p=>p.startsWith(root+'.')));
        if (checked.document !== document || checked.modelKey !== modelKey) throw new AgentContractError('MODEL_IDENTITY_MISMATCH','The active document changed during selection discovery.');
        contexts.set(root, {checked,members:nativeUpgradeMembers(source.entry,checked.graph)});
      } catch (error) {
        if (!(error instanceof AgentContractError)) throw error;
        contexts.set(root, {error});
      }
    }
    const {checked,members,error} = contexts.get(root);
    if (error) { Object.assign(row,blocked(error.code,error.message,{affected_selection_path:path,source_root:root,details:error.details})); continue; }
    // Selecting a root enumerates its direct source members. A nested face
    // refers to its containing semantic member and explicitly names that target.
    const relevant = path === root ? members.filter(m=>!m.placement_path) :
      members.filter(m=>m.scope==='member' && m.entity_path && inside(path,m.entity_path))
        .sort((a,b)=>b.entity_path.length-a.entity_path.length).slice(0,1);
    if (!relevant.length) { Object.assign(row,blocked('NO_SEMANTIC_MEMBER','The selected occurrence has no uniquely bound direct source member.')); continue; }
    for (const member of relevant) {
      if (!member.entity_path) {
        row.candidates.push({...member,...blocked('MEMBER_BINDING_MISSING','The recorded member has no unique current occurrence.')});
        continue;
      }
      try {
        const proposal = explicitMemberProposal(source, member.part_id, checked, caps);
        if (proposal.binding.member.entity_path !== member.entity_path) throw new AgentContractError('MODEL_REVISION_MISMATCH','The converter resolved a different occurrence.');
        row.candidates.push({...member, convertible:true, conversion:proposal.binding.member.conversion,
          occurrence:proposal.binding.member.occurrence, reviewed_inputs:proposal.reviewed_inputs});
        result.convertible_count++;
      } catch (error) {
        if (!(error instanceof AgentContractError)) throw error;
        const node=checked.graph.nodes.find(item=>item.entity_path===member.entity_path && item.node_type==='occurrence');
        row.candidates.push({...member,...blocked(error.code,error.message,{details:error.details}), ...(node?{occurrence:{
          world_transform:node.world_transform, assigned_material:node.material,
          definition_occurrences:node.entity_definition_occurrence_count??null}}:{})});
      }
    }
    row.convertible = row.candidates.some(c=>c.convertible);
  }
  result.next_step = result.convertible_count ? 'Choose one explicit candidate. Start reviewed_existing_model_edit with its reviewed_inputs and a fresh connection_task_id.' : 'See each selected occurrence for its source or geometry restriction.';
  return result;
}
