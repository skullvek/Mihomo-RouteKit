'use strict';
// Release audit: fixed pre-optimization revision. Advance only after an intentional
// behavior change has its own contracts; never omit fields/diagnostics to hide drift.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');
const {performance} = require('node:perf_hooks');
const {ROOT, SCRIPTS, FLCLASH_TRACE, readRuleList} = require('./helpers');
const {expectedCompat, expectedDiagnostics} = require('./compat-delta');
const {node} = require('./repair-cases');
const BASELINE = '3b869b557381110754b8768b39d104be63ee03b2';
const baselineOnly = process.argv.includes('--baseline-only');
if (!process.env.CI) throw new Error('Performance/equivalence audit runs in cloud CI only');
const ipCheckPayload = readRuleList('ip-check.list');
const aiInternationalPayload = readRuleList('ai-international.list');
const aiInternationalGroup = '国产 AI 国际版';

function prepare(file, source, metrics) {
  const diagnostics = [];
  const context = vm.createContext({console: {error: message => diagnostics.push(String(message))}});
  if (metrics) {
    context.metrics = metrics;
    vm.runInContext(`RegExp = new Proxy(RegExp, {
      construct(target, args) { metrics.compiles += 1; return Reflect.construct(target, args); },
      apply(target, self, args) { metrics.compiles += 1; return Reflect.apply(target, self, args); }
    });`, context);
  }
  if (file.startsWith('FlClash')) vm.runInContext('Object.fromEntries = undefined', context);
  new vm.Script(source, {filename: file}).runInContext(context, {timeout: 5000});
  context.input = null;
  const run = new vm.Script('JSON.stringify(main(input))');
  return {diagnostics, run(input) {
    diagnostics.length = 0;
    context.input = JSON.parse(JSON.stringify(input));
    return JSON.parse(run.runInContext(context, {timeout: 15000}));
  }};
}

const labels = ['香港', '澳门', '台湾', '新加坡', '韩国', '日本', '美国', '🇩🇪德国', '🇧🇷巴西'];
function largeInput(count, inline = false, dialer = false) {
  const payload = Array.from({length: count}, (_, i) => node(`${labels[i % labels.length]}-${i}｜HK｜线路`));
  if (dialer) payload[0]['dialer-proxy'] = 'DIRECT';
  return inline ? {'proxy-providers': {p: {type: 'inline', filter: '(?i)HK`香港`澳门`台湾`新加坡`韩国`日本`美国`德国`巴西', payload}}} : {proxies: payload};
}
const workloads = [
  {label: 'direct-1000', input: largeInput(1000)},
  {label: 'inline-1000', input: largeInput(1000, true)},
  {label: 'dialer-1000', input: largeInput(1000, false, true)}
];
// Intentional 2026.11.08-r1 delta: apply ONLY the four literal option-pair swaps
// to the historical source. Compare every output field and diagnostic as before;
// do not normalize/sort outputs (that could hide unrelated membership changes).
function expectedOptionOrder(source) {
  let swaps = 0;
  const expected = source.replace(/^( +)"自动选择",(\r?\n)\1"全球手动",/gm, (_, indent, newline) => {
    swaps += 1;
    return `${indent}"全球手动",${newline}${indent}"自动选择",`;
  });
  assert.equal(swaps, 4, 'historical baseline must have exactly four option-pair swaps');
  return expected;
}
const sources = new Map(SCRIPTS.map(file => [file, {
  before: expectedOptionOrder(execFileSync('git', ['show', `${BASELINE}:${file}`], {cwd: ROOT, encoding: 'utf8'})),
  after: fs.readFileSync(path.join(ROOT, file), 'utf8')
}]));

