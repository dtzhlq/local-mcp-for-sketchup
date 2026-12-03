import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {SketchUpBridge} from '../../src/bridge.mjs';
import {straightCorridorTask, squarePavilionTask} from '../../src/traditional-timber/examples.mjs';
import {buildTraditionalAssemblyRecipe} from '../../src/traditional-timber/assembly-compiler.mjs';
import {resolveNativeGenericInput} from '../../src/traditional-timber/native-generic.mjs';
import {TRADITIONAL_FAMILIES} from '../../src/traditional-timber/families.mjs';
import {prismVertices,addCylinder} from '../../src/primitive-operations.mjs';
import {compileModelAccessibilityTask} from '../../src/model-accessibility-tasks.mjs';

const tetra = height => ({primitive:'mesh',parameters:{vertices:[[0,0,0],[120,0,0],[15,145,0],[30,40,height]],
  faces:[[0,2,1],[0,1,3],[1,2,3],[2,0,3]],construction:'bulk'}});
const beamStart=[5000,0,1200], meshOrigin=[5000,500,1200];
const corridor=straightCorridorTask('family-corridor');
corridor.parameters.bay_lengths_mm=[1800];
corridor.parameters.width_mm=1600;corridor.parameters.eave_mm=220;
corridor.assembly.assemblies.find(p=>p.id==='frame').parameters={column_diameter_mm:180};
Object.assign(corridor.assembly.assemblies.find(p=>p.id==='roof').parameters,{rafter_spacing_mm:200,tile_pitch_mm:340});
corridor.assembly.assemblies.push(
  {id:'loose-beam',family:'beam_purlin',parameters:{start_mm:beamStart,end_mm:[5800,0,1200],width_mm:120,height_mm:180}},
  {id:'bracket',family:'bracket_or_seat',parameters:{type:'simple_seat',segment_id:'run',station_index:0,side:1,height_mm:70}},
  {id:'wall',family:'enclosure_opening',origin_mm:[3500,-2000,0],parameters:{width_mm:2000,height_mm:2300,opening:'rectangle',opening_width_mm:1150,opening_height_mm:1500,opening_base_mm:100}},
  {id:'window',family:'joinery_panel',origin_mm:[3500,-1000,0],parameters:{type:'lattice',width_mm:1500,height_mm:1100,bars:5}},
  {id:'step',family:'site_piece',origin_mm:[4000,1300,0],parameters:{type:'step',width_mm:750,depth_mm:450,height_mm:125}},
  {id:'custom',family:'explicit_geometry',origin_mm:meshOrigin,shape:tetra(230)},
  {id:'retained',family:'explicit_geometry',origin_mm:beamStart,shape:tetra(230),ports:{joint:[0,0,0]}}
);
corridor.assembly.connections.push({from:'loose-beam.start',to:'retained.joint',relation:'contact'});
corridor.instances=[{id:'family-corridor-target',origin_mm:[0,0,0]},{id:'family-corridor-copy',origin_mm:[0,11000,0]}];
delete corridor.placement;
const grid=squarePavilionTask('family-grid');
grid.parameters={bay_lengths_mm:[1600],width_mm:1400,column_height_mm:2300};
grid.placement.origin_mm=[0,-6500,0];
grid.assembly.assemblies=[grid.assembly.assemblies[0]];
grid.assembly.parameter_bindings={frame:{column_height_mm:'column_height_mm'}};
grid.assembly.connections=[];
const gridEdits={frame:{column_height_mm:2550}};
const edits={frame:{column_diameter_mm:250},roof:{rise_mm:820},eave:{rafter_spacing_mm:360},seat:{height_mm:610},
  'loose-beam':{width_mm:195},bracket:{height_mm:96},wall:{opening_width_mm:1420},window:{bars:8},step:{height_mm:175},
  custom:{shape_json:JSON.stringify(tetra(345))}};
