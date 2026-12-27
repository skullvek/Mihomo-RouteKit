'use strict';
// Compare against the shipping scripts immediately before the dialer graph optimization.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');
const {performance} = require('node:perf_hooks');
const {ROOT, SCRIPTS} = require('./helpers');
const {node} = require('./repair-cases');
const {cases: engineCases} = require('./engine-cases');
const {expectedCompat, expectedDiagnostics} = require('./compat-delta');

assert.ok(process.env.CI, 'Dialer graph performance audit runs in cloud CI only');
const BASELINE = '16fd53a04868df9c35facd87f8074195dc1da664';
const COUNT = 1000;
const CHAIN_LENGTH = 500;
const labels = ['香港', '澳门', '台湾', '新加坡', '韩国', '日本', '美国', '🇩🇪德国', '🇧🇷巴西'];
const nodes = count => Array.from({length: count}, (_, i) => node(`${labels[i % labels.length]}-${i}｜HK｜线路`));

function terminalDialer(count) {
  const proxies = nodes(count);
  proxies[0]['dialer-proxy'] = 'DIRECT';
  return {proxies};
}
function dialerChain(count, end) {
  const proxies = nodes(count);
  for (let i = 0; i < count - 1; i++) proxies[i]['dialer-proxy'] = proxies[i + 1].name;
  if (end === 'cycle') proxies.at(-1)['dialer-proxy'] = proxies[2].name;
  if (end === 'group') {
    proxies.at(-1)['dialer-proxy'] = 'return-group';
    return {proxies, 'proxy-groups': [{name: 'return-group', type: 'select', proxies: [proxies[2].name, 'DIRECT']}]};
  }
  return {proxies};
}
function leafGroup(count) {
  // The first half dial via a group containing only the other half, which have no dialer.
  const proxies = Array.from({length: count}, (_, i) => i < count / 2
    ? node(`dialer-${i}`, {'dialer-proxy': 'leaf-group'}) : node(`leaf-${i}`));
  return {proxies, 'proxy-groups': [
    {name: 'leaf-group', type: 'select', 'include-all-proxies': true, filter: '^leaf-'}
  ]};
}
function layeredGroupInput() {
  const proxies = [];
  const branchNames = Array.from({length: 4}, (_, index) => 'branch-' + index);
  for (let index = 0; index < 200; index += 1) {
    proxies.push(node('dialer-' + index, {'dialer-proxy': 'root'}));
    proxies.push(node('leaf-' + index));
  }
  const groups = branchNames.map((name, branch) => ({
    name, type: 'select',
    proxies: Array.from({length: 50}, (_, offset) => 'leaf-' + (branch * 50 + offset))
  }));
  groups.push({name: 'root', type: 'select', proxies: branchNames});
  return {proxies, 'proxy-groups': groups};
}
function mixedProviders() {
  const providers = {};
  for (let index = 0; index < 4; index += 1) {
    providers['pool-' + index] = {
      type: 'inline', filter: '^leaf-',
      payload: Array.from({length: 100}, (_, i) => node('leaf-' + index + '-' + i))
    };
  }
  return {
    proxies: Array.from({length: 100}, (_, i) => node('dialer-' + i, {'dialer-proxy': 'pool'})),
    'proxy-providers': providers,
    'proxy-groups': [{name: 'pool', type: 'select', use: Object.keys(providers)}]
  };
}
function deepGroups(depth) {
  const groups = Array.from({length: depth}, (_, i) => ({
    name: 'group-' + i, type: 'select', proxies: [i + 1 === depth ? 'leaf' : 'group-' + (i + 1)]
  }));
  return {proxies: [node('start', {'dialer-proxy': 'group-0'}), node('leaf')], 'proxy-groups': groups};
}
function denseCycles(count) {
  const proxies = nodes(count);
  for (const proxy of proxies) proxy['dialer-proxy'] = '自动选择';
  return {proxies};
}
function orderedCycle(names) {
  return {
    proxies: names.map(name => node(name, {'dialer-proxy': `${name}-group`})),
    'proxy-groups': [
      {name: 'x-group', type: 'select', proxies: ['y', 'DIRECT']},
      {name: 'y-group', type: 'select', proxies: ['x', 'DIRECT']}
    ]
  };
}
const providerOwners = {
  'proxy-providers': {
    p: {type: 'inline', 'dialer-proxy': 'legacy', filter: '^node-', payload: [node('not-a-member'), node('node-a'), node('node-b')]},
    q: {type: 'inline', 'dialer-proxy': 'legacy', override: {'dialer-proxy': ''}, payload: [node('node-c', {'dialer-proxy': 'legacy'})]},
    r: {type: 'file', path: './providers/r.json', payload: [node('fallback-a', {'dialer-proxy': 'legacy'})]}
  },
  'proxy-groups': [{name: 'legacy', type: 'select', proxies: ['DIRECT'], use: ['p', 'q', 'r']}]
};