// Apply only the reviewed routing, DNS and cold-start changes to historical output.
// Dependency repairs have dedicated fixtures with their own Node, QuickJS and core assertions.
function expectedRouting(output, file) {
  if (!output.rules?.includes('RULE-SET,SKULL_CustomProxy,国外流量')) return output;
  const groups = output['proxy-groups'];
  const gemini = groups.findIndex(group => group.name === 'Gemini / NotebookLM');
  assert.ok(gemini >= 0);
  groups.splice(gemini + 1, 0, {...groups[gemini], name: aiInternationalGroup,
    icon: 'https://fastly.jsdelivr.net/gh/0xWans/Qure@master/IconSet/Color/AI.png'});
  const geminiDomains = ['notebooklm.google', 'notebooklm.google.com', 'aistudio.google.com',
    'ai.google.dev', 'generativelanguage.googleapis.com'];
  const guarded = new Set([...geminiDomains.map(domain => 'DOMAIN-SUFFIX,' + domain),
    'RULE-SET,SKULL_OpenAI', 'RULE-SET,SKULL_Claude', 'RULE-SET,SKULL_Gemini', 'RULE-SET,SKULL_CustomProxy', 'RULE-SET,SKULL_Foreign']);
  assert.equal(output.rules.at(-1), 'MATCH,漏网之鱼');
  let guards = 0;
  output.rules = output.rules.flatMap(rule => {
    if (rule === 'RULE-SET,SKULL_CustomDirect,DIRECT') {
      const trace = file === SCRIPTS[1] ? [FLCLASH_TRACE + ',全球手动', FLCLASH_TRACE + ',REJECT'] : [];
      return [...trace, 'RULE-SET,SKULL_IPCheck,全球手动', 'RULE-SET,SKULL_IPCheck,REJECT', rule];
    }
    const condition = rule.slice(0, rule.lastIndexOf(','));
    if (!guarded.has(condition)) return [rule];
    guards += 1;
    const guardedRule = [rule, condition + ',REJECT'];
    if (condition === 'RULE-SET,SKULL_Gemini') guardedRule.push(
      `RULE-SET,SKULL_ChinaAIInternational,${aiInternationalGroup}`, 'RULE-SET,SKULL_ChinaAIInternational,REJECT',
      'DOMAIN-SUFFIX,today.ai,国外流量', 'DOMAIN-SUFFIX,today.ai,REJECT'
    );
    return guardedRule;
  });
  assert.equal(guards, guarded.size);
  output.rules.push('MATCH,REJECT');

  const {'rule-set:SKULL_Lan': lan, ...policy} = output.dns['nameserver-policy'];
  output.dns['nameserver-policy'] = {
    'rule-set:SKULL_Lan': lan,
    ...Object.fromEntries(geminiDomains.map(domain => ['+.' + domain, policy['rule-set:SKULL_Gemini']])),
    ...Object.fromEntries(Object.entries(policy).flatMap(([key, value]) => {
      if (key === 'rule-set:SKULL_Gemini') return [
        [key, value], ['rule-set:SKULL_ChinaAIInternational', [
          `https://1.1.1.1/dns-query#${aiInternationalGroup}`, `https://8.8.8.8/dns-query#${aiInternationalGroup}`
        ]], ['+.today.ai', policy['rule-set:SKULL_CustomProxy']]
      ];
      if (key === 'rule-set:SKULL_CustomDirect') return [
        ['rule-set:SKULL_IPCheck', ['https://1.1.1.1/dns-query#全球手动', 'https://8.8.8.8/dns-query#全球手动']], [key, value]
      ];
      return [[key, value]];
    }))
  };
  const providers = output['rule-providers'];
  providers.SKULL_Lan.payload = ['localhost', '+.lan', '+.local', '+.home.arpa'];
  providers.SKULL_OpenAI.payload = ['+.openai.com', '+.chatgpt.com'];
  providers.SKULL_Claude.payload = ['+.anthropic.com', '+.claude.ai'];
  providers.SKULL_IPCheck = {type: 'inline', behavior: 'domain', format: 'text', payload: ipCheckPayload};
  providers.SKULL_ChinaAIInternational = {type: 'inline', behavior: 'domain', format: 'text', payload: aiInternationalPayload};
  return expectedCompat(output, file);
}