const close=(actual,expected,label)=>assert(Number.isFinite(actual)&&Math.abs(actual-expected)<0.06,`${label}: expected ${expected}, found ${actual}`);
const xs=(points,i)=>[...new Set(points.map(p=>Math.round(p[i]*100)/100))].sort((a,b)=>a-b);
const span=(pts,i)=>{const v=xs(pts,i);return v.at(-1)-v[0];};
function expected(task,patch) {
  const params=resolveNativeGenericInput(task,{members:patch}).task;
  return buildTraditionalAssemblyRecipe(params);
}
function rafterStations(recipe){
  const spec=Object.values(recipe.native_linear_members).find(p=>p.type==='copy_along');
  assert(spec?.runs.length===2,'Expected two straight rafter arrays');
  const pts=recipe.parts.find(p=>p.id===spec.geometry_id).shape.parameters.vertices;
  return xs(pts.filter(p=>Math.abs(p[1])<100),0);
}
const beforeRoof=expected(corridor,{}),afterRoof=expected(corridor,edits);
const checks=[...new Set([corridor,grid].flatMap(t=>t.assembly.assemblies.map(p=>p.family)))].sort();
assert.deepEqual(checks,Object.keys(TRADITIONAL_FAMILIES).sort());
assert(rafterStations(beforeRoof).length>rafterStations(afterRoof).length);
const [rootArg]=process.argv.slice(2);
if(rootArg==='--offline'){
  for(const [task,patch] of [[corridor,edits],[grid,gridEdits]]) {
    const compiled=compileModelAccessibilityTask(task);
    assert(compiled.bundle);
    const updated=expected(task,patch);
    assert(updated.parts.every(p=>p.id));
    console.log(task.id,'slots',updated.native_slots.length,'Parts',updated.parts.length);
  }
  const base=offlineMeasure({},{}), changed=offlineMeasure(edits,gridEdits);
  checkGeometry(base,false,base);
  checkGeometry(changed,true,base);
  console.log('11 families and the coincident mesh port checked against compiled geometry, before and after editing.');
  process.exit(0);
}
assert(rootArg,'Pass the isolated, currently open fixture directory, or --offline');
const root=await fs.realpath(rootArg),qa=path.join(root,'families-qa'),fixture=path.join(root,'fixture.skp'),state=path.join(root,'state');
await fs.mkdir(qa,{recursive:true});
const get=async name=>JSON.parse(await fs.readFile(path.join(qa,name+'.json'),'utf8'));
const previous=async name=>get(name).catch(err=>{if(err.code==='ENOENT')return null;throw err;});
const write=async(name,v)=>fs.writeFile(path.join(qa,name+'.json'),JSON.stringify(v,null,2)+'\n',{flag:'wx'});
const ready=JSON.parse(await fs.readFile(path.join(root,'ready.json'),'utf8'));
const {pid}=JSON.parse(await fs.readFile(path.join(root,'startup.json'),'utf8'));
assert(pid>1 && pid!==Number(process.env.SKETCHUP_QA_PROTECTED_PID) && /^27\./.test(ready.version) && ready.path===fixture && ready.state===state);
process.kill(pid,0);
const auth=process.env.SKETCHUP_QA_AUTHORIZATION_REF;assert(auth?.trim());
const opts={runtime:'queue',timeoutMs:180000};
const queue={queueDir:path.join(state,'queue'),responseDir:path.join(state,'responses'),processingDir:path.join(state,'processing'),cancellationDir:path.join(state,'cancellations')};
const bridge=new SketchUpBridge({queue,agentContract:{rootDir:path.join(qa,'tasks')},approval:{stateDir:path.join(qa,'approval')},sessionContract:{stateDir:path.join(qa,'sessions')},
  executionPolicy:{allowed_runtimes:['queue'],allow_queue_mutation:true,allow_direct_expert_queue_mutation:false,
    development_model_auto_approval:{enabled:true,authorization_ref:auth,allowed_roots:[root],allowed_risks:['S1','S2','S3'],max_affected_instances:200,allow_save_model:false}}});
