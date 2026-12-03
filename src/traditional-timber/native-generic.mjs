import {sha256Canonical} from '../agent-contract.mjs';
import {TRADITIONAL_FAMILIES} from './families.mjs';
import {planTraditionalBayStructureChange} from './structure-edit.mjs';

export const GENERIC_NATIVE_ROOT='alma.timber.assembly';
export const genericNativeId=family=>'alma.timber.generic.'+family;

// Keep a local geometry fingerprint separate from the placement of its parent
// occurrence. A changed bay may move a window without changing its definition.
export function genericNativeSlots(plan, parts, rootId, sources) {
  const byId=new Map(parts.map(part=>[part.id,part]));
  const hashes=new Map();
  function geometry(id) {
    if(!hashes.has(id)){
      const p=byId.get(id);
      const children=p.assembly?.children.map(c=>({...c,geometry:geometry(c.part_id)}));
      hashes.set(id,sha256Canonical({shape:p.shape??null,material:p.material??null,children:children??[]}));
    }
    return hashes.get(id);
  }
  const root=byId.get(rootId);
  return plan.assemblies.map(member=>{
    const partId=rootId+'-'+member.id;
    const placement=root.assembly.children.find(c=>c.part_id===partId);
    return {id:member.id,family:member.family,part_id:placement?partId:null,
      placement:placement??null,geometry_hash:placement?geometry(partId):null,
      parameters:Object.fromEntries(Object.entries(sources[member.id]??{}).map(([key,p])=>[key,p.value]))};
  });
}

export function nativeGenericSupported(host, task) {
  const catalog=host?.native_procedures;
  if(task.kind!=='traditional_assembly'||!catalog?.api_available)return false;
  const families=new Set(catalog.registered_families?.filter(f=>f.version===1).map(f=>f.id));
  return families.has(GENERIC_NATIVE_ROOT)&&task.assembly.assemblies.every(p=>families.has(genericNativeId(p.family)));
}

// Retain the legacy physical definition closure and namespaced root bindings.
// The host attaches Procedures only inside this newly constructed definition.
export function attachGenericSourceToCreation(compiled,task) {
  const document=JSON.parse(compiled.inputs.code);
  const root=document.operations.find(op=>op.op==='component_definition'&&op.name==='PG2_'+task.id);
  if(!root)throw Error('Expected the compiled semantic assembly root');
  root.native_timber_assembly={kind:task.kind,id:task.id,parameters:structuredClone(task.parameters),assembly:structuredClone(task.assembly)};
  compiled.inputs.code=JSON.stringify(document);
  compiled.preflight.native_procedure={family:GENERIC_NATIVE_ROOT,slots:task.assembly.assemblies.map(p=>({id:p.id,family:genericNativeId(p.family)}))};
}

export function layoutKeyForSegment(assembly, segment) {
  const l=assembly.layout;
  if(l.kind==='grid'&&segment==='grid')return l.x_bays_parameter;
  if(l.kind==='path')return l.segments.find(s=>s.id===segment)?.bay_lengths_parameter;
}

export function nativeGenericBayPlan(task,change,memberOverrides={},customControlIds=[]) {
  const planned=planTraditionalBayStructureChange(task,change,{nativeControlSlots:true,memberOverrides,customControlIds});
  return {migration:planned.migration,task:planned.task};
}

export const GENERIC_NATIVE_FAMILIES=Object.keys(TRADITIONAL_FAMILIES).map(genericNativeId);

