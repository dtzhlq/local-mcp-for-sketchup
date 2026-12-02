import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { defaultStateDir } from '../src/paths.mjs';

const [directory, stage] = process.argv.slice(2);
const root = await fs.realpath(directory);
const fixture = path.join(root, 'fixture.skp');
assert.equal(defaultStateDir, path.join(root, 'state'));
const auth = process.env.SKETCHUP_QA_AUTHORIZATION_REF;
if (stage !== 'discovery') {
  const ready = JSON.parse(await fs.readFile(path.join(root, 'ready.json')));
  assert.equal(ready.path, fixture);
  assert.equal(ready.state, defaultStateDir);
  assert.match(ready.version, /^27\./);
  assert.ok(auth?.trim());
}
const serverEntry = fileURLToPath(new URL('../src/mcp-server.mjs', import.meta.url));
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ALMA_SKETCHUP_')));
const service = spawn(process.execPath, [serverEntry], {
  env: {
    ...cleanEnv,
    ALMA_SKETCHUP_STATE_DIR: defaultStateDir,
    ALMA_SKETCHUP_HOST_YEAR: '2027',
    ALMA_SKETCHUP_AGENT_ALLOWED_RUNTIMES: 'queue',
    ALMA_SKETCHUP_AGENT_ALLOW_QUEUE_MUTATION: '1',
    ALMA_SKETCHUP_DEVELOPMENT_MODEL_AUTO_APPROVAL: '1',
    ALMA_SKETCHUP_DEVELOPMENT_AUTHORIZATION_REF: auth || '',
    ALMA_SKETCHUP_DEVELOPMENT_MODEL_ROOTS: root,
    ALMA_SKETCHUP_DEVELOPMENT_MAX_AFFECTED_INSTANCES: '30'
  },
  stdio: ['pipe', 'pipe', 'inherit']
});
const exited = once(service, 'exit');
const lines = createInterface({ input: service.stdout })[Symbol.asyncIterator]();
const protocol = '2026-07-28';
const metadata = { 'io.modelcontextprotocol/protocolVersion': protocol, 'io.modelcontextprotocol/clientCapabilities': {} };
let nextId = 0;
async function rpc(method, params) {
  const id = ++nextId;
  service.stdin.write(JSON.stringify({jsonrpc:'2.0', id, method, params:{...params, _meta:metadata}}) + '\n');
  const line = await lines.next();
  assert.ok(!line.done, `Service exited while handling ${method}`);
  const response = JSON.parse(line.value);
  assert.equal(response.id, id);
  assert.ok(!response.error, JSON.stringify(response.error));
  return response.result;
}
async function tool(name, args) {
  const response = await rpc('tools/call', {name, arguments:args});
  assert.ok(!response.isError, JSON.stringify(response.content));
  assert.ok(response.structuredContent, name);
  return response.structuredContent;
}
try {
  const info = await rpc('server/discover', {});
  assert.ok(info.supportedVersions.includes(protocol));
  if (stage === 'discovery') {
    const { tools } = await rpc('tools/list', {});
    for (const name of ['start_agent_task', 'submit_agent_task_input', 'adopt_open_model', 'inspect_model', 'get_model_info', 'create_queue_handshake']) {
      assert.ok(tools.some(entry => entry.name === name), name);
    }
    console.log(JSON.stringify({protocol, transport:'stdio', server:serverEntry, node:process.execPath, tool_count:tools.length}));
  } else {
    await runStage();
  }
} finally {
  service.stdin.end();
  const [code, signal] = await exited;
  assert.equal(signal, null);
  assert.equal(code, 0);
}