const active=async()=>assert.equal((await bridge.get_model_info(opts)).source_path,fixture);
await active();
const cap=(await bridge.get_capabilities(opts)).runtime;
assert(cap.compatibility.ok && checks.every(f=>cap.native_procedures.registered_families.some(p=>p.id==='alma.timber.generic.'+f)));
const priorHost=await previous('host');
if(priorHost)assert.deepEqual(priorHost,{pid,fixture});else {
  const initial=(await bridge.inspect_model({...opts,includeSnapshot:true})).snapshot;
  assert(!initial.instances.length && !initial.groups.length);
  await write('host',{pid,fixture});
}
async function connect() {
  const task=await bridge.start_agent_task({intent:'discover',instruction:'Connect to isolated family test.',inputs:{topic:'connect',runtime:'queue',timeout_ms:opts.timeoutMs}});
  assert.equal(task.task_state,'completed',JSON.stringify(task.error));return task.task_id;
}
async function create(task) {
  if(await previous(task.id+'-created'))return;
  await active();
  let connection=await previous(task.id+'-connection');
  if(!connection){connection={id:await connect()};await write(task.id+'-connection',connection);}
  const ret=await previous(task.id+'-attempt') ?? await bridge.start_agent_task({intent:'create_model',instruction:'生成轻量原生构件族验收样件。',idempotency_key:'families-create-'+task.id,
    inputs:{runtime:'queue',timeout_ms:opts.timeoutMs,connection_task_id:connection.id,task}});
  if(!await previous(task.id+'-attempt'))await write(task.id+'-attempt',{task_id:ret.task_id,task_state:ret.task_state,error:ret.error});
  assert(!ret.error,JSON.stringify(ret.error));assert(['completed','awaiting_input'].includes(ret.task_state));
  await write(task.id+'-created',{id:ret.task_id});
}
for(const task of [corridor,grid])await create(task);
const snapshot=(await bridge.inspect_model({...opts,includeSnapshot:true})).snapshot;
async function binding(task,id) {
  const created=await get(task.id+'-created');
  const source=await bridge.taskStore.getTask(created.id,{includePrivate:true});
  const entries=source.private?.creation?.parameter_source?.entries??[];
  const entry=entries.find(e=>e.logical_instance_id===id && e.root_part_id===task.id);
  assert(entry,`No creation binding for ${id}: ${JSON.stringify(entries.map(e=>e.logical_instance_id))}`);
  const actual=snapshot.instances.find(i=>'pid:'+i.persistent_id===entry.target.entity_path);
  assert.equal(actual?.native_procedure?.procedure_type,'alma.timber.assembly');
  return {path:entry.target.entity_path,pid:actual.persistent_id,task};
}
const primary=await binding(corridor,corridor.instances[0].id), copy=await binding(corridor,corridor.instances[1].id);
const gridRoot=await binding(grid,'id-'+grid.id);
function metrics(id, points, contexts, target, rootOffset) {
  assert(points.length>0,`No native vertices at ${id}`);
  const index=points.map(p=>p.map(n=>Math.round(n*1000)/1000));
  const unique=[...new Set(index.map(p=>p.join(',')))].sort();
  const bounds=[0,1,2].map(i=>{const a=xs(points,i);return [a[0],a.at(-1)];});
  const out={world_bounds_mm:bounds,vertices:unique.length,geometry_hash:createHash('sha256').update(unique.join(';')).digest('hex'),
    family:target.native_procedure.procedure_type,entity_path:target.entity_path};
  const local=points.map(p=>p.map((n,i)=>n-rootOffset[i]));
  if(id==='frame') {
    const col=contexts.find(c=>c.name?.includes('column-prototype') && c.vertices.length);
    // Some SketchUp versions label the placed column by its station, leaving
    // the prototype name on its definition instead.
    const selected=col || contexts.find(c=>c.definition_name?.includes('column-prototype') && c.vertices.length);
    assert(selected,'Expected native column faces');
    const pts=selected.vertices.map(v=>v.world_position);
    out.column_diameter_mm=span(pts,0);out.column_height_mm=span(pts,2);
  }
  if(id==='eave') {
    const ref=contexts.find(c=>c.name?.endsWith('-eave-rafters'));
    assert(ref,'Missing the physical rafter assembly');
    const rafters=contexts.filter(c=>c.entity_path===ref.entity_path||c.entity_path.startsWith(ref.entity_path+'.'));
    const pts=rafters.flatMap(c=>c.vertices.map(v=>v.world_position.map((n,i)=>n-rootOffset[i])));
    out.rafter_stations_mm=xs(pts.filter(p=>Math.abs(p[1])<100),0);
  }
  if(id==='window'){
    const mid=(bounds[1][0]+bounds[1][1])/2, quarter=span(points,1)/4;
    out.bars=xs(points.filter(p=>Math.abs(Math.abs(p[1]-mid)-quarter)<0.03),0).length/2;
  }
  if(id==='wall')out.clear_width_mm=span(local.filter(p=>Math.abs(p[2]-100)<0.02),0);
  if(id==='loose-beam'){
    const a=local.filter(p=>Math.abs(p[0]-beamStart[0])<0.02);
    assert(a.length>=4);
    out.start_center_mm=[a[0][0],...[1,2].map(i=>{const v=xs(a,i);return (v[0]+v.at(-1))/2;})];
  }
  if(['custom','retained'].includes(id)){
    const key=p=>p.map(n=>Math.round(n*1000)/1000).join(',');
    out.local_vertices_mm=[...new Set(local.map(key))].sort();
    out.triangles=contexts.flatMap(c=>c.faces.flatMap(f=>f.triangles.map(t=>t.map(p=>key(p.map((n,i)=>n-rootOffset[i]))).sort().join(';')))).sort();
  }
  return out;
}
async function readRoot(root,rootOffset){
  await active();
  const a=await bridge.adopt_open_model({...opts,read_only:true,assembly_projection:true,recursive:true,recursive_roots:[root.path],recursive_limit:5000});
  assert.equal(a.assembly_projection_complete,true);
  const definitions=new Map(a.component_definition_summaries.map(d=>[d.name,d]));
  const members=root.task.assembly.assemblies.map(p=>{
    const matches=a.recursive_index.filter(e=>e.name===root.task.id+'-'+p.id && e.entity_path.startsWith(root.path+'.'));
    assert.equal(matches.length,1,`Expected one ${p.family} / ${p.id} on ${root.path}`);
    const m=matches[0],native=m.native_procedure ?? definitions.get(m.definition_name)?.native_procedure;
    assert.equal(native?.procedure_type,'alma.timber.generic.'+p.family);
    return {...m,native_procedure:native,slot:p.id};
  });
  const q=await bridge.query_model_geometry({...opts,targets:members.map(m=>m.entity_path),recursive:true,detail:'full',max_vertices:50000,max_contexts:1000});
  assert.equal(q.complete,true,'Native vertex read truncated');
  return Object.fromEntries(members.map(m=>{
    const cc=q.snapshot.contexts.filter(c=>c.entity_path===m.entity_path||c.entity_path.startsWith(m.entity_path+'.'));
    return [m.slot,metrics(m.slot,cc.flatMap(c=>c.vertices.map(v=>v.world_position)),cc,m,rootOffset)];
  }));
}
async function measure() {
  return {corridor:await readRoot(primary,[0,0,0]),grid:await readRoot(gridRoot,grid.placement.origin_mm),
    peer:await readRoot(copy,corridor.instances[1].origin_mm)};
}
const before=await previous('before') || await measure();
if(!await previous('before'))await write('before',before);
function checkMesh(observed,point,height) {
  const expected=tetra(height).parameters.vertices.map(p=>p.map((n,i)=>n+point[i]).join(',')).sort();
  assert.deepEqual(observed.local_vertices_mm,expected);
  const shape=tetra(height).parameters;
  const keys=shape.vertices.map(p=>p.map((n,i)=>n+point[i]).join(','));
  assert.deepEqual(observed.triangles,shape.faces.map(f=>f.map(i=>keys[i]).sort().join(';')).sort());
}
function checkGeometry(data,edited,baseline) {
  const c=data.corridor;
  close(data.grid.frame.column_height_mm,edited?2550:2300,'grid column height');
  close(c.frame.column_diameter_mm,edited?250:180,'path frame column diameter');
  close(c.roof.world_bounds_mm[2][1]-baseline.corridor.roof.world_bounds_mm[2][1],edited?170:0,'roof ridge rise');
  const stations=rafterStations(edited?afterRoof:beforeRoof);
  assert.equal(c.eave.rafter_stations_mm.length,stations.length,'number of physical rafter section boundaries');
  stations.forEach((x,i)=>close(c.eave.rafter_stations_mm[i],x,'physical rafter section position'));
  close(c.seat.world_bounds_mm[2][1],edited?610:450,'seat top elevation');
  const spanOf=(id,i)=>c[id].world_bounds_mm[i][1]-c[id].world_bounds_mm[i][0];
  close(spanOf('loose-beam',1),edited?195:120,'beam width');
  close(spanOf('bracket',2),edited?96:70,'column-top seat thickness');
  close(c.wall.clear_width_mm,edited?1420:1150,'opening width');
  assert.equal(c.window.bars,edited?8:5,'physical lattice bars');
  close(spanOf('step',2),edited?175:125,'step height');
  checkMesh(c.custom,meshOrigin,edited?345:230);checkMesh(c.retained,beamStart,230);
  c['loose-beam'].start_center_mm.forEach((n,i)=>close(n,beamStart[i],'beam port to retained mesh vertex'));
}
checkGeometry(before,false,before);
const applied=await previous('applied');
if(!applied) {
  const ops=[[primary,edits],[gridRoot,gridEdits]].map(([r,local])=>({op:'native_procedure_update',entity_path:r.path,instance_policy:'single',
    procedure_type:'alma.timber.assembly',parameters:{member_overrides:JSON.stringify(local)}}));
  let review=await previous('review');
  if(!review){
    review=await bridge.start_agent_task({intent:'reviewed_existing_model_edit',instruction:'逐族修改指定原生构件，核对同型副本和显式网格。',
      idempotency_key:'families-edit',inputs:{runtime:'queue',timeout_ms:opts.timeoutMs,targets:ops.map(o=>({entity_path:o.entity_path})),operations:ops,save_model:false}});
    await write('review',{task_id:review.task_id,task_state:review.task_state,error:review.error});
  }
  assert.equal(review.task_state,'approved',JSON.stringify(review.error));
  const stored=await bridge.taskStore.getTask(review.task_id);
  if(stored.state==='completed')await write('applied',{task_id:stored.task_id,recovered:true});
  else {
    await active();const {session_contract}=await bridge.create_queue_handshake({timeoutMs:opts.timeoutMs});
    assert.equal(stored.state,'approved','Previous submission is unresolved; inspect its existing task before continuing');
    assert(!await previous('submission-start'),'An earlier submission has no completion receipt; inspect the existing task');
    await write('submission-start',{task_id:review.task_id,pid});
    const result=await bridge.submit_agent_task_input({task_id:review.task_id,idempotency_key:'families-apply',input:{session_contract}});
    assert.equal(result.task_state,'completed',JSON.stringify(result.error));
    await write('applied',{task_id:result.task_id,state:result.task_state});
  }
}
const after=await measure();checkGeometry(after,true,before);
assert.deepEqual(after.peer,before.peer,'An occurrence or geometry of the shared copy changed');
assert.equal(after.corridor.retained.geometry_hash,before.corridor.retained.geometry_hash);
assert(Object.keys(edits).every(id=>after.corridor[id].geometry_hash!==before.corridor[id].geometry_hash));
if(!await previous('verified'))await write('verified',{pid,fixture,sketchup:ready.version,checked_families:checks,before,after,method:'Public reviewed edits; measured native vertices in the current model. The physical beam end is coincident with the retained tetrahedron port.'});
console.log('Verified all 11 families in the current fixture',pid);

