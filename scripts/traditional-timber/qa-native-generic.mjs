import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {SketchUpBridge} from '../../src/bridge.mjs';
import {straightCorridorTask} from '../../src/traditional-timber/examples.mjs';
import {GENERIC_NATIVE_ROOT,nativeGenericSupported} from '../../src/traditional-timber/native-generic.mjs';

const [fixtureDirectory,stage='create']=process.argv.slice(2);
assert.ok(fixtureDirectory,'Usage: node scripts/traditional-timber/qa-native-generic.mjs FIXTURE_DIRECTORY STAGE');
const root=await fs.realpath(fixtureDirectory),state=path.join(root,'state'),fixture=path.join(root,'fixture.skp');
const ready=JSON.parse(await fs.readFile(path.join(root,'ready.json')));
assert.equal(ready.path,fixture);assert.equal(ready.state,state);
const qa=path.join(root,'generic-qa');
await fs.mkdir(qa,{recursive:true});
const put=(name,value)=>fs.writeFile(path.join(qa,name+'.json'),JSON.stringify(value,null,2)+'\n');
const get=async name=>JSON.parse(await fs.readFile(path.join(qa,name+'.json')));
const saved=async name=>get(name).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
const auth=process.env.SKETCHUP_QA_AUTHORIZATION_REF;
assert.ok(auth?.trim(),'Explicit dedicated-fixture authorization reference required');
const opts={runtime:'queue',timeoutMs:120000};
const queue={queueDir:path.join(state,'queue'),responseDir:path.join(state,'responses'),processingDir:path.join(state,'processing'),cancellationDir:path.join(state,'cancellations')};
const bridge=new SketchUpBridge({queue,agentContract:{rootDir:path.join(qa,'tasks')},approval:{stateDir:path.join(qa,'approval')},sessionContract:{stateDir:path.join(qa,'sessions')},executionPolicy:{
  allowed_runtimes:['queue'],allow_queue_mutation:true,allow_direct_expert_queue_mutation:false,auto_approve_risks:[],
  development_model_auto_approval:{enabled:true,authorization_ref:auth,allowed_roots:[root],allowed_risks:['S1','S2','S3'],max_affected_instances:100,allow_save_model:false}}});
const info=await bridge.get_model_info(opts);
assert.equal(info.source_path,fixture);
const task=straightCorridorTask('native-qa-corridor');
task.parameters.bay_lengths_mm=[3000,3000];
task.assembly.assemblies.push({id:'window-B',family:'joinery_panel',parameters:{type:'lattice',segment_id:'run',bay_index:1,bars:6}},
  {id:'seat-support',family:'bracket_or_seat',parameters:{type:'simple_seat'}});
