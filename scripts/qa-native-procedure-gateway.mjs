import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SketchUpBridge } from '../src/bridge.mjs';
import { QueueRuntime } from '../src/queue-runtime.mjs';
import { definitionEntityPath } from '../src/object-identity.mjs';

const stage = process.argv[2] || 'inspect';
const root = path.resolve('output/desktop-2027-live',stage.startsWith('external-')?'external-square':'procedures');
const fixture = path.join(root, 'fixture.skp');
const state = path.join(root, 'state');
assert.match(stage,/^[a-z0-9-]+$/);
const attempt = process.env.SKETCHUP_QA_ATTEMPT || '';
assert.match(attempt, /^(?:-[a-z0-9]+)?$/);
const ready = JSON.parse(await fs.readFile(path.join(root, 'ready.json')));
assert.equal(ready.state, state); assert.equal(ready.path,fixture);
const auth = process.env.SKETCHUP_QA_AUTHORIZATION_REF;
if (!['inspect', 'verify-structure'].includes(stage)) assert.ok(auth?.trim(), 'Explicit authorization for this dedicated live fixture required');
const queue = new QueueRuntime({queueDir:path.join(state,'queue'),responseDir:path.join(state,'responses'), processingDir:path.join(state,'processing'), cancellationDir:path.join(state,'cancellations'),timeoutMs:45000});
const opts = {runtime:'queue',timeoutMs:45000};
const bridge = new SketchUpBridge({queueRuntime:queue,agentContract:{rootDir:path.join(root,'tasks')},approval:{stateDir:path.join(root,'approval')},
  sessionContract:{stateDir:path.join(root,'sessions')},executionPolicy:{allowed_runtimes:['queue'], allow_queue_mutation:!!auth,
  allow_direct_expert_queue_mutation:['seed','seed-nested'].includes(stage), auto_approve_risks:[],
  development_model_auto_approval:{enabled:!!auth,authorization_ref:auth,allowed_roots:[root],allowed_risks:['S1','S2','S3'],max_affected_instances:30,allow_save_model:false}}});
