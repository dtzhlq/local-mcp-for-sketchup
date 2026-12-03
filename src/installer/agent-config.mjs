export const SERVER_ID = 'local-mcp-for-sketchup';

export function stdioServerSpec({ nodePath, serverPath, sketchUpYear = 2026 }) {
  if (!absoluteLike(nodePath) || !absoluteLike(serverPath)) {
    throw codedError('AGENT_CONFIG_ABSOLUTE_PATH_REQUIRED', 'Bundled Node and MCP server paths must be absolute.');
  }
  return Object.freeze({
    command: nodePath,
    args: [serverPath],
    ...(sketchUpYear === 2027 ? { env: { ALMA_SKETCHUP_HOST_YEAR: '2027' } } : {})
  });
}

export function mergeJsonMcpConfig(existingText, spec, {
  serverId = SERVER_ID
} = {}) {
  const current = parseJsonConfig(existingText);
  const servers = current.mcpServers;
  if (servers !== undefined && (!servers || typeof servers !== 'object' || Array.isArray(servers))) {
    throw codedError('AGENT_CONFIG_INVALID', 'mcpServers must be a JSON object.');
  }
  const nextServers = servers || {};
  const existing = nextServers[serverId];
  if (existing !== undefined) {
    if (stableJson(existing) === stableJson(spec)) {
      return { changed: false, text: normalizedJson(current), format: 'json', server_id: serverId };
    }
    throw codedError(
      'AGENT_CONFIG_CONFLICT',
      `Refusing to replace the existing ${serverId} MCP server entry.`
    );
  }
  const next = {
    ...current,
    mcpServers: {
      ...nextServers,
      [serverId]: spec
    }
  };
  return { changed: true, text: normalizedJson(next), format: 'json', server_id: serverId };
}

export function mergeCodexToml(existingText, spec, {
  serverId = SERVER_ID
} = {}) {
  const source = String(existingText || '');
  const header = `[mcp_servers.${serverId}]`;
  const table = renderCodexTomlTable(spec, serverId);
  const block = [
    '# Managed by Local MCP for SketchUp. The installer refuses to overwrite a conflicting entry.',
    table
  ].join('\n');
  const lines = source.split(/\r?\n/);
  let active = [];
  let managedBody = null;
  let readBody = false;
  let conflict = false;
  // Multiline TOML strings may contain literal example table headers.
  const statements = source.replace(tomlStringsAndComments, value =>
    value.includes('\n') ? value.replace(/[^\r\n]/g, ' ') : value
  ).split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const item = codexStatementKey(statements[index]);
    if (item?.table) {
      active = item.keys;
      readBody = false;
      if (active[0] !== 'mcp_servers' || active[1] !== serverId) continue;
      if (active.length > 2 || item.array || managedBody) conflict = true;
      else {
        managedBody = [];
        readBody = true;
      }
      continue;
    }
    if (readBody && line.trim() && !line.trimStart().startsWith('#')) managedBody.push(line.trimEnd());
    if (item && !readBody) {
      const keys = [...active, ...item.keys];
      // A dotted/inline definition already owns this server, or seals the
      // entire mcp_servers inline table. Appending a table would invalidate it.
      if (keys[0] === 'mcp_servers' && (keys.length === 1 || keys[1] === serverId)) conflict = true;
    }
  }
  if (managedBody || conflict) {
    if (!conflict && [header, ...managedBody].join('\n') === table) {
      return { changed: false, text: source, format: 'toml', server_id: serverId };
    }
    throw codedError(
      'AGENT_CONFIG_CONFLICT',
      `Refusing to replace the existing ${serverId} MCP server table.`
    );
  }

  const separator = source.length === 0
    ? ''
    : source.endsWith('\n\n')
      ? ''
      : source.endsWith('\n')
        ? '\n'
        : '\n\n';
  return {
    changed: true,
    text: `${source}${separator}${block}\n`,
    format: 'toml',
    server_id: serverId
  };
}

const tomlStringsAndComments = /"""(?:\\[\s\S]|"(?!"")|[^"\\])*"{3,5}|'''[\s\S]*?'{3,5}|"(?:\\.|[^"\\])*"|'[^'\r\n]*'|#[^\r\n]*/g;

// Read the dotted keys of table headers and assignments, leaving all values
// and the source formatting alone. Bare, quoted and spaced keys are equivalent.
function codexStatementKey(line) {
  const text = line.trimStart();
  const array = text.startsWith('[[');
  const table = text.startsWith('[');
  let offset = array ? 2 : table ? 1 : 0;
  const key = /[ \t]*(?:"((?:\\.|[^"\\])*)"|'([^']*)'|([\w-]+))[ \t]*/y;
  const keys = [];
  for (;;) {
    key.lastIndex = offset;
    const match = key.exec(text);
    if (!match) return null;
    let value = match[2] ?? match[3];
    if (value === undefined) {
      // TOML and JSON share short basic-string escapes. Normalize TOML's
      // eight-digit Unicode form before decoding an identifier.
      try {
        const escaped = match[1].replace(/\\(?:U([\da-fA-F]{8})|.)/g, (raw, hex) =>
          hex ? JSON.stringify(String.fromCodePoint(parseInt(hex, 16))).slice(1, -1) : raw);
        value = JSON.parse('"' + escaped + '"');
      } catch { return null; }
    }
    keys.push(value);
    offset = key.lastIndex;
    if (text[offset] !== '.') break;
    offset++;
  }
  const tail = text.slice(offset);
  const end = array ? /^\]\]\s*(?:#.*)?$/ : /^\]\s*(?:#.*)?$/;
  if (table && !end.test(tail)) return null;
  if (!table && !tail.startsWith('=')) return null;
  return {keys, table, array};
}

export function renderManualMcpSnippet(spec, {
  serverId = SERVER_ID
} = {}) {
  return normalizedJson({
    mcpServers: {
      [serverId]: spec
    }
  });
}

function renderCodexTomlTable(spec, serverId) {
  return [
    `[mcp_servers.${serverId}]`,
    `command = ${tomlString(spec.command)}`,
    `args = [${spec.args.map(tomlString).join(', ')}]`,
    ...(spec.env?.ALMA_SKETCHUP_HOST_YEAR ? [`env = { ALMA_SKETCHUP_HOST_YEAR = ${tomlString(spec.env.ALMA_SKETCHUP_HOST_YEAR)} }`] : [])
  ].join('\n');
}

function parseJsonConfig(text) {
  const source = String(text || '').trim();
  if (!source) return {};
  let value;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw codedError('AGENT_CONFIG_INVALID', `Agent JSON configuration is invalid: ${error.message}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw codedError('AGENT_CONFIG_INVALID', 'Agent JSON configuration root must be an object.');
  }
  return value;
}

function normalizedJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}

function tomlString(value) {
  return JSON.stringify(String(value));
}

function absoluteLike(value) {
  return typeof value === 'string' && (
    value.startsWith('/') ||
    /^[a-zA-Z]:[\\/]/.test(value)
  );
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