async function runStage() {
  const opts = {runtime:'queue', timeoutMs:45000};
  assert.equal((await tool('get_model_info',opts)).source_path, fixture);
  const file = name => path.join(root, name + '.json');
  const read = async name => JSON.parse(await fs.readFile(file(name)));
  const write = (name, value) => fs.writeFile(file(name), JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  const call = async (intent, inputs, key) => {
    const task = await tool('start_agent_task',{intent, instruction:'Verify the procedure in the named test document.', inputs:{...opts,...inputs}, ...(key ? {idempotency_key:key} : {})});
    assert.ok(!task.error,JSON.stringify(task));
    return task;
  };
  const box = (id,size,origin=[0,0,0]) => ({op:'box',id,name:id,size,origin});
  const curve = (id,points) => ({op:'curve',id,name:id,points});
  const component = (name,operations) => ({op:'component_definition',name,operations});
  const instance = (id,definition,origin=[0,0,0]) => ({op:'component_instance',id,name:id,definition,origin});
  const snap = async () => (await tool('inspect_model',{...opts,includeSnapshot:true})).snapshot;
  const review = async (operations,targets) => {
    const run = await call('reviewed_existing_model_edit',{operations,targets,save_model:false},'qa-daily-'+stage);
    if (run.task_state === 'completed') return run;
    assert.equal(run.task_state,'approved',JSON.stringify(run));
    const session_contract = (await tool('create_queue_handshake',{timeoutMs:45000})).session_contract;
    const done = await tool('submit_agent_task_input',{task_id:run.task_id, idempotency_key:'apply-'+stage, input:{session_contract}});
    assert.equal(done.task_state,'completed',JSON.stringify(done));
    return done;
  };
  if (stage === 'create') {
    const before = await snap();
    assert.equal(before.groups.length + before.instances.length,0);
    const operations = [
      component('Copy source',[box('asymmetric-source',[20,40,65])]),
      component('Copy path',[curve('bent-path',[[0,0,0],[300,0,0],[300,300,150]])]),
      component('Copy program',[instance('source-instance','Copy source'),instance('path-instance','Copy path')]),
      instance('array','Copy program'), instance('extra-source','Copy source',[0,100,0]),
      component('Sweep path',[curve('straight-path',[[0,0,0],[350,0,0]])]),
      component('Sweep profile',[{op:'face_with_holes',id:'raw-profile',name:'raw-profile',plane:'yz',origin:[0,0,0],outer:[[0,0],[0,10],[10,10],[10,0]]}]),
      component('Sweep program',[instance('sweep-guide','Sweep path'),instance('sweep-profile','Sweep profile')]),
      instance('sweep','Sweep program',[0,500,0]),
      component('Left solid',[box('left-box',[100,100,100])]), component('Right solid',[box('right-box',[80,100,100])]),
      component('Solid program',[instance('left-input','Left solid'),instance('right-input','Right solid',[60,0,0])]),
      instance('solid','Solid program',[0,750,0])
    ];
    const connected = await call('discover',{topic:'connect'});
    const task = await call('create_model',{connection_task_id:connected.task_id,code:JSON.stringify({version:1,units:'mm',operations})},'qa-daily-create');
    assert.equal(task.task_state,'completed',JSON.stringify(task));
    const instances = (await snap()).instances;
    const identity = {};
    for (const name of ['array', 'sweep', 'solid']) {
      const matches = instances.filter(item => item.name === name);
      assert.equal(matches.length, 1, name);
      assert.ok(matches[0].id, name);
      identity[name] = matches[0].id;
    }
    await write('created',{task:task.task_id,identity,transport:'stdio',protocol});
  } else {
    const {identity} = await read('created');
    if (stage === 'unwrap') {
      const index = (await tool('adopt_open_model',{...opts,read_only:true,recursive:true,recursive_limit:3000})).recursive_index;
      const operations = ['bent-path','straight-path','raw-profile','left-box','right-box'].map(name => {
        const matches = index.filter(e => e.name === name && e.entity_type === 'group');
        assert.equal(matches.length,1,name);
        const [target] = matches;
        return {op:'explode_entity',entity_path:target.entity_path,edit_scope:'component_definition',instance_policy:'definition_wide',confirmed:true};
      });
      const done = await review(operations,operations.map(({entity_path,edit_scope,instance_policy})=>({entity_path,edit_scope,instance_policy})));
      await write(stage,{task:done.task_id,operations});
    } else {
      const patch = {
        'array': ['array','copy_along',{distribution:'count',count:5,orientation:'none'}],
        'roadlike':['array',null,{orientation:'roadlike'}],
        'stairlike':['array',null,{orientation:'stairlike'}],
        'corners':['array',null,{placement_mode:'corners',smooth_corners:false}],
        'smooth':['array',null,{smooth_corners:true}],
        'sweep':['sweep','follow_me',{}],
        'solid':['solid','solid_tools',{operation:'union'}]
      }[stage];
      assert.ok(patch);
      const [key,type,parameters]=patch, id=identity[key];
      const op={op:type?'native_procedure_attach':'native_procedure_update',target_id:id,instance_policy:'single',parameters};
      if(type) op.procedure_type=type;
      const done=await review([op],[{target_id:id}]);
      const item=(await snap()).instances.find(e=>e.id===id);
      assert.ok(item?.native_procedure?.output_summary.direct_entity_count>0);
      const output=item.native_procedure.output_summary;
      if (key === 'sweep' || key === 'solid') {
        const expected = key === 'sweep' ? [350, 10, 10] : [140, 100, 100];
        assert.equal(output.direct_entity_count, 1);
        assert.equal(output.faces, 6);
        assert.equal(output.edges, 12);
        for (const [axis, length] of Object.entries({w:expected[0], d:expected[1], h:expected[2]})) {
          assert.ok(Math.abs(output.bounding_box[axis] - length) < 0.01, axis);
        }
      }
      let transforms;
      if(key==='array') {
        await fs.rm(file('observe'),{force:true});
        const request = path.join(root,'observe.request');
        await fs.writeFile(request + '.tmp',id,{flag:'wx'});
        await fs.rename(request + '.tmp',request);
        for(let i=0; i<100 && !await fs.stat(file('observe')).catch(()=>false); i++) await delay(100);
        const observed=await read('observe');
        assert.ok(!observed.error,observed.error);
        assert.equal(String(observed.object),String(item.persistent_id));
        transforms=observed.items.map(e=>e.matrix);
        assert.ok(transforms.length && transforms.every(m=>m?.length===16));
        if (stage === 'array') {
          assert.equal(transforms.length,5);
          assert.ok(transforms.every(m=>m[0]===1 && m[1]===0 && m[2]===0));
        }
        if (stage === 'roadlike') assert.ok(transforms.some(m=>Math.abs(m[1]-2/Math.sqrt(5))<1e-6 && Math.abs(m[2]-1/Math.sqrt(5))<1e-6));
        if (stage === 'stairlike') assert.ok(transforms.some(m=>Math.abs(m[1]-1)<1e-6 && Math.abs(m[2])<1e-6));
        if (['corners','smooth'].includes(stage)) {
          assert.equal(transforms.length,2);
          const ends=transforms.map(m=>m.slice(12,15).map(v=>Math.round(v*25.4)));
          assert.deepEqual(ends.sort((a,b)=>a[0]-b[0]),[[0,0,0],[300,300,150]]);
        }
      }
      await write(stage,{task:done.task_id,pid:item.persistent_id,parameters:item.native_procedure.parameters,output,transforms});
    }
  }
}
