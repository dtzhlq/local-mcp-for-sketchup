import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { PRODUCT_VERSION } from '../src/version.mjs';
import { TOOL_NAMES } from '../src/tool-registry.mjs';
const read = file => fs.readFile(file, 'utf8');
const [entry, readme, install] = await Promise.all(['INSTALL_FOR_AGENTS.md', 'README.md', 'docs/INSTALL.md'].map(read));
// Regression: a stable shared sentence must resolve a release, not the older main implementation.
assert.ok(readme.includes('INSTALL_FOR_AGENTS.md'));
assert.doesNotMatch(readme, /Windows preview does not contain/);
for (const host of ['github.com', 'gitee.com']) assert.ok(readme.includes(`https://${host}/dtzhlq/local-mcp-for-sketchup/blob/main/INSTALL_FOR_AGENTS.md`));
assert.ok(entry.includes('https://api.github.com/repos/dtzhlq/local-mcp-for-sketchup/releases/latest'));
assert.ok(entry.includes('draft=false') && entry.includes('prerelease=false'));
assert.ok(entry.includes('releases?per_page=30'));
assert.ok(entry.includes('windows-install.v1.json'));
// The published example follows the stable release independently of later source development.
const publishedExampleVersion = '0.5.1';
const historicalWindowsPreview = 'v0.5.0-windows-preview.1';
assert.ok(entry.includes(`**v${publishedExampleVersion}**`));
assert.ok(entry.includes(`releases/download/v${publishedExampleVersion}/agent-install.v1.json`));
if (PRODUCT_VERSION === publishedExampleVersion) {
  assert.ok(!entry.includes(`**${PRODUCT_VERSION} local candidate**`));
} else {
  assert.ok(entry.includes(`**${PRODUCT_VERSION} development**`));
  assert.ok(!entry.includes(`releases/download/v${PRODUCT_VERSION}/`));
}
assert.ok(entry.includes(`${TOOL_NAMES.length} tools`));
for (const document of [entry, readme, install]) {
  assert.ok(document.includes(historicalWindowsPreview));
  assert.ok(document.includes('Never pair it with 0.5.1.'));
  assert.ok(document.includes(`releases/download/v${publishedExampleVersion}/`));
  assert.ok(!document.includes(`v${publishedExampleVersion}-windows-preview.1`));
  assert.doesNotMatch(document, /v0\.2\.0-windows-preview\.1/);
}
const allowlist = await read('release/public-source-allowlist.txt');
assert.ok(allowlist.includes('.gitattributes'));
assert.ok(allowlist.includes('.github/workflows/windows-bundle.yml'));
assert.ok(allowlist.includes('scripts/verify-windows-installed-bundle.mjs'));
assert.ok(entry.includes('release_acceptance=false'));
assert.ok(entry.includes('SERVICE_BUNDLE_VERSION_INVALID'));
assert.ok(entry.includes('--release-manifest <verified-manifest> --sketchup-year <selected-year>'));
assert.ok(entry.includes('local-mcp-for-sketchup-2027') && entry.includes('ALMA_SKETCHUP_HOST_YEAR=2027'));
assert.ok(entry.includes('node/node.exe'));
assert.ok(entry.includes('already explicitly chose the Windows preview'));
assert.ok(entry.includes('live SketchUp connection/model save/reopen have not been verified'));
assert.doesNotMatch(entry, /Windows, Intel Mac and other SketchUp versions are not supported/);
assert.ok(entry.includes('SHA256SUMS.txt') && entry.includes('source.commit') && entry.includes('manifest.product.tool_count'));
assert.match(entry, /Freeze that release tag/);
assert.match(entry, /Never combine a server, plugin/);
assert.match(entry, /Do not silently downgrade/);
assert.match(entry, /replace that entry's old executable\/server paths/);
assert.match(entry, /tools\/list success alone does not prove live SketchUp/);
assert.doesNotMatch(entry, /npm run source-preview:|npm ci --ignore-scripts|releases\/download\/v0\.1\./);
assert.ok(install.includes('Do not install main source'));
process.stdout.write('PASS: release discovery, immutable binding, upgrade/rollback, mirror boundaries and removal of legacy installation commands\n');
