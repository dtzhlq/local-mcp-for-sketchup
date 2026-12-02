import { buildYfRecipe } from './yf-recipe.mjs';
import { defaultYfBayLayout } from './yf-rules.mjs';

const keyOf = path => JSON.stringify(path);
const sameValues = (a, b) => a && b && Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([key, value]) => Object.hasOwn(b, key) && b[key] === value);

export function readYfBayActions(text = '[]') {
  const actions = JSON.parse(text);
  if (!Array.isArray(actions)) throw Error('Expected an array of YF bay member decisions.');
  const seen = new Set();
  const pathOk = path => Array.isArray(path) && path.length > 0 && path.every(key => typeof key === 'string' && key.length);
  for (const item of actions) {
    const relocate = item?.action === 'relocate';
    if (!item || (item.action !== 'remove' && !relocate) || !pathOk(item.path) ||
      !item.parameters || Array.isArray(item.parameters) || typeof item.parameters !== 'object' ||
      !Object.keys(item.parameters).length || (relocate && !pathOk(item.to)) ||
      Object.keys(item).some(key => !['path','action','parameters',...(relocate?['to']:[])].includes(key)) ||
      seen.has(keyOf(item.path))) throw Error('Each decision requires one unique source path, its measured parameters and remove or relocate to an explicit path.');
    seen.add(keyOf(item.path));
  }
  return actions;
}

export function occurrenceIndex(recipe) {
  const parts = new Map(recipe.parts.map(part => [part.id,part]));
  return path => {
    let part = parts.get(recipe.root_id);
    for (const step of path) {
      const edges = part?.assembly?.children.filter(edge => (edge.instance_id || edge.part_id) === step) || [];
      if (edges.length !== 1) return null;
      part = parts.get(edges[0].part_id);
    }
    return part;
  };
}

// Both the Gateway's read-only review and the native procedure's transaction
// call this resolver using the same PartGraph and observed placement edits.
export function previewYfBayChange(recipe, {from_pairs, rows, actions = [], applied_actions = []}) {
  const previous = defaultYfBayLayout(from_pairs), next = defaultYfBayLayout(recipe.parameters.side_bay_pairs);
  const find = occurrenceIndex(recipe), patches = new Map(), conflicts = [], resolved = [];
  let sourceLookup;
  const sourcePart = path => {
    if (!sourceLookup) {
      const source=buildYfRecipe({id:recipe.root_id,parameters:{...recipe.parameters,side_bay_pairs:from_pairs},memberEdits:{}});
      sourceLookup=occurrenceIndex(source);
    }
    return sourceLookup(path);
  };
  // Numbered strips on recomputed slopes and purlins can reuse an ordinal at
  // a different physical station. Only named bay/column placements retain it.
  const positional = path => {
    if(from_pairs===recipe.parameters.side_bay_pairs || path.length<2)return false;
    const name=path[1].slice(recipe.root_id.length+1);
    if(/^(purlin-|liaoyan-)/.test(name))return true;
    return path.some(step=>/-(?:roof-(?:north|south|east|west)|ridge-course-|ridge-cap-)/.test(step));
  };
  for (const row of rows) {
    const key = keyOf(row.path);
    patches.set(key,{path:row.path,parameters:{...patches.get(key)?.parameters,...row.parameters}});
  }
  const initial = [...patches.values()];
  // Control definitions continue to store the first authored shape. Consume a
  // previously resolved edit only when its path AND values still match.
  for (const decision of applied_actions) {
    const key = keyOf(decision.path), row = patches.get(key);
    if (!row || !sameValues(row.parameters,decision.parameters)) continue;
    patches.delete(key);
    if (decision.action === 'relocate') {
      const to = keyOf(decision.to), existing = patches.get(to);
      patches.set(to,{path:decision.to,parameters:{...row.parameters,...existing?.parameters}});
    }
  }
  const available = new Map(actions.map(item => [keyOf(item.path), item]));
  const valid = (part, parameters) => part && Object.keys(parameters).every(key =>
    Object.hasOwn(recipe.parameters,key) || Object.hasOwn(recipe.native_member_fields?.[part.id] || {},key));
  for (const [key, row] of [...patches]) {
    const reindexed=positional(row.path);
    if (!reindexed && valid(find(row.path),row.parameters)) continue;
    const item = available.get(key);
    let reason = reindexed?'generated_station_changed':'removed_or_incompatible_member';
    if (item && sameValues(item.parameters,row.parameters)) {
      if (item.action === 'remove') {
        patches.delete(key);resolved.push(item);available.delete(key);continue;
      }
      const target = keyOf(item.to);
      const old=sourcePart(row.path), destination=find(item.to);
      const sameKind=old && destination && (old.role===destination.role ||
        (Object.hasOwn(row.parameters,'cai_fen_mm') && Object.hasOwn(recipe.native_member_fields?.[destination.id] || {},'cai_fen_mm')));
      if (!sameKind || !valid(destination,row.parameters)) reason = 'invalid_relocation_target';
      else if (target!==key && patches.has(target)) reason = 'destination_has_local_edits';
      else {
        patches.delete(key);patches.set(target,{path:item.to,parameters:row.parameters});
        resolved.push(item);available.delete(key);continue;
      }
    } else if(item) reason = 'local_values_changed';
    available.delete(key);
    conflicts.push({...row,reason});
  }
  for (const item of available.values()) {
    if (applied_actions.some(old => keyOf(old.path)===keyOf(item.path) && old.action===item.action &&
      keyOf(old.to)===keyOf(item.to) && sameValues(old.parameters,item.parameters))) continue;
    conflicts.push({...item,reason:'decision_does_not_match_a_removed_edit'});
  }
  return {before_bays:previous.bay_ids,after_bays:next.bay_ids,middle_bay_id:next.middle_bay_id,
    removed_bays:previous.bay_ids.filter(id=>!next.bay_ids.includes(id)),
    added_bays:next.bay_ids.filter(id=>!previous.bay_ids.includes(id)),observed_edits:initial,
    retained:[...patches.values()],resolved,conflicts};
}
