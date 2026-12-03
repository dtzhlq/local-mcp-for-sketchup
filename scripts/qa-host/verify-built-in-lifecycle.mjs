import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';

const types = {array:'copy_along', sweep:'follow_me', solid:'solid_tools'};
const sourceWidths = [20,40,65];
const close = (a,b) => Math.abs(a-b)<0.01;
const approx = (a,b,label) => assert(close(a,b), label+' expected '+b+', measured '+a);
const round = n => Math.round(n*1e4)/1e4;
function geometry(contexts) {
  const occupied = contexts.filter(c => c.vertices.length);
  const primitives = occupied.map(c => {
    const points = c.vertices.map(v => v.world_position.map(round));
    const bounds = [0,1,2].map(i => {
      const values = points.map(p => p[i]);
      return [Math.min(...values), Math.max(...values)];
    });
    return {bounds, faces:c.faces.length, edges:c.edges.length, points};
  });
  const canonical = primitives.map(c => [c.faces,c.edges,c.points.map(p=>JSON.stringify(p)).sort()])
    .map(c=>JSON.stringify(c)).sort();
  return {digest:createHash('sha256').update(JSON.stringify(canonical)).digest('hex'),
    face_count:primitives.reduce((sum,c)=>sum+c.faces,0),
    edge_count:primitives.reduce((sum,c)=>sum+c.edges,0),
    primitives:primitives.map(({points,...p})=>p)};
}
function assertRow(measured, separation, isGap) {
  const boxes = measured.primitives.filter(p => p.faces === 6);
  assert(boxes.length>=3, 'Missing physical array members');
  assert.equal(boxes.length*6,measured.face_count);
  const straight = boxes.filter(p => close(p.bounds[1][0],0) && close(p.bounds[2][0],0))
    .sort((a,b)=>a.bounds[0][0]-b.bounds[0][0]);
  assert(straight.length>=3, 'Expected at least three instances on the first straight leg');
  for (let i=0;i<straight.length;i++){
    const box=straight[i];
    sourceWidths.forEach((n,j)=>approx(box.bounds[j][1]-box.bounds[j][0],n,'template cross section'));
    if(i)approx(box.bounds[0][0]-straight[i-1].bounds[0][isGap?1:0],separation,isGap?'clear gap':'origin spacing');
  }
  return {output_copies:boxes.length,measured_straight_leg_count:straight.length,spacing_mm:separation,kind:isGap?'face_gap':'origin_spacing'};
}
function assertInputs(facts) {
  const members = facts.array.primitives;
  assert.equal(facts.array.face_count,6);
  assert(members.some(p=>p.faces===0 && p.edges>=1 && close(p.bounds[0][1]-p.bounds[0][0],600) && close(p.bounds[1][1]-p.bounds[1][0],0)), 'Copy Along path was not retained');
  assert(members.some(p=>p.faces===6 && sourceWidths.every((n,i)=>close(p.bounds[i][1]-p.bounds[i][0],n))), 'Missing array source');
  assert.equal(facts.sweep.face_count,1);
  assert(facts.sweep.primitives.some(p=>p.edges===1 && p.faces===0 && close(p.bounds[0][1]-p.bounds[0][0],350)), 'Missing sweep path');
  assert(facts.sweep.primitives.some(p=>p.faces===1 && p.edges===4 && close(p.bounds[1][1]-p.bounds[1][0],10) && close(p.bounds[2][1]-p.bounds[2][0],10)), 'Missing sweep section');
  const operands=facts.solid.primitives.filter(p=>p.faces===6);
  assert.equal(operands.length,2); assert.equal(facts.solid.face_count,12);
  assert.deepEqual(operands.map(p=>p.bounds[0]).sort((a,b)=>a[0]-b[0]),[[0,100],[60,140]]);
}
function assertOutputs(facts) {
  assertRow(facts.array,30,true);
  for (const [key,sizes] of [['sweep',[350,10,10]],['solid',[140,100,100]]]) {
    const bodies=facts[key].primitives;
    assert.equal(bodies.length,1);
    assert.equal(bodies[0].faces,6);assert.equal(bodies[0].edges,12);
    sizes.forEach((v,i)=>approx(bodies[0].bounds[i][1]-bodies[0].bounds[i][0],v,key+' geometry'));
  }
}
if (process.argv[2] === '--offline') {
  function box(origin, size) {
    const corners = Array.from({length:8}, (_, index) =>
      origin.map((v,axis)=>v+((index>>axis)&1)*size[axis]));
    return {vertices:corners.map(world_position=>({world_position})),faces:Array(6),edges:Array(12)};
  }
  const boxes = spacing => geometry([0,1,2,3].map(i=>box([i*spacing,0,0],sourceWidths)));
  const gap = boxes(50), distance = boxes(80);
  assertRow(distance,80,false);
  assertRow(gap,30,true);
  assert.throws(()=>assertRow(distance,30,true));
  const single = (origin,size) => geometry([box(origin,size)]);
  const outputs={array:gap,sweep:single([0,500,0],[350,10,10]),solid:single([0,750,0],[140,100,100])};
  assertOutputs(outputs);
  assert.notEqual(outputs.sweep.digest,outputs.solid.digest);
  const line=(points,edges,faces=0)=>({vertices:points.map(world_position=>({world_position})),edges:Array(edges),faces:Array(faces)});
  const inputs={
    array:geometry([box([0,0,0],sourceWidths),line([[0,0,0],[600,0,0]],1)]),
    sweep:geometry([line([[0,500,0],[350,500,0]],1),line([[0,500,0],[0,510,0],[0,510,10],[0,500,10]],4,1)]),
    solid:geometry([box([0,750,0],[100,100,100]),box([60,750,0],[80,100,100])])
  };
  assertInputs(inputs);
  assert.throws(()=>assertInputs(outputs));
  console.log('Offline geometric checks passed for spacing, clear gap, control entities and retained output.');
  process.exit(0);
}
const root = await fs.realpath(process.argv[2]);
const jsonFile = name => path.join(root,name+'.json');
const read = async name => JSON.parse(await fs.readFile(jsonFile(name),'utf8'));
const creating = process.argv[3] === '--create-straight';
const ready = await read('ready'), proof = await read('package-source');
const seed = creating ? {transport:'stdio',protocol:'2026-07-28'} : await read('created');
const fixture = path.join(root,'fixture.skp'), state = path.join(root,'state');
assert.equal(ready.path,fixture);assert.equal(ready.state,state);assert.match(ready.version,/^27\./);
assert.equal(seed.transport,'stdio');assert.equal(seed.protocol,'2026-07-28');
assert.equal(await fs.realpath(process.execPath), await fs.realpath(proof.node.path));
const auth=process.env.SKETCHUP_QA_AUTHORIZATION_REF;assert(auth?.trim());
const resultDir=path.join(root,'procedure-lifecycle');
await fs.mkdir(resultDir,{recursive:true});
const store=(name,value)=>fs.writeFile(path.join(resultDir,name+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const seen=async name=>fs.stat(path.join(resultDir,name+'.json')).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;});
assert(!await seen('verified'),'This fixture already passed.');
const meta={'io.modelcontextprotocol/protocolVersion':seed.protocol,'io.modelcontextprotocol/clientCapabilities':{}};
const clean=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('ALMA_SKETCHUP_')));
// All mutations go through the packaged stdio Gateway. Geometry reads use the same service and document.
const server=spawn(process.execPath,[path.join(proof.app_path,'src','mcp-server.mjs')],{cwd:proof.app_path,
  env:{...clean,ALMA_SKETCHUP_STATE_DIR:state,ALMA_SKETCHUP_HOST_YEAR:'2027',
    ALMA_SKETCHUP_AGENT_ALLOWED_RUNTIMES:'queue',ALMA_SKETCHUP_AGENT_ALLOW_QUEUE_MUTATION:'1',
    ALMA_SKETCHUP_DEVELOPMENT_MODEL_AUTO_APPROVAL:'1',ALMA_SKETCHUP_DEVELOPMENT_AUTHORIZATION_REF:auth,
    ALMA_SKETCHUP_DEVELOPMENT_MODEL_ROOTS:root,ALMA_SKETCHUP_DEVELOPMENT_MAX_AFFECTED_INSTANCES:'30'},stdio:['pipe','pipe','inherit']});