// This runs in the same offline rule process used by the in-model Procedure.
// Root values are source design units. Local family values are geometry units.
export function resolveNativeGenericInput(source, edits) {
  const task=structuredClone(source);
  if(!edits || typeof edits!=='object' || Array.isArray(edits) ||
    Object.keys(edits).some(key=>!['design','topology','members'].includes(key)))throw Error('Invalid native assembly edit');
  const design=edits.design??{}, members=edits.members??{}, topology=edits.topology??[];
  if(!Array.isArray(topology)||topology.length>40)throw Error('Invalid bay topology history');
  const postTopology={};
  for(const [key,value] of Object.entries(design)) {
    const before=task.parameters[key];
    if(topology.length && Array.isArray(before) && Array.isArray(value)){
      const changes=topology.filter(change=>layoutKeyForSegment(task.assembly,change.segment_id)===key);
      const finalLength=before.length+changes.reduce((count,change)=>count+(change.operation==='insert_bay'?1:-1),0);
      if(changes.length && value.length===finalLength){postTopology[key]=value;continue;}
    }
    if(!Object.hasOwn(task.parameters,key)||typeof before!==typeof value||
        Array.isArray(before)&&(!Array.isArray(value)||before.length!==value.length))
      throw Error('Changing bay count requires an explicit insert or remove proposal: '+key);
    task.parameters[key]=value;
  }
  const migrations=[];
  let next=task;
  for(const change of topology) {
    const result=planTraditionalBayStructureChange(next,change,{nativeControlSlots:true});
    next=result.task;
    if(result.migration.removed_member_ids?.length)pruneInactiveParameters(next);
    migrations.push(result.migration);
  }
  for(const [key,value] of Object.entries(postTopology)){
    if(value.length!==next.parameters[key].length)throw Error('Dimensions must match the migrated bay count: '+key);
    next.parameters[key]=value;
  }
  const active=next.assembly;
  const applied=new Map();
  const assign=(part,key,value)=>{
    const addr=part.id+'.'+key;
    if(applied.has(addr)&&JSON.stringify(applied.get(addr))!==JSON.stringify(value))throw Error('Conflicting connected overrides: '+addr);
    applied.set(addr,value);
    part.parameters={...part.parameters,[key]:value};
    if(active.parameter_bindings?.[part.id])delete active.parameter_bindings[part.id][key];
  };
  for(const [id,patch] of Object.entries(members)) {
    const part=active.assemblies.find(p=>p.id===id);
    if(!part && migrations.some(m=>m.removed_member_ids?.includes(id)))continue;
    if(!part||!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('Missing semantic member for local override: '+id);
    for(const [key,value] of Object.entries(patch)) {
      if(['segment_id','bay_index','station_index','side'].includes(key))throw Error('Use an explicit structure migration for member addressing: '+id+'.'+key);
      if(part.family==='explicit_geometry'&&key==='shape_json') {part.shape=JSON.parse(value);continue;}
      if(part.family==='eave_unit'&&['rafter_width_mm','rafter_height_mm','rafter_spacing_mm'].includes(key)) {
        const roof=active.assemblies.find(p=>p.family==='roof_unit');
        if(!roof)throw Error('Missing roof connection for '+id);
        assign(roof,key,value); continue;
      }
      if(!TRADITIONAL_FAMILIES[part.family].parameters.includes(key))throw Error('Unknown native member parameter '+id+'.'+key);
      assign(part,key,value);
    }
  }
  pruneInactiveParameters(next);
  return {task:next,migrations};
}

function pruneInactiveParameters(next) {
  const active=next.assembly;
  // A locally overridden binding can remove the sole consumer of a design
  // parameter. Keep the immutable source intact and trim only this evaluated copy.
  const layout=active.layout;
  const used=new Set([layout.width_parameter,layout.depth_parameter,layout.x_bays_parameter,
    ...(layout.segments??[]).map(s=>s.bay_lengths_parameter),...Object.values(active.parameter_bindings??{}).flatMap(Object.values)]);
  if(active.mode==='song_informed')used.add('fen_mm');
  function visit(x){if(typeof x==='string'&&x.startsWith('$'))used.add(x.slice(1));else if(x&&typeof x==='object')Object.values(x).forEach(visit);}
  for(const part of active.assemblies){visit(part.shape);visit(part.ports);}
  for(const key of Object.keys(next.parameters))if(!used.has(key)){
    delete next.parameters[key];if(active.parameter_sources)delete active.parameter_sources[key];if(active.parameter_units)delete active.parameter_units[key];
  }
}

export function nativeRootAliases(task) {
  const a=task.assembly,l=a.layout;
  const map={bay_lengths:l.x_bays_parameter??l.segments?.[0]?.bay_lengths_parameter,depth_mm:l.depth_parameter??l.width_parameter};
  for(const k of ['column_height_mm','rise_mm']) {
    const part=a.assemblies.find(member=>a.parameter_bindings?.[member.id]?.[k]);
    if(part) map[k]=a.parameter_bindings[part.id][k];
  }
  return Object.fromEntries(Object.entries(map).filter(([,k])=>k&&Object.hasOwn(task.parameters,k)));
}

export function genericNativeParameterPlan(task,current,request,manual={},customControlIds=[]) {
  const aliases=nativeRootAliases(task);
  const factor=k=>task.assembly.parameter_units?.[k]==='fen'?task.parameters.fen_mm:1;
  const convert=(v,f)=>Array.isArray(v)?v.map(i=>i*f):v*f;
  const design=JSON.parse(current.project_parameters??'{}');
  for(const [alias,k] of Object.entries(aliases)){
    const v=alias==='bay_lengths'?JSON.parse(current[alias]):current[alias];
    design[k]=convert(v,1/factor(k));
  }
  const topology=JSON.parse(current.topology_changes??'[]');
  const members=JSON.parse(current.member_overrides??'{}');
  for(const [id,patch] of Object.entries(manual))members[id]={...members[id],...patch};
  const previous=customControlIds.length||request.structure_change ? resolveNativeGenericInput(task,{design,topology,members}) : null;
  const patch={};
  if(request.structure_change){
    if(request.changes||!current.bay_lengths)throw Error('A native bay migration requires one explicit topology change');
    const structural=nativeGenericBayPlan(previous.task,request.structure_change,members,customControlIds);
    const bayKey=structural.migration.bay_parameter;
    design[bayKey]=structural.task.parameters[bayKey];
    topology.push(request.structure_change);
    patch.topology_changes=JSON.stringify(topology);
    patch.bay_lengths=JSON.stringify(convert(design[bayKey],factor(bayKey)));
    const final=resolveNativeGenericInput(task,{design,topology,members});
    return {task:final.task,migrations:[...previous.migrations,structural.migration],patch,previous_task:previous.task};
  } else {
    if(!request.changes||typeof request.changes!=='object'||Array.isArray(request.changes)||!Object.keys(request.changes).length)throw Error('Missing native parameter changes');
    for(const [k,v] of Object.entries(request.changes)) {
      if(!Object.hasOwn(task.parameters,k))throw Error('Unknown source design parameter '+k);
      design[k]=v;
      const alias=Object.keys(aliases).find(a=>aliases[a]===k);
      if(alias) {const scaled=convert(v,factor(k));patch[alias]=Array.isArray(scaled)?JSON.stringify(scaled):scaled;}
      else patch.project_parameters=JSON.stringify({...JSON.parse(patch.project_parameters??current.project_parameters??'{}'),[k]:v});
    }
  }
  const resolved=resolveNativeGenericInput(task,{design,topology,members});
  return {task:resolved.task,migrations:resolved.migrations,patch,previous_task:previous?.task};
}
