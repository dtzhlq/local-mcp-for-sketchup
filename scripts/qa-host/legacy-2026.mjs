import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const root = await fs.realpath(process.argv[2]);
const opts = {runtime:'queue', timeoutMs:30000};
const fixture = path.join(root, 'fixture.skp');
const state = path.join(root,'state');
const bundle = path.join(root, 'service', 'local-mcp-for-sketchup');
const binary = path.join(bundle, 'node', 'node.exe');
const entry = path.join(bundle, 'app', 'src', 'mcp-server.mjs');
const file = name => path.join(root,name);
const read = async name => JSON.parse((await fs.readFile(file(name),'utf8')).replace(/^\uFEFF/,''));
const write = (name,value) => fs.writeFile(file(name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const samePath = (a,b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
assert.equal(process.platform,'win32');
assert.equal(process.arch,'x64');
assert.ok(samePath(process.execPath,binary));
const ready=await read('ready.json');
const provenance=await read('sources.json');
const handshake=await read('launched.json');
assert.ok(samePath(ready.fixture,fixture) && samePath(ready.state,state));
assert.equal(ready.pid,handshake.pid);
assert.equal(ready.nonce,handshake.nonce);
assert.equal(ready.platform,'platform_win');
assert.match(ready.version,/^26\./);
assert.equal(ready.procedure_api,false);
assert.equal(ready.hatch_api,false);
for (const src of Object.values(ready.method_sources)) {
  const relative = path.relative(path.join(root,'rbz'),src.source);
  assert.ok(relative && !path.isAbsolute(relative) && !relative.startsWith('..'));
  assert.equal(createHash('sha256').update(await fs.readFile(src.source)).digest('hex'),src.sha256);
}
const errLog = await fs.open(file('service.log'),'wx');
const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.toUpperCase().startsWith('ALMA_SKETCHUP_')));
const service = spawn(binary,[entry],{cwd:bundle,env:{...env,ALMA_SKETCHUP_HOST_YEAR:'2026',ALMA_SKETCHUP_STATE_DIR:state,
  ALMA_SKETCHUP_AGENT_ALLOWED_RUNTIMES:'queue',ALMA_SKETCHUP_AGENT_ALLOW_QUEUE_MUTATION:'1',ALMA_SKETCHUP_ALLOW_DIRECT_EXPERT_QUEUE_MUTATION:'1'},stdio:['pipe','pipe',errLog.fd]});
await errLog.close();
const exited = once(service,'close');
const lines = createInterface({input:service.stdout})[Symbol.asyncIterator]();
const timeout = setTimeout(()=>service.kill(),240000);
let seq=0;
async function rpc(method,params) {
  const id=++seq;
  service.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  const line=await lines.next();
  assert.ok(!line.done,'Packaged service closed during '+method);
  const message=JSON.parse(line.value);
  assert.equal(message.id,id);
  assert.ok(!message.error,JSON.stringify(message.error));
  return message.result;
}
const call=(name,args)=>rpc('tools/call',{name,arguments:args});
async function result(name,args) {
  const r=await call(name,args);
  assert.ok(!r.isError,JSON.stringify(r.content));
  return r.structuredContent;
}
async function inspect() {
  const r=await result('inspect_model',{...opts,includeSnapshot:true});
  assert.ok(samePath(r.model_info.source_path,fixture));
  return r.snapshot;
}
async function session() {
  const c=(await result('create_queue_handshake',{timeoutMs:30000})).session_contract;
  assert.ok(samePath(c.model_identity.source_path,fixture));
  assert.equal(c.model_revision_complete,true);
  return c;
}
const build=(operations,contract)=>call('build_model',{...opts,session_contract:contract,
  code:JSON.stringify({version:1,units:'mm',operations})});
const events=async()=>(await fs.readFile(file('entity-events.jsonl'),'utf8')).trim().split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s));
try {
  const init=await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'windows-legacy-acceptance',version:'1'}});
  assert.equal(init.protocolVersion,'2025-11-25');
  service.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
  const list=await rpc('tools/list',{});
  for (const n of ['build_model','inspect_model','create_queue_handshake','get_capabilities']) assert.ok(list.tools.some(t=>t.name===n),n);
  const cap=(await result('get_capabilities',opts)).runtime;
  assert.equal(cap.compatibility.ok,true);
  assert.equal(cap.plugin.sketchup_version,ready.version);
  assert.equal(cap.native_procedures.api_available,false);
  for (const name of ['hatch_patterns','crs','entities_copy'])assert.equal(cap.desktop_2027[name],false);
  const initial=await inspect();
  assert.equal(initial.groups.length+initial.instances.length,0);
  const before=await session();
  const id='windows-legacy-box';
  const box={op:'box',id,name:'Legacy box',origin:[0,0,0],size:[100,200,300]};
  await write('mutation-start.json',{pid:ready.pid,service_pid:service.pid,fixture,document:before.document_id});
  let r=await build([box],before);
  assert.ok(!r.isError,JSON.stringify(r.content));
  const created=(await inspect()).groups.find(g=>g.id===id);
  assert.ok(created?.persistent_id);
  assert.equal(created.name,box.name);
  assert.equal(created.faces,6);
  for(const [i,axis] of ['w','d','h'].entries())assert.ok(Math.abs(created.bounding_box[axis]-box.size[i])<0.01);
  const change=await session();
  assert.notEqual(change.model_revision,before.model_revision);
  const newName='Renamed by a 2026 MCP client';
  r=await build([{op:'rename',id,new_name:newName}],change);
  assert.ok(!r.isError,JSON.stringify(r.content));
  const after=await inspect();
  const renamed=after.groups.find(g=>g.id===id);
  assert.equal(renamed.name,newName);
  assert.equal(renamed.persistent_id,created.persistent_id);
  const stable=await session();
  assert.notEqual(stable.model_revision,change.model_revision);
  const initialEvents=await events();
  assert.ok(initialEvents.some(e=>e.pid===String(renamed.persistent_id)));
  const refused=[];
  for (const [feature,op] of [
    ['hatch_patterns',{op:'hatch_remove',name:'unused-pattern'}],
    ['native_procedures',{op:'native_procedure_recompute',entity_path:'pid:'+renamed.persistent_id,instance_policy:'single'}]
  ]) {
    const bound=await session();
    assert.equal(bound.model_revision,stable.model_revision);
    const rejected=await build([{...box,id:'must-not-be-created-'+feature},op],bound);
    assert.equal(rejected.isError,true);
    const err=JSON.parse(rejected.content[0].text);
    assert.equal(err.code,'OPERATION_NOT_ALLOWED');
    assert.equal(err.details.host_version,ready.version);
    assert.equal(err.details.required_feature??err.details.feature,feature);
    const post=await session();
    assert.equal(post.model_revision,stable.model_revision);
    assert.deepEqual((await inspect()).groups,after.groups);
    assert.deepEqual(await events(),initialEvents);
    refused.push({feature,error:err,revision:post.model_revision,additional_entities:0});
  }
  await write('verified.json',{pid:ready.pid,sketchup:ready.version,platform:ready.platform,
    protocol:init.protocolVersion,server:init.serverInfo,node:process.version,tool_count:list.tools.length,provenance,
    fixture,method_sources:ready.method_sources,created,renamed,events:initialEvents,refusals:refused});
  // Return only the measured fixture facts. Full local receipts contain paths
  // and detailed runtime errors and are kept in the private scratch directory.
  await write('return-verified.json',{
    pid:ready.pid, platform:'win32-x64', sketchup:ready.version, node:process.version,
    protocol:init.protocolVersion, server_version:init.serverInfo.version, tool_count:list.tools.length,
    service_sha256:provenance.service.sha256, rbz_sha256:provenance.extension.sha256,
    fixture_sha256:provenance.fixture_sha256,
    box:{size_mm:['w','d','h'].map(axis=>created.bounding_box[axis]), faces:created.faces,
      persistent_id:String(created.persistent_id), rename_verified:renamed.name===newName},
    refusals:refused.map(r=>({feature:r.feature,code:r.error.code,additional_entities:r.additional_entities,
      revision_unchanged:r.revision===stable.model_revision}))
  });
} finally {
  service.stdin.end();
  await exited;
  clearTimeout(timeout);
}
