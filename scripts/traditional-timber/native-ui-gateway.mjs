import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {SketchUpBridge} from '../../src/bridge.mjs';
import {QueueRuntime} from '../../src/queue-runtime.mjs';
import {houseUnitTask} from '../../src/traditional-timber/examples.mjs';

const [directory,pidText,stage]=process.argv.slice(2);
const root=await fs.realpath(directory);
const start=JSON.parse(await fs.readFile(path.join(root,'startup.json')));
const pid=Number(pidText);
assert.ok(Number.isSafeInteger(pid)&&pid>0&&pid!==Number(process.env.SKETCHUP_QA_PROTECTED_PID)&&pid===start.pid,'An exclusive QA process is required');
const ready=JSON.parse(await fs.readFile(path.join(root,'ready.json')));
const state=ready.state, fixture=path.join(root,'fixture.skp');
assert.equal(ready.path,fixture);assert.equal(state,path.join(root,'state'));
const queue=new QueueRuntime({queueDir:path.join(state,'queue'),responseDir:path.join(state,'responses'),processingDir:path.join(state,'processing'),cancellationDir:path.join(state,'cancellations'),timeoutMs:60000});
const dir=path.join(root,'timber-ui');
await fs.mkdir(dir,{recursive:true});
const auth=process.env.SKETCHUP_QA_AUTHORIZATION_REF;
assert.ok(auth,'Missing real isolated QA authorization reference');
const opts={runtime:'queue',timeoutMs:60000};
const bridge=new SketchUpBridge({queueRuntime:queue,agentContract:{rootDir:path.join(dir,'tasks')},approval:{stateDir:path.join(dir,'approval')},
  sessionContract:{stateDir:path.join(dir,'sessions')},executionPolicy:{allowed_runtimes:['queue'],allow_queue_mutation:true,
    allow_direct_expert_queue_mutation:false,auto_approve_risks:[],development_model_auto_approval:{enabled:true,authorization_ref:auth,
      allowed_roots:[root],allowed_risks:['S1','S2','S3'],max_affected_instances:30,allow_save_model:false}}});
