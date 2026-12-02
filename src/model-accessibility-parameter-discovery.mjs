import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { AgentContractError, sha256Canonical } from './agent-contract.mjs';
import { modelIdentityForAdoption, modelKeyForIdentity } from './model-identity.mjs';
import { getModelAccessibilityTaskCatalog } from './model-accessibility-tasks.mjs';
import { traditionalParameterContract } from './traditional-timber/assembly-plan.mjs';
import { isVerifiedModelAccessibilitySavedReceipt, readVerifiedModelAccessibilitySavedReceipt, savedParameterBindingForSource } from './model-accessibility-delivery.mjs';

const VERSION = 'parameter-source-index.v1';
const fail = message => { throw new AgentContractError('ARTIFACT_INTEGRITY_ERROR', message); };
const directory = (store, key) => path.join(store.rootDir, 'parameter-source-index-v1', key);
export function parameterSourceDocumentBinding(adoption) {
  const documentId = adoption.document_id || adoption.model_identity?.document_id;
  if (!documentId) throw new AgentContractError('MODEL_IDENTITY_UNAVAILABLE', 'Parameter discovery requires the actual document session identity.');
  return sha256Canonical({ runtime: adoption.runtime, document_id: documentId, runtime_object_id: adoption.model_identity?.runtime_object_id || null });
}
async function writeEntry(store, key, id, value) {
  const dir = directory(store, key); await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const core = { version: VERSION, index_key: key, ...value };
  const signed = { ...core, integrity_hmac: await store.mutationReceiptLedger.sign(core) };
  const file = path.join(dir, `${id}.json`), temporary = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(signed), { flag: 'wx', mode: 0o600 });
  await fs.rename(temporary, file);
}
async function readEntries(store, key, limit = Infinity) {
  const dir = directory(store, key);
  const handle = await fs.opendir(dir).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  const entries = [];
  if (!handle) return entries;
  for await (const item of handle) {
    const file = item.name;
    if (!/^task_[a-f0-9-]+\.json$/.test(file)) continue;
    if (entries.length >= limit) throw new AgentContractError('OPERATION_NOT_ALLOWED', 'This document has more indexed creation sources than the selection lookup limit.');
    const stat = await fs.lstat(path.join(dir, file)); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) fail('Invalid private parameter source index file.');
    const { integrity_hmac, ...core } = JSON.parse(await fs.readFile(path.join(dir, file), 'utf8'));
    if (core.version !== VERSION || core.index_key !== key || integrity_hmac !== await store.mutationReceiptLedger.sign(core)) fail('Parameter source index integrity mismatch.');
    entries.push(core);
  }
  return entries;
}
export async function indexCapturedParameterSource({ taskStore, task } = {}) {
  const record = task.private?.creation?.parameter_source;
  if (!record || task.private.creation.parameter_edit_support?.baseline_captured !== true) return false;
  const { source_record_hash, ...body } = record;
  if (source_record_hash !== sha256Canonical(body) || record.creation_task_id !== task.task_id || !/^model_[a-f0-9]{32}$/.test(record.model_key)) fail('Only actual captured parameter sources can be indexed.');
  const documentBinding = task.private.creation.parameter_source_document_binding;
  if (!/^sha256:[a-f0-9]{64}$/.test(documentBinding || '')) return false;
  await writeEntry(taskStore, record.model_key, task.task_id, { creation_task_id: task.task_id, capture_record_hash: record.source_record_hash, document_binding: documentBinding });
  return true;
}
export async function indexSavedParameterSource({ taskStore, receipt, deliveryTaskId } = {}) {
  if (!isVerifiedModelAccessibilitySavedReceipt(receipt)) fail('Saved source index needs a server-verified saved receipt.');
  if (!/^task_[a-f0-9-]+$/.test(deliveryTaskId || '') || receipt.delivery_task_id !== deliveryTaskId) fail('Saved source index delivery identity mismatch.');
  const bindings = receipt.parameter_binding ? [receipt.parameter_binding] : receipt.scene_parameter_bindings || [];
  if (!bindings.length) return false;
  const key = `file_${sha256Canonical(path.resolve(receipt.file_path)).slice(7)}`;
  await writeEntry(taskStore, key, deliveryTaskId, { creation_task_ids: bindings.map(binding => binding.creation_task_id), saved_delivery_task_id: deliveryTaskId });
  return true;
}
export async function discoverParameterSources({ gateway, runtime, query } = {}) {
  if (!['mock','queue'].includes(runtime)) throw new AgentContractError('INVALID_ARGUMENT', 'Parameter source discovery needs explicit runtime=mock or queue.');
  if (query !== undefined && (typeof query !== 'string' || query.length > 120)) throw new AgentContractError('INVALID_ARGUMENT', 'query must be a short literal root name.');
  const adoption = await gateway.bridge.adopt_open_model({ runtime, read_only: true, recursive: false, ...(runtime === 'queue' ? {assembly_projection: true, timeoutMs: 300000} : {}) });
  const identity = modelIdentityForAdoption(adoption), modelKey = modelKeyForIdentity(identity), sources = [], documentBinding = parameterSourceDocumentBinding(adoption);
  const entries = await readEntries(gateway.taskStore, modelKey);
  for (const item of entries) {
    if (item.document_binding !== documentBinding) continue;
    const task = await gateway.taskStore.getTask(item.creation_task_id, { includePrivate: true }), record = task.private?.creation?.parameter_source;
    if (!record || record.model_key !== modelKey || record.runtime !== runtime || task.private.creation.parameter_edit_support?.baseline_captured !== true) continue;
    const { source_record_hash, ...body } = record;
    if (source_record_hash !== sha256Canonical(body)) fail('Indexed parameter source record integrity mismatch.');
    const roots = record.entries.filter(entry => !query || entry.logical_instance_id.toLowerCase().includes(query.toLowerCase())).map(entry => ({ name: entry.logical_instance_id, target: entry.target }));
    if (!roots.length) continue;
    const kind = record.entries[0].source.task?.kind || record.entries[0].source.bundle?.brief?.kind;
    const sourceTask=record.entries[0].source.task;
    sources.push({ creation_task_id: task.task_id, kind, roots, supported_parameters: Object.keys(kind==='traditional_assembly'?traditionalParameterContract(sourceTask.assembly,sourceTask.parameters):getModelAccessibilityTaskCatalog({ task: kind, detail: 'parameters' }).tasks[0].parameters),
      baseline_captured: true, parameter_revision: record.parameter_revision, current_geometry_rechecked: false,
      next_action: 'Use modify_design_parameters with this creation_task_id, explicit single/all targets and changes; fresh edit preflight will enforce manual-change protection.' });
  }
  const reopen = [];
  const sourcePath = adoption.model_identity?.source_path || adoption.model_info?.source_path;
  if (sourcePath) {
    const listed = new Set(sources.map(source => source.creation_task_id));
    for (const item of await readEntries(gateway.taskStore, `file_${sha256Canonical(path.resolve(sourcePath)).slice(7)}`)) {
      const receipt = await readVerifiedModelAccessibilitySavedReceipt({ taskStore: gateway.taskStore, deliveryTaskId: item.saved_delivery_task_id });
      if (receipt.file_path !== path.resolve(sourcePath)) continue;
      for (const creationTaskId of item.creation_task_ids || [item.creation_task_id]) {
        if (listed.has(creationTaskId)) continue;
        const binding = savedParameterBindingForSource(receipt, creationTaskId);
        if (!binding || binding.runtime !== runtime) continue;
        const task = await gateway.taskStore.getTask(creationTaskId, { includePrivate: true }), record = task.private?.creation?.parameter_source;
        if (!record || record.source_record_hash !== binding.source_record_hash) continue;
        const { source_record_hash, ...body } = record;
        if (source_record_hash !== sha256Canonical(body)) fail('Saved parameter source record integrity mismatch.');
        const roots = record.entries.filter(entry => !query || entry.logical_instance_id.toLowerCase().includes(query.toLowerCase())).map(entry => ({ name: entry.logical_instance_id, target: entry.target }));
        if (!roots.length) continue;
        reopen.push({ creation_task_id: creationTaskId, saved_delivery_task_id: item.saved_delivery_task_id, roots,
          baseline_rebind_required: true, current_geometry_rechecked: false,
          next_action: 'Include saved_delivery_task_id with the parameter edit. The server will compare signed saved bytes, complete current revision and all original subtree fingerprints before rebinding identity.' });
        listed.add(creationTaskId);
      }
    }
  }
  return { kind: 'parameter_source_discovery', current_model: 'fresh_identity_checked', sources, saved_source_continuations: reopen,
    evidence_level: 'trusted_creation_source_index', geometry_rechecked: false,
    note: sources.length || reopen.length ? 'Only this active document or its verified saved delivery is listed; no filesystem paths are exposed.' : 'No trusted creation-time baseline was indexed for this active document. Current geometry cannot create one retroactively.' };
}


