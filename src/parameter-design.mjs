import { AgentContractError, sha256Canonical } from './agent-contract.mjs';
import { prepareTaskOwnedCreationDsl } from './agent-dsl-policy.mjs';
import { assertNativeProcedureRuntime, supportedNativeAttachments, validateNativeProcedureOperation } from './native-procedures.mjs';

export const PARAMETER_DESIGN_VERSION = 'parameter-design.v1';
const MODES = ['native_parametric', 'static_geometry'];
const FIELDS = {
  copy_along: ['placement_mode', 'distribution', 'count', 'distance', 'gap', 'exact_spacing', 'orientation', 'margin_mode', 'smooth_corners'],
  follow_me: ['path', 'profiles'],
  solid_tools: ['operation', 'reverse', 'preserve_target_structure']
};
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const parameterInputErrors = new WeakSet();
export function parameterDesignInputError(message, field = '/inputs/parameter_design', expected, choices) {
  const error = new AgentContractError('INVALID_ARGUMENT', `Parameter design: ${message}`, { details: {
    field_errors: [{ field, message, ...(expected !== undefined ? { expected } : {}), ...(choices ? { choices } : {}) }]
  } });
  parameterInputErrors.add(error);
  return error;
}
export const isParameterDesignInputError = error => parameterInputErrors.has(error);
const invalid = (message, field, expected, choices) => { throw parameterDesignInputError(message, field, expected, choices); };
const logicalId = op => op.id || op.object_id || op.objectId || op.name;

export function parameterDesignHost(runtime, capabilities = {}) {
  const version = capabilities.plugin?.sketchup_version ?? capabilities.sketchup_version ?? null;
  const match = typeof version === 'string' && /^(\d{2}|20\d{2})\./.exec(version);
  const raw = match ? Number(match[1]) : null;
  const year = raw === null ? null : raw < 100 ? 2000 + raw : raw;
  const api = runtime === 'queue' && year >= 2027 && capabilities.native_procedures?.api_available === true;
  return { classification: runtime === 'mock' ? 'mock' : year === null ? 'unknown' : year < 2027 ? 'legacy' : api ? 'native_available' : 'native_unavailable',
    version, native_available: api, output_protection_available: api && capabilities.native_procedures?.output_edit_guard === 'native-output-baseline.v1' };
}

// Describe generic, single-root creation separately from the host's full
// procedure catalog. Common tasks, scenes and images own their own workflows.
export function parameterCreationCapability({ inputs = {}, runtime, capabilities = {}, document } = {}) {
  const host = parameterDesignHost(runtime, capabilities);
  const operations = Array.isArray(document?.operations) ? document.operations : [];
  const entry = ['task','scene_plan','source_image_model','refinement_code'].find(key => inputs[key] != null)
    || (operations.some(op => op?.op === 'native_timber_bay') ? 'native_timber_bay' : 'code');
  const roots = operations.filter(op => !['component_definition','material'].includes(op?.op));
  const types = supportedNativeAttachments(runtime, capabilities);
  const scope = capabilities.creation_scope;
  const unavailable = (reason, status = 'unsupported') => ({
    host, entry, status, reason, choices:entry === 'code' ? ['static_geometry'] : [], supported_procedures:[]
  });
  if (entry !== 'code') return unavailable(`Use the existing ${entry} workflow. Generic native creation requires separate one-root JSON DSL.`, 'rewrite_required');
  if (!host.native_available) return unavailable('Native creation requires SketchUp 2027+ with the Procedures API.');
  if (!host.output_protection_available) return unavailable('The plugin lacks native output protection. Use a matching plugin or explicitly choose ordinary geometry.');
  if (scope?.version !== 'creation-scope.v1' || scope.atomic_absence_validation !== true) return unavailable('Missing atomic protection for newly created inputs.');
  if (!types.length) return unavailable('No supported built-in single-root attachment is available on this host.');
  if (document != null && (roots.length !== 1 || roots[0]?.op !== 'component_instance')) {
    return unavailable('Rewrite the input as one new component_instance root or choose ordinary geometry.', 'rewrite_required');
  }
  return {host,entry,status:'available',reason:null,choices:[...MODES],supported_procedures:types};
}