const caps = await bridge.get_capabilities(opts);
assert.equal(caps.runtime.compatibility.ok,true,JSON.stringify(caps.runtime.compatibility));
const info = await bridge.get_model_info(opts); assert.equal(info.source_path,fixture);
const inspect = async () => (await bridge.inspect_model({...opts,includeSnapshot:true})).snapshot.instances;
const write = (name,value) => fs.writeFile(path.join(root,name+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
let externalTarget;
if (stage === 'external-attach' || stage === 'external-edit') {
  const { create_task } = JSON.parse(await fs.readFile(path.join(root, 'evidence-external-family.json')));
  const creation = await bridge.taskStore.getTask(create_task);
  externalTarget = creation.result.identity_map['gw-square'];
  assert.ok(externalTarget, 'The creation task must identify its committed component');
}
const brief = instances => instances.filter(x => x.id?.startsWith('gw-') || x.id === externalTarget).map(x=>({id:x.id,pid:x.persistent_id,definition:x.definition,bbox:x.bounding_box,
  proc:x.native_procedure && {type:x.native_procedure.procedure_type,params:x.native_procedure.parameters,output:x.native_procedure.output_summary,control:x.native_procedure.control_summary?.entities?.length}}));
const def = (name,operations) => ({op:'component_definition',name,operations});
const inst = (name,definition,origin=[0,0,0])=>({op:'component_instance',name,id:name,definition,origin});
const explode = (definition,id)=>({op:'explode_entity',entity_path:definitionEntityPath(definition,'group',id),edit_scope:'component_definition',instance_policy:'definition_wide',confirmed:true});
const box = (name,w,d,h) => [def(name,[{op:'box',name:'solid',id:'solid',origin:[0,0,0],size:[w,d,h]}]),explode(name,'solid')];
const p = (op,target_id,extra={})=>({op:'native_procedure_'+op,target_id,instance_policy:'single',...extra});
const operations = {
  'external-attach':p('attach',externalTarget,{procedure_type:'example.geometry.square',parameters:{side_cm:20}}),
  'external-edit':p('update',externalTarget,{procedure_type:'example.geometry.square',parameters:{side_cm:35}}),
  'solid-union':p('attach','gw-solid',{procedure_type:'solid_tools',parameters:{operation:'union'}}),
  'solid-intersect':p('update','gw-solid',{parameters:{operation:'intersect'}}),
  'solid-subtract':p('update','gw-solid',{parameters:{operation:'subtract',reverse:false,preserve_target_structure:false}}),
  'solid-reverse':p('update','gw-solid',{parameters:{operation:'subtract',reverse:true,preserve_target_structure:false}}),
  'solid-structure':p('attach','gw-hierarchy',{procedure_type:'solid_tools',parameters:{operation:'subtract',preserve_target_structure:true}}),
  'copy':p('attach','gw-copy',{procedure_type:'copy_along',parameters:{distribution:'count',count:3}}),
  'copy-gap':p('update','gw-copy',{parameters:{distribution:'gap',gap:0}}),
  'follow':p('attach','gw-follow',{procedure_type:'follow_me',parameters:{}}),
  'follow-profile':p('edit_controls','gw-follow',{controls:{path:[[0,0,0],[250,0,0]],profiles:[
    [[0,0,0],[0,10,0],[0,10,10],[0,0,10]], [[0,20,0],[0,30,0],[0,30,10],[0,20,10]]
  ]}}),
  'follow-recompute':p('recompute','gw-follow'),
  'follow-detach':p('detach','gw-follow',{retain:'output'}),
  'copy-detach':p('detach','gw-copy',{retain:'input'})
};
const validate = (stage, list) => {
  const target = list.find(i=>i.id===operations[stage].target_id);
  const summary = target.proc?.output;
  if (stage.endsWith('detach')) return assert.equal(target.proc,null);
  assert.ok(summary?.direct_entity_count > 0);
  const width = summary.bounding_box.w;
  if (stage==='external-attach' || stage==='external-edit') {
    const side = stage==='external-attach' ? 20 : 35;
    assert.equal(target.proc.params.side_cm,side);
    assert.equal(target.proc.type,'example.geometry.square');
    for (const span of [width,summary.bounding_box.d]) assert.ok(Math.abs(span-side*10)<0.01);
    assert.equal(summary.direct_entity_count,5);
  }
  const expected = {'solid-union':140,'solid-intersect':40,'solid-subtract':40,'solid-reverse':60,'follow-profile':250,'follow-recompute':250};
  if (expected[stage]) assert.ok(Math.abs(width - expected[stage]) < 0.01,`${stage}: measured width ${width} != ${expected[stage]}`);
  if (stage==='copy') assert.equal(summary.direct_entity_count,3);
  if (stage==='copy-gap') assert.ok(summary.direct_entity_count>=2);
};
if (stage === 'inspect') { console.log(JSON.stringify({version:ready.version,types:caps.runtime.native_procedures,instances:brief(await inspect())})); }
else if (stage === 'verify-structure') {
  const discovered = await bridge.start_agent_task({intent:'discover',instruction:'Find installed procedure families.',inputs:{topic:'native_procedures',runtime:'queue'}});
  const result = (await bridge.taskStore.getTask(discovered.task_id)).result;
  assert.ok(result.native_procedures.supported_types.includes('solid_tools'));
  await write('evidence-discovery',result.native_procedures);
  const current = brief(await inspect());
  const target = current.find(x => x.id === 'gw-hierarchy');
  assert.equal(target.proc.params.preserve_target_structure, true);
  const adoption = await bridge.adopt_open_model({...opts, read_only:true, recursive:true, recursive_limit:2000});
  const prefix = 'pid:'+target.pid+'.';
  const members = adoption.recursive_index.filter(x=>x.entity_path.startsWith(prefix) && ['component_instance','group'].includes(x.entity_type))
    .map(x => ({path:x.entity_path,name:x.name,definition:x.entity_definition_name,bounds:x.bounding_box}));
  await write('evidence-structure-tree',members);
  const leaves = members.filter(x=> !members.some(y=>y.path.startsWith(x.path+'.')));
  assert.equal(leaves.length,2);
  assert.deepEqual(leaves.map(x=>x.bounds.w).sort((a,b)=>a-b),[40,80]);
  console.log(JSON.stringify(leaves));
}
else if (stage === 'external-create') {
  const discover = async topic => {
    const task = await bridge.start_agent_task({intent:'discover',instruction:'Inspect this dedicated document.',inputs:{runtime:'queue',topic}});
    assert.equal(task.task_state,'completed',JSON.stringify(task.error));
    return task;
  };
  const discovery = await discover('native_procedures');
  const result = (await bridge.taskStore.getTask(discovery.task_id)).result;
  const family = result.native_procedures.registered_families.find(f => f.id === 'example.geometry.square');
  assert.equal(family?.parameters.side_cm.unit,'cm');
  const connection = await discover('connect');
  const created = await bridge.start_agent_task({intent:'create_model',instruction:'Create the component for the square outline.',idempotency_key:'external-square-component',inputs:{
    runtime:'queue',connection_task_id:connection.task_id,code:JSON.stringify({version:1,units:'mm',operations:[
      def('External Square',[{op:'box',name:'seed',id:'seed',origin:[0,0,0],size:[50,50,10]}]),
      inst('gw-square','External Square')
    ]})
  }});
  assert.equal(created.task_state,'completed',JSON.stringify(created.error));
  await write('evidence-external-family',{discovery_task:discovery.task_id,create_task:created.task_id,family});
}
else if (stage === 'seed-nested') {
  const current = brief(await inspect());
  assert.ok(current.some(x=>x.id==='gw-solid' && x.proc?.params?.operation==='subtract'));
  assert.ok(!current.some(x=>x.id==='gw-first-parent'));
  const code = JSON.stringify({version:1,units:'mm',operations:[
    def('GW Arrangement',[inst('nested-solid','GW Solid')]),inst('gw-first-parent','GW Arrangement',[0,2000,0]),inst('gw-second-parent','GW Arrangement',[0,2300,0])
  ]});
  await bridge.withFreshQueueMutationAuthorization({operation:'build_model',timeoutMs:45000},async live=>{
    assert.equal((await live.get_model_info(opts)).source_path,fixture);
    await live.build_model({...opts,code});
  });
  await write('evidence-nested-seed',brief(await inspect()));
}
else if (stage==='seed') {
  const before = await inspect();
  assert.ok(!before.some(x=>x.id?.startsWith('gw-')), 'existing test roots; do not replay seed');
  const seed = [...box('GW Block A',100,100,100),...box('GW Block B',80,100,100),
    def('GW Solid',[inst('A','GW Block A'),inst('B','GW Block B',[60,0,0])]),inst('gw-solid','GW Solid'),
    def('GW Target',[inst('B1','GW Block B',[60,0,0]),inst('B2','GW Block B',[60,160,0])]),
    def('GW Hierarchy',[inst('HC','GW Block A'),inst('HT','GW Target')]),inst('gw-hierarchy','GW Hierarchy',[0,500,0]),
    def('GW Path',[{op:'curve',id:'path',name:'path',points:[[0,0,0],[150,0,0],[300,0,0]]}]),explode('GW Path','path'),
    def('GW Profile',[{op:'face_with_holes',name:'profile',id:'profile',plane:'yz',origin:[0,0,0],outer:[[0,0],[10,0],[10,10],[0,10]]}]),explode('GW Profile','profile'),
    def('GW Copy',[inst('source','GW Block A'),inst('guide','GW Path')]),inst('gw-copy','GW Copy',[0,1000,0]),
    def('GW Follow',[inst('prof','GW Profile'),inst('guide','GW Path')]),inst('gw-follow','GW Follow',[0,1500,0])];
  await bridge.withFreshQueueMutationAuthorization({operation:'build_model',timeoutMs:45000},async live=>{
    assert.equal((await live.get_model_info(opts)).source_path,fixture);
    await live.build_model({...opts,code:JSON.stringify({version:1,units:'mm',operations:seed})});
  });
  await write('evidence-seed',brief(await inspect()));
} else {
  let op=operations[stage];
  const prior=brief(await inspect());
  const nested = stage === 'nested-single' || stage === 'nested-all';
  const adoption = async ()=>(await bridge.adopt_open_model({...opts, read_only:true,recursive:true,recursive_limit:4000})).recursive_index;
  const child = (entries, parent) => entries.find(x=>x.parent_entity_path==='pid:'+prior.find(y=>y.id===parent).pid && x.name==='nested-solid');
  const firstParent='gw-first-parent', secondParent='gw-second-parent';
  if (nested) {
    const entries=await adoption();
    const single=stage==='nested-single';
    const entry=child(entries,single ? firstParent : secondParent);
    op={op:'native_procedure_update',entity_path:entry.entity_path,instance_policy:single?'single':'all',parameters:{operation:single?'union':'intersect'}};
  }
  assert.ok(op,'unknown stage');
  const started=await bridge.start_agent_task({intent:'reviewed_existing_model_edit',instruction:'Test the native procedure in the isolated current model.',idempotency_key:'native-procedure-'+stage+attempt,
    inputs:{runtime:'queue',operations:[op],targets:[op.entity_path ? {entity_path:op.entity_path} : {target_id:op.target_id}],save_model:false}});
  assert.ok(!started.error,JSON.stringify(started.error));
  assert.equal(started.task_state,'approved',JSON.stringify({state:started.task_state,action:started.next_action,error:started.error}));
  const session=(await bridge.create_queue_handshake({timeoutMs:45000})).session_contract;
  const submitted=await bridge.submit_agent_task_input({task_id:started.task_id,idempotency_key:'native-submit-'+stage+attempt,input:{session_contract:session}});
  const after=brief(await inspect());
  await write('evidence-'+stage+attempt,{op,before:prior,after,task:started.task_id,state:submitted.task_state,error:submitted.error||null});
  assert.equal(submitted.task_state,'completed',JSON.stringify(submitted.error));
  if (nested) {
    const entries=await adoption();
    const leaves=[child(entries,firstParent),child(entries,secondParent)];
    await write('evidence-'+stage+'-paths',leaves.map(x=>({path:x.entity_path,params:x.native_procedure.parameters,definition:x.entity_definition_persistent_id})));
    assert.equal(leaves[0].native_procedure.parameters.operation,'union');
    assert.equal(leaves[1].native_procedure.parameters.operation,stage==='nested-single'?'subtract':'intersect');
    assert.notEqual(leaves[0].entity_definition_persistent_id,leaves[1].entity_definition_persistent_id);
    assert.equal(after.find(x=>x.id==='gw-solid').proc.params.operation,leaves[1].native_procedure.parameters.operation);
    console.log(stage,leaves.map(x=>x.entity_path).join(' '));
    process.exit(0);
  }
  assert.equal(prior.find(x=>x.id===op.target_id).pid, after.find(x=>x.id===op.target_id).pid);
  validate(stage,after);
  console.log(stage,JSON.stringify(after.find(x=>x.id===op.target_id)));
}