const exited=once(server,'close'), lines=createInterface({input:server.stdout})[Symbol.asyncIterator]();
let seq=0;
async function rpc(method,params) {
  const id=++seq;server.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params:{...params,_meta:meta}})+'\n');
  const line=await lines.next();assert(!line.done,'Unexpected end of stdio');
  const v=JSON.parse(line.value);assert.equal(v.id,id);assert(!v.error,JSON.stringify(v.error));return v.result;
}
const tool=async(name,args)=>{
  const r=await rpc('tools/call',{name,arguments:args});assert(!r.isError,JSON.stringify(r.content));return r.structuredContent;
};
const opts={runtime:'queue',timeoutMs:100000};
const keys=Object.keys(types);
const roots=creating ? {} : Object.fromEntries(await Promise.all(keys.map(async k=>[k,'pid:'+(await read(k)).pid])));
async function snapshot(){
  const model=await tool('inspect_model',{...opts,includeSnapshot:true});assert.equal(model.model_info.source_path,fixture);
  const instances=Object.fromEntries(keys.map(k=>{
    const item=model.snapshot.instances.find(i=>'pid:'+i.persistent_id===roots[k] && i.id===seed.identity[k]);assert(item,k+' root changed');
    return [k,item.native_procedure?.procedure_type ?? null];
  }));
  const r=await tool('query_model_geometry',{...opts,targets:Object.values(roots),detail:'full',recursive:true,max_vertices:10000,max_contexts:400});
  assert(r.complete && r.snapshot?.complete);assert.equal(r.runtime,'queue');assert.equal(r.units,'mm');
  const facts=Object.fromEntries(keys.map(k=>[k,geometry(r.snapshot.contexts.filter(c=>c.entity_path===roots[k] || c.entity_path.startsWith(roots[k]+'.')))]));
  return {instances,facts,revision:r.model_revision,document:r.snapshot.document_id};
}
const op=(key,name,extra={})=>({op:'native_procedure_'+name,entity_path:roots[key],instance_policy:'single',...extra});
async function review(stage,operations) {
  const name='committed-'+stage;
  if(await seen(name))return JSON.parse(await fs.readFile(path.join(resultDir,name+'.json'),'utf8'));
  const expected=await tool('get_model_info',opts);assert.equal(expected.source_path,fixture);
  const session=(await tool('create_queue_handshake',{timeoutMs:100000})).session_contract;
  assert.equal(session.model_identity.source_path,fixture);
  let task=await tool('start_agent_task',{intent:'reviewed_existing_model_edit',instruction:'Verify '+stage+' on this dedicated procedure fixture.',
    idempotency_key:'qa-lifecycle-'+stage,inputs:{runtime:'queue',timeout_ms:100000,operations,targets:operations.map(({entity_path})=>({entity_path})),save_model:false}});
  assert(!task.error,JSON.stringify(task.error));
  if(task.task_state!=='completed'){
    assert.equal(task.task_state,'approved',JSON.stringify(task));
    const current=(await tool('create_queue_handshake',{timeoutMs:100000})).session_contract;
    assert.equal(current.document_id,session.document_id);
    task=await tool('submit_agent_task_input',{task_id:task.task_id,idempotency_key:'qa-lifecycle-apply-'+stage,input:{session_contract:current}});
  }
  assert.equal(task.task_state,'completed',JSON.stringify(task.error??task.next_action));
  const receipt={task_id:task.task_id,state:task.task_state,document:session.document_id,operations};
  await store(name,receipt);return receipt;
}
const selectedParams={placement_mode:'entire_curve', distribution:'gap',gap:30,orientation:'none',exact_spacing:true};
async function stage(name,operations,check){
  if(await seen(name))return JSON.parse(await fs.readFile(path.join(resultDir,name+'.json'),'utf8'));
  const receipt=await review(name,operations);const actual=await snapshot();
  if (!await seen('observed-'+name)) await store('observed-'+name,actual);
  const measurements=check(actual);
  const row={receipt,...actual,measurements};await store(name,row);return row;
}
async function createStraightFixture() {
  const snapshot=await tool('inspect_model',{...opts,includeSnapshot:true});
  assert.equal(snapshot.model_info.source_path,fixture);
  assert.equal(snapshot.snapshot.groups.length+snapshot.snapshot.instances.length,0,'Expected a new empty fixture');
  const box=(id,size)=>({op:'box',id,name:id,size,origin:[0,0,0]});
  const pathLine=(id,length)=>({op:'curve',id,name:id,points:[[0,0,0],[length,0,0]]});
  const definition=(name,operations)=>({op:'component_definition',name,operations});
  const instance=(id,definition,origin=[0,0,0])=>({op:'component_instance',id,name:id,definition,origin});
  // Keep the names consumed by the bundled unwrap stage; both guide curves here are straight.
  const operations=[
    definition('Copy source',[box('asymmetric-source',sourceWidths)]),definition('Copy path',[pathLine('bent-path',600)]),
    definition('Copy program',[instance('source-instance','Copy source'),instance('path-instance','Copy path')]),
    instance('array','Copy program'),instance('extra-source','Copy source',[0,100,0]),
    definition('Sweep path',[pathLine('straight-path',350)]),
    definition('Sweep profile',[{op:'face_with_holes',id:'raw-profile',name:'raw-profile',plane:'yz',origin:[0,0,0],outer:[[0,0],[0,10],[10,10],[10,0]]}]),
    definition('Sweep program',[instance('sweep-guide','Sweep path'),instance('sweep-profile','Sweep profile')]),
    instance('sweep','Sweep program',[0,500,0]),
    definition('Left solid',[box('left-box',[100,100,100])]),definition('Right solid',[box('right-box',[80,100,100])]),
    definition('Solid program',[instance('left-input','Left solid'),instance('right-input','Right solid',[60,0,0])]),
    instance('solid','Solid program',[0,750,0])
  ];
  const connection=await tool('start_agent_task',{intent:'discover',instruction:'Connect to the dedicated test model.',
    inputs:{topic:'connect',runtime:'queue',timeout_ms:100000}});
  assert.equal(connection.task_state,'completed');
  const task=await tool('start_agent_task',{intent:'create_model',instruction:'Build three procedure input components in the acceptance model.',
    idempotency_key:'lifecycle-straight-create',inputs:{runtime:'queue',timeout_ms:100000,connection_task_id:connection.task_id,code:JSON.stringify({version:1,units:'mm',operations})}});
  assert.equal(task.task_state,'completed',JSON.stringify(task.error??task.next_action));
  const result=await tool('inspect_model',{...opts,includeSnapshot:true});
  const identity=Object.fromEntries(keys.map(k=>{
    const matches=result.snapshot.instances.filter(i=>i.name===k);assert.equal(matches.length,1);assert(matches[0].id);return [k,matches[0].id];
  }));
  await fs.writeFile(jsonFile('created'),JSON.stringify({task:task.task_id,identity,...seed},null,2)+'\n',{flag:'wx'});
}
async function verifyLifecycle() {
  const spaced=await stage('distance',[op('array','update',{parameters:{placement_mode:'entire_curve',orientation:'none',exact_spacing:true,distribution:'distance',distance:80}})],s=>{
    assert.deepEqual(s.instances,types);return assertRow(s.facts.array,80,false);
  });
  await stage('zero-gap',[op('array','update',{parameters:{...selectedParams,gap:0}})],s=>{
    assert.deepEqual(s.instances,types);return assertRow(s.facts.array,0,true);
  });
  const gapped=await stage('gap',[op('array','update',{parameters:selectedParams})],s=>{
    assert.deepEqual(s.instances,types);assertOutputs(s.facts);return assertRow(s.facts.array,30,true);
  });
  const recomputed=await stage('recompute',keys.map(k=>op(k,'recompute')),s=>{
    assert.deepEqual(s.instances,types);assertOutputs(s.facts);
    keys.forEach(k=>assert.equal(s.facts[k].digest,gapped.facts[k].digest,k+' recompute geometry'));
  });
  await stage('retain-input',keys.map(k=>op(k,'detach',{retain:'input'})),s=>{
    keys.forEach(k=>assert.equal(s.instances[k],null));assertInputs(s.facts);
  });
  const reattached=await stage('reattach',keys.map(k=>op(k,'attach',{procedure_type:types[k],parameters:k==='array'?selectedParams:k==='solid'?{operation:'union'}:{}})),s=>{
    assert.deepEqual(s.instances,types);assertOutputs(s.facts);
    keys.forEach(k=>assert.equal(s.facts[k].digest,recomputed.facts[k].digest,k+' reattached output'));
  });
  await stage('retain-output',keys.map(k=>op(k,'detach',{retain:'output'})),s=>{
    keys.forEach(k=>assert.equal(s.instances[k],null));assertOutputs(s.facts);
    keys.forEach(k=>assert.equal(s.facts[k].digest,reattached.facts[k].digest,k+' detached output'));
  });
  await store('verified',{host:ready.version,pid:ready.pid,roots,protocol:seed.protocol,transport:'stdio',fixture,
    rbz_sha256:proof.rbz.sha256,service_sha256:proof['darwin-arm64'].sha256,
    stages:['distance','zero-gap','gap','recompute','retain-input','reattach','retain-output'],distance:spaced.measurements,gap:gapped.measurements});
  console.log('Verified public stdio procedure lifecycle with physical geometry.');
}
try {
  assert((await rpc('server/discover',{})).supportedVersions.includes(seed.protocol));
  if(creating) await createStraightFixture();
  else await verifyLifecycle();
} finally {
  server.stdin.end();
  const [code,signal]=await exited;assert.equal(signal,null);assert.equal(code,0);
}
