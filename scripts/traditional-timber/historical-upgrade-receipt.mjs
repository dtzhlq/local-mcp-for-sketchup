import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {nativeProcedureMatchesReviewedParameters} from '../../src/existing-model-editing.mjs';

const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));

export function originalUpgradeRequest(failed, request, review) {
  assert.equal(failed?.error?.code, 'MUTATION_EXECUTION_FAILED');
  assert.equal(failed.task_id, request?.task_id);
  assert.equal(review?.task_id, request.task_id, 'Different historical review');
  const native = failed.error.details?.queue_request;
  assert.equal(native?.method, 'build_model');
  assert.equal(native.observed_response, false);
  assert.match(native.request_id, /^\d+-\d{13}-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);
  return native.request_id;
}

// Capture can use the original idempotency claim to adopt an already completed
// queue response. Its bridge has no transport for reading or writing a model.
export async function captureHistoricalCommit({host, state, failed, request, review, bridge, prior, write, liveHostPid}) {
  assert(request?.task_id && request.task_id === review?.task_id, 'Different historical review');
  const taskId = request.task_id, store = bridge.taskStore;
  let task = await store.getTask(taskId, {includePrivate: true});
  if (!failed && task.state === 'failed') failed = {task_id:taskId,error:task.last_error};
  if (!failed && task.private.late_timber_claim_id) {
    const claim = await read(store.idempotencyClaimPath(task.private.late_timber_claim_id));
    failed = claim.response;
  }
  const requestId = originalUpgradeRequest(failed, request, review);
  const saved = await prior('late-native-receipt');
  const rawCopy = path.join(host, 'late-native-response.json');
  try { await fs.access(rawCopy); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const temporary = rawCopy+'.'+randomUUID()+'.tmp';
    const responsePath = path.join(state,'responses',requestId+'.json');
    if (liveHostPid !== undefined) {
      // SketchUp publishes the response atomically before releasing its claim.
      // A caller deadline can expire while that same model is still rebuilding.
      assert(Number.isSafeInteger(liveHostPid) && liveHostPid > 0);
      const claimPath = path.join(state,'processing',requestId+'.json');
      const deadline = performance.now() + 30 * 60_000;
      while (existsSync(claimPath) && !existsSync(responsePath)) {
        process.kill(liveHostPid, 0);
        assert(performance.now() < deadline, 'SketchUp still holds the original upgrade request after the additional 30-minute observation window: '+requestId);
        await delay(1000);
      }
    }
    try {
      await fs.copyFile(responsePath,temporary,fs.constants.COPYFILE_EXCL);
      try { await fs.link(temporary,rawCopy); }
      catch (linkError) { if (linkError.code !== 'EEXIST') throw linkError; }
    } finally {
      await fs.rm(temporary,{force:true});
    }
  }
  const snapshot = (await read(rawCopy)).result;
  assert.equal(snapshot?.mutation_receipt?.commit_state, 'committed');
  assert.equal(snapshot.model_revision_complete, true);
  let receipt = await store.loadTaskMutationReceipt(taskId, {allowMissing: true});
  let response;
  if (!receipt || task.state === 'failed') {
    assert.equal(task.state, 'failed');
    assert.equal(task.last_error?.details?.queue_request?.request_id, requestId);
    response = await bridge.submit_agent_task_input(request);
    assert.equal(response.task_state, 'verifying', JSON.stringify(response.error));
    receipt = await store.loadTaskMutationReceipt(taskId);
    task = await store.getTask(taskId, {includePrivate: true});
  }
  assert(['verifying','completed'].includes(task.state));
  assert.equal(receipt.finalizer.kind, 'committed_assembly_replacement');
  assert.equal(task.private.late_timber_claim_id, receipt.idempotency_claim_id);
  assert.equal(receipt.receipt_id, task.private.mutation_finalization.receipt_id);
  assert.equal(task.private.existing_edit_plan.plan_hash, receipt.plan_hash);
  const operations = task.private.existing_edit_plan.dsl_document.operations;
  const changes = snapshot.native_procedure_results;
  assert.equal(operations.length,1);
  assert.equal(changes?.length,1);
  assert.equal(changes[0].operation,'native_procedure_attach');
  assert.equal(changes[0].entity_path_before,operations[0].entity_path);
  assert(nativeProcedureMatchesReviewedParameters(changes[0].native_procedure,operations[0]));
  assert.deepEqual(receipt.bridge_receipt.native_receipt, snapshot.mutation_receipt);
  assert.equal(receipt.model_revision_after, snapshot.model_revision);
  if (task.state === 'verifying') assert.equal(task.private.mutation_finalization.queue_request_id, requestId);
  const binding = {task_id:taskId, request_id:requestId, receipt_id:receipt.receipt_id,
    model_revision:receipt.model_revision_after, native:receipt.bridge_receipt.native_receipt};
  if (saved) {
    for (const [key,value] of Object.entries(binding)) assert.deepEqual(saved[key],value,key);
  } else {
    await write('late-native-receipt', {...binding, ...(response ? {gateway:response} : {}),
      final_native_readback:task.state === 'completed' ? 'finalized' : 'pending', model_calls:0});
  }
  return {task, receipt};
}

export async function finalizeHistoricalCommit({task, receipt, bridge}) {
  if (task.state === 'verifying') {
    const answer = await bridge.resume_agent_task({task_id:task.task_id});
    assert.equal(answer.task_state, 'completed', JSON.stringify(answer.error || answer.next_action));
    task = await bridge.taskStore.getTask(task.task_id, {includePrivate:true});
  }
  assert.equal(task.state, 'completed');
  assert.equal(task.result?.mutation_receipt?.receipt_id, receipt.receipt_id);
  assert.equal(task.result.mutation_receipt.status, 'finalized');
  assert.equal(task.result.model_revision_after, receipt.model_revision_after);
  assert.equal(task.result.model_revision_before, receipt.model_revision_before);
  return task;
}

export function assertHistoricalSession(session, task, receipt) {
  const original = task.inputs.session_contract;
  assert(original?.document_id && original.session_id);
  assert.equal(session.document_id, original.document_id, 'Historical document changed');
  assert.equal(session.session_id, original.session_id, 'Historical SketchUp session changed');
  assert.equal(session.model_revision_complete, true);
  assert.equal(session.model_revision, receipt.model_revision_after, 'Historical geometry changed after the commit');
}
