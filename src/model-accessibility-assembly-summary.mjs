import { AgentContractError, sha256Canonical } from './agent-contract.mjs';
import { buildModelGraph, validateModelGraphSemantics } from './model-graph.mjs';
import { modelRevisionForAdoption, nativeRevisionDiagnostics } from './existing-model-editing.mjs';

const cache = new WeakMap();
const clone = value => structuredClone(value);
const fail = message => { throw new AgentContractError('MODEL_REVISION_INCOMPLETE', message); };
const digest = value => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);

function header(report) {
  if (report?.runtime !== 'queue' || report.read_only !== true || report.recursive_projection !== 'assembly-merkle.v2'
    || report.assembly_summary_depth !== 2 || !report.document_id || !report.session_id
    || !report.model_identity?.runtime_object_id || !Array.isArray(report.entities)) fail('Native assembly summary lacks a document-bound read-only header.');
  if (report.model_revision_complete !== true || !digest(report.model_revision)) {
    throw new AgentContractError('MODEL_REVISION_INCOMPLETE', 'Native assembly summary lacks a complete document-bound revision.', {
      details: nativeRevisionDiagnostics(report)
    });
  }
  modelRevisionForAdoption(report);
  // Compact snapshots omit revision metadata; bind it only from the validated
  // native header so downstream delivery retains the same completeness proof.
  if (report.snapshot) report.snapshot = { ...report.snapshot, ...Object.fromEntries(
    Object.entries(report).filter(([key]) => key.startsWith('model_revision'))) };
  return sha256Canonical({ revision: report.model_revision, document: report.document_id, session: report.session_id, identity: report.model_identity });
}

// The cache belongs to a Bridge object. Each reuse still obtains a NEW native
// global revision. A caller cannot supply a graph or revision to skip this read.
// Only one revision/root set is retained, and returned values never alias it.
export function rootPathsFromCommittedSnapshot(snapshot, rootIds) {
  if (!Array.isArray(snapshot?.instances) || !Array.isArray(rootIds) || !rootIds.length) fail('Committed creation snapshot lacks assembly roots.');
  return rootIds.map(id => {
    const matches = snapshot.instances.filter(row => row.id === id && /^[1-9]\d*$/.test(String(row.persistent_id)));
    if (matches.length !== 1) fail(`Committed creation root is missing or ambiguous: ${id}`);
    return `pid:${matches[0].persistent_id}`;
  });
}

