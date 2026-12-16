'use strict';
// Render two directly importable JS files from a single source and local lists.
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const targets = {cvr: 'Clash-Verge-Rev-mihomoScript.js', flclash: 'FlClash-mihomoScript.js'};
const payloads = new Set(['ip-check.list', 'ai-international.list']);
const lf = text => text.replace(/\r\n/g, '\n');
const read = file => lf(fs.readFileSync(path.join(root, file), 'utf8'));
const template = read('src/routekit.js.in');

function formatPayload(file, indent) {
  const domains = read('rules/' + file).split('\n').map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
  if (!domains.length || new Set(domains).size !== domains.length || domains.some(domain =>
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain) || domain.length > 253)) {
    throw new Error(`${file}: expected unique, exact hostnames`);
  }
  const rows = [];
  let row = indent;
  for (const domain of domains) {
    const token = JSON.stringify(domain) + (domain === domains.at(-1) ? '' : ',');
    if (row.length > indent.length && row.length + 1 + token.length > 100) {
      rows.push(row);
      row = indent;
    }
    row += (row === indent ? '' : ' ') + token;
  }
  rows.push(row);
  return rows;
}

function render(client) {
  let active = null;
  const used = new Set();
  const lines = [];
  for (const [i, line] of template.split('\n').entries()) {
    const begin = /^\/\/ @client (cvr|flclash)$/.exec(line);
    const payload = /^( +)\/\/ @payload (\S+)$/.exec(line);
    if (begin && active === null) active = begin[1];
    else if (line === '// @endclient' && active !== null) active = null;
    else if (payload && active === null && payloads.has(payload[2]) && !used.has(payload[2])) {
      used.add(payload[2]);
      lines.push(...formatPayload(payload[2], payload[1]));
    } else if (/^\s*\/\/ @(client|endclient|payload)\b/.test(line)) {
      throw new Error(`src/routekit.js.in:${i + 1}: invalid directive`);
    } else if (active === null || active === client) lines.push(line);
  }
  if (active !== null || used.size !== payloads.size) throw new Error('Unclosed client block or missing payload');
  return lines.join('\n');
}

const [mode, ...extra] = process.argv.slice(2);
if (!['--check', '--write'].includes(mode) || extra.length) throw new Error('Usage: node scripts/sync-scripts.js --check|--write');
const generated = Object.entries(targets).map(([client, file]) => [file, render(client)]);
const stale = [];
for (const [file, expected] of generated) {
  const absolute = path.join(root, file);
  const actual = fs.existsSync(absolute) ? fs.readFileSync(absolute, 'utf8') : '';
  if (lf(actual) === expected) continue;
  if (mode === '--write') {
    fs.writeFileSync(absolute, actual.includes('\r\n') ? expected.replace(/\n/g, '\r\n') : expected);
    console.log(`Updated ${file}`);
  } else stale.push(file);
}
if (stale.length) throw new Error(`Regenerate ${stale.join(', ')} with node scripts/sync-scripts.js --write`);
console.log('Standalone scripts and inline domain lists are in sync');
