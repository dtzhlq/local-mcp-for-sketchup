import { assertTimberBayRuntime } from './traditional-timber/native-bay.mjs';
import { AgentContractError } from './agent-contract.mjs';

export function managedTimberRootUpdate(op) {
  return op?.op === 'native_procedure_update' && op.instance_policy === 'single'
    && ['alma.timber.assembly', 'alma.timber.yf_dian.hall'].includes(op.procedure_type)
    && /^pid:[1-9]\d*$/.test(op.entity_path);
}

export function reviewedTimberRootUpdate(plan) {
  const operations = plan?.dsl_document?.operations;
  const root = operations?.[0]?.entity_path;
  const validation = plan?.target_validation;
  return operations?.length === 1 && managedTimberRootUpdate(operations[0])
    && plan.targets?.length === 1 && plan.targets[0].entity_path === root
    && validation?.mode === 'assembly_merkle' && validation.complete === true && validation.truncated === false
    && validation.projection_version === 'assembly-merkle.v2'
    && validation.recursive_root_paths?.length === 1 && validation.recursive_root_paths[0] === root;
}

export const NATIVE_PROCEDURES_VERSION = 'native-procedures.v1';
export const NATIVE_PROCEDURE_OPERATIONS = Object.freeze([
  'native_procedure_attach', 'native_procedure_update', 'native_procedure_recompute', 'native_procedure_detach', 'native_procedure_edit_controls'
]);
export const NATIVE_PROCEDURE_TYPES = Object.freeze(['copy_along', 'follow_me', 'solid_tools']);
const OPS = new Set(NATIVE_PROCEDURE_OPERATIONS);
const COPY_KEYS = new Set(['placement_mode', 'distribution', 'count', 'distance', 'gap', 'exact_spacing', 'orientation', 'margin_mode', 'smooth_corners']);
const SOLID_KEYS = new Set(['operation', 'reverse', 'preserve_target_structure']);
const ENUMS = {
  placement_mode: ['entire_curve', 'segments', 'corners'], distribution: ['count', 'distance', 'gap'],
  orientation: ['none', 'stairlike', 'roadlike'], margin_mode: ['absolute', 'relative'],
  operation: ['union', 'subtract', 'intersect']
};
const BOOLEAN_KEYS = new Set(['exact_spacing', 'smooth_corners', 'reverse', 'preserve_target_structure']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = message => { throw new AgentContractError('INVALID_ARGUMENT', `Native procedure: ${message}`); };

/** Validate the public, millimeter-based DSL contract. Ruby revalidates against
 * the actual target's procedure type and merges update patches into its state. */
export function validateNativeProcedureOperation(operation) {
  if (!OPS.has(operation?.op)) return false;
  const attach = operation.op === 'native_procedure_attach';
  const update = operation.op === 'native_procedure_update';
  const detach = operation.op === 'native_procedure_detach';
  const editControls = operation.op === 'native_procedure_edit_controls';
  const parametersRequired = attach || update;
  const family = typeof operation.procedure_type === 'string' && operation.procedure_type.length <= 128 && /^[A-Za-z][\w-]*(?:\.[\w-]+)+$/.test(operation.procedure_type);
  const allowed = new Set(['op', 'target_id', 'entity_path', 'instance_policy', ...(attach || (update && family) ? ['procedure_type'] : []), ...(detach ? ['retain'] : []), ...(editControls ? ['controls'] : []), ...(parametersRequired ? ['parameters'] : [])]);
  if (attach && ['alma.timber.assembly','alma.timber.yf_dian.hall'].includes(operation.procedure_type) && !Object.hasOwn(operation,'timber_source')) {
    invalid('whole-building timber attachment requires its captured creation source.');
  }
  if (Object.hasOwn(operation,'timber_source')) {
    const source=operation.timber_source, task=source?.task;
    const member=source?.member;
    const memberFamily=member && typeof operation.procedure_type==='string' && /^alma\.timber\.(generic\.[a-z_]+|yf_dian\.(assembly|member)\.[a-z_]+)$/.test(operation.procedure_type);
    const generic=operation.procedure_type==='alma.timber.assembly' || memberFamily && operation.procedure_type.startsWith('alma.timber.generic.');
    const expectedKind=generic?'traditional_assembly':'traditional_timber';
    const fields=['task','rendering_version','rule_binding','materials','root_reference','definition_name','subtree_digest','model_revision','source_record_hash'];
    if (member) fields.push('member');
    const validPath = member ? /^pid:[1-9]\d*(?:\.[1-9]\d*)+$/.test(operation.entity_path || '') : /^pid:[1-9]\d*$/.test(operation.entity_path || '');
    const validMember = !member || validPath && memberFamily && object(member) &&
      Object.keys(member).sort().join(',')===(generic?'part_id,placement_path,slot':'part_id,placement_path') &&
      typeof member.part_id==='string' && member.part_id.length>0 && Array.isArray(member.placement_path) &&
      member.placement_path.length===operation.entity_path.split('.').length-1 && member.placement_path.length<=64 &&
      member.placement_path.every(name=>typeof name==='string' && name.length>0 && name.length<=256) &&
      (!generic || typeof member.slot==='string' && member.slot.length>0);
    if (!attach || !generic && !memberFamily && operation.procedure_type!=='alma.timber.yf_dian.hall' || operation.instance_policy!=='single' ||
        !validPath || !validMember || !object(source) || Object.keys(source).length!==fields.length ||
        fields.some(key=>!Object.hasOwn(source,key)) || !object(task) || task.kind!==expectedKind ||
        !/^[A-Za-z0-9_-]{1,96}$/.test(task.id || '') || !object(task.parameters) ||
        Object.keys(task).sort().join(',')!==(generic?'assembly,id,kind,parameters':'id,kind,parameters') ||
        (generic && !object(task.assembly)) || !object(source.rule_binding) || !object(source.materials) ||
        !Object.keys(source.materials).length || Object.values(source.materials).some(v=>typeof v!=='string'||!v) ||
        ['root_reference','definition_name','rendering_version'].some(k=>typeof source[k]!=='string'||!source[k]) ||
        ['subtree_digest','model_revision','source_record_hash'].some(k=>!/^sha256:[0-9a-f]{64}$/.test(source[k])) ||
        Buffer.byteLength(JSON.stringify(source))>2*1024*1024) invalid('invalid source-bound timber root conversion.');
    allowed.add('timber_source');
  }
  if (Object.keys(operation).some(key => !allowed.has(key))) invalid('unknown operation field or alias.');
  const targets = ['target_id', 'entity_path'].filter(key => Object.hasOwn(operation, key));
  if (targets.length !== 1) invalid('exactly one target_id or entity_path is required.');
  const target = operation[targets[0]];
  if (typeof target !== 'string' || !target.trim() || target !== target.trim() || target.length > 512) invalid('target must be a nonempty canonical string.');
  if (targets[0] === 'entity_path' && !/^pid:[1-9]\d*(?:\.[1-9]\d*)*$/.test(target)) invalid('entity_path must use canonical pid:123.456 syntax.');
  if (!['single', 'all'].includes(operation.instance_policy)) invalid('instance_policy must explicitly be single or all.');
  if (detach && !['input', 'output'].includes(operation.retain)) invalid('detach requires retain=input or output.');
  if (editControls) {
    const changes = operation.controls;
    if (!object(changes) || !Object.keys(changes).length || Object.keys(changes).some(k => !['path','profiles'].includes(k))) invalid('controls must specify path or profiles.');
    const checkPoints = (points, min) => Array.isArray(points) && points.length >= min && points.length <= 2048 &&
      points.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite));
    if ('path' in changes && (!checkPoints(changes.path, 2) || new Set(changes.path.map(p => JSON.stringify(p))).size !== changes.path.length)) invalid('path requires an open list of unique points in mm.');
    if ('profiles' in changes && (!Array.isArray(changes.profiles) || !changes.profiles.length || changes.profiles.length > 64 || changes.profiles.some(r => !checkPoints(r, 3)))) invalid('profiles requires 1 to 64 polygons in mm.');
  }
  if (attach && !family && !NATIVE_PROCEDURE_TYPES.includes(operation.procedure_type)) invalid('unknown procedure_type.');
  if (!parametersRequired) return true;
  if (!object(operation.parameters)) invalid('parameters must be an object.');
  const keys = Object.keys(operation.parameters);
  if (family) {
    if (update && !keys.length) invalid('empty parameter patch.');
    if (keys.some(k => !/^[A-Za-z_]\w*$/.test(k)) || Object.values(operation.parameters).some(v => !Number.isFinite(v) && !['boolean','string'].includes(typeof v))) invalid('declared family parameters must be named scalar values.');
    return true; // Checked against the live installed family's parameter schema before dispatch.
  }
  const allowedParameters = attach
    ? operation.procedure_type === 'copy_along' ? COPY_KEYS : operation.procedure_type === 'solid_tools' ? SOLID_KEYS : new Set()
    : new Set([...COPY_KEYS, ...SOLID_KEYS]);
  if (keys.some(key => !allowedParameters.has(key))) invalid('unknown parameter for this procedure type.');
  if (!attach && !keys.length) invalid('update requires a nonempty parameter patch; use recompute for geometry changes.');
  if (!attach && keys.some(key => COPY_KEYS.has(key)) && keys.some(key => SOLID_KEYS.has(key))) invalid('one parameter patch cannot mix procedure types.');
  for (const [key, value] of Object.entries(operation.parameters)) {
    if (ENUMS[key] && !ENUMS[key].includes(value)) invalid(`invalid ${key}.`);
    if (BOOLEAN_KEYS.has(key) && typeof value !== 'boolean') invalid(`${key} must be boolean.`);
    if (key === 'count' && (!Number.isSafeInteger(value) || value < 2 || value > 10000)) invalid('count must be an integer from 2 to 10000.');
    if (['distance', 'gap'].includes(key) && (typeof value !== 'number' || !Number.isFinite(value) || (key === 'gap' ? value < 0 : value <= 0))) invalid(`${key} must be finite and ${key === 'gap' ? 'non-negative' : 'positive'}, in millimeters.`);
  }
  if (attach && operation.procedure_type === 'solid_tools' && !Object.hasOwn(operation.parameters, 'operation')) invalid('solid_tools attach requires operation.');
  if (attach && operation.procedure_type === 'copy_along' && operation.parameters.placement_mode !== 'corners') {
    const mode = operation.parameters.distribution;
    if (!mode || !Object.hasOwn(operation.parameters, mode)) invalid('copy_along attach requires distribution and its count, distance or gap value.');
  }
  return true;
}