function compilationCount(file, source, input) {
  const metrics = {compiles: 0};
  prepare(file, source, metrics).run(input);
  return metrics.compiles;
}
function budget(compiles) {
  assert.ok(compiles <= 64, `RegExp constructor calls must be bounded by patterns, not nodes: ${compiles} > 64`);
}
const evidence = {baseline: BASELINE, node: process.version, red: [], equivalence: 0, benchmarks: []};
for (const file of SCRIPTS) for (const workload of workloads) {
  const {before, after} = sources.get(file);
  const oldCount = compilationCount(file, before, workload.input);
  // This must reject the old implementation, proving the regression gate is live.
  assert.throws(() => budget(oldCount), /RegExp constructor calls must be bounded/);
  console.log(`BASELINE RED ${file} ${workload.label}: ${oldCount} constructor calls exceeds 64`);
  evidence.red.push({file, label: workload.label, compiles: oldCount});
  if (!baselineOnly) {
    const newCount = compilationCount(file, after, workload.input);
    budget(newCount);
    console.log(`CANDIDATE GREEN ${file} ${workload.label}: ${newCount} constructor calls`);
  }
}
if (baselineOnly) {
  console.log('Baseline RED reproduced in cloud; production scripts are unchanged.');
  process.exit(0);
}

// Only region inventory sees the first definition of each static name. Keep all
// duplicates in the historical alias pass so ordered diagnostics are still compared.
function expectedRegionInventory(source) {
  const loop = 'for (const proxy of asArray(config.proxies)) {';
  assert.equal(source.split(loop).length, 2);
  return source.replace(loop, [
    'const inventoryNames = new Set();', loop,
    'if (inventoryNames.has(proxy.name)) continue;',
    'inventoryNames.add(proxy.name);'
  ].join('\n'));
}