const workCases = [
  {label: 'terminal-1000', input: terminalDialer(COUNT), budget: {groupTests: 0, reachVisits: 0}},
  {label: 'chain-' + CHAIN_LENGTH, input: dialerChain(CHAIN_LENGTH), budget: {groupTests: 0, reachVisits: 2 * CHAIN_LENGTH}},
  {label: 'shared-leaves-1000', input: leafGroup(COUNT), budget: {groupTests: COUNT, reachVisits: COUNT}},
  {label: 'direct-cycles-1000', input: denseCycles(COUNT), budget: {groupTests: COUNT, reachVisits: COUNT}}
];
const sharedGraphs = [
  {label: 'layered-shared-groups-400', input: layeredGroupInput()},
  {label: 'mixed-providers-500', input: mixedProviders()},
  {label: 'deep-groups-200', input: deepGroups(200)}
];
const workloads = [
  ...sharedGraphs,
  {label: 'direct-1000', input: {proxies: nodes(COUNT)}},
  {label: 'inline-1000', input: {'proxy-providers': {p: {
    type: 'inline', filter: '(?i)HK`香港`澳门`台湾`新加坡`韩国`日本`美国`德国`巴西', payload: nodes(COUNT)
  }}}},
  ...workCases,
  {label: 'shared-leaves-10000', input: leafGroup(10000), large: true},
  {label: 'direct-cycles-10000', input: denseCycles(10000), large: true}
];
const edgeCases = [
  {label: 'chain-into-cycle', input: dialerChain(8, 'cycle')},
  {label: 'chain-into-group-cycle', input: dialerChain(8, 'group')},
  {label: 'ordered-cycle-xy', input: orderedCycle(['x', 'y'])},
  {label: 'ordered-cycle-yx', input: orderedCycle(['y', 'x'])},
  {label: 'effective-provider-owners', input: providerOwners}
];