export function nativeProcedureOperations(document) {
  const found = [];
  const visit = (operations, nested = false) => {
    for (const operation of operations || []) {
      if (validateNativeProcedureOperation(operation)) {
        if (nested) invalid('procedure edits cannot be embedded in component_definition creation.');
        found.push(operation);
      }
      if (Array.isArray(operation?.operations)) visit(operation.operations, true);
    }
  };
  visit(document?.operations);
  return found;
}

// The same runtime contract drives both the advertised single-root choices
// and the final operation check. Discovery never dispatches a modeling call.
export function supportedNativeAttachments(runtime, capabilities) {
  const native = capabilities?.native_procedures;
  if (runtime !== 'queue' || native?.version !== NATIVE_PROCEDURES_VERSION || native.api_available !== true
    || native.length_units !== 'mm' || !Array.isArray(native.supported_types)
    || !Array.isArray(native.instance_policies) || !native.instance_policies.includes('single')
    || !Array.isArray(capabilities.supported_operations) || !capabilities.supported_operations.includes('native_procedure_attach')) return [];
  return NATIVE_PROCEDURE_TYPES.filter(type => native.supported_types.includes(type));
}

export function assertNativeProcedureRuntime(document, runtime, capabilities) {
  assertTimberBayRuntime(document, runtime, capabilities);
  const operations = nativeProcedureOperations(document);
  if (!operations.length) return;
  const native = capabilities?.native_procedures;
  const supportedOperations = Array.isArray(capabilities?.supported_operations) ? capabilities.supported_operations : [];
  const details = { required_feature: 'native_procedures', runtime,
    host_version: capabilities?.plugin?.sketchup_version ?? capabilities?.sketchup_version ?? null };
  if (runtime !== 'queue' || native?.version !== NATIVE_PROCEDURES_VERSION || native.api_available !== true) {
    throw new AgentContractError('OPERATION_NOT_ALLOWED', 'Native procedures require the SketchUp 2027+ Ruby API.', { details });
  }
  for (const op of operations) {
    if (op.timber_source?.member && native.timber_member_upgrade !== 'timber-member-upgrade.v1') {
      throw new AgentContractError('CAPABILITY_UNSUPPORTED','The loaded bridge lacks source-verified member conversion.');
    }
    if (op.timber_source && native.timber_root_upgrade !== 'timber-root-upgrade.v1') {
      throw new AgentContractError('CAPABILITY_UNSUPPORTED','The loaded native bridge does not support source-verified timber root upgrades.');
    }
    if (op.op === 'native_procedure_detach' && native.detach_available === false) {
      throw new AgentContractError('OPERATION_NOT_ALLOWED', 'This host does not expose make_non_procedural.', { details });
    }
    if (op.op === 'native_procedure_attach' && op.instance_policy === 'single' && NATIVE_PROCEDURE_TYPES.includes(op.procedure_type)
      && !supportedNativeAttachments(runtime, capabilities).includes(op.procedure_type)) {
      throw new AgentContractError('OPERATION_NOT_ALLOWED', 'This host does not support the requested single-instance attachment.', { details });
    }
    if (!op.procedure_type || NATIVE_PROCEDURE_TYPES.includes(op.procedure_type)) continue;
    const family = native?.registered_families?.find(f => f.id === op.procedure_type);
    if (!family?.parameters) throw new AgentContractError('OPERATION_NOT_ALLOWED', 'Requested procedure family is not registered in this host.',
      { details: { ...details, family: op.procedure_type } });
    if (op.op === 'native_procedure_attach') {
      for (const [key, spec] of Object.entries(family.parameters)) {
        if (spec.required && !Object.hasOwn(spec, 'default') && !Object.hasOwn(op.parameters, key)) invalid(`missing required registered parameter ${key}.`);
      }
    }
    for (const [key, value] of Object.entries(op.parameters)) {
      const spec = Object.hasOwn(family.parameters,key) && family.parameters[key];
      const valid = spec && (spec.type === 'integer' ? Number.isSafeInteger(value) : typeof value === spec.type);
      if (!valid || (spec.minimum != null && value < spec.minimum) || (spec.maximum != null && value > spec.maximum) || (spec.enum && !spec.enum.includes(value))) invalid(`invalid registered parameter ${key}.`);
    }
  }
  if (native.length_units !== 'mm' || !Array.isArray(native.supported_types) || !native.supported_types.length
    || !Array.isArray(native.instance_policies)
    || operations.some(op => !supportedOperations.includes(op.op) || !native.instance_policies.includes(op.instance_policy)
      || (op.procedure_type && !native.supported_types.includes(op.procedure_type)))) {
    throw new AgentContractError('OPERATION_NOT_ALLOWED', 'This host does not report the requested procedure operation, type or instance policy.', { details });
  }
}