// Only inspect the active document's signed indexes. Older managed deliveries
// can also be addressed directly by their exact task-owned file path.
export async function parameterSourcesForSelectedRoots(taskStore, adoption, rootPaths) {
  const key = modelKeyForIdentity(modelIdentityForAdoption(adoption));
  const document = parameterSourceDocumentBinding(adoption);
  const result = new Map(rootPaths.map(root => [root, []]));
  const seen = new Set();
  async function include(id, receipt = null) {
    if (seen.has(id)) return;
    const task = await taskStore.getTask(id, { includePrivate: true });
    const creation = task.private?.creation, record = creation?.parameter_source;
    if (task.intent !== 'create_model' || creation?.parameter_edit_support?.baseline_captured !== true ||
        record?.creation_task_id !== id || record.runtime !== 'queue') return;
    const {source_record_hash, ...body} = record;
    if (source_record_hash !== sha256Canonical(body)) fail('Indexed parameter source record integrity mismatch.');
    if (receipt) {
      if (savedParameterBindingForSource(receipt, id)?.source_record_hash !== source_record_hash) return;
    } else if (creation.parameter_source_document_binding !== document || record.model_key !== key) return;
    seen.add(id);
    for (const entry of record.entries) {
      result.get(entry.target.entity_path)?.push({ record, entry, receipt });
    }
  }
  for (const item of await readEntries(taskStore, key, 128)) {
    if (item.document_binding === document) await include(item.creation_task_id);
  }
  const source = adoption.model_identity?.source_path || adoption.model_info?.source_path;
  if (!source) return result;
  const file = path.resolve(source);
  const saved = await readEntries(taskStore, `file_${sha256Canonical(file).slice(7)}`, 16);
  const deliveries = new Set(saved.map(row => row.saved_delivery_task_id));
  const owned = path.relative(path.join(await fs.realpath(taskStore.rootDir), 'model-deliveries-v1'), file).split(path.sep);
  if (owned.length === 2 && /^task_[a-f0-9-]+$/.test(owned[0]) && owned[1] === 'model.skp') deliveries.add(owned[0]);
  for (const deliveryTaskId of deliveries) {
    const receipt = await readVerifiedModelAccessibilitySavedReceipt({taskStore, deliveryTaskId});
    if (receipt.file_path !== file) continue;
    const bindings = receipt.parameter_binding ? [receipt.parameter_binding] : receipt.scene_parameter_bindings || [];
    for (const binding of bindings) await include(binding.creation_task_id, receipt);
  }
  return result;
}