export function parameterSelectionResult(selection) {
  const {host, entry, status, reason, choices, supported_procedures} = selection;
  return { kind: 'parameter_design_selection', host, entry, native_availability:status, reason, choices, supported_procedures,
    geometry_created: false, native_generated: false,
    ...(supported_procedures.includes('copy_along') ? {native_design_example: {
      procedure_type:'copy_along',target_id:'new_array',parameters:{distribution:'count',count:3},
      editable_parameters:['count'],invariants:['Keep the source and path controls unchanged.'],
      affected_scope:{target_id:'new_array',instance_policy:'single'},input_groups:['new_path_group']}} : {}),
    control_contract: parameterDesignControlContract(supported_procedures) };
}

// This is a bounded design contract, not an expression/rule interpreter. Text
// invariants describe intent; the fixed scope/input protections below are enforced.
export function evaluateParameterDesign({ inputs = {}, runtime, capabilities = {}, document } = {}) {
  const route = parameterCreationCapability({inputs, runtime, capabilities, document});
  const {host, entry, supported_procedures} = route;
  const mode = inputs.modeling_mode;
  if (mode !== undefined && !MODES.includes(mode)) invalid(route.reason || 'Choose a supported modeling mode.', '/inputs/modeling_mode', 'supported modeling mode', route.choices);
  if (entry === 'refinement_code' && host.native_available && !mode && inputs.code) {
    throw new AgentContractError('INVALID_ARGUMENT', 'Submit refinement_code to the existing creation task. Do not combine it with initial code.');
  }
  if (inputs.parameter_design !== undefined && mode !== 'native_parametric') {
    invalid(route.reason || 'A parameter_design requires modeling_mode=native_parametric. Choose static_geometry without a parameter_design for ordinary geometry.',
      '/inputs/modeling_mode', route.reason ? 'remove parameter_design or rewrite the input' : 'native_parametric', route.choices);
  }
  if (!mode) {
    if (entry !== 'code') return { host, mode: entry, requires_choice: false, design: null };
    // Older/non-API hosts retain the original static workflow. On an API host,
    // even a static-only decision requires a choice before a write.
    if (host.native_available) return { ...route, mode: 'unspecified', requires_choice: true, design: null };
    return { host, mode: host.classification === 'legacy' ? 'legacy' : 'unspecified', requires_choice: false, design: null };
  }
  if (mode === 'static_geometry') return { host, mode, requires_choice: false, design: null };
  if (entry !== 'code') throw new AgentContractError('INVALID_ARGUMENT', route.reason);
  if (route.status === 'unsupported') throw new AgentContractError('OPERATION_NOT_ALLOWED', route.reason, { details: {
    host, required_feature: host.native_available && !host.output_protection_available ? 'native-output-baseline.v1' : 'native_procedures', geometry_generated: false } });
  const source = inputs.parameter_design;
  if (!object(source) || Object.keys(source).some(k => !['procedure_type','target_id','parameters','editable_parameters','invariants','affected_scope','input_groups'].includes(k))) invalid('Provide parameter_design with procedure_type, target_id, parameters, editable_parameters, invariants, affected_scope and optional input_groups.', '/inputs/parameter_design', 'complete parameter_design object');
  // Validate additive policy below before reporting a root-shape error. A
  // forbidden operation must never be treated as a correctable layout mistake.
  const allowedTypes = route.status === 'rewrite_required' ? supportedNativeAttachments(runtime, capabilities) : supported_procedures;
  if (!allowedTypes.includes(source.procedure_type)) invalid('Choose a built-in procedure supported by this host.', '/inputs/parameter_design/procedure_type', 'supported built-in procedure', allowedTypes);
  if (typeof source.target_id !== 'string' || !/^[-A-Za-z0-9_]{1,96}$/.test(source.target_id)) invalid('target_id must identify the one new root component in code, using 1 to 96 letters, numbers, underscores or hyphens.', '/inputs/parameter_design/target_id', 'stable new root logical ID');
  const scope = source.affected_scope;
  if (object(scope) && scope.instance_policy !== 'single') invalid('This creation route affects only one new root. Set affected_scope.instance_policy to single; all-instances edits belong to the existing reviewed-edit route after creation.', '/inputs/parameter_design/affected_scope/instance_policy', 'single', ['single']);
  if (!object(scope) || Object.keys(scope).sort().join(',') !== 'instance_policy,target_id' || scope.target_id !== source.target_id) invalid('affected_scope must name the same new target_id and instance_policy=single.', '/inputs/parameter_design/affected_scope', {target_id:source.target_id,instance_policy:'single'});
  const editable = source.editable_parameters;
  if (!Array.isArray(editable) || !editable.length || editable.length > FIELDS[source.procedure_type].length || new Set(editable).size !== editable.length || editable.some(k => !FIELDS[source.procedure_type].includes(k))) invalid(`Choose at least one supported editable control: ${FIELDS[source.procedure_type].join(', ')}. Follow Me uses path/profiles geometry controls and no scalar parameters; text invariants do not create controls.`, '/inputs/parameter_design/editable_parameters', 'nonempty distinct subset of the supported controls', FIELDS[source.procedure_type]);
  if (!Array.isArray(source.invariants) || !source.invariants.length || source.invariants.length > 12 || source.invariants.some(s => typeof s !== 'string' || !s.trim() || s.length > 500)) invalid('Describe 1 to 12 nonempty design constraints of at most 500 characters each. These are design intent, not executable parameter bindings.', '/inputs/parameter_design/invariants', '1 to 12 nonempty design-intent strings');
  const operation = { op: 'native_procedure_attach', target_id: source.target_id, instance_policy: 'single', procedure_type: source.procedure_type, parameters: source.parameters };
  try { validateNativeProcedureOperation(operation); } catch (error) {
    if (error.code !== 'INVALID_ARGUMENT') throw error;
    invalid(error.message, '/inputs/parameter_design/parameters', source.procedure_type === 'follow_me' ? {} : 'supported native parameter values', FIELDS[source.procedure_type]);
  }
  assertNativeProcedureRuntime({ operations: [operation] }, runtime, capabilities);
  if (!document) {
    try { document = JSON.parse(inputs.code); } catch { invalid('Provide inputs.code as JSON DSL with version=1, units=mm, newly declared component definitions and one component_instance root matching target_id. A parameter design describes controls; it does not generate their input geometry.', '/inputs/code', 'JSON DSL for one new root and its source/control geometry'); }
  }
  // Reuse the unchanged additive policy before dispatching any input geometry.
  try { prepareTaskOwnedCreationDsl(JSON.stringify(document), { taskId: 'task_00000000-0000-0000-0000-000000000000' }); } catch (error) {
    if (error.code !== 'INVALID_ARGUMENT') throw error;
    invalid(error.message, '/inputs/code', 'valid additive JSON DSL using only new resources');
  }
  const operations = document.operations;
  const roots = operations.filter(op => !['component_definition','material'].includes(op.op));
  if (roots.length !== 1 || roots[0].op !== 'component_instance' || logicalId(roots[0]) !== source.target_id) invalid('Create exactly one component_instance root in code; its logical id must match parameter_design.target_id.', '/inputs/code/operations', 'one new component_instance root matching target_id');
  const definitions = new Map(operations.filter(op => op.op === 'component_definition').map(op => [op.name, op]));
  const visits = [];
  const walk = (definition, depth = 0) => {
    if (depth > 32 || visits.length > 4096) invalid('Reduce the native input hierarchy to at most 32 levels and 4096 visited operations.', '/inputs/code/operations', 'bounded new input hierarchy');
    const def = definitions.get(definition);
    if (!def) invalid('Declare every referenced input definition in this code document; existing model definitions cannot be reused here.', '/inputs/code/operations', 'newly declared component definitions');
    for (const op of def.operations || []) {
      visits.push(op);
      if (op.op === 'component_instance') walk(op.definition, depth + 1);
    }
  };
  walk(roots[0].definition);
  const groups = source.input_groups ?? [];
  const allowedGroups = source.procedure_type === 'copy_along' ? ['curve','arc_curve'] : source.procedure_type === 'follow_me' ? ['curve','arc_curve','face_with_holes'] : ['box','mesh','geometry_input'];
  if (!Array.isArray(groups) || groups.length > 8 || new Set(groups).size !== groups.length) invalid('input_groups may contain up to eight distinct new control-group logical IDs to unwrap before native attachment.', '/inputs/parameter_design/input_groups', '0 to 8 distinct new control-group IDs');
  for (const id of groups) {
    const matches = visits.filter(op => logicalId(op) === id);
    if (typeof id !== 'string' || !id || matches.length !== 1 || !allowedGroups.includes(matches[0].op)) invalid('Each input_groups entry must name exactly one supported source/control group inside the new root.', '/inputs/parameter_design/input_groups', allowedGroups);
  }
  const design = { ...structuredClone(source), input_groups: [...groups], version: PARAMETER_DESIGN_VERSION,
    supported_controls: [...FIELDS[source.procedure_type]],
    enforced_invariants: ['single_task_owned_root', 'fresh_session_and_revision', 'review_before_attachment', 'preserve_control_geometry_on_parameter_update', 'refuse_changed_native_output'],
    native_edit_boundary: 'Native UI controls follow the host schema; editable_parameters describes the design and does not hide other host controls.',
    invariant_boundary: 'Text invariants are design intent, not executable rules; only enforced_invariants are tool-validated.' };
  return { host, mode, requires_choice: false, design: { ...design, design_hash: sha256Canonical(design) } };
}