function instrument(source) {
  // Keep instrumentation VM-local and out of timing runs. Fail if a seam moves.
  const match = 'memberStatus(proxy, options, true, explicit, newNames.has(options.name)) === true';
  // Count every visited entry in both the historical recursion and the iterative traversal.
  const pop = 'const current = pending.pop();';
  const reach = source.includes(pop) ? pop : 'const reaches = (name, target, seen = new Set()) => {';
  for (const seam of [match, reach]) assert.equal(source.split(seam).length, 2, 'Missing or duplicate work counter: ' + seam);
  return source.replace(match, `(__dialerWork.groupTests += 1, ${match})`)
    .replace(reach, reach + '\n      __dialerWork.reachVisits += 1;');
}
function prepare(file, source, measureWork = false) {
  const diagnostics = [];
  const context = vm.createContext({console: {error: message => diagnostics.push(String(message))}, now: () => performance.now()});
  if (file === SCRIPTS[1]) vm.runInContext('Object.fromEntries = undefined', context);
  if (measureWork) vm.runInContext('var __dialerWork = {groupTests: 0, reachVisits: 0};', context);
  new vm.Script(measureWork ? instrument(source) : source, {filename: file}).runInContext(context, {timeout: 5000});
  const evaluate = new vm.Script(`(() => {
    const start = now();
    const output = main(input);
    return [now() - start, JSON.stringify(output)];
  })()`);
  return input => {
    const start = performance.now();
    diagnostics.length = 0;
    context.input = JSON.parse(JSON.stringify(input));
    if (measureWork) {
      context.__dialerWork.groupTests = 0;
      context.__dialerWork.reachVisits = 0;
    }
    const [mainMs, output] = evaluate.runInContext(context, {timeout: 60000});
    const roundtripMs = performance.now() - start;
    return {mainMs, roundtripMs, output, diagnostics: diagnostics.slice(), work: measureWork ? {...context.__dialerWork} : undefined};
  };
}
function equalOutput(file, before, after, name) {
  const expected = expectedCompat(JSON.parse(before.output), file);
  if (after.output !== JSON.stringify(expected)) {
    assert.deepEqual(JSON.parse(after.output), expected, name + ': configuration');
    assert.fail(name + ': serialized key order');
  }
  assert.deepEqual(after.diagnostics, expectedDiagnostics(before.diagnostics), name + ': ordered diagnostics');
}
function overBudget(work, budget) {
  return Object.keys(budget).some(metric => work[metric] > budget[metric]);
}
function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const evidence = {baseline: BASELINE, candidate: process.env.GITHUB_SHA, node: process.version, checks: 0, work: [], benchmarks: []};
const failures = [];
const sources = new Map(SCRIPTS.map(file => [file, {
  before: execFileSync('git', ['show', `${BASELINE}:${file}`], {cwd: ROOT, encoding: 'utf8'}),
  after: fs.readFileSync(path.join(ROOT, file), 'utf8')
}]));
for (const [file, {before, after}] of sources) {
  const oldRun = prepare(file, before, true);
  const newRun = prepare(file, after, true);
  for (const item of [...workCases, ...sharedGraphs]) {
    const oldResult = oldRun(item.input);
    const newResult = newRun(item.input);
    equalOutput(file, oldResult, newResult, `${file} ${item.label}`);
    if (item.budget) assert.ok(overBudget(oldResult.work, item.budget), `${file} ${item.label}: baseline must exceed the budget`);
    const row = {file, label: item.label, before: oldResult.work, after: newResult.work, budget: item.budget};
    console.log('DIALER_WORK ' + JSON.stringify(row));
    evidence.work.push(row);
    if (item.budget && overBudget(newResult.work, item.budget)) failures.push(`${file} ${item.label}`);
  }
}
assert.deepEqual(failures, [], 'Candidate exceeds deterministic dialer graph work budget');

for (const [file, {before, after}] of sources) {
  const cases = [...engineCases.filter(item => item.script === file), ...edgeCases, ...workloads.filter(item => !item.large)];
  for (const {label, input} of cases) {
    equalOutput(file, prepare(file, before)(input), prepare(file, after)(input), `${file} fresh ${label}`);
    evidence.checks += 1;
  }
  const runners = {before: prepare(file, before), after: prepare(file, after)};
  for (const {label, input} of cases.slice().reverse()) {
    equalOutput(file, runners.before(input), runners.after(input), `${file} reused ${label}`);
    evidence.checks += 1;
  }
  for (const {label, input, large} of workloads) {
    const warmups = large ? 1 : 3;
    const samples = large ? 5 : 9;
    for (let i = 0; i < warmups; i += 1) for (const run of Object.values(runners)) run(input);
    const times = {before: {mainMs: [], roundtripMs: []}, after: {mainMs: [], roundtripMs: []}};
    for (let i = 0; i < samples; i += 1) {
      const results = {};
      for (const key of i % 2 ? ['after', 'before'] : ['before', 'after']) {
        results[key] = runners[key](input);
        for (const metric of Object.keys(times[key])) times[key][metric].push(results[key][metric]);
      }
      if (i === 0) {
        equalOutput(file, results.before, results.after, `${file} benchmark ${label}`);
        evidence.checks += 1;
      }
    }
    const row = {file, label, warmups, samples};
    for (const metric of Object.keys(times.before)) {
      const beforeMs = median(times.before[metric]);
      const afterMs = median(times.after[metric]);
      row[metric] = {before: beforeMs, after: afterMs, speedup: beforeMs / afterMs};
    }
    evidence.benchmarks.push(row);
    console.log('DIALER_BENCH ' + JSON.stringify(row));
  }
}
console.log(`Dialer graph full serialized output and ordered diagnostics: ${evidence.checks} checks`);
if (process.env.RUNNER_TEMP) {
  fs.writeFileSync(path.join(process.env.RUNNER_TEMP, 'routekit-dialer-performance.json'), JSON.stringify(evidence, null, 2));
}
