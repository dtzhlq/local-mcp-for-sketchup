import { AgentContractError } from './agent-contract.mjs';

const features = Object.freeze({
  hatch_define:'hatch_patterns', hatch_update:'hatch_patterns', hatch_assign:'hatch_patterns', hatch_remove:'hatch_patterns',
  crs_set:'crs', crs_clear:'crs', entities_copy:'entities_copy'
});
export function desktop2027Features(document) {
  const required = new Set();
  function visit(operations, nested) {
    for (const operation of operations) {
      if (Object.hasOwn(features, operation.op)) {
        if (nested) throw new AgentContractError('INVALID_ARGUMENT', `${operation.op} requires a model-level target.`);
        required.add(features[operation.op]);
      }
      if (Array.isArray(operation.operations)) visit(operation.operations, true);
    }
  }
  visit(document.operations, false);
  return [...required];
}
export function requireDesktop2027(features, runtime, capabilities) {
  for (const feature of features) {
    if (runtime === 'queue' && capabilities?.desktop_2027?.[feature] === true) continue;
    throw new AgentContractError('OPERATION_NOT_ALLOWED', `${feature} requires the SketchUp 2027+ Ruby API on the connected host.`, {
      details: { feature, runtime, host_version: capabilities?.plugin?.sketchup_version ?? capabilities?.sketchup_version ?? null }
    });
  }
}