// Native values and editable source geometry are separate, discoverable
// contracts. These declarations neither execute rules nor expand the DSL policy.
export function parameterDesignControlContract(type) {
  const contracts = {
    copy_along: { numeric_parameters: ['count','distance','gap'], source_geometry_controls: ['source geometry','path'],
      editable_parameters: [...FIELDS.copy_along], parameter_rules: {count:{minimum:2,maximum:10000,integer:true},distance:{exclusive_minimum:0,units:'mm'},gap:{minimum:0,units:'mm'}},
      edit_location: 'Native scalar fields: select the component and use Copy Along in Entity Info. Source dimensions and guide shape: edit the input component geometry.',
      input_geometry: 'One new component root containing source components and a standalone-edge guide; list a newly created curve group in input_groups to unwrap it.' },
    follow_me: { numeric_parameters: [], source_geometry_controls: ['path','profiles'], editable_parameters: [...FIELDS.follow_me], parameters: {},
      edit_location: 'Open the procedural component and edit its path/profile control geometry. Empty scalar parameters do not mean static geometry.',
      input_geometry: 'One new component root with path and profile input geometry. Newly created curve/profile groups can be listed in input_groups.' },
    solid_tools: { numeric_parameters: [], source_geometry_controls: ['operands'], editable_parameters: [...FIELDS.solid_tools],
      parameter_rules: {operation:['union','subtract','intersect'],reverse:'boolean',preserve_target_structure:'boolean'},
      edit_location: 'Change native Boolean options in the procedure controls; edit operand shapes in the input components.',
      input_geometry: 'One new component root with the Boolean operands; only declared new operand groups may be unwrapped.' }
  };
  const selected = Array.isArray(type) ? Object.fromEntries(type.filter(key => Object.hasOwn(contracts,key)).map(key => [key,contracts[key]]))
    : Object.hasOwn(contracts,type) ? {[type]:contracts[type]} : contracts;
  return structuredClone(selected);
}
