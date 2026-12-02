import assert from 'node:assert/strict';

// A reviewed step can be committed in SketchUp before the Agent finishes its
// report. Only the task holding that commit receipt can finish the step.
export async function finishReviewedHallStep({applied, start, review, pid, fixture, resumed, resume, record}) {
  assert.equal(start?.pid, pid, 'The dispatch belongs to a different SketchUp process');
  assert.equal(start.fixture, fixture, 'The dispatch belongs to a different fixture');
  assert(review?.task_id && review.state === 'approved', 'Missing approved review');
  assert.equal(applied.task_id, review.task_id, 'The dispatch and review task differ');
  if (applied.state === 'completed' && !applied.error) return;

  const taskId = review.task_id;
  const receiptId = applied.error?.details?.receipt_id;
  const checkPending = (entry) => {
    assert(['executing','verifying'].includes(entry.state) && entry.error?.code === 'MUTATION_RECOVERY_REQUIRED' &&
      entry.error.next_action?.action === 'resume_task_finalization' &&
      (!entry.error.details?.task_state || entry.error.details.task_state === entry.state) &&
      entry.error.details?.task_id === taskId && receiptId && entry.error.details.receipt_id === receiptId,
      'The recorded response does not identify a committed mutation awaiting finalization: ' + JSON.stringify(entry.error));
  };
  checkPending(applied);
  if (resumed) {
    assert.equal(resumed.task_id, taskId);
    assert.equal(resumed.original_receipt_id, receiptId);
    if (resumed.state === 'completed' && !resumed.error) return;
    checkPending(resumed);
  }
  const result = await resume(taskId);
  assert.equal(result.task_id, taskId, 'Finalization returned a different task');
  const next = {task_id:taskId, state:result.task_state, error:result.error, original_receipt_id:receiptId};
  await record(next);
  assert(next.state === 'completed' && !next.error,
    'Finalization is incomplete. The native dispatch is recorded. ' + JSON.stringify(next.error));
}
