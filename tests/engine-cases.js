'use strict';
// Shared, fully synthetic inputs for comparison against real QuickJS execution.
const {SCRIPTS, fixture, execute} = require('./helpers');
const cases = [];
for (const script of SCRIPTS) for (const item of require('./repair-cases').cases) {
  cases.push({script, label: 'audit-' + item.label, input: item.input, intentionalDelta: item.intentionalDelta});
}
for (const script of SCRIPTS) {
  for (const name of ['direct-proxies', 'provider-only', 'mixed-provider', 'naming-conflict', 'dialer-loop']) {
    cases.push({script, label: name, input: fixture(name)});
  }
  for (const mode of ['blacklist', 'whitelist', 'rule']) {
    const input = fixture('direct-proxies');
    input.dns = {'fake-ip-filter-mode': mode, 'fake-ip-filter': ['+.airport.example']};
    cases.push({script, label: 'dns-' + mode, input});
  }
  cases.push({script, label: 'information-notices', input: {proxies: [
    '客服邮箱：support@example.com', '⚠️节点不通请更新订阅',
    '💬 TG交流群 | @example', '📣 TG频道 | @example',
    '🇹🇷 土耳其 | 三网优化', '香港 TG 专线 01'
  ].map(name => ({name, type: 'ss'}))}});
  cases.push({script, label: 'empty', input: {}});
  cases.push({script, label: 'pure-group-cycle-without-node-dialer', input: {
    proxies: [{name: '日本01', type: 'ss'}], listeners: [{name: 'synthetic', proxy: 'g'}],
    'proxy-groups': [{name: 'g', type: 'select', proxies: ['h', 'DIRECT']}, {name: 'h', type: 'select', proxies: ['g', 'DIRECT']}]
  }});
  for (const filter of ['(?i)^HK', '^HK$']) {
    cases.push({script, label: 'cache-name-dependent-' + filter, input: {
      'proxy-providers': {p: {type: 'inline', filter, payload: ['HK', 'hk', '香港', 'HK\n', 'HK\r', 'HK\u2028', 'x'].map(name => ({name, type: 'ss', 'dialer-proxy': 'DIRECT'}))}}
    }});
  }
}

module.exports = {cases};
if (require.main === module) {
  // These new repairs intentionally differ from both historical performance baselines.
  for (const script of SCRIPTS) for (const {label, input} of require('./compat-cases')) {
    cases.push({script, label: 'compat-' + label, input});
  }
  for (const script of SCRIPTS) {
    const invalid = Object.fromEntries(Array.from({length: 11}, (_, i) => ['provider-' + i, null]));
    cases.push({script, label: 'invalid-provider-summary', input: {'proxy-providers': invalid}});
  }
  for (const item of cases) {
    item.diagnostics = [];
    item.expected = execute(item.script, item.input, {diagnostics: item.diagnostics});
  }
  process.stdout.write(JSON.stringify(cases));
}
