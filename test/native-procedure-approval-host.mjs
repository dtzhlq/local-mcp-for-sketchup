import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLocalApprovalHost } from '../src/local-approval-host.mjs';
import { existingModelEditApprovalReviewContext, validateExistingModelEditOperations } from '../src/existing-model-editing.mjs';

// A temporary identity and an ephemeral localhost port exercise the actual
// approval HTML. No live approval store, port 3978, queue or SketchUp is used.
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-procedure-approval-host-'));
const bootstrap = 'isolated-renderer-test-bootstrap';
const passphrase = 'isolated-renderer-test-passphrase';
const server = createLocalApprovalHost({ approvalStateDir: root, bootstrapSecret: bootstrap });
const cookies = new Map();
let origin;
try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  const setup = await request('/setup');
  assert.equal(setup.status, 200);
  const setupHtml = await setup.text();
  const csrf = setupHtml.match(/name="csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrf);
  const initialized = await request('/setup', {
    csrf, bootstrap_secret: bootstrap, passphrase, confirm_passphrase: passphrase, user_id: 'isolated-renderer-test'
  });
  assert.equal(initialized.status, 303);

  const operations = [
    { op: 'native_procedure_update', target_id: 'screen', instance_policy: 'single', parameters: { count: 18 } },
    { op: 'native_procedure_update', target_id: 'screen', instance_policy: 'single', parameters: { count: 17 } },
    { op: 'native_procedure_update', target_id: 'screen', instance_policy: 'single', parameters: { distribution: 'distance', distance: 900 } },
    { op: 'native_procedure_recompute', target_id: 'screen', instance_policy: 'single' }
  ];
  const target = { target_id: 'screen', edit_scope: 'top_level', entity: {
    entity_type: 'component_instance', name: 'Curtain wall', native_procedure_review: {
      version: 'reviewed-native-root.v1', procedure_type: 'copy_along', instance_policy: 'single',
      parameters_before: { distribution: 'count', count: 17, distance: 1200 }
    }
  } };
  const plan = { instruction: 'An instruction saying count 999 must not replace the frozen parameter patch.',
    runtime: 'queue', targets: [target], affected_instance_count: 1, risk_level: 'S3',
    dsl_document: { version: 1, units: 'mm', operations },
    operation_contracts: validateExistingModelEditOperations(operations).operation_contracts
  };
  const context = existingModelEditApprovalReviewContext(plan);
  assert.equal(context.operations[1].native_procedure.parameters_before.count, 18);
  assert.equal(context.operations[1].native_procedure.parameters.count, 17);
  const rendered = await renderChallenge(context);
  assert.equal(rendered.status, 200);
  const html = await rendered.text();
  const bindings = [...html.matchAll(/<div class="native-procedure-binding">([\s\S]*?)<\/div>/g)].map(match => match[1]);
  assert.equal(bindings.length, 4);
  assert.match(bindings[0], /count: 17 → 18/);
  assert.match(bindings[1], /count: 18 → 17/);
  assert.match(bindings[1], /&quot;count&quot;: 18/);
  assert.match(bindings[1], /&quot;count&quot;: 17/);
  assert.doesNotMatch(bindings.join(''), /999/);
  assert.match(bindings[2], /distance: 1200 → 900/);
  for (const binding of bindings) {
    assert.match(binding, /类型 <code>copy_along<\/code>/);
    assert.match(binding, /实例范围 <code>single<\/code>/);
    assert.match(binding, /长度单位 <code>mm<\/code>/);
  }
  assert.match(bindings[3], /使用当前输入重新计算/);
  assert.match(bindings[3], /&quot;distance&quot;: 900/);
  assert.match(html, /name="passphrase"[^>]*required/);
  assert.match(html, /name="acknowledge"/);
  assert.doesNotMatch(html, /name="approval_token"/);

  const attachOperations = [{ op: 'native_procedure_attach', target_id: 'screen', instance_policy: 'single',
    procedure_type: 'follow_me', parameters: {} }];
  const attachContext = existingModelEditApprovalReviewContext({ ...plan,
    targets: [{ ...target, entity: { ...target.entity, native_procedure_review: {
      instance_policy: 'single', procedure_type: 'follow_me', parameters_before: null
    } } }], dsl_document: { version: 1, units: 'mm', operations: attachOperations },
    operation_contracts: validateExistingModelEditOperations(attachOperations).operation_contracts
  });
  const attachHtml = await (await renderChallenge(attachContext)).text();
  assert.match(attachHtml, /冻结的初始参数（未列出的参数使用原生默认值）/);
  assert.match(attachHtml, /类型 <code>follow_me<\/code>/);

  const customContext = structuredClone(context);
  const customDisplay = customContext.operations[0].native_procedure;
  customDisplay.procedure_type = 'vendor.fixture.square';
  customDisplay.length_units = null;
  customDisplay.parameter_units = { side_cm: 'cm' };
  customDisplay.parameters_before = { side_cm: 10, factor: 1 };
  customDisplay.parameters = { side_cm: 20, factor: 2 };
  const unitHtml = await (await renderChallenge(customContext)).text();
  assert.match(unitHtml, /side_cm: 10 → 20<\/code> cm/);
  assert.match(unitHtml, /factor: 1 → 2<\/code><\/li>/);

  // Review metadata remains untrusted display data, even when an unusual
  // native value or future field contains HTML-shaped text.
  const adversarial = structuredClone(context);
  const injection = '</code><script>alert("model")</script>&';
  adversarial.targets[0].name = injection;
  const display = adversarial.operations[0].native_procedure;
  display.procedure_type = injection;
  display.instance_policy = injection;
  display.length_units = injection;
  display.parameters_before = { [injection]: injection };
  display.parameters = { [injection]: injection };
  display.parameter_units = { [injection]: injection };
  const escaped = await (await renderChallenge(adversarial)).text();
  assert.doesNotMatch(escaped, /<script>/);
  assert.match(escaped, /&lt;script&gt;alert/);
  assert.match(escaped, /&amp;/);
  assert.equal((await server.approvalAuthority.listChallenges({ includeExpired: true })).every(challenge => !challenge.decision), true,
    'Rendering and test login must never approve a challenge.');
  console.log('Native approval HTML: frozen patches, sequential before-values, count 18 → 17, 900 mm, single scope, attach/recompute and escaping passed (isolated HTTP fixture).');
} finally {
  await new Promise(resolve => server.close(resolve));
  await fs.rm(root, { recursive: true, force: true });
}

async function request(urlPath, form) {
  const response = await fetch(`${origin}${urlPath}`, {
    redirect: 'manual', method: form ? 'POST' : 'GET',
    headers: { cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '),
      ...(form ? { origin, 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    ...(form ? { body: new URLSearchParams(form) } : {})
  });
  for (const setCookie of response.headers.getSetCookie()) {
    const [pair] = setCookie.split(';');
    const split = pair.indexOf('=');
    cookies.set(pair.slice(0, split), pair.slice(split + 1));
  }
  return response;
}

async function renderChallenge(reviewContext) {
  const challenge = await server.approvalAuthority.createChallenge({
    planId: 'native-renderer-fixture', planHash: `sha256:${'1'.repeat(64)}`,
    modelRevision: `sha256:${'2'.repeat(64)}`, riskLevel: 'S3',
    allowedOperations: reviewContext.operations.map(operation => operation.op), reviewContext
  });
  return request(`/approvals/${challenge.challenge_id}`);
}