// Compare complete serialized configs AND ordered diagnostics, including every
// shared QuickJS case, name collisions and uncertain regexp2 semantics.
const cases = require('./engine-cases').cases.filter(item => !item.intentionalDelta);
for (const file of SCRIPTS) {
  for (const workload of workloads) cases.push({script: file, label: workload.label, input: workload.input});
  cases.push({script: file, label: 'pure-group-cycle-without-node-dialer', input: {
    proxies: [node('日本01')], listeners: [{name: 'synthetic', proxy: 'g'}],
    'proxy-groups': [{name: 'g', type: 'select', proxies: ['h', 'DIRECT']}, {name: 'h', type: 'select', proxies: ['g', 'DIRECT']}]
  }});
  for (const filter of ['(?i)^HK', '^HK$', '(?i)香港', '[', '^x`HK', '\\w', '^.$']) {
    cases.push({script: file, label: 'cache-name-dependent-' + filter, input: {
      'proxy-providers': {p: {type: 'inline', filter, payload: ['HK', 'hk', '香港', 'HK\n', 'HK\r', 'HK\u2028', 'x', 'y'].map(name => node(name, {'dialer-proxy': 'DIRECT'}))}}
    }});
  }
  // Deterministic combinations cover order ties, aliases, duplicates, pseudo nodes,
  // mixed region labels, and bypass adapters; no real subscription is ever loaded.
  let seed = 0x5eed;
  const names = [...labels, 'HK-JP', '日本01｜HK', '线路-hkg02', '香港→美国', 'ChatGPT', 'DIRECT', '剩余流量：10G', '', '🇫🇷法国', '🇩🇪德国'];
  for (let trial = 0; trial < 30; trial += 1) {
    const proxies = Array.from({length: 25}, (_, i) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return node(names[seed % names.length] + (i % 3 ? '-' + i : ''), {type: i % 11 ? 'ss' : 'direct'});
    });
    cases.push({script: file, label: 'seeded-' + trial, input: {proxies}});
  }
}
for (const item of cases) {
  const {before, after} = sources.get(item.script);
  const oldRun = prepare(item.script, expectedRegionInventory(before));
  const newRun = prepare(item.script, after);
  const actual = newRun.run(item.input);
  const expected = expectedRouting(oldRun.run(item.input), item.script);
  assert.deepEqual(actual, expected, item.script + ': ' + item.label);
  if (expected.dns?.['nameserver-policy']) {
    assert.deepEqual(Object.keys(actual.dns['nameserver-policy']), Object.keys(expected.dns['nameserver-policy']));
  }
  assert.deepEqual(newRun.diagnostics, expectedDiagnostics(oldRun.diagnostics), item.script + ': diagnostics / ' + item.label);
  evidence.equivalence += 1;
}
// Reuse one engine per script across disjoint inputs: cache state must never leak
// from one main() invocation to another in a long-lived client runtime.
for (const file of SCRIPTS) {
  const {before, after} = sources.get(file);
  const oldRun = prepare(file, expectedRegionInventory(before));
  const newRun = prepare(file, after);
  const sequence = cases.filter(item => item.script === file).slice().reverse();
  for (const item of sequence) {
    const actual = newRun.run(item.input);
    const expected = expectedRouting(oldRun.run(item.input), file);
    assert.deepEqual(actual, expected, file + ': reused VM / ' + item.label);
    if (expected.dns?.['nameserver-policy']) {
      assert.deepEqual(Object.keys(actual.dns['nameserver-policy']), Object.keys(expected.dns['nameserver-policy']));
    }
    assert.deepEqual(newRun.diagnostics, expectedDiagnostics(oldRun.diagnostics), file + ': reused VM diagnostics / ' + item.label);
    evidence.equivalence += 1;
  }
}
console.log(`Full output + ordered diagnostics equivalence: ${evidence.equivalence} checks (fresh + reused VM)`);

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
for (const file of SCRIPTS) for (const workload of workloads) {
  const {before, after} = sources.get(file);
  const runners = {before: prepare(file, before), after: prepare(file, after)};
  for (let i = 0; i < 3; i += 1) for (const runner of Object.values(runners)) runner.run(workload.input);
  const samples = {before: [], after: []};
  for (let i = 0; i < 9; i += 1) {
    // Alternate order to reduce one-sided warmup/CPU scheduling bias.
    for (const key of i % 2 ? ['after', 'before'] : ['before', 'after']) {
      const start = performance.now();
      runners[key].run(workload.input);
      samples[key].push(performance.now() - start);
    }
  }
  const beforeMs = median(samples.before);
  const afterMs = median(samples.after);
  const result = {file, label: workload.label, beforeMs, afterMs,
    reductionPct: (1 - afterMs / beforeMs) * 100, speedup: beforeMs / afterMs,
    beforeCompiles: compilationCount(file, before, workload.input), afterCompiles: compilationCount(file, after, workload.input)};
  evidence.benchmarks.push(result);
  console.log(`BENCH ${JSON.stringify(result)}`);
}
// Wall time is evidence, not a flaky gate. Deterministic compile budgets and exact
// output equality are the gates; timings include input cloning and JSON roundtrip,
// but exclude source loading, compilation and VM creation on both sides.
if (process.env.RUNNER_TEMP) {
  const target = path.join(process.env.RUNNER_TEMP, 'routekit-performance.json');
  fs.writeFileSync(target, JSON.stringify(evidence, null, 2));
  console.log('Performance evidence: ' + target);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = evidence.benchmarks.map(row => `| ${row.file} | ${row.label} | ${row.beforeMs.toFixed(2)} | ${row.afterMs.toFixed(2)} | ${row.reductionPct.toFixed(1)}% | ${row.beforeCompiles} → ${row.afterCompiles} |`);
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Non-reducing performance audit\n\nBaseline: ${BASELINE}; full output + diagnostics: ${evidence.equivalence} checks (fresh + reused VM). Node ${process.version}, same runner, 3 warmups + median of 9 alternating measurements; includes clone/JSON, excludes VM/source setup. Not client latency or network throughput.\n\n| Script | Input | Before ms | After ms | Reduction | RegExp constructor calls |\n|---|---|---:|---:|---:|---:|\n${rows.join('\n')}\n`);
}