export async function adoptAssemblySummary({ bridge, rootPaths, rootIds, timeoutMs, recursiveLimit = 10000, expectedRevision, focusPaths = [], freshScopedRead = false, committedReadback = false } = {}) {
  if (!bridge || (rootPaths === undefined) === (rootIds === undefined)) throw new AgentContractError('INVALID_ARGUMENT', 'Supply exactly one explicit assembly root path/id list.');
  const values = rootPaths || rootIds;
  if (!Array.isArray(values) || !values.length || values.length > 12 || new Set(values).size !== values.length
    || values.some(v => typeof v !== 'string' || !v) || !Number.isInteger(recursiveLimit) || recursiveLimit < 1 || recursiveLimit > 50000)
    throw new AgentContractError('INVALID_ARGUMENT', 'Assembly summary needs 1..12 distinct roots and a limit of 1..50000 containers.');
  if (!Array.isArray(focusPaths) || focusPaths.length>32 || focusPaths.some(p=>typeof p!=='string' ||
      !/^pid:[1-9]\d*(?:\.[1-9]\d*){1,63}$/.test(p) || !rootPaths?.includes(p.split('.')[0]))) {
    throw new AgentContractError('INVALID_ARGUMENT','Focused assembly paths must be nested occurrences under an explicit root.');
  }
  const focus=focusPaths.length?{assembly_focus_paths:focusPaths}:{};
  // A single native scoped response includes the pinned document identity
  // and full current revision. Explicit timber conversions also need this
  // fresh evidence when no earlier reviewed revision exists yet.
  if (freshScopedRead || expectedRevision !== undefined) {
    if (!rootPaths || (expectedRevision !== undefined && !digest(expectedRevision)) || rootPaths.some(p => !/^pid:[1-9]\d*$/.test(p)))
      throw new AgentContractError('INVALID_ARGUMENT', 'A fresh scoped summary needs native root paths and a complete expected revision when supplied.');
    const read = committedReadback && typeof bridge.readCommittedAssembly === 'function'
      ? bridge.readCommittedAssembly.bind(bridge) : bridge.adopt_open_model.bind(bridge);
    const report = await read({ runtime: 'queue', read_only: true, assembly_projection: true,
      recursive: true, recursive_roots: rootPaths, recursive_limit: recursiveLimit, ...focus, timeoutMs });
    header(report);
    if (expectedRevision !== undefined && report.model_revision !== expectedRevision) throw new AgentContractError('MODEL_REVISION_MISMATCH', 'Model changed after the committed creation snapshot.', {
      details: {phase: 'assembly_expected_revision', expected: expectedRevision, actual: report.model_revision}
    });
    if (report.assembly_projection_complete !== true || report.recursive_truncated !== false
      || report.occurrence_contract !== 'canonical-assembly-path.v2'
      || JSON.stringify(report.recursive_root_paths) !== JSON.stringify(rootPaths)
      || !Array.isArray(report.recursive_index) || report.recursive_total_seen !== report.recursive_index.length
      || report.recursive_index.length > recursiveLimit) fail('Native assembly summary is truncated or its roots/coverage differ from the request.');
    const graph = buildModelGraph(report);
    validateModelGraphSemantics(graph);
    if (graph.completeness.assembly_scope_complete !== true || graph.completeness.complete || graph.completeness.scope_complete)
      fail('Assembly projection cannot establish complete container coverage.');
    return report;
  }
  const fresh = await bridge.adopt_open_model({ runtime: 'queue', read_only: true, assembly_projection: true, recursive: false, timeoutMs });
  const identity = header(fresh);
  if (rootIds) rootPaths = rootIds.map(id => {
    const rows = fresh.entities.filter(e => ['group','component_instance'].includes(e.entity_type) && [e.id,e.reference].includes(id));
    if (rows.length !== 1 || !/^[1-9]\d*$/.test(String(rows[0].persistent_id))) fail(`Assembly root ID does not identify one native container: ${id}`);
    return `pid:${rows[0].persistent_id}`;
  });
  if (rootPaths.some(p => !/^pid:[1-9]\d*$/.test(p))) throw new AgentContractError('INVALID_ARGUMENT', 'Assembly summary roots must be top-level pid paths.');
  const key = sha256Canonical({ identity, rootPaths, recursiveLimit, focusPaths });
  const previous = cache.get(bridge);
  if (previous?.key === key) return { ...clone(previous.report), snapshot:clone(fresh.snapshot), entities:clone(fresh.entities),
    model_info:clone(fresh.model_info), model_modified:fresh.model_modified, saved_file_guid:fresh.saved_file_guid,
    pre_desktop_revision:fresh.pre_desktop_revision, model_geometry_digest:fresh.model_geometry_digest };
  const report = await bridge.adopt_open_model({ runtime: 'queue', read_only: true, assembly_projection: true,
    recursive: true, recursive_roots: rootPaths, recursive_limit: recursiveLimit, ...focus, timeoutMs });
  if (header(report) !== identity) throw new AgentContractError('MODEL_REVISION_MISMATCH', 'Model changed while reading the assembly summary.', {
    details: {phase: 'assembly_between_reads', expected: fresh.model_revision, actual: report.model_revision}
  });
  if (report.assembly_projection_complete !== true || report.recursive_truncated !== false
    || report.occurrence_contract !== 'canonical-assembly-path.v2'
    || JSON.stringify(report.recursive_root_paths) !== JSON.stringify(rootPaths)
    || !Array.isArray(report.recursive_index) || report.recursive_total_seen !== report.recursive_index.length
    || report.recursive_index.length > recursiveLimit) fail('Native assembly summary is truncated or its roots/coverage differ from the request.');
  const graph = buildModelGraph(report);
  validateModelGraphSemantics(graph);
  if (graph.completeness.assembly_scope_complete !== true || graph.completeness.complete || graph.completeness.scope_complete)
    fail('Assembly projection cannot establish complete container coverage.');
  cache.set(bridge, { key, report: clone(report) });
  return report;
}