// Exercise the same measurements using the original PartGraph and its explicit
// template placements. In live mode vertices and triangles come from SketchUp.
function offlineMeasure(corridorPatch,gridPatch) {
  function read(task,patch,offset){
    const recipe=expected(task,patch), byId=new Map(recipe.parts.map(p=>[p.id,p]));
    return Object.fromEntries(recipe.native_slots.map(slot=>{
      const contexts=[];
      function visit(ref,origin,entityPath) {
        assert(!ref.transform,'Offline fixture uses unrotated placements');
        const pos=origin.map((n,i)=>n+(ref.origin?.[i]??0));
        const part=byId.get(ref.part_id);
        let verts=[],triangles=[];
        if(part.shape) {
          const {primitive,parameters:p}=part.shape;
          if(primitive==='mesh'){
            verts=p.vertices;
            if(['custom','retained'].includes(slot.id))triangles=p.faces.map(f=>f.map(i=>p.vertices[i]));
          } else if(primitive==='profile_extrude') {
            verts=[p.outer,...(p.holes??[])].flatMap(loop=>prismVertices(p.origin,p.plane,loop,p.depth));
          } else if(primitive==='cylinder') {
            const tmp={groups:[],instances:[],materials:{}};
            addCylinder(tmp,{name:'column',...p});verts=tmp.groups[0].vertices;
          } else assert.fail('Unexpected fixture primitive '+primitive);
        }
        const world=p=>p.map((n,i)=>n+pos[i]);
        const context={name:part.id,entity_path:entityPath,vertices:verts.map(p=>({world_position:world(p)})),
          faces:triangles.map(t=>({triangles:[t.map(world)]}))};
        contexts.push(context);
        for(const [i,c] of (part.assembly?.children??[]).entries())visit(c,pos,entityPath+'.'+i);
      }
      visit(slot.placement,offset,'slot');
      const target={entity_path:'slot',native_procedure:{procedure_type:'alma.timber.generic.'+slot.family}};
      return [slot.id,metrics(slot.id,contexts.flatMap(c=>c.vertices.map(v=>v.world_position)),contexts,target,offset)];
    }));
  }
  return {corridor:read(corridor,corridorPatch,[0,0,0]),grid:read(grid,gridPatch,grid.placement.origin_mm)};
}