const catalog=(await bridge.get_capabilities(opts)).runtime;
assert.ok(catalog.compatibility?.ok,JSON.stringify(catalog.compatibility));
assert.ok(nativeGenericSupported(catalog,task),'Current host lacks the generic native root or required member families');
const connect=async()=>{
  const r=await bridge.start_agent_task({intent:'discover',instruction:'Connect to this QA document for the reviewed action.',inputs:{runtime:'queue',topic:'connect'}});
  assert.equal(r.task_state,'completed',JSON.stringify(r.error));
  return r.task_id;
};
const inspect=async()=>(await bridge.inspect_model({...opts,includeSnapshot:true})).snapshot;
const near=(a,b,tolerance=0.05)=>assert.ok(Math.abs(a-b)<tolerance,`Observed ${a} mm, expected ${b} mm`);
async function measure(source) {
  const a=await bridge.adopt_open_model({...opts,read_only:true,assembly_projection:true,recursive:true,
    recursive_roots:[source.root_path],recursive_limit:5000});
  assert.equal(a.assembly_projection_complete,true);
  const index=a.recursive_index, byName=suffix=>index.find(e=>e.name===task.id+'-'+suffix);
  const window=byName('window-B'),frame=byName('frame'),roof=byName('roof'),seat=byName('seat-support');
  assert.ok(window&&frame&&roof&&seat,'Expected the four modeled assemblies in the native occurrence tree');
  const q=await bridge.query_model_geometry({...opts,targets:[window.entity_path,frame.entity_path],recursive:true,detail:'full',max_vertices:50000,max_contexts:1000});
  assert.equal(q.complete,true);
  const rowGeometry=q.snapshot.contexts;
  const verts=rowGeometry.filter(g=>g.entity_path.startsWith(window.entity_path+'.')).flatMap(g=>g.vertices.map(v=>v.world_position));
  assert.ok(verts.length>24);
  const ax=(points,axis)=>points.map(p=>p[axis]);
  const range=(points,axis)=>[Math.min(...ax(points,axis)),Math.max(...ax(points,axis))];
  const [y0,y1]=range(verts,1),mid=(y0+y1)/2,quarter=(y1-y0)/4;
  const barVertices=verts.filter(p=>Math.abs(Math.abs(p[1]-mid)-quarter)<0.02);
  const barFacesX=new Set(barVertices.map(p=>Number(p[0].toFixed(3))));
  assert.ok(barFacesX.size>=2&&barFacesX.size%2===0);
  const columns=rowGeometry.filter(g=>g.entity_path.startsWith(frame.entity_path+'.')&&g.name?.includes('column-prototype')&&g.vertices.length);
  const centers=[...new Set(columns.map(g=>{const [x0,x1]=range(g.vertices.map(v=>v.world_position),0);return Number(((x0+x1)/2).toFixed(3));}))].sort((x,y)=>x-y);
  assert.ok(centers.length>=2,'Expected measured column centers from cylinder vertices');
  const e=a.entities.find(e=>'pid:'+e.persistent_id===source.root_path)??index.find(e=>e.entity_path===source.root_path);
  const visibleNative=window.native_procedure;
  return {root:source.root_path,revision:q.model_revision,root_parameters:e.native_procedure?.parameters,window_path:window.entity_path,
    window_type:visibleNative?.procedure_type,window_parameters:visibleNative?.parameters,
    guest_definition:window.entity_definition_persistent_id,window_bars:barFacesX.size/2,window_x_mm:range(verts,0),
    column_centers_x_mm:centers,bay_lengths_mm:centers.slice(1).map((v,i)=>v-centers[i]),roof_width_mm:(roof.world_bounding_box??roof.bounding_box).w,
    control_overrides:e.native_procedure?.assembly_member_overrides,geometry_handle:q.snapshot_handle};
}
async function readLinearGeometry(source,current){
  const {buildTraditionalAssemblyRecipe}=await import('../../src/traditional-timber/assembly-compiler.mjs');
  const recipe=buildTraditionalAssemblyRecipe({...task,parameters:{...task.parameters,bay_lengths_mm:current.bay_lengths_mm}});
  const adoption=await bridge.adopt_open_model({...opts,read_only:true,assembly_projection:true,recursive:true,recursive_roots:[source.root_path],recursive_limit:5000});
  assert.equal(adoption.assembly_projection_complete,true);
  const index=adoption.recursive_index, report={};
  for(const [member,spec] of Object.entries(recipe.native_linear_members)){
    const target=index.find(row=>row.name===member);assert.ok(target,member);
    const q=await bridge.query_model_geometry({...opts,targets:[target.entity_path],recursive:true,detail:'full',max_vertices:50000,max_contexts:1000});
    assert.equal(q.complete,true);
    // Assembly adoption shows two levels. Resolve the actual nested occurrences
    // measured below this exact root against SketchUp's definition catalogue.
    const definitions=new Map(adoption.component_definition_summaries.map(def=>[def.name,def]));
    const programs=q.snapshot.contexts.flatMap(row=>{
      const def=definitions.get(row.definition_name);
      return def?.native_procedure?.procedure_type===spec.type ? [{entity_path:row.entity_path,native_procedure:def.native_procedure}] : [];
    });
    assert.equal(programs.length,spec.type==='copy_along'?2:1,member+' built-in procedures');
    if(spec.runs)assert.deepEqual(programs.map(p=>p.native_procedure.parameters.count).sort((a,b)=>a-b),spec.runs.map(r=>r.count).sort((a,b)=>a-b));
    const actual=q.snapshot.contexts.flatMap(row=>row.vertices.map(v=>v.world_position));
    const expected=recipe.parts.find(p=>p.id===spec.geometry_id).shape.parameters.vertices;
    const buckets=points=>{
      const map=new Map();
      for(const point of points){
        const key=point.map(v=>Math.floor(v/0.05)).join(',');
        if(!map.has(key))map.set(key,[]);map.get(key).push(point);
      }
      return map;
    };
    const check=(points,reference)=>{
      const map=buckets(reference);
      for(const p of points){
        const [x,y,z]=p.map(v=>Math.floor(v/0.05));let found=false;
        for(const a of [0,-1,1])for(const b of [0,-1,1])for(const c of [0,-1,1]){
          if(!found)found=(map.get([x+a,y+b,z+c].join(','))??[]).some(v=>Math.hypot(...p.map((n,i)=>n-v[i]))<=0.05);
        }
        assert.ok(found,member+' unexpected world vertex '+p);
      }
    };
    assert.ok(actual.length&&expected.length,member+' vertices');check(actual,expected);check(expected,actual);
    report[member]={entity_path:target.entity_path,programs:programs.map(p=>({entity_path:p.entity_path,type:spec.type,parameters:p.native_procedure.parameters})),
      observed_vertices:actual.length,source_vertices:expected.length,bidirectional_vertex_tolerance_mm:0.05,geometry_handle:q.snapshot_handle};
  }
  assert.equal(Object.keys(report).length,2);
  await put('linear-readback-'+current.bay_lengths_mm.join('-'),report);
  console.log(JSON.stringify(report));
}
const edits={member:{member_overrides:JSON.stringify({'window-B':{bars:9}})},resize:{bay_lengths:'[4200,3000]'}};
const requestFor=s=>({operation:s==='insert'?'insert_bay':'remove_bay',segment_id:'run',bay_index:s==='delete-occupied'?2:0,...(s==='insert'?{length_mm:2000}:{})});
async function reviewed(inputs) {
  const prior=await saved(stage+'-applied');
  if(prior?.task_state==='completed')return;
  const result=(await saved(stage+'-review'))??await bridge.start_agent_task({intent:'reviewed_existing_model_edit',instruction:'应用指定直廊的原生参数并保留已有手动覆盖。',idempotency_key:'generic-review-'+stage,inputs:{runtime:'queue',timeout_ms:600000,save_model:false,...inputs}});
  await put(stage+'-review',result);
  assert.equal(result.task_state,'approved',JSON.stringify(result.error??result.next_action));
  const receipt=await bridge.taskStore.getTask(result.task_id);
  if(receipt.state==='completed'){
    await put(stage+'-applied',{task_id:receipt.task_id,task_state:receipt.state,recovered:true});return;
  }
  let connection=await saved(stage+'-connection');
  if(!connection){
    connection={task_id:await connect()};
    await put(stage+'-connection',connection);
  }
  let applied=await bridge.submit_agent_task_input({task_id:result.task_id,idempotency_key:'generic-submit-'+stage,input:{connection_task_id:connection.task_id}});
  await put(stage+'-applied',applied);
  if(applied.error?.code==='MUTATION_RECOVERY_REQUIRED' && applied.error.next_action?.action==='resume_task_finalization') {
    applied=await bridge.resume_agent_task({task_id:result.task_id});
    await put(stage+'-resumed',applied);
  }
  assert.equal(applied.task_state,'completed',JSON.stringify(applied.error??applied.next_action));
}
if (stage==='current-joints') {
  const {adoptAssemblySummary} = await import('../../src/model-accessibility-assembly-summary.mjs');
  const {readTraditionalAssemblyJointMeasurements} = await import('../../src/traditional-timber/assembly-joint-measurements.mjs');
  const source=await get('source');
  const created=await bridge.taskStore.getTask(source.task_id,{includePrivate:true});
  const lastReview=await get('delete-empty-review');
  const edited=await bridge.taskStore.getTask(lastReview.task_id,{includePrivate:true});
  assert.equal(edited.state,'completed');
  const revision=edited.result.model_revision_after;
  assert.match(revision,/^sha256:[a-f0-9]{64}$/);
  const summary=await adoptAssemblySummary({bridge,rootPaths:[source.root_path],recursiveLimit:5000,timeoutMs:120000,expectedRevision:revision});
  assert.equal(summary.model_revision,revision);
  // Reuse the original three member-pair requirements and tie this independent
  // measurement to the committed, post-edit document actually being read.
  const verification={...created.private.creation,round:{snapshot:{model_revision:revision}}};
  const report=await readTraditionalAssemblyJointMeasurements({bridge,creation:verification,summary,timeoutMs:120000});
  await put('current-joints',{creation_task:source.task_id,reviewed_edit:edited.task_id,report});
  assert.equal(report.results.length,3);
  assert.ok(report.results.every(r=>r.status==='pass'),JSON.stringify(report.results.map(r=>[r.id,r.status,r.reason])));
  console.log(report.results.map(r=>[r.kind,r.measured_distance_mm]));
} else if(stage==='create'){
  const prior=await saved('create-result');
  const r=prior??await bridge.start_agent_task({intent:'create_model',instruction:'创建测试用两跨直廊、第二跨格栅窗及柱头承托。',idempotency_key:'qa-native-generic-create-v1',
    inputs:{runtime:'queue',task,connection_task_id:await connect(),timeout_ms:240000}});
  await put('create-result',r);
  const record=await bridge.taskStore.getTask(r.task_id,{includePrivate:true});
  await put('create-status',{task_id:r.task_id,state:record.state,last_error:record.last_error,
    step:record.next_action,parameter_support:record.private?.creation?.parameter_edit_support,baseline:record.private?.common_task?.preflight?.native_procedure});
  assert.ok(!r.error,JSON.stringify(r.error));
  const live=await inspect();
  const binding=record.private?.creation?.parameter_source?.entries.find(e=>e.root_part_id===task.id);
  assert.ok(binding,'Missing scoped creation source baseline');
  const matches=live.instances.filter(i=>'pid:'+i.persistent_id===binding.target.entity_path);
  assert.equal(matches.length,1,'Expected one scoped corridor root');
  const entity=matches[0];
  assert.equal(entity.native_procedure?.procedure_type,GENERIC_NATIVE_ROOT,'Expected a native procedural assembly');
  await put('source',{task_id:r.task_id,model:fixture,root_path:'pid:'+entity.persistent_id,root_name:entity.name,root_id:entity.id,
    state:r.task_state,parameters:entity.native_procedure.parameters,source_hash:entity.native_procedure.assembly_source_hash});
  console.log('Created',r.task_id,'pid:'+entity.persistent_id,r.task_state);
 } else if(['baseline','member','member-readback','resize','insert','delete-occupied','delete-empty','readback','linear-readback'].includes(stage)) {
  const source=await get('source');
  assert.equal(source.model,fixture);
  const before=await measure(source);
  if(!await saved(stage+'-before'))await put(stage+'-before',before);
  if(stage==='baseline') {
    assert.deepEqual(before.bay_lengths_mm,[3000,3000]);assert.equal(before.window_bars,6);await put('baseline',before);
  } else if(stage==='member-readback'){
    const original=await get('baseline');
    assert.equal(before.window_bars,9);
    assert.equal(before.control_overrides?.['window-B']?.bars,9);
    assert.deepEqual(before.bay_lengths_mm,original.bay_lengths_mm);
    near(before.roof_width_mm,original.roof_width_mm);
    await put('member-readback',before);
    console.log('Observed native control override and nine physical bars',before.window_path);
  } else if(stage==='linear-readback'){
    await readLinearGeometry(source,before);
  } else if(stage==='readback'){
    console.log(JSON.stringify(before));process.exit(0);
  } else {
    if(edits[stage]){
      const op={op:'native_procedure_update',entity_path:source.root_path,instance_policy:'single',procedure_type:GENERIC_NATIVE_ROOT,parameters:edits[stage]};
      if(stage==='member')assert.ok(catalog.native_procedures.registered_families.find(f=>f.id===GENERIC_NATIVE_ROOT)?.parameters.member_overrides,
        'Loaded bridge predates stable control-slot member updates');
      await reviewed({targets:[{entity_path:source.root_path}],operations:[op]});
    } else {
      const request={creation_task_id:source.task_id,targets:[{entity_path:source.root_path}],scope:'single',structure_change:requestFor(stage)};
      const plan=await bridge.start_agent_task({intent:'modify_design_parameters',instruction:'预览所选直廊插跨或删跨的影响。',idempotency_key:'generic-source-'+stage,inputs:{runtime:'queue',timeout_ms:120000,parameter_edit:request}});
      await put(stage+'-plan',plan);
      const stored=await bridge.taskStore.getTask(plan.task_id,{includePrivate:true});
      await put(stage+'-migration',{error:stored.last_error,plan:stored.private?.native_assembly_change??null});
      if(stage==='delete-occupied'){
        assert.ok(JSON.stringify(stored.last_error??plan.error).includes('window-B'),'Expected identified affected window');
        const after=await measure(source);assert.deepEqual(after.bay_lengths_mm,before.bay_lengths_mm);assert.equal(after.window_bars,before.window_bars);
        await put(stage+'-after',after);console.log('Rejected removal of occupied bay',after.bay_lengths_mm);process.exit(0);
      }
      assert.ok(stored.private?.native_assembly_change,JSON.stringify(plan.error??plan.next_action));
      await reviewed({native_assembly_plan:plan.task_id});
    }
    const measured=await measure(source);
    await put(stage+'-after',measured);
    const original=await get('baseline');
    const lengths={member:[3000,3000],resize:[4200,3000],insert:[2000,4200,3000],'delete-empty':[4200,3000]}[stage];
    assert.deepEqual(measured.bay_lengths_mm,lengths);
    assert.equal(measured.window_bars,9);
    assert.equal(measured.control_overrides?.['window-B']?.bars,9,'The stable source control must carry the local window override');
    near(measured.roof_width_mm-original.roof_width_mm,lengths.reduce((a,b)=>a+b,0)-6000);
    near(measured.window_x_mm[0]-original.window_x_mm[0],lengths.slice(0,-1).reduce((a,b)=>a+b,0)-3000);
    console.log(stage,JSON.stringify({bars:measured.window_bars,bays:measured.bay_lengths_mm,roof:measured.roof_width_mm}));
  }
} else throw Error('Unknown stage: '+stage);