const info=await bridge.get_model_info(opts);assert.equal(info.source_path,fixture);
const write=(name,result)=>fs.writeFile(path.join(dir,name+'.json'),JSON.stringify(result,null,2)+'\n');
const id='qa-native-bay-ui';
const discover=async (topic)=>bridge.start_agent_task({intent:'discover',instruction:'Read native QA capabilities from the handed-off model.',inputs:{topic,runtime:'queue'}});
const connect=async()=>(await discover('connect')).task_id;
if(stage==='create') {
  const catalog=await discover('native_procedures');
  const raw=await bridge.taskStore.getTask(catalog.task_id,{includePrivate:true});
  assert.ok(raw.result.timber_bay_creation,'The loaded host did not advertise the native timber bay creation operation.');
  const args=raw.result.timber_bay_creation.arguments;
  const doc=JSON.parse(args.inputs.code);doc.operations[0].id=id;doc.operations[0].name=id;
  const result=await bridge.start_agent_task({...args,idempotency_key:'timber-ui-create-v1',inputs:{
    ...args.inputs,code:JSON.stringify(doc),connection_task_id:await connect()}});
  await write('create',result);
  assert.ok(!result.error,JSON.stringify(result.error));
  const inspected=await bridge.inspect_model({...opts,includeSnapshot:true});
  const observed=inspected.snapshot.instances.filter(i=>i.id===id);
  assert.equal(observed.length,1);assert.equal(observed[0].native_procedure.procedure_type,'alma.timber.window_bay');
  await write('created-root',{task:result.task_id,state:result.task_state,root:observed[0].persistent_id,params:observed[0].native_procedure.parameters});
} else if(stage==='resize') {
  const baseline=JSON.parse(await fs.readFile(path.join(dir,'baseline.json'))).measured;
  const edited=JSON.parse(await fs.readFile(path.join(dir,'after-panel.json'))).measured;
  assert.equal(edited.windows.left_window.bars,9);assert.equal(edited.windows.right_window.bars,6);assert.equal(edited.root_pid,baseline.root_pid);
  const op={op:'native_procedure_update',target_id:id,instance_policy:'single',procedure_type:'alma.timber.window_bay',parameters:{bay_width_mm:4200}};
  const started=await bridge.start_agent_task({intent:'reviewed_existing_model_edit',instruction:'Set this bay width to 4200 mm while preserving the native window overrides.',
    idempotency_key:'timber-ui-resize-v1',inputs:{runtime:'queue',operations:[op],targets:[{target_id:id}],save_model:false}});
  await write('resize-plan',started);assert.equal(started.task_state,'approved',JSON.stringify(started.error||started.next_action));
  const result=await bridge.submit_agent_task_input({task_id:started.task_id,idempotency_key:'timber-ui-submit-v1',input:{connection_task_id:await connect()}});
  await write('resize',result);assert.equal(result.task_state,'completed',JSON.stringify(result.error));
} else if(stage==='verify'){
  const [baseline,panel,current]=await Promise.all(['baseline','after-panel','after-gateway'].map(async name=>{
    const value=JSON.parse(await fs.readFile(path.join(dir,name+'.json')));
    assert.equal(value.pid,pid);
    return value.measured;
  }));
  const ui=JSON.parse(await fs.readFile(path.join(dir,'panel-action.json')));
  assert.equal(ui.pid,pid);assert.equal(ui.control,'窗棂数');assert.equal(Number(ui.before),6);assert.equal(Number(ui.after),9);
  const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<0.1,`${actual} differs from ${expected} mm`);
  near(baseline.column_span_mm,3600);near(baseline.roof_width_mm,4200);
  assert.equal(baseline.windows.left_window.definition_pid,baseline.windows.right_window.definition_pid);
  for(const item of [panel,current]){
    assert.equal(item.root_pid,baseline.root_pid);
    assert.equal(item.windows.left_window.control_pid,baseline.windows.left_window.control_pid);
    assert.equal(item.windows.left_window.bars,9);
    assert.equal(item.windows.right_window.control_pid,baseline.windows.right_window.control_pid);
    assert.equal(item.windows.right_window.bars,6);
    assert.notEqual(item.windows.left_window.definition_pid,item.windows.right_window.definition_pid);
  }
  near(panel.column_span_mm,3600);near(panel.roof_width_mm,4200);
  near(current.column_span_mm,4200);near(current.roof_width_mm,4800);
  for(const side of ['left_window','right_window']) {
    assert.equal(panel.windows[side].definition_pid,current.windows[side].definition_pid);
  }
  await write('verified',{evidence_kind:'native_panel_ui_automation',pid,ui,baseline,panel,current});
} else if(stage==='legacy-create'){
  const original=houseUnitTask('qa-window-upgrade');delete original.placement;
  original.assembly.layout={kind:'free'};
  original.parameters={};original.assembly.parameter_bindings={};original.assembly.parameter_sources={};
  original.assembly.assemblies=original.assembly.assemblies.filter(p=>p.id==='window');original.assembly.connections=[];
  original.instances=[{id:'qa-old-window-a',origin_mm:[8000,0,0]},{id:'qa-old-window-b',origin_mm:[11000,0,0]}];
  const created=await bridge.start_agent_task({intent:'create_model',instruction:'Create two original shared lattice assemblies in the dedicated QA document.',
    idempotency_key:'timber-ui-legacy-create-v1',inputs:{runtime:'queue',timeout_ms:120000,task:original,connection_task_id:await connect()}});
  await write('legacy-created-task',created);const stored=await bridge.taskStore.getTask(created.task_id,{includePrivate:true});
  const source=stored.private?.creation?.parameter_source;assert.ok(source,JSON.stringify(stored.private?.creation?.parameter_edit_support||created.error));
  const observed=await bridge.adopt_open_model({...opts,read_only:true,recursive:true,recursive_limit:5000});
  const before=source.entries.map(e=>{
    const matches=observed.recursive_index.filter(n=>n.entity_type==='component_instance'&&n.parent_entity_path===e.target.entity_path);
    assert.equal(matches.length,1);
    const member=matches[0];
    assert.equal(member.native_procedure,null);
    return {root:e.logical_instance_id,path:member.entity_path,definition_pid:member.entity_definition_persistent_id,bounds:member.bounding_box};
  });
  assert.equal(before.length,2);
  assert.equal(before[0].definition_pid,before[1].definition_pid);
  await write('legacy-before',before);
  await write('legacy-source',{task_id:created.task_id,entries:source.entries.map(e=>({id:e.logical_instance_id,path:e.target.entity_path})),material_map:source.material_map});
} else if(stage==='legacy-upgrade'){
  const original=JSON.parse(await fs.readFile(path.join(dir,'legacy-source.json')));
  const req={runtime:'queue',timber_upgrade:{creation_task_id:original.task_id,root_path:original.entries.find(e=>e.id==='qa-old-window-a').path,part_id:'window'}};
  const preview=await bridge.start_agent_task({intent:'preflight_model',instruction:'Inspect conversion of exactly one original lattice assembly.',inputs:req});
  await write('legacy-preview',await bridge.taskStore.getTask(preview.task_id,{includePrivate:false}));assert.equal(preview.task_state,'completed',JSON.stringify(preview.error));
  const start=await bridge.start_agent_task({intent:'reviewed_existing_model_edit',instruction:'Convert only the specified original window to a native editable lattice.',idempotency_key:'timber-ui-legacy-upgrade-v1',inputs:req});
  await write('legacy-plan',start);assert.equal(start.task_state,'approved',JSON.stringify(start.error||start.next_action));
  const result=await bridge.submit_agent_task_input({task_id:start.task_id,idempotency_key:'timber-ui-legacy-submit-v1',input:{connection_task_id:await connect()}});
  await write('legacy-upgrade',result);assert.equal(result.task_state,'completed',JSON.stringify(result.error));
  const adoption=await bridge.adopt_open_model({...opts,read_only:true,recursive:true,recursive_limit:5000});
  const roots=original.entries.map(e=>{
    const children=adoption.recursive_index.filter(n=>n.entity_type==='component_instance'&&n.parent_entity_path===e.path);
    assert.equal(children.length,1);
    const c=children[0];return {root:e.id,path:c.entity_path,definition_pid:c.entity_definition_persistent_id,bounds:c.bounding_box,native:c.native_procedure??null};
  });
  assert.equal(roots.find(r=>r.root==='qa-old-window-a').native.procedure_type,'alma.timber.lattice_window');
  assert.equal(roots.find(r=>r.root==='qa-old-window-b').native,null);
  assert.notEqual(roots[0].definition_pid,roots[1].definition_pid);
  const before=JSON.parse(await fs.readFile(path.join(dir,'legacy-before.json')));
  const originalPeer=before.find(r=>r.root==='qa-old-window-b');
  const peer=roots.find(r=>r.root==='qa-old-window-b');
  assert.equal(peer.path,originalPeer.path);
  assert.equal(peer.definition_pid,originalPeer.definition_pid);
  for (const entry of before) assert.deepEqual(roots.find(r=>r.root===entry.root).bounds,entry.bounds);
  await write('legacy-isolation',{before,after:roots});
} else throw Error('Unknown QA stage');
