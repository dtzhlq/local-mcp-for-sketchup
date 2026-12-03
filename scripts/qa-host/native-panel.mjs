import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SketchUpBridge } from '../../src/bridge.mjs';
import { defaultStateDir } from '../../src/paths.mjs';

const root=await fs.realpath(process.argv[2]);
const ready=JSON.parse(await fs.readFile(path.join(root,'ready.json')));
assert.equal(defaultStateDir, path.join(root,'state'));
assert.equal(ready.state, defaultStateDir);
assert.equal(ready.path, path.join(root,'fixture.skp'));
const native=JSON.parse(await fs.readFile(path.join(root,'panel-change.json')));
assert.equal(native.pid,ready.pid);
const b=new SketchUpBridge({agentContract:{rootDir:path.join(root,'tasks')},sessionContract:{stateDir:path.join(root,'sessions')},
  approval:{stateDir:path.join(root,'approval')},executionPolicy:{allowed_runtimes:['queue'],allow_queue_mutation:true}});
const opts={runtime:'queue',timeoutMs:30000};
const info=await b.get_model_info(opts);
assert.equal(info.source_path,ready.path);
const snapshot=async()=>(await b.inspect_model({...opts,includeSnapshot:true})).snapshot.instances;
const items=await snapshot(), square=items.find(i=>i.id==='qa-external-square'),opaque=items.find(i=>i.id==='qa-uncatalogued');
assert.equal(String(square.persistent_id),ready.known.pid);
assert.equal(square.native_procedure.parameters.side_cm,35);
assert.equal(square.native_procedure.parameter_units.side_cm,'cm');
for(const dim of ['w','d'])assert.ok(Math.abs(square.native_procedure.output_summary.bounding_box[dim]-350)<0.01);
assert.equal(opaque.native_procedure.mutable,false);
assert.equal(opaque.native_procedure.parameter_units,null);
assert.equal(opaque.native_procedure.parameters_native.opaque_value,3);
assert.ok(opaque.native_procedure.control_summary.edges.length);
const contract=async()=>(await b.create_queue_handshake({timeoutMs:30000})).session_contract;
const before=await contract();
const id='qa-uncatalogued';
const denied=await b.start_agent_task({intent:'reviewed_existing_model_edit',instruction:'Test the edit boundary in this dedicated sample.',idempotency_key:'opaque-parameter-request',
  inputs:{...opts,targets:[{target_id:id}],operations:[{op:'native_procedure_update',target_id:id,instance_policy:'single',parameters:{count:4}}],save_model:false}});
assert.equal(denied.error?.code,'OPERATION_NOT_ALLOWED',JSON.stringify(denied));
assert.equal((await contract()).model_revision,before.model_revision);
assert.deepEqual(await snapshot(),items);
await fs.writeFile(path.join(root,'verified.json'),JSON.stringify({host:ready.version,host_pid:ready.pid,source:ready.path,native,known:square.native_procedure,
  unknown:opaque.native_procedure,refusal:denied.error,unchanged_revision:before.model_revision},null,2)+'\n',{flag:'wx'});
