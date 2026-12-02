import assert from 'node:assert/strict';
import {
  mergeCodexToml,
  mergeJsonMcpConfig,
  renderManualMcpSnippet,
  stdioServerSpec
} from '../src/installer/agent-config.mjs';

const spec = stdioServerSpec({
  nodePath: '/Applications/Local MCP for SketchUp/runtime/node',
  serverPath: '/Applications/Local MCP for SketchUp/app/src/mcp-server.mjs'
});

const codexOriginal = 'model = "gpt-5.6"\n\n[mcp_servers.existing]\ncommand = "existing"\n';
const codexMerged = mergeCodexToml(codexOriginal, spec);
assert.equal(codexMerged.changed, true);
assert.match(codexMerged.text, /model = "gpt-5\.6"/);
assert.match(codexMerged.text, /\[mcp_servers\.existing\]/);
assert.match(codexMerged.text, /\[mcp_servers\.local-mcp-for-sketchup\]/);
assert.equal(mergeCodexToml(codexMerged.text, spec).changed, false);
assert.throws(
  () => mergeCodexToml(`${codexOriginal}\n[mcp_servers.local-mcp-for-sketchup]\ncommand = "unknown"\n`, spec),
  (error) => error?.code === 'AGENT_CONFIG_CONFLICT'
);

const id2027 = 'local-mcp-for-sketchup-2027';
const spec2027 = stdioServerSpec({nodePath:'/bundle/node',serverPath:'/bundle/app/server.mjs',sketchUpYear:2027});
const join2027 = text => mergeCodexToml(text, spec2027, {serverId:id2027});
const both = join2027(codexMerged.text).text;
const quoted = both.replace(`[mcp_servers.${id2027}]`, `[ 'mcp_servers' . "${id2027}" ] # preserved`);
assert.equal(join2027(quoted).changed, false);
assert.equal(join2027(quoted).text, quoted);
for (const existing of [
  `[mcp_servers."${id2027}"]\ncommand = "other"\n`,
  `[mcp_servers]\n'${id2027}' = {command = "other"}\n`,
  `mcp_servers.'${id2027}'.command = "other"\n`,
  `mcp_servers = {"${id2027}" = {command = "other"}}\n`,
  `[mcp_servers."${id2027}".env]\nROUTE = "2026"\n`,
  both + `[mcp_servers.'${id2027}'.env]\nVARIABLE = "value"\n`
]) assert.throws(() => join2027(existing), {code:'AGENT_CONFIG_CONFLICT'});
const example = `instructions = """\n[mcp_servers."${id2027}"]\n"""\n# [mcp_servers.${id2027}]\n`;
assert.ok(join2027(example).text.startsWith(example));

const jsonOriginal = JSON.stringify({
  theme: 'dark',
  mcpServers: {
    existing: { command: 'existing', args: [] }
  }
});
const jsonMerged = mergeJsonMcpConfig(jsonOriginal, spec);
assert.equal(jsonMerged.changed, true);
const parsed = JSON.parse(jsonMerged.text);
assert.equal(parsed.theme, 'dark');
assert.deepEqual(parsed.mcpServers.existing, { command: 'existing', args: [] });
assert.deepEqual(parsed.mcpServers['local-mcp-for-sketchup'], spec);
assert.equal(mergeJsonMcpConfig(jsonMerged.text, spec).changed, false);
assert.throws(
  () => mergeJsonMcpConfig('{"mcpServers":{"local-mcp-for-sketchup":{"command":"unknown"}}}', spec),
  (error) => error?.code === 'AGENT_CONFIG_CONFLICT'
);

const manual = JSON.parse(renderManualMcpSnippet(spec));
assert.deepEqual(manual.mcpServers['local-mcp-for-sketchup'], spec);
assert.throws(
  () => stdioServerSpec({ nodePath: 'node', serverPath: 'src/mcp-server.mjs' }),
  (error) => error?.code === 'AGENT_CONFIG_ABSOLUTE_PATH_REQUIRED'
);

process.stdout.write(`${JSON.stringify({
  ok: true,
  codex_toml_unknown_keys_preserved: true,
  json_unknown_keys_preserved: true,
  conflicting_entries_overwritten: false,
  manual_snippet_available: true
}, null, 2)}\n`);
