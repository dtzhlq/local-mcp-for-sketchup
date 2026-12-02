import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {assertHistoricalSession, captureHistoricalCommit, finalizeHistoricalCommit} from '../scripts/traditional-timber/historical-upgrade-receipt.mjs';

const host = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-hall-'));
try {
  const state = path.join(host,'state');
  const prior = key => fs.readFile(path.join(host,key+'.json'),'utf8').then(JSON.parse).catch(error=>{
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const write = (key,value) => fs.writeFile(path.join(host,key+'.json'),JSON.stringify(value),{flag:'wx'});
  const requestId = '15-1796029841186-b60c18b4-19f2-4c76-805f-8ccf7fd6b9f2';
  const request = {task_id:'historical-review',idempotency_key:'the-original-submit'};
  const review = {task_id:request.task_id};
  const queueRequest = {method:'build_model',observed_response:false,request_id:requestId};
  const failed = {...review,error:{code:'MUTATION_EXECUTION_FAILED',details:{queue_request:queueRequest}}};
  const native = {commit_state:'committed'};
  const family = 'alma.timber.yf_dian.hall';
  const operation = {op:'native_procedure_attach',entity_path:'pid:42',procedure_type:family,parameters:{chi_mm:300}};
  const receipt = {receipt_id:'original-receipt',idempotency_claim_id:'original-claim',plan_hash:'original-plan',
    finalizer:{kind:'committed_assembly_replacement'},bridge_receipt:{native_receipt:native},
    model_revision_before:'sha256:'+'a'.repeat(64),model_revision_after:'sha256:'+'b'.repeat(64)};
  const session = {session_id:'original-host',document_id:'original-document'};
  const task = {...review,state:'failed',inputs:{session_contract:session},last_error:failed.error,private:{
    late_timber_claim_id:receipt.idempotency_claim_id,existing_edit_plan:{plan_hash:receipt.plan_hash,dsl_document:{operations:[operation]}},
    mutation_finalization:{queue_request_id:requestId,receipt_id:receipt.receipt_id}}};
  await fs.mkdir(path.join(state,'responses'),{recursive:true});
  const raw = {result:{mutation_receipt:native,model_revision:receipt.model_revision_after,model_revision_complete:true,
    native_procedure_results:[{operation:operation.op,entity_path_before:operation.entity_path,
      native_procedure:{mutable:true,procedure_type:family,parameters:operation.parameters}}]}};
  const calls = [];
  let persisted = false;
  const bridge = {
    taskStore:{getTask:async()=>structuredClone(task),loadTaskMutationReceipt:async()=>persisted ? receipt : null},
    async submit_agent_task_input(original) {
      assert.deepEqual(original,request);
      calls.push('capture original response');
      persisted=true;
      task.state='verifying';
      return {task_state:'verifying'};
    },
    async resume_agent_task(id) {
      assert.deepEqual(id,review);
      calls.push('resume original task');
      task.state='completed';
      task.result={model_revision_before:receipt.model_revision_before, model_revision_after:receipt.model_revision_after,
        mutation_receipt:{receipt_id:receipt.receipt_id,status:'finalized'}};
      return {task_state:task.state};
    }
  };
  const args = {host,state,failed,request,review,bridge,prior,write};
  await assert.rejects(captureHistoricalCommit({...args,review:{task_id:'wrong-review'}}));
  const processing = path.join(state,'processing',requestId+'.json');
  const response = path.join(state,'responses',requestId+'.json');
  await fs.mkdir(path.dirname(processing));
  await fs.writeFile(processing,JSON.stringify(queueRequest));
  // Offline inspection must return immediately without adopting another request.
  await fs.writeFile(path.join(state,'responses','unrelated.json'),JSON.stringify(raw));
  await assert.rejects(captureHistoricalCommit(args),{code:'ENOENT'});
  const publishOriginal = async () => {
    await delay(30);
    await fs.writeFile(response+'.tmp',JSON.stringify(raw));
    await fs.rename(response+'.tmp',response);
    await fs.unlink(processing);
  };
  await Promise.all([captureHistoricalCommit({...args,failed:null,liveHostPid:process.pid}), publishOriginal()]);
  // Simulate an interrupted driver after the gateway persisted its receipt.
  await fs.unlink(path.join(host,'late-native-receipt.json'));
  await fs.unlink(path.join(state,'responses',requestId+'.json'));
  const journal = await captureHistoricalCommit(args);
  const completed = await finalizeHistoricalCommit({...journal,bridge});
  await finalizeHistoricalCommit({...await captureHistoricalCommit(args),bridge});
  assert.deepEqual(calls,['capture original response','resume original task']);
  const live = {...session,model_revision:receipt.model_revision_after,model_revision_complete:true};
  assertHistoricalSession(live,completed,receipt);
  for (const invalid of [{document_id:'other-document'}, {session_id:'other-process'},
    {model_revision:receipt.model_revision_before},{model_revision_complete:false}]) {
    assert.throws(()=>assertHistoricalSession({...live,...invalid},completed,receipt));
  }
  raw.result.native_procedure_results[0].native_procedure.parameters = {chi_mm:400};
  await fs.writeFile(path.join(host,'late-native-response.json'),JSON.stringify(raw));
  await assert.rejects(captureHistoricalCommit(args));
  console.log('Historical upgrade recovery verifies the original commit, resumes once, and rejects changed parameters, document, session and revision.');
} finally {
  await fs.rm(host,{recursive:true,force:true});
}

// Optional field evidence. Copy the signed task and its ledger into a private
// temporary directory; the CLI cannot write to the original historical store.
if (process.argv[2]) {
  const sample = await fs.realpath(process.argv[2]);
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'recorded-historical-v2-')));
  try {
    const read = async file => JSON.parse(await fs.readFile(file,'utf8'));
    const source = await read(path.join(sample,'source.json'));
    const ready = await read(path.join(sample,'ready.json'));
    const marker = await read(path.join(sample,'late-native-receipt.json'));
    const store = path.join(temp,'tasks'), state = path.join(temp,'state');
    for (const name of [path.join('tasks',marker.task_id+'.json'),
      path.join('mutation-receipts-v1','receipts',marker.task_id+'.json'),
      path.join('mutation-receipts-v1','ledger-secret.bin')]) {
      const copy=path.join(store,name);
      await fs.mkdir(path.dirname(copy),{recursive:true,mode:0o700});
      await fs.copyFile(path.join(source.store,name),copy,fs.constants.COPYFILE_EXCL);
    }
    await fs.mkdir(state);
    for (const name of ['apply-request.json','apply.json','review.json','late-native-response.json']) {
      await fs.copyFile(path.join(sample,name),path.join(temp,name),fs.constants.COPYFILE_EXCL);
    }
    await fs.writeFile(path.join(temp,'source.json'),JSON.stringify({...source,host:temp,store}));
    await fs.writeFile(path.join(temp,'ready.json'),JSON.stringify({...ready,state,pid:2147483600}));
    const script = fileURLToPath(new URL('../scripts/traditional-timber/qa-historical-hall-upgrade.mjs',import.meta.url));
    const run = mode => promisify(execFile)(process.execPath,[script,temp,mode]);
    await run('--capture-late-commit');
    await run('--capture-late-commit');
    const captured = await read(path.join(temp,'late-native-receipt.json'));
    for (const key of ['task_id','request_id','receipt_id','native','model_revision']) assert.deepEqual(captured[key],marker[key]);
    assert.equal(captured.model_calls,0);
    await assert.rejects(run('--resume-committed'),/原 SketchUp 测试进程已经退出/);
    assert.deepEqual(await fs.readdir(state),[]);
    await assert.rejects(fs.access(path.join(temp,'verified.json')),{code:'ENOENT'});
    console.log('Copied V2 response matches its signed task and ledger. Zero model calls. Original process unavailable for geometry verification.');
  } finally {
    await fs.rm(temp,{recursive:true,force:true});
  }
}
