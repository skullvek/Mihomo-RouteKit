'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');
const SCRIPTS = ['Clash-Verge-Rev-mihomoScript.js', 'FlClash-mihomoScript.js'];
const FLCLASH_TRACE = 'AND,((IN-TYPE,INNER),(NETWORK,TCP),(DOMAIN,www.cloudflare.com),(DST-PORT,443))';
function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name + '.json'), 'utf8'));
}
function readRuleList(name) {
  return fs.readFileSync(path.join(ROOT, 'rules', name), 'utf8')
    .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
}
function matchesDomain(host, pattern) {
  if (!pattern.startsWith('+.')) return host === pattern;
  return host === pattern.slice(2) || host.endsWith(pattern.slice(1));
}
function execute(file, input, options = {}) {
  const context = vm.createContext({
    input: JSON.parse(JSON.stringify(input)),
    console: options.console || {error(message) { if (options.diagnostics) options.diagnostics.push(String(message)); }}
  });
  if (options.noFromEntries) vm.runInContext('Object.fromEntries = undefined', context);
  new vm.Script(options.source ?? fs.readFileSync(path.join(ROOT, file), 'utf8'), {filename: file}).runInContext(context, {timeout: 5000});

  return JSON.parse(vm.runInContext('JSON.stringify(main(input))', context, {timeout: 5000}));
}
module.exports = {ROOT, SCRIPTS, FLCLASH_TRACE, fixture, readRuleList, matchesDomain, execute};
